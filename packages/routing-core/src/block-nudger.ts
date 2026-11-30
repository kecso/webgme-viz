import type { Point } from '@webgme-viz/diagram-core';

/**
 * Orthogonal Bracket / Block Equal-Spacing & Crossing-Swap Nudger.
 *
 * Attribution & Provenance:
 * The bracket/block equal-spacing and crossing-swap algorithm (`blockGetF`,
 * `blockGetG`, `blockPushBackward`, `blockPushForward`, `blockScanForward`,
 * `blockScanBackward`, `blockSwitchWrongs`) is adapted from the GME AutoRouter
 * (`ArEdgeList`) originally designed by Miklós Maróti at Vanderbilt University
 * ISIS and ported to JavaScript by Brian Broll (`brollb`) in
 * `https://github.com/webgme/autorouter` (MIT License, Copyright (c) 2015–2018
 * Vanderbilt University, ISIS).
 *
 * Adaptation for `@webgme-viz/routing-core`:
 * - Replaces the pointer-to-pointer linked interval tree (`sectionNext`/`sectionDown`)
 *   with a flat 1D visibility skyline to eliminate floating-point interval-split
 *   edge cases on dense graphs.
 * - Adds per-segment hard movement bounds (`loLimit`/`hiLimit`) to preserve strict
 *   outward port exit stubs (`minStubPx`).
 * - Supports both rectangular boxes and arbitrary convex/concave `obstaclePolygon`
 *   shapes via scan-slab wall decomposition plus exact obstacle commit validation.
 */

export interface BlockNudgeObstacle {
  idx: number;
  x: number;
  y: number;
  w: number;
  h: number;
  pad?: number;
  poly?: readonly Point[] | null;
}

export interface BlockNudgeRouteConstraint {
  srcAngleDeg?: number;
  dstAngleDeg?: number;
  pinnedPoints?: readonly Point[];
}

export interface BlockEqualSpaceOptions {
  /** Preferred tight gap for U-brackets (`ED_SMALLGAP` in webgme/autorouter, default `12`) */
  smallGap?: number;
  /** Clearance margin outside obstacle faces (default `2`) */
  wallMargin?: number;
  /** Minimum outward stub length preserved for port-adjacent segments (default `6`) */
  minStubPx?: number;
  /** Maximum alternating H/V outer iterations (default `3`) */
  maxIterations?: number;
  /** Optional per-route port/waypoint constraints */
  routeConstraints?: readonly BlockNudgeRouteConstraint[];
  /** Optional validator rejecting any route update that would clip an obstacle or port */
  validateRoute?: (routeIdx: number, candidate: readonly Point[]) => boolean;
}

interface BlockSeg {
  fixed: boolean;
  y: number;
  origY: number;
  x1: number;
  x2: number;
  o1: number;
  o2: number;
  bracketOpening: boolean;
  bracketClosing: boolean;
  loLimit: number;
  hiLimit: number;
  routeIdx: number;
  ptIdx: number;
  blockPrev: number;
  blockNext: number;
  closestPrev: number;
  closestNext: number;
  blockTrace: number;
  canPass: boolean;
}

interface SkylineSpan {
  x1: number;
  x2: number;
  segIdx: number;
}

const EDLS_D = 100000;
const SPAN_EPS = 0.01;

function angleToAxisSign(angleDeg: number, isHoriz: boolean): number {
  const rad = (angleDeg * Math.PI) / 180;
  const cx = Math.cos(rad);
  const sy = Math.sin(rad);
  if (Math.abs(cx) >= Math.abs(sy)) {
    return isHoriz ? 0 : cx >= 0 ? 1 : -1;
  }
  return isHoriz ? (sy >= 0 ? 1 : -1) : 0;
}

/**
 * Normal-gap spacing function `f(d, b, s)` from Miklós Maróti / `webgme/autorouter`.
 * Equal-spaces `b` normal gaps across corridor `d` while keeping `s` bracket gaps
 * near `smallGap` once `d / (b + s) > smallGap`.
 */
export function blockGetF(d: number, b: number, s: number, smallGap: number): number {
  const R = smallGap + 1;
  let f = d / (b + s);
  if (b === 0 && R <= f) {
    f += EDLS_D - R;
  } else if (smallGap < f && s > 0) {
    f = ((EDLS_D - smallGap) * d - smallGap * (EDLS_D - R) * s) / ((EDLS_D - smallGap) * b + (R - smallGap) * s);
  }
  return f;
}

/**
 * Bracket-gap spacing function `g(d, b, s)` from Miklós Maróti / `webgme/autorouter`.
 * Satisfies `f * b + g * s === d` identically.
 */
export function blockGetG(d: number, b: number, s: number, smallGap: number): number {
  const R = smallGap + 1;
  let g = d / (b + s);
  if (smallGap < g && b > 0) {
    g = ((R - smallGap) * d + smallGap * (EDLS_D - R) * b) / ((EDLS_D - smallGap) * b + (R - smallGap) * s);
  }
  return g;
}

function spansOverlap(a: BlockSeg, b: BlockSeg): boolean {
  return a.x1 < b.x2 - SPAN_EPS && b.x1 < a.x2 - SPAN_EPS;
}

function shouldSwitchBracket(a: BlockSeg, b: BlockSeg): boolean {
  let c1: number;
  if ((b.x1 < a.x1 && a.x1 < b.x2 && a.o1 > 0) || (a.x1 < b.x1 && b.x1 < a.x2 && b.o1 < 0)) {
    c1 = 1;
  } else if (Math.abs(a.x1 - b.x1) < 0.5 && a.o1 === 0 && b.o1 === 0) {
    c1 = 0;
  } else {
    c1 = -9;
  }

  let c2: number;
  if ((b.x1 < a.x2 && a.x2 < b.x2 && a.o2 > 0) || (a.x1 < b.x2 && b.x2 < a.x2 && b.o2 < 0)) {
    c2 = 1;
  } else if (Math.abs(a.x2 - b.x2) < 0.5 && a.o2 === 0 && b.o2 === 0) {
    c2 = 0;
  } else {
    c2 = -9;
  }

  return c1 + c2 > 0;
}

function makeFixedWall(x1: number, x2: number, y: number): BlockSeg {
  return {
    fixed: true,
    y,
    origY: y,
    x1,
    x2,
    o1: 0,
    o2: 0,
    bracketOpening: false,
    bracketClosing: false,
    loLimit: y,
    hiLimit: y,
    routeIdx: -1,
    ptIdx: -1,
    blockPrev: -1,
    blockNext: -1,
    closestPrev: -1,
    closestNext: -1,
    blockTrace: -1,
    canPass: false,
  };
}

/**
 * Decomposes an arbitrary convex/concave polygon into axis-aligned scan slabs
 * so concave bays remain open corridors for block equal-spacing.
 */
function emitPolygonWalls(
  poly: readonly Point[],
  isHoriz: boolean,
  wallMargin: number,
  out: BlockSeg[],
): void {
  const pts = poly.map((p) => (isHoriz ? { a: p.x, b: p.y } : { a: p.y, b: p.x }));
  const rawCuts: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i]!;
    const p2 = pts[(i + 1) % pts.length]!;
    rawCuts.push(p1.b);
    const db = Math.abs(p2.b - p1.b);
    const da = Math.abs(p2.a - p1.a);
    if (db > 18 && da > 2) {
      const steps = Math.min(4, Math.ceil(db / 18));
      for (let s = 1; s < steps; s++) {
        rawCuts.push(p1.b + ((p2.b - p1.b) * s) / steps);
      }
    }
  }
  rawCuts.sort((u, v) => u - v);
  const cuts: number[] = [rawCuts[0]!];
  for (let i = 1; i < rawCuts.length; i++) {
    if (rawCuts[i]! - cuts[cuts.length - 1]! > 0.5) cuts.push(rawCuts[i]!);
  }

  for (let k = 0; k < cuts.length - 1; k++) {
    const bLo = cuts[k]!;
    const bHi = cuts[k + 1]!;
    const bMid = (bLo + bHi) / 2;
    const xs: number[] = [];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const pi = pts[i]!;
      const pj = pts[j]!;
      if (pi.b > bMid !== pj.b > bMid) {
        xs.push(pi.a + ((pj.a - pi.a) * (bMid - pi.b)) / (pj.b - pi.b));
      }
    }
    xs.sort((u, v) => u - v);
    for (let m = 0; m + 1 < xs.length; m += 2) {
      const a1 = xs[m]! - 1;
      const a2 = xs[m + 1]! + 1;
      if (a2 - a1 > 0.5) {
        out.push(makeFixedWall(a1, a2, bLo - wallMargin));
        out.push(makeFixedWall(a1, a2, bHi + wallMargin));
      }
    }
  }
}

function isPointPinned(pt: Point, pinned: readonly Point[] | undefined): boolean {
  if (!pinned || pinned.length === 0) return false;
  for (const w of pinned) {
    if (Math.abs(pt.x - w.x) < 1 && Math.abs(pt.y - w.y) < 1) return true;
  }
  return false;
}

class AxisBlockSolver {
  private readonly segs: BlockSeg[];
  private readonly orderPrev: Int32Array;
  private readonly orderNext: Int32Array;
  private orderHead: number;
  private orderTail: number;
  private readonly seenMark: Uint32Array;
  private markGen = 0;

  constructor(
    segs: BlockSeg[],
    private readonly smallGap: number,
  ) {
    this.segs = segs;
    const n = segs.length;
    const sorted = new Array<number>(n);
    for (let i = 0; i < n; i++) sorted[i] = i;
    sorted.sort((a, b) => segs[a]!.y - segs[b]!.y || a - b);

    this.orderPrev = new Int32Array(n).fill(-1);
    this.orderNext = new Int32Array(n).fill(-1);
    for (let pos = 0; pos < n; pos++) {
      const idx = sorted[pos]!;
      if (pos > 0) this.orderPrev[idx] = sorted[pos - 1]!;
      if (pos < n - 1) this.orderNext[idx] = sorted[pos + 1]!;
    }
    this.orderHead = n > 0 ? sorted[0]! : -1;
    this.orderTail = n > 0 ? sorted[n - 1]! : -1;
    this.seenMark = new Uint32Array(n);
  }

  private unlink(idx: number): void {
    const p = this.orderPrev[idx]!;
    const n = this.orderNext[idx]!;
    if (p !== -1) this.orderNext[p] = n;
    else this.orderHead = n;
    if (n !== -1) this.orderPrev[n] = p;
    else this.orderTail = p;
  }

  private insertBefore(idx: number, beforeIdx: number): void {
    const p = this.orderPrev[beforeIdx]!;
    this.orderPrev[idx] = p;
    this.orderNext[idx] = beforeIdx;
    if (p !== -1) this.orderNext[p] = idx;
    else this.orderHead = idx;
    this.orderPrev[beforeIdx] = idx;
  }

  private insertAfter(idx: number, afterIdx: number): void {
    const n = this.orderNext[afterIdx]!;
    this.orderNext[idx] = n;
    this.orderPrev[idx] = afterIdx;
    if (n !== -1) this.orderPrev[n] = idx;
    else this.orderTail = idx;
    this.orderNext[afterIdx] = idx;
  }

  private skylineUpdate(skyline: SkylineSpan[], segIdx: number, visibleOut: number[]): void {
    visibleOut.length = 0;
    const seg = this.segs[segIdx]!;
    const bx1 = seg.x1;
    const bx2 = seg.x2;

    let lo = 0;
    let hi = skyline.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (skyline[mid]!.x2 <= bx1 + SPAN_EPS) lo = mid + 1;
      else hi = mid;
    }

    const gen = ++this.markGen;
    let k = lo;
    while (k < skyline.length && skyline[k]!.x1 < bx2 - SPAN_EPS) {
      const vIdx = skyline[k]!.segIdx;
      if (this.seenMark[vIdx] !== gen) {
        this.seenMark[vIdx] = gen;
        visibleOut.push(vIdx);
      }
      k++;
    }

    const rep: SkylineSpan[] = [];
    if (lo < k && skyline[lo]!.x1 < bx1) {
      rep.push({ x1: skyline[lo]!.x1, x2: bx1, segIdx: skyline[lo]!.segIdx });
    }
    rep.push({ x1: bx1, x2: bx2, segIdx });
    if (k > lo && skyline[k - 1]!.x2 > bx2) {
      rep.push({ x1: bx2, x2: skyline[k - 1]!.x2, segIdx: skyline[k - 1]!.segIdx });
    }
    skyline.splice(lo, k - lo, ...rep);
  }

  private slideButNotPass(segIdx: number, rawTargetY: number): boolean {
    const seg = this.segs[segIdx]!;
    const oldY = seg.y;
    let targetY = Math.max(seg.loLimit, Math.min(seg.hiLimit, rawTargetY));
    let hitBlocker = Math.abs(targetY - rawTargetY) > 1e-6;
    if (Math.abs(targetY - oldY) < 1e-6) return hitBlocker;

    if (targetY > oldY) {
      let cur = this.orderNext[segIdx]!;
      while (cur !== -1) {
        const other = this.segs[cur]!;
        if (targetY < other.y) break;
        if (!other.canPass && spansOverlap(seg, other)) {
          targetY = other.y;
          hitBlocker = true;
          break;
        }
        cur = this.orderNext[cur]!;
      }
      if (cur !== this.orderNext[segIdx]) {
        this.unlink(segIdx);
        if (cur !== -1) this.insertBefore(segIdx, cur);
        else this.insertAfter(segIdx, this.orderTail);
      }
    } else {
      let cur = this.orderPrev[segIdx]!;
      while (cur !== -1) {
        const other = this.segs[cur]!;
        if (targetY > other.y) break;
        if (!other.canPass && spansOverlap(seg, other)) {
          targetY = other.y;
          hitBlocker = true;
          break;
        }
        cur = this.orderPrev[cur]!;
      }
      if (cur !== this.orderPrev[segIdx]) {
        this.unlink(segIdx);
        if (cur !== -1) this.insertAfter(segIdx, cur);
        else this.insertBefore(segIdx, this.orderHead);
      }
    }

    seg.y = targetY;
    return hitBlocker;
  }

  private blockPushBackward(blockedIdx: number, blockerIdx: number): boolean {
    let modified = false;
    let f = 0;
    let g = 0;
    let edgeIdx = blockedIdx;
    let traceIdx = blockerIdx;
    let d = Math.max(0, this.segs[traceIdx]!.y - this.segs[edgeIdx]!.y);

    let s = this.segs[edgeIdx]!.bracketOpening || this.segs[traceIdx]!.bracketClosing ? 1 : 0;
    let b = 1 - s;

    for (;;) {
      const edge = this.segs[edgeIdx]!;
      edge.blockTrace = traceIdx;
      traceIdx = edgeIdx;
      edgeIdx = edge.blockPrev;
      if (edgeIdx === -1) break;

      const prevEdge = this.segs[edgeIdx]!;
      const curTrace = this.segs[traceIdx]!;
      const d2 = Math.max(0, curTrace.y - prevEdge.y);

      if (prevEdge.bracketOpening || curTrace.bracketClosing) {
        g = blockGetG(d, b, s, this.smallGap);
        if (d2 <= g) {
          f = blockGetF(d, b, s, this.smallGap);
          break;
        }
        s++;
      } else {
        f = blockGetF(d, b, s, this.smallGap);
        if (d2 <= f) {
          g = blockGetG(d, b, s, this.smallGap);
          break;
        }
        b++;
      }
      d += d2;
    }

    if (b + s > 1) {
      if (edgeIdx === -1) {
        f = blockGetF(d, b, s, this.smallGap);
        g = blockGetG(d, b, s, this.smallGap);
      }

      let curIdx = traceIdx;
      let y = this.segs[curIdx]!.y;
      do {
        const cur = this.segs[curIdx]!;
        const nextIdx = cur.blockTrace;
        const nextSeg = this.segs[nextIdx]!;
        y += cur.bracketOpening || nextSeg.bracketClosing ? g : f;
        if (y + 0.01 < nextSeg.y && !nextSeg.fixed) {
          modified = true;
          if (this.slideButNotPass(nextIdx, y)) {
            nextSeg.blockPrev = -1;
          }
        }
        curIdx = nextIdx;
      } while (curIdx !== blockedIdx);
    }

    return modified;
  }

  private blockPushForward(blockedIdx: number, blockerIdx: number): boolean {
    let modified = false;
    let f = 0;
    let g = 0;
    let edgeIdx = blockedIdx;
    let traceIdx = blockerIdx;
    let d = Math.max(0, this.segs[edgeIdx]!.y - this.segs[traceIdx]!.y);

    let s = this.segs[traceIdx]!.bracketOpening || this.segs[edgeIdx]!.bracketClosing ? 1 : 0;
    let b = 1 - s;

    for (;;) {
      const edge = this.segs[edgeIdx]!;
      edge.blockTrace = traceIdx;
      traceIdx = edgeIdx;
      edgeIdx = edge.blockNext;
      if (edgeIdx === -1) break;

      const nextEdge = this.segs[edgeIdx]!;
      const curTrace = this.segs[traceIdx]!;
      const d2 = Math.max(0, nextEdge.y - curTrace.y);

      if (curTrace.bracketOpening || nextEdge.bracketClosing) {
        g = blockGetG(d, b, s, this.smallGap);
        if (d2 <= g) {
          f = blockGetF(d, b, s, this.smallGap);
          break;
        }
        s++;
      } else {
        f = blockGetF(d, b, s, this.smallGap);
        if (d2 <= f) {
          g = blockGetG(d, b, s, this.smallGap);
          break;
        }
        b++;
      }
      d += d2;
    }

    if (b + s > 1) {
      if (edgeIdx === -1) {
        f = blockGetF(d, b, s, this.smallGap);
        g = blockGetG(d, b, s, this.smallGap);
      }

      let curIdx = traceIdx;
      let y = this.segs[curIdx]!.y;
      do {
        const cur = this.segs[curIdx]!;
        const nextIdx = cur.blockTrace;
        const nextSeg = this.segs[nextIdx]!;
        y -= nextSeg.bracketOpening || cur.bracketClosing ? g : f;
        if (nextSeg.y < y - 0.01 && !nextSeg.fixed) {
          modified = true;
          if (this.slideButNotPass(nextIdx, y)) {
            nextSeg.blockNext = -1;
          }
        }
        curIdx = nextIdx;
      } while (curIdx !== blockedIdx);
    }

    return modified;
  }

  scanForward(): boolean {
    let modified = false;
    const skyline: SkylineSpan[] = [];
    const visible: number[] = [];

    for (let blockerIdx = this.orderHead; blockerIdx !== -1; blockerIdx = this.orderNext[blockerIdx]!) {
      const blocker = this.segs[blockerIdx]!;
      let bMin = -1;
      let sMin = -1;
      let bMinY = -Infinity;
      let sMinY = -Infinity;

      this.skylineUpdate(skyline, blockerIdx, visible);

      for (let v = 0; v < visible.length; v++) {
        const blockedIdx = visible[v]!;
        const blocked = this.segs[blockedIdx]!;
        if (blocked.blockPrev !== -1) {
          if (this.blockPushBackward(blockedIdx, blockerIdx)) modified = true;
        }
        if (!blocker.fixed) {
          if (blocked.bracketOpening || blocker.bracketClosing) {
            if (blocked.y > sMinY) {
              sMinY = blocked.y;
              sMin = blockedIdx;
            }
          } else if (blocked.y > bMinY) {
            bMinY = blocked.y;
            bMin = blockedIdx;
          }
        }
      }

      if (bMin !== -1 && sMin !== -1) {
        blocker.closestPrev = sMinY > bMinY ? sMin : bMin;
        const bGap = blocker.y - bMinY;
        const sGap = blockGetF(blocker.y - sMinY, 0, 1, this.smallGap);
        blocker.blockPrev = sGap < bGap ? sMin : bMin;
      } else if (bMin !== -1) {
        blocker.blockPrev = bMin;
        blocker.closestPrev = bMin;
      } else {
        blocker.blockPrev = sMin;
        blocker.closestPrev = sMin;
      }
    }

    return modified;
  }

  scanBackward(): boolean {
    let modified = false;
    const skyline: SkylineSpan[] = [];
    const visible: number[] = [];

    for (let blockerIdx = this.orderTail; blockerIdx !== -1; blockerIdx = this.orderPrev[blockerIdx]!) {
      const blocker = this.segs[blockerIdx]!;
      let bMin = -1;
      let sMin = -1;
      let bMinY = Infinity;
      let sMinY = Infinity;

      this.skylineUpdate(skyline, blockerIdx, visible);

      for (let v = 0; v < visible.length; v++) {
        const blockedIdx = visible[v]!;
        const blocked = this.segs[blockedIdx]!;
        if (blocked.blockNext !== -1) {
          if (this.blockPushForward(blockedIdx, blockerIdx)) modified = true;
        }
        if (!blocker.fixed) {
          if (blocker.bracketOpening || blocked.bracketClosing) {
            if (blocked.y < sMinY) {
              sMinY = blocked.y;
              sMin = blockedIdx;
            }
          } else if (blocked.y < bMinY) {
            bMinY = blocked.y;
            bMin = blockedIdx;
          }
        }
      }

      if (bMin !== -1 && sMin !== -1) {
        blocker.closestNext = sMinY < bMinY ? sMin : bMin;
        const bGap = bMinY - blocker.y;
        const sGap = blockGetF(sMinY - blocker.y, 0, 1, this.smallGap);
        blocker.blockNext = sGap < bGap ? sMin : bMin;
      } else if (bMin !== -1) {
        blocker.blockNext = bMin;
        blocker.closestNext = bMin;
      } else {
        blocker.blockNext = sMin;
        blocker.closestNext = sMin;
      }
    }

    return modified;
  }

  switchWrongs(): boolean {
    let switched = false;
    for (let startIdx = 0; startIdx < this.segs.length; startIdx++) {
      const startSeg = this.segs[startIdx]!;
      if (
        startSeg.fixed ||
        startSeg.closestPrev === -1 ||
        this.segs[startSeg.closestPrev]!.closestNext === startIdx ||
        startSeg.closestNext === -1 ||
        this.segs[startSeg.closestNext]!.closestPrev !== startIdx
      ) {
        continue;
      }

      let edgeIdx = startIdx;
      let nextIdx = startSeg.closestNext;
      let guard = 0;
      while (nextIdx !== -1 && this.segs[nextIdx]!.closestPrev === edgeIdx && guard++ < 64) {
        const edge = this.segs[edgeIdx]!;
        const next = this.segs[nextIdx]!;
        if (edge.fixed || next.fixed) break;

        const ey = edge.y;
        const ny = next.y;
        const mid = (ey + ny) / 2;

        if (
          edge.routeIdx !== next.routeIdx &&
          ey + 0.5 <= ny &&
          mid + 0.01 <= edge.hiLimit &&
          mid - 0.01 >= next.loLimit &&
          shouldSwitchBracket(edge, next)
        ) {
          switched = true;
          edge.canPass = true;
          next.canPass = true;
          const hitA = this.slideButNotPass(edgeIdx, mid + 0.01);
          const hitB = this.slideButNotPass(nextIdx, mid - 0.01);
          edge.canPass = false;
          next.canPass = false;

          if (hitA || hitB) {
            edge.closestPrev = -1;
            edge.closestNext = -1;
            next.closestPrev = -1;
            next.closestNext = -1;
            break;
          }

          const prevOfEdge = edge.closestPrev;
          const nextOfNext = next.closestNext;
          if (prevOfEdge !== -1 && this.segs[prevOfEdge]!.closestNext === edgeIdx) {
            this.segs[prevOfEdge]!.closestNext = nextIdx;
          }
          if (nextOfNext !== -1 && this.segs[nextOfNext]!.closestPrev === nextIdx) {
            this.segs[nextOfNext]!.closestPrev = edgeIdx;
          }
          edge.closestNext = nextOfNext;
          next.closestNext = edgeIdx;
          next.closestPrev = prevOfEdge;
          edge.closestPrev = nextIdx;

          if (prevOfEdge !== -1 && this.segs[prevOfEdge]!.closestNext === nextIdx) {
            edgeIdx = prevOfEdge;
          } else {
            nextIdx = edge.closestNext;
          }
        } else {
          edgeIdx = nextIdx;
          nextIdx = next.closestNext;
        }
      }
    }

    return switched;
  }
}

function buildAxisSegments(
  routes: readonly Point[][],
  obstacles: readonly BlockNudgeObstacle[],
  isHoriz: boolean,
  wallMargin: number,
  minStubPx: number,
  smallGap: number,
  constraints: readonly BlockNudgeRouteConstraint[] | undefined,
): BlockSeg[] {
  let minA = Infinity;
  let maxA = -Infinity;
  let minB = Infinity;
  let maxB = -Infinity;

  const track = (x: number, y: number) => {
    const a = isHoriz ? x : y;
    const b = isHoriz ? y : x;
    if (a < minA) minA = a;
    if (a > maxA) maxA = a;
    if (b < minB) minB = b;
    if (b > maxB) maxB = b;
  };

  for (const o of obstacles) {
    track(o.x, o.y);
    track(o.x + o.w, o.y + o.h);
  }
  for (const pts of routes) {
    for (const p of pts) track(p.x, p.y);
  }
  if (!Number.isFinite(minA)) return [];

  const outerPad = Math.max(36, smallGap * 2.5);
  const canvasLo = minB - outerPad;
  const canvasHi = maxB + outerPad;
  const segs: BlockSeg[] = [
    makeFixedWall(minA - 64, maxA + 64, canvasLo),
    makeFixedWall(minA - 64, maxA + 64, canvasHi),
  ];

  for (const o of obstacles) {
    if (o.poly && o.poly.length >= 3) {
      emitPolygonWalls(o.poly, isHoriz, wallMargin, segs);
    } else if (isHoriz) {
      segs.push(makeFixedWall(o.x - 1, o.x + o.w + 1, o.y - wallMargin));
      segs.push(makeFixedWall(o.x - 1, o.x + o.w + 1, o.y + o.h + wallMargin));
    } else {
      segs.push(makeFixedWall(o.y - 1, o.y + o.h + 1, o.x - wallMargin));
      segs.push(makeFixedWall(o.y - 1, o.y + o.h + 1, o.x + o.w + wallMargin));
    }
  }

  for (let r = 0; r < routes.length; r++) {
    const pts = routes[r]!;
    const c = constraints?.[r];
    for (let i = 0; i < pts.length - 1; i++) {
      const pA = pts[i]!;
      const pB = pts[i + 1]!;
      const sameAxis = isHoriz ? Math.abs(pA.y - pB.y) < 0.5 : Math.abs(pA.x - pB.x) < 0.5;
      if (!sameAxis) continue;
      const aA = isHoriz ? pA.x : pA.y;
      const aB = isHoriz ? pB.x : pB.y;
      const bCoord = isHoriz ? (pA.y + pB.y) / 2 : (pA.x + pB.x) / 2;
      if (Math.abs(aB - aA) < 0.5) continue;

      const x1 = Math.min(aA, aB);
      const x2 = Math.max(aA, aB);
      const pPrev = i > 0 ? pts[i - 1]! : null;
      const pNext = i + 2 < pts.length ? pts[i + 2]! : null;
      const rawPrev = pPrev ? (isHoriz ? pPrev.y - bCoord : pPrev.x - bCoord) : 0;
      const rawNext = pNext ? (isHoriz ? pNext.y - bCoord : pNext.x - bCoord) : 0;
      const o1 = aA < aB ? rawPrev : rawNext;
      const o2 = aA < aB ? rawNext : rawPrev;

      let fixed =
        i === 0 ||
        i === pts.length - 2 ||
        isPointPinned(pA, c?.pinnedPoints) ||
        isPointPinned(pB, c?.pinnedPoints);

      let loLimit = canvasLo + 1;
      let hiLimit = canvasHi - 1;

      if (!fixed && i === 1 && c?.srcAngleDeg !== undefined) {
        const sign = angleToAxisSign(c.srcAngleDeg, isHoriz);
        const anchor = isHoriz ? pts[0]!.y : pts[0]!.x;
        if (sign > 0) loLimit = Math.max(loLimit, anchor + minStubPx);
        else if (sign < 0) hiLimit = Math.min(hiLimit, anchor - minStubPx);
      }
      if (!fixed && i === pts.length - 3 && c?.dstAngleDeg !== undefined) {
        const sign = angleToAxisSign(c.dstAngleDeg, isHoriz);
        const anchor = isHoriz ? pts[pts.length - 1]!.y : pts[pts.length - 1]!.x;
        if (sign > 0) loLimit = Math.max(loLimit, anchor + minStubPx);
        else if (sign < 0) hiLimit = Math.min(hiLimit, anchor - minStubPx);
      }

      if (!fixed && loLimit > hiLimit) {
        fixed = true;
      } else if (!fixed) {
        loLimit = Math.min(loLimit, bCoord);
        hiLimit = Math.max(hiLimit, bCoord);
      }

      segs.push({
        fixed,
        y: bCoord,
        origY: bCoord,
        x1,
        x2,
        o1,
        o2,
        bracketOpening: !fixed && o1 > 0.5 && o2 > 0.5,
        bracketClosing: !fixed && o1 < -0.5 && o2 < -0.5,
        loLimit,
        hiLimit,
        routeIdx: r,
        ptIdx: i,
        blockPrev: -1,
        blockNext: -1,
        closestPrev: -1,
        closestNext: -1,
        blockTrace: -1,
        canPass: false,
      });
    }
  }

  return segs;
}

function commitAxisSegments(
  routes: Point[][],
  segs: readonly BlockSeg[],
  isHoriz: boolean,
  validateRoute: ((routeIdx: number, candidate: readonly Point[]) => boolean) | undefined,
): boolean {
  const byRoute = new Map<number, BlockSeg[]>();
  for (const s of segs) {
    if (s.fixed || s.routeIdx < 0) continue;
    if (Math.abs(s.y - s.origY) < 0.1) continue;
    const list = byRoute.get(s.routeIdx) ?? [];
    list.push(s);
    byRoute.set(s.routeIdx, list);
  }

  let anyCommitted = false;
  const applySeg = (pts: Point[], s: BlockSeg) => {
    // Round to 0.5px increments so tight multi-wire corridors stay distinct without stacking
    const coord = Math.round(s.y * 2) / 2;
    const a = pts[s.ptIdx]!;
    const b = pts[s.ptIdx + 1]!;
    if (isHoriz) {
      pts[s.ptIdx] = { x: a.x, y: coord };
      pts[s.ptIdx + 1] = { x: b.x, y: coord };
    } else {
      pts[s.ptIdx] = { x: coord, y: a.y };
      pts[s.ptIdx + 1] = { x: coord, y: b.y };
    }
  };

  for (const [r, moved] of byRoute) {
    const base = routes[r]!;
    const allCand = base.slice();
    for (const s of moved) applySeg(allCand, s);
    if (!validateRoute || validateRoute(r, allCand)) {
      routes[r] = allCand;
      anyCommitted = true;
      continue;
    }

    // Fallback: commit moved segments individually so valid moves still apply
    let cur = base;
    for (const s of moved) {
      const single = cur.slice();
      applySeg(single, s);
      if (validateRoute(r, single)) {
        cur = single;
        anyCommitted = true;
      }
    }
    routes[r] = cur;
  }

  return anyCommitted;
}

/**
 * Applies Miklós Maróti / `webgme/autorouter`-style bracket/block equal-spacing
 * and crossing-swap passes across all orthogonal routes in place.
 */
export function blockEqualSpaceRoutes(
  routes: Point[][],
  obstacles: readonly BlockNudgeObstacle[],
  options: BlockEqualSpaceOptions = {},
): void {
  if (routes.length === 0) return;

  const smallGap = options.smallGap ?? 12;
  const wallMargin = options.wallMargin ?? 2;
  const minStubPx = options.minStubPx ?? 6;
  const maxIterations = options.maxIterations ?? 3;
  const constraints = options.routeConstraints;
  const validateRoute = options.validateRoute;

  const runAxis = (isHoriz: boolean, allowSwitch: boolean): boolean => {
    const segs = buildAxisSegments(routes, obstacles, isHoriz, wallMargin, minStubPx, smallGap, constraints);
    if (segs.length <= 2) return false;
    const solver = new AxisBlockSolver(segs, smallGap);

    let changed = false;
    for (let pass = 0; pass < 4; pass++) {
      const bwd = solver.scanBackward();
      const fwd = solver.scanForward();
      if (!bwd && !fwd) break;
      changed = true;
    }

    if (allowSwitch && solver.switchWrongs()) {
      changed = true;
      for (let pass = 0; pass < 3; pass++) {
        const bwd = solver.scanBackward();
        const fwd = solver.scanForward();
        if (!bwd && !fwd) break;
      }
    }

    if (!changed) return false;
    return commitAxisSegments(routes, segs, isHoriz, validateRoute);
  };

  for (let iter = 0; iter < maxIterations; iter++) {
    const allowSwitch = iter < maxIterations - 1;
    const hChanged = runAxis(true, allowSwitch);
    const vChanged = runAxis(false, allowSwitch);
    if (!hChanged && !vChanged) break;
  }
}

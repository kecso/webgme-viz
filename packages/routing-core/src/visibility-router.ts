import type { Point } from '@webgme-viz/diagram-core';
import { blockEqualSpaceRoutes } from './block-nudger.js';
import {
  EDGE_STRIDE,
  OBSTACLE_STRIDE,
  PORT_STRIDE,
  type IRouteEngine,
  type RouterCapabilities,
  type RoutingResult,
  type RoutingSnapshot,
} from './types.js';

export interface OrthogonalVisibilityRouterOptions {
  stubLength?: number;
  padding?: number;
  bendPenalty?: number;
  sharedPenalty?: number;
  crossingPenalty?: number;
  nudgeSpacing?: number;
  /**
   * Extra vertical clearance (in px) reserved below box bottom faces so edge
   * labels drawn above horizontal wires do not collide with boxes or pins.
   * Default: `22`. Set to `0` to disable south-of-box label clearance.
   */
  labelClearance?: number;
  /**
   * Maximum perpendicular micro-jog (in px) that the local straightener pass
   * will attempt to collapse when the straightened path clears all obstacles.
   * Default: `12`. Set to `0` to disable straightening.
   */
  straightenJogThreshold?: number;
  /**
   * Maximum coordinate delta (in px) between two directly facing endpoints
   * where a 4-point micro-step may be snapped to a single straight line at the
   * midpoint (shifts each endpoint by at most half this value, staying inside a
   * typical 4.5–5px port pin). Default: `3`. Set to `0` for strict pin locking.
   */
  endpointSnapTolerancePx?: number;
}

export interface StraightenObstacle {
  idx: number;
  x: number;
  y: number;
  w: number;
  h: number;
  pad: number;
  poly?: readonly Point[] | null;
}

export interface StraightenRouteOptions {
  /** Maximum perpendicular shift (px) treated as a micro-jog (default 12) */
  maxJogPx?: number;
  /** Maximum facing-endpoint delta (px) eligible for straight-line midpoint snap (default 3) */
  endpointSnapTolerancePx?: number;
  /** Minimum clearance from obstacles (default 6) */
  clearance?: number;
  /** Minimum outward port stub length preserved at start/end (default 6) */
  minStubPx?: number;
  /** Optional explicit source outward exit angle in degrees (inferred from pts[0]->pts[1] if omitted) */
  srcAngleDeg?: number;
  /** Optional explicit destination outward exit angle in degrees (inferred from pts[n-1]->pts[n-2] if omitted) */
  dstAngleDeg?: number;
  /** Obstacle indices belonging to the edge's own endpoints (only first/last stub may touch them) */
  ignoreObstacleIndices?: ReadonlySet<number>;
  /** Optional sibling routes used to prevent straightening from introducing new collinear overlaps */
  otherRoutes?: readonly (readonly Point[])[];
}

interface ObstacleBox extends StraightenObstacle {
  poly: readonly Point[] | null;
}

interface TargetEdge {
  edgeIdx: number;
  srcOwner: number;
  dstOwner: number;
  src: Point;
  dst: Point;
  srcAngle: number;
  dstAngle: number;
  waypoints: Point[];
  ignoreObstacles?: readonly number[];
}

function makeIgnoreSet(edge: TargetEdge): Set<number> {
  const out = new Set<number>();
  if (edge.srcOwner >= 0) out.add(edge.srcOwner);
  if (edge.dstOwner >= 0) out.add(edge.dstOwner);
  if (edge.ignoreObstacles) {
    for (const idx of edge.ignoreObstacles) {
      if (idx >= 0) out.add(idx);
    }
  }
  return out;
}

function binarySearchNearest(arr: readonly number[], val: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! < val) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(arr[lo - 1]! - val) < Math.abs(arr[lo]! - val)) {
    return lo - 1;
  }
  return lo;
}

function dedupeSorted(values: number[], eps: number): number[] {
  values.sort((a, b) => a - b);
  const out: number[] = [values[0]!];
  for (let i = 1; i < values.length; i++) {
    if (values[i]! - out[out.length - 1]! >= eps) {
      out.push(values[i]!);
    }
  }
  return out;
}

function angleToCardinalUnit(angleDeg: number): Point {
  const rad = (angleDeg * Math.PI) / 180;
  const cx = Math.cos(rad);
  const sy = Math.sin(rad);
  if (Math.abs(cx) >= Math.abs(sy)) {
    return { x: cx >= 0 ? 1 : -1, y: 0 };
  }
  return { x: 0, y: sy >= 0 ? 1 : -1 };
}

function inferUnitDir(from: Point, to: Point): Point | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return null;
  if (Math.abs(dx) >= Math.abs(dy)) return { x: dx > 0 ? 1 : -1, y: 0 };
  return { x: 0, y: dy > 0 ? 1 : -1 };
}

function isOnFrameBorder(pt: Point, fb: RoutingSnapshot['frameBounds']): boolean {
  if (!fb) return false;
  return (
    Math.abs(pt.x - fb.x) <= 1.5 ||
    Math.abs(pt.x - (fb.x + fb.w)) <= 1.5 ||
    Math.abs(pt.y - fb.y) <= 1.5 ||
    Math.abs(pt.y - (fb.y + fb.h)) <= 1.5
  );
}

function routeClearsFrameBounds(
  pts: readonly Point[],
  fb: RoutingSnapshot['frameBounds'],
  borderMargin: number,
): boolean {
  if (!fb || borderMargin <= 0 || pts.length <= 2) return true;
  const x1 = fb.x + borderMargin;
  const x2 = fb.x + fb.w - borderMargin;
  const y1 = fb.y + borderMargin;
  const y2 = fb.y + fb.h - borderMargin;
  if (x1 >= x2 || y1 >= y2) return true;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!;
    if (p.x < x1 - 0.5 || p.x > x2 + 0.5 || p.y < y1 - 0.5 || p.y > y2 + 0.5) {
      return false;
    }
  }
  return true;
}

/**
 * Verifies that a route leaves `pts[0]` strictly along `srcDir` and enters
 * `pts[n-1]` strictly along `-dstDir` with at least `minStub` outward length
 * (preventing routes from diving back into their own source or destination shapes).
 */
function preservesPortExit(
  pts: readonly Point[],
  srcDir: Point | null,
  dstDir: Point | null,
  minStub: number,
): boolean {
  if (pts.length < 2) return false;
  const p0 = pts[0]!;
  const p1 = pts[1]!;
  const pn = pts[pts.length - 1]!;
  const pnPrev = pts[pts.length - 2]!;
  const reqStub = pts.length === 2 ? 0.5 : minStub;

  if (srcDir) {
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const along = dx * srcDir.x + dy * srcDir.y;
    const perp = Math.abs(dx * srcDir.y - dy * srcDir.x);
    if (along < reqStub - 0.1 || perp > 0.5) return false;
  }
  if (dstDir) {
    const dx = pnPrev.x - pn.x;
    const dy = pnPrev.y - pn.y;
    const along = dx * dstDir.x + dy * dstDir.y;
    const perp = Math.abs(dx * dstDir.y - dy * dstDir.x);
    if (along < reqStub - 0.1 || perp > 0.5) return false;
  }
  return true;
}

function stubFrom(pt: Point, angleDeg: number, len: number): Point {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: pt.x + Math.round(Math.cos(rad) * len),
    y: pt.y + Math.round(Math.sin(rad) * len),
  };
}

function simplifyPolyline(pts: Point[]): Point[] {
  if (pts.length <= 2) return pts;
  const out: Point[] = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = out[out.length - 1]!;
    const curr = pts[i]!;
    const next = pts[i + 1]!;
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) < 0.5) continue;
    const sameX = Math.abs(prev.x - curr.x) < 0.5 && Math.abs(curr.x - next.x) < 0.5;
    const sameY = Math.abs(prev.y - curr.y) < 0.5 && Math.abs(curr.y - next.y) < 0.5;
    if (!sameX && !sameY) out.push(curr);
  }
  const last = pts[pts.length - 1]!;
  const tail = out[out.length - 1]!;
  if (Math.hypot(last.x - tail.x, last.y - tail.y) >= 0.5) out.push(last);
  return out;
}

function pointInPolygon(px: number, py: number, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i]!;
    const pj = poly[j]!;
    if (pi.y > py !== pj.y > py && px < ((pj.x - pi.x) * (py - pi.y)) / (pj.y - pi.y) + pi.x) {
      inside = !inside;
    }
  }
  return inside;
}

function pointSegDistSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return (px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2;
}

function segIntersectsSeg(a: Point, b: Point, c: Point, d: Point): boolean {
  const ccw = (p1: Point, p2: Point, p3: Point) =>
    (p3.y - p1.y) * (p2.x - p1.x) > (p2.y - p1.y) * (p3.x - p1.x);
  return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
}

function segmentHitsPolygon(a: Point, b: Point, obs: ObstacleBox, pad: number): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  if (maxX < obs.x - pad || minX > obs.x + obs.w + pad || maxY < obs.y - pad || minY > obs.y + obs.h + pad) {
    return false;
  }
  const poly = obs.poly!;
  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2;
  if (pointInPolygon(midX, midY, poly) || pointInPolygon(a.x, a.y, poly) || pointInPolygon(b.x, b.y, poly)) {
    return true;
  }
  const padSq = pad * pad;
  for (let i = 0; i < poly.length; i++) {
    const p1 = poly[i]!;
    const p2 = poly[(i + 1) % poly.length]!;
    if (segIntersectsSeg(a, b, p1, p2)) return true;
    if (
      pointSegDistSq(midX, midY, p1.x, p1.y, p2.x, p2.y) < padSq ||
      pointSegDistSq(p1.x, p1.y, a.x, a.y, b.x, b.y) < padSq
    ) {
      return true;
    }
  }
  return false;
}

function segmentHitsObstacle(a: Point, b: Point, obs: StraightenObstacle, pad: number): boolean {
  if (obs.poly && obs.poly.length >= 3) {
    return segmentHitsPolygon(a, b, { ...obs, poly: obs.poly }, pad);
  }
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  return maxX > obs.x - pad && minX < obs.x + obs.w + pad && maxY > obs.y - pad && minY < obs.y + obs.h + pad;
}

function segmentOverlapsRoutes(
  a: Point,
  b: Point,
  otherRoutes: readonly (readonly Point[])[] | undefined,
): boolean {
  if (!otherRoutes || otherRoutes.length === 0) return false;
  const isHoriz = Math.abs(a.y - b.y) < 0.5;
  const isVert = Math.abs(a.x - b.x) < 0.5;
  if (!isHoriz && !isVert) return false;
  const segMin = isHoriz ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
  const segMax = isHoriz ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
  const coord = isHoriz ? a.y : a.x;

  for (const route of otherRoutes) {
    for (let k = 0; k < route.length - 1; k++) {
      const p = route[k]!;
      const q = route[k + 1]!;
      if (isHoriz && Math.abs(p.y - q.y) < 0.5 && Math.abs(p.y - coord) <= 2.0) {
        if (Math.min(segMax, Math.max(p.x, q.x)) - Math.max(segMin, Math.min(p.x, q.x)) > 4) {
          return true;
        }
      } else if (isVert && Math.abs(p.x - q.x) < 0.5 && Math.abs(p.x - coord) <= 2.0) {
        if (Math.min(segMax, Math.max(p.y, q.y)) - Math.max(segMin, Math.min(p.y, q.y)) > 4) {
          return true;
        }
      }
    }
  }
  return false;
}

function routeClearsObstacles(
  pts: readonly Point[],
  obstacles: readonly StraightenObstacle[],
  clearance: number,
  ignoreEndpoints: ReadonlySet<number> | undefined,
  otherRoutes?: readonly (readonly Point[])[],
): boolean {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const isEndpointSeg = i === 0 || i === pts.length - 2;
    for (const o of obstacles) {
      // Interior segments must clear ALL obstacles including source/destination shapes
      if (isEndpointSeg && ignoreEndpoints?.has(o.idx)) continue;
      const pad = !isEndpointSeg && ignoreEndpoints?.has(o.idx) ? 1 : clearance;
      if (segmentHitsObstacle(a, b, o, pad)) return false;
    }
    if (segmentOverlapsRoutes(a, b, otherRoutes)) return false;
  }
  return true;
}

/**
 * Local orthogonal micro-jog corrector: detects tiny perpendicular shifts
 * (`<= maxJogPx`, e.g. 1–12px grid-snap kinks or U-bumps) and aligns the
 * adjacent segment onto the straight axis whenever the resulting route clears
 * all obstacles (including self-shape interiors), preserves outward port exit
 * directions, and avoids sibling overlaps.
 */
export function straightenOrthogonalRoute(
  pts: readonly Point[],
  obstacles: readonly StraightenObstacle[],
  options: StraightenRouteOptions = {},
): Point[] {
  const maxJogPx = options.maxJogPx ?? 12;
  const endpointSnap = options.endpointSnapTolerancePx ?? 3;
  const clearance = options.clearance ?? 6;
  const minStub = options.minStubPx ?? 6;
  const ignore = options.ignoreObstacleIndices;
  const otherRoutes = options.otherRoutes;

  let cur = simplifyPolyline(pts.map((p) => ({ x: p.x, y: p.y })));
  if (maxJogPx <= 0 || cur.length < 4) return cur;

  const srcDir =
    options.srcAngleDeg !== undefined
      ? angleToCardinalUnit(options.srcAngleDeg)
      : inferUnitDir(cur[0]!, cur[1]!);
  const dstDir =
    options.dstAngleDeg !== undefined
      ? angleToCardinalUnit(options.dstAngleDeg)
      : inferUnitDir(cur[cur.length - 1]!, cur[cur.length - 2]!);

  const tryAccept = (candidateRaw: Point[]): Point[] | null => {
    const candidate = simplifyPolyline(candidateRaw);
    if (!preservesPortExit(candidate, srcDir, dstDir, minStub)) return null;
    if (!routeClearsObstacles(candidate, obstacles, clearance, ignore, otherRoutes)) return null;
    return candidate;
  };

  for (let pass = 0; pass < 6 && cur.length >= 4; pass++) {
    let changed = false;

    for (let i = 1; i <= cur.length - 3; i++) {
      const pPrev = cur[i - 1]!;
      const pA = cur[i]!;
      const pB = cur[i + 1]!;
      const pNext = cur[i + 2]!;

      const prevH = Math.abs(pPrev.y - pA.y) < 0.5;
      const nextH = Math.abs(pB.y - pNext.y) < 0.5;
      const stepV = Math.abs(pA.x - pB.x) < 0.5;
      const stepH = Math.abs(pA.y - pB.y) < 0.5;

      // Case 1: Horizontal -> short vertical jog -> Horizontal
      if (prevH && nextH && stepV) {
        const jog = Math.abs(pB.y - pA.y);
        if (jog >= 0.5 && jog <= maxJogPx) {
          if (i + 2 < cur.length - 1) {
            const cand = cur.slice();
            cand[i + 1] = { x: pB.x, y: pA.y };
            cand[i + 2] = { x: pNext.x, y: pA.y };
            const accepted = tryAccept(cand);
            if (accepted) {
              cur = accepted;
              changed = true;
              break;
            }
          }
          if (i - 1 > 0) {
            const cand = cur.slice();
            cand[i - 1] = { x: pPrev.x, y: pB.y };
            cand[i] = { x: pA.x, y: pB.y };
            const accepted = tryAccept(cand);
            if (accepted) {
              cur = accepted;
              changed = true;
              break;
            }
          }
        }
      }

      // Case 2: Vertical -> short horizontal jog -> Vertical
      if (!prevH && !nextH && stepH) {
        const jog = Math.abs(pB.x - pA.x);
        if (jog >= 0.5 && jog <= maxJogPx) {
          if (i + 2 < cur.length - 1) {
            const cand = cur.slice();
            cand[i + 1] = { x: pA.x, y: pB.y };
            cand[i + 2] = { x: pA.x, y: pNext.y };
            const accepted = tryAccept(cand);
            if (accepted) {
              cur = accepted;
              changed = true;
              break;
            }
          }
          if (i - 1 > 0) {
            const cand = cur.slice();
            cand[i - 1] = { x: pB.x, y: pPrev.y };
            cand[i] = { x: pB.x, y: pA.y };
            const accepted = tryAccept(cand);
            if (accepted) {
              cur = accepted;
              changed = true;
              break;
            }
          }
        }
      }
    }

    if (!changed) break;
  }

  // Case 3: Facing 4-point edge with tiny endpoint misalignment (<= endpointSnapTolerancePx, e.g. 1-3px)
  if (endpointSnap > 0 && cur.length === 4) {
    const p0 = cur[0]!;
    const p1 = cur[1]!;
    const p2 = cur[2]!;
    const p3 = cur[3]!;
    const horiz = Math.abs(p0.y - p1.y) < 0.5 && Math.abs(p2.y - p3.y) < 0.5;
    const vert = Math.abs(p0.x - p1.x) < 0.5 && Math.abs(p2.x - p3.x) < 0.5;
    if (horiz && Math.abs(p0.y - p3.y) <= endpointSnap && (p1.x - p0.x) * (p3.x - p2.x) > 0) {
      const midY = Math.round((p0.y + p3.y) / 2);
      const accepted = tryAccept([{ x: p0.x, y: midY }, { x: p3.x, y: midY }]);
      if (accepted) return accepted;
    } else if (vert && Math.abs(p0.x - p3.x) <= endpointSnap && (p1.y - p0.y) * (p3.y - p2.y) > 0) {
      const midX = Math.round((p0.x + p3.x) / 2);
      const accepted = tryAccept([{ x: midX, y: p0.y }, { x: midX, y: p3.y }]);
      if (accepted) return accepted;
    }
  }

  return cur;
}

class MinHeap {
  private keys: number[] = [];
  private prios: number[] = [];

  clear(): void {
    this.keys.length = 0;
    this.prios.length = 0;
  }

  get size(): number {
    return this.keys.length;
  }

  push(key: number, prio: number): void {
    let i = this.keys.length;
    this.keys.push(key);
    this.prios.push(prio);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.prios[p]! <= prio) break;
      this.keys[i] = this.keys[p]!;
      this.prios[i] = this.prios[p]!;
      i = p;
    }
    this.keys[i] = key;
    this.prios[i] = prio;
  }

  pop(): number {
    const top = this.keys[0]!;
    const lastK = this.keys.pop()!;
    const lastP = this.prios.pop()!;
    const n = this.keys.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && this.prios[l]! < lastP) smallest = l;
        if (r < n && this.prios[r]! < (smallest === i ? lastP : this.prios[l]!)) smallest = r;
        if (smallest === i) break;
        this.keys[i] = this.keys[smallest]!;
        this.prios[i] = this.prios[smallest]!;
        i = smallest;
      }
      this.keys[i] = lastK;
      this.prios[i] = lastP;
    }
    return top;
  }
}

/**
 * Compact MIT zero-dependency orthogonal visibility-grid A* router with:
 *  - Full multi-obstacle avoidance (both axis-aligned boxes and arbitrary convex/concave polygons)
 *  - Bend, shared-channel, and crossing penalties
 *  - Staircase bend smoothing and obstacle-verified micro-jog straightening
 *  - Bracket/block equal-spacing and crossing-swap nudging adapted from
 *    Miklós Maróti (GME `ArEdgeList`) and Brian Broll's `webgme/autorouter`
 *    (`https://github.com/webgme/autorouter`, MIT)
 *  - Custom user waypoint support
 */
export class OrthogonalVisibilityRouter implements IRouteEngine {
  readonly id = 'orthogonal-visibility';
  readonly capabilities: RouterCapabilities = {
    obstacleAvoidance: true,
    orthogonal: true,
    incremental: false,
    customWaypoints: true,
  };

  private readonly stubLength: number;
  private readonly padding: number;
  private readonly bendPenalty: number;
  private readonly sharedPenalty: number;
  private readonly crossingPenalty: number;
  private readonly nudgeSpacing: number;
  private readonly labelClearance: number;
  private readonly straightenJogThreshold: number;
  private readonly endpointSnapTolerancePx: number;

  constructor(options: OrthogonalVisibilityRouterOptions = {}) {
    this.stubLength = options.stubLength ?? 16;
    this.padding = options.padding ?? 8;
    this.bendPenalty = options.bendPenalty ?? 45;
    this.sharedPenalty = options.sharedPenalty ?? 28;
    this.crossingPenalty = options.crossingPenalty ?? 16;
    this.nudgeSpacing = options.nudgeSpacing ?? 8;
    this.labelClearance = options.labelClearance ?? 22;
    this.straightenJogThreshold = options.straightenJogThreshold ?? 12;
    this.endpointSnapTolerancePx = options.endpointSnapTolerancePx ?? 3;
  }

  async route(snapshot: RoutingSnapshot): Promise<RoutingResult> {
    const t0 = performance.now();
    const obstacles = this.decodeObstacles(snapshot);
    const edges = this.decodeEdges(snapshot);

    if (edges.length === 0) {
      return {
        epoch: snapshot.epoch,
        edgeIndex: new Uint32Array(0),
        points: new Float32Array(0),
        durationMs: performance.now() - t0,
      };
    }

    const routes = this.routeAll(obstacles, edges, snapshot.frameBounds);

    const edgeIndex: number[] = [];
    const points: number[] = [];
    for (let i = 0; i < edges.length; i++) {
      const pts = routes[i]!;
      const off = points.length / 2;
      for (const p of pts) points.push(p.x, p.y);
      edgeIndex.push(edges[i]!.edgeIdx, off, pts.length);
    }

    return {
      epoch: snapshot.epoch,
      edgeIndex: new Uint32Array(edgeIndex),
      points: new Float32Array(points),
      durationMs: performance.now() - t0,
    };
  }

  dispose(): void {
    // Stateless
  }

  private decodeObstacles(snapshot: RoutingSnapshot): ObstacleBox[] {
    const out: ObstacleBox[] = [];
    const polys = snapshot.obstaclePolygons;
    for (let off = 0; off < snapshot.obstacles.length; off += OBSTACLE_STRIDE) {
      const idx = snapshot.obstacles[off]!;
      out.push({
        idx,
        x: snapshot.obstacles[off + 1]!,
        y: snapshot.obstacles[off + 2]!,
        w: snapshot.obstacles[off + 3]!,
        h: snapshot.obstacles[off + 4]!,
        pad: snapshot.obstacles[off + 5]!,
        poly: polys?.[idx] ?? null,
      });
    }
    return out;
  }

  private decodeEdges(snapshot: RoutingSnapshot): TargetEdge[] {
    const dirtySet =
      snapshot.dirtyEdges && snapshot.dirtyEdges.length > 0 ? new Set(snapshot.dirtyEdges) : null;
    const out: TargetEdge[] = [];
    for (let off = 0; off < snapshot.edges.length; off += EDGE_STRIDE) {
      const edgeIdx = snapshot.edges[off]!;
      if (dirtySet && !dirtySet.has(edgeIdx)) continue;
      const srcOff = snapshot.edges[off + 1]! * PORT_STRIDE;
      const dstOff = snapshot.edges[off + 2]! * PORT_STRIDE;
      const wpOff = snapshot.edges[off + 3]!;
      const wpCount = snapshot.edges[off + 4]!;
      const waypoints: Point[] = [];
      for (let i = 0; i < wpCount; i++) {
        const base = (wpOff + i) * 2;
        waypoints.push({ x: snapshot.waypoints[base]!, y: snapshot.waypoints[base + 1]! });
      }
      const ignoreRaw = snapshot.edgeIgnoreObstacles?.[edgeIdx];
      out.push({
        edgeIdx,
        srcOwner: snapshot.ports[srcOff + 1]!,
        dstOwner: snapshot.ports[dstOff + 1]!,
        src: { x: snapshot.ports[srcOff + 2]!, y: snapshot.ports[srcOff + 3]! },
        dst: { x: snapshot.ports[dstOff + 2]!, y: snapshot.ports[dstOff + 3]! },
        srcAngle: snapshot.ports[srcOff + 5]!,
        dstAngle: snapshot.ports[dstOff + 5]!,
        waypoints,
        ...(ignoreRaw && ignoreRaw.length > 0 ? { ignoreObstacles: ignoreRaw } : {}),
      });
    }
    return out;
  }

  private routeAll(
    obstacles: ObstacleBox[],
    edges: TargetEdge[],
    frameBounds?: RoutingSnapshot['frameBounds'],
  ): Point[][] {
    const padDefault = this.padding;
    const effBorderMargin = frameBounds
      ? Math.min(
          Math.floor(Math.min(frameBounds.w, frameBounds.h) / 3),
          Math.max(frameBounds.margin, Math.min(22, padDefault)),
        )
      : 0;
    const innerX1 = frameBounds ? Math.round(frameBounds.x + effBorderMargin) : -Infinity;
    const innerX2 = frameBounds ? Math.round(frameBounds.x + frameBounds.w - effBorderMargin) : Infinity;
    const innerY1 = frameBounds ? Math.round(frameBounds.y + effBorderMargin) : -Infinity;
    const innerY2 = frameBounds ? Math.round(frameBounds.y + frameBounds.h - effBorderMargin) : Infinity;
    const clampX = (x: number) => (frameBounds && innerX1 < innerX2 ? Math.max(innerX1, Math.min(innerX2, x)) : x);
    const clampY = (y: number) => (frameBounds && innerY1 < innerY2 ? Math.max(innerY1, Math.min(innerY2, y)) : y);

    const rawXs: number[] = [];
    const rawYs: number[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const o of obstacles) {
      const p = Math.max(o.pad, padDefault);
      const pSouth = Math.max(p, this.labelClearance);
      const x1 = clampX(o.x - p);
      const y1 = clampY(o.y - p);
      const x2 = clampX(o.x + o.w + p);
      const y2 = clampY(o.y + o.h + pSouth);
      if (x1 < minX) minX = x1;
      if (x2 > maxX) maxX = x2;
      if (y1 < minY) minY = y1;
      if (y2 > maxY) maxY = y2;
      if (o.poly) {
        for (const pt of o.poly) {
          rawXs.push(clampX(pt.x - p), clampX(pt.x), clampX(pt.x + p));
          rawYs.push(clampY(pt.y - p), clampY(pt.y), clampY(pt.y + p));
        }
        if (pSouth > p) rawYs.push(y2);
      } else {
        rawXs.push(x1, x2);
        rawYs.push(y1, y2);
      }
    }

    const southStubLen = Math.max(this.stubLength, this.labelClearance);
    const stubs = edges.map((e) => {
      let s1Len = angleToCardinalUnit(e.srcAngle).y > 0 ? southStubLen : this.stubLength;
      let s2Len = angleToCardinalUnit(e.dstAngle).y > 0 ? southStubLen : this.stubLength;
      if (effBorderMargin > 0 && isOnFrameBorder(e.src, frameBounds)) {
        s1Len = Math.max(s1Len, effBorderMargin + 4);
      }
      if (effBorderMargin > 0 && isOnFrameBorder(e.dst, frameBounds)) {
        s2Len = Math.max(s2Len, effBorderMargin + 4);
      }
      const s1 = stubFrom(e.src, e.srcAngle, s1Len);
      const s2 = stubFrom(e.dst, e.dstAngle, s2Len);
      rawXs.push(s1.x, s2.x);
      rawYs.push(s1.y, s2.y);
      for (const wp of e.waypoints) {
        rawXs.push(wp.x);
        rawYs.push(wp.y);
      }
      return { s1, s2, s1Len, s2Len };
    });

    if (!Number.isFinite(minX)) {
      minX = 0;
      maxX = 400;
      minY = 0;
      maxY = 400;
    }
    if (frameBounds && effBorderMargin > 0 && innerX1 < innerX2 && innerY1 < innerY2) {
      rawXs.push(innerX1, innerX2);
      rawYs.push(innerY1, innerY2);
    } else {
      rawXs.push(minX - 36, maxX + 36);
      rawYs.push(minY - 36, maxY + 36);
    }

    const mergeEps = obstacles.length > 60 ? 14 : obstacles.length > 25 ? 8 : 3;
    const baseXs = dedupeSorted(rawXs, mergeEps);
    const baseYs = dedupeSorted(rawYs, mergeEps);

    const xsWithMid = baseXs.slice();
    const ysWithMid = baseYs.slice();
    if (baseXs.length <= 80) {
      for (let i = 0; i < baseXs.length - 1; i++) {
        if (baseXs[i + 1]! - baseXs[i]! >= 28) {
          xsWithMid.push(Math.round((baseXs[i]! + baseXs[i + 1]!) / 2));
        }
      }
    }
    if (baseYs.length <= 80) {
      for (let i = 0; i < baseYs.length - 1; i++) {
        if (baseYs[i + 1]! - baseYs[i]! >= 28) {
          ysWithMid.push(Math.round((baseYs[i]! + baseYs[i + 1]!) / 2));
        }
      }
    }

    const xs = dedupeSorted(xsWithMid, Math.max(2, Math.floor(mergeEps / 2)));
    const ys = dedupeSorted(ysWithMid, Math.max(2, Math.floor(mergeEps / 2)));
    const W = xs.length;
    const H = ys.length;
    const gridN = W * H;

    const hBlocked = new Uint8Array(gridN);
    const vBlocked = new Uint8Array(gridN);
    const hSoftPen = new Uint16Array(gridN);
    const hUsage = new Uint16Array(gridN);
    const vUsage = new Uint16Array(gridN);

    const insetPad = Math.max(4, padDefault - 2);
    for (const o of obstacles) {
      const bx1 = o.x - insetPad;
      const bx2 = o.x + o.w + insetPad;
      const by1 = o.y - insetPad;
      const by2 = o.y + o.h + insetPad;

      let ix0 = binarySearchNearest(xs, bx1);
      while (ix0 > 0 && xs[ix0]! > bx1) ix0--;
      let iy0 = binarySearchNearest(ys, by1);
      while (iy0 > 0 && ys[iy0]! > by1) iy0--;

      for (let iy = iy0; iy < H; iy++) {
        const y = ys[iy]!;
        if (y > by2) break;
        const row = iy * W;
        if (y > by1 && y < by2) {
          for (let ix = ix0; ix < W - 1; ix++) {
            const xA = xs[ix]!;
            const xB = xs[ix + 1]!;
            if (xA >= bx2) break;
            if (xB > bx1 && xA < bx2) {
              if (!o.poly || segmentHitsPolygon({ x: xA, y }, { x: xB, y }, o, insetPad)) {
                hBlocked[row + ix] = 1;
              }
            }
          }
        }
        if (iy < H - 1 && ys[iy + 1]! > by1 && y < by2) {
          const yNext = ys[iy + 1]!;
          for (let ix = ix0; ix < W; ix++) {
            const x = xs[ix]!;
            if (x >= bx2) break;
            if (x > bx1 && x < bx2) {
              if (!o.poly || segmentHitsPolygon({ x, y }, { x, y: yNext }, o, insetPad)) {
                vBlocked[row + ix] = 1;
              }
            }
          }
        }
      }

      // Soft penalty on horizontal corridors immediately south of each box so
      // connector labels rendered above the wire do not collide with boxes.
      if (this.labelClearance > insetPad) {
        const obsBot = o.y + o.h;
        const softY1 = obsBot + insetPad;
        const softY2 = obsBot + this.labelClearance;
        let siy0 = binarySearchNearest(ys, softY1);
        while (siy0 > 0 && ys[siy0]! > softY1) siy0--;
        for (let iy = siy0; iy < H; iy++) {
          const y = ys[iy]!;
          if (y >= softY2) break;
          if (y < softY1) continue;
          const row = iy * W;
          for (let ix = ix0; ix < W - 1; ix++) {
            const xA = xs[ix]!;
            const xB = xs[ix + 1]!;
            if (xA >= bx2) break;
            if (xB > bx1 && xA < bx2) {
              hSoftPen[row + ix] = Math.min(65535, hSoftPen[row + ix]! + 180);
            }
          }
        }
      }
    }

    if (frameBounds && effBorderMargin > 0 && innerX1 < innerX2 && innerY1 < innerY2) {
      for (let iy = 0; iy < H; iy++) {
        const y = ys[iy]!;
        const row = iy * W;
        const yOutside = y < innerY1 - 0.5 || y > innerY2 + 0.5;
        for (let ix = 0; ix < W - 1; ix++) {
          if (yOutside || xs[ix]! < innerX1 - 0.5 || xs[ix + 1]! > innerX2 + 0.5) {
            hBlocked[row + ix] = 1;
          }
        }
        if (iy < H - 1) {
          const yVertOut = y < innerY1 - 0.5 || ys[iy + 1]! > innerY2 + 0.5;
          for (let ix = 0; ix < W; ix++) {
            const x = xs[ix]!;
            if (yVertOut || x < innerX1 - 0.5 || x > innerX2 + 0.5) {
              vBlocked[row + ix] = 1;
            }
          }
        }
      }
    }

    const totalStates = gridN * 2;
    const gScore = new Float64Array(totalStates);
    const parent = new Int32Array(totalStates);
    const seen = new Uint32Array(totalStates);
    const closed = new Uint32Array(totalStates);
    const heap = new MinHeap();
    let searchGen = 0;

    const bendPen = this.bendPenalty;
    const sharedPen = this.sharedPenalty;
    const crossPen = this.crossingPenalty;
    const blockedPen = 50000;

    const findGridPath = (startPt: Point, endPt: Point, startAxis: number, endAxis: number): Point[] => {
      const sx = binarySearchNearest(xs, startPt.x);
      const sy = binarySearchNearest(ys, startPt.y);
      const tx = binarySearchNearest(xs, endPt.x);
      const ty = binarySearchNearest(ys, endPt.y);

      if (sx === tx && sy === ty) return [{ x: xs[sx]!, y: ys[sy]! }];

      const runSearch = (minIx: number, maxIx: number, minIy: number, maxIy: number) => {
        const gen = ++searchGen;
        heap.clear();
        const startNode = sy * W + sx;
        const targetX = xs[tx]!;
        const targetY = ys[ty]!;

        const s0 = (startNode << 1) | startAxis;
        seen[s0] = gen;
        gScore[s0] = 0;
        parent[s0] = -1;
        heap.push(s0, Math.abs(xs[sx]! - targetX) + Math.abs(ys[sy]! - targetY));

        const s1 = (startNode << 1) | (1 - startAxis);
        seen[s1] = gen;
        gScore[s1] = bendPen;
        parent[s1] = -1;
        heap.push(s1, bendPen + Math.abs(xs[sx]! - targetX) + Math.abs(ys[sy]! - targetY));

        let bestGoalState = -1;
        let bestGoalCost = Infinity;

        while (heap.size > 0) {
          const state = heap.pop();
          if (closed[state] === gen) continue;
          closed[state] = gen;
          const g = gScore[state]!;
          if (g >= bestGoalCost) break;

          const dir = state & 1;
          const node = state >> 1;
          const ix = node % W;
          const iy = (node - ix) / W;

          if (ix === tx && iy === ty) {
            const total = g + (dir === endAxis ? 0 : bendPen * 0.5);
            if (total < bestGoalCost) {
              bestGoalCost = total;
              bestGoalState = state;
            }
            continue;
          }

          const tryStep = (nNode: number, nDir: number, segLen: number, edgeIdx: number, isHoriz: boolean) => {
            const nState = (nNode << 1) | nDir;
            if (closed[nState] === gen) return;
            const blk = (isHoriz ? hBlocked[edgeIdx] : vBlocked[edgeIdx]) ? blockedPen : 0;
            const soft = isHoriz ? hSoftPen[edgeIdx]! : 0;
            const share = (isHoriz ? hUsage[edgeIdx]! : vUsage[edgeIdx]!) * sharedPen;
            const cross = (isHoriz ? vUsage[nNode]! : hUsage[nNode]!) > 0 ? crossPen : 0;
            const ng = g + segLen + (dir === nDir ? 0 : bendPen) + share + cross + blk + soft;
            if (seen[nState] !== gen || ng < gScore[nState]!) {
              seen[nState] = gen;
              gScore[nState] = ng;
              parent[nState] = state;
              const nix = nNode % W;
              const niy = (nNode - nix) / W;
              heap.push(nState, ng + Math.abs(xs[nix]! - targetX) + Math.abs(ys[niy]! - targetY));
            }
          };

          if (ix < maxIx) tryStep(node + 1, 0, xs[ix + 1]! - xs[ix]!, node, true);
          if (ix > minIx) tryStep(node - 1, 0, xs[ix]! - xs[ix - 1]!, node - 1, true);
          if (iy < maxIy) tryStep(node + W, 1, ys[iy + 1]! - ys[iy]!, node, false);
          if (iy > minIy) tryStep(node - W, 1, ys[iy]! - ys[iy - 1]!, node - W, false);
        }

        return { bestGoalState, bestGoalCost };
      };

      const marginPx = 240;
      const winMinIx = binarySearchNearest(xs, Math.min(xs[sx]!, xs[tx]!) - marginPx);
      const winMaxIx = binarySearchNearest(xs, Math.max(xs[sx]!, xs[tx]!) + marginPx);
      const winMinIy = binarySearchNearest(ys, Math.min(ys[sy]!, ys[ty]!) - marginPx);
      const winMaxIy = binarySearchNearest(ys, Math.max(ys[sy]!, ys[ty]!) + marginPx);

      let res = runSearch(winMinIx, winMaxIx, winMinIy, winMaxIy);
      if (
        res.bestGoalCost >= blockedPen &&
        (winMinIx > 0 || winMaxIx < W - 1 || winMinIy > 0 || winMaxIy < H - 1)
      ) {
        res = runSearch(0, W - 1, 0, H - 1);
      }

      const gridNodes: number[] = [];
      let cur = res.bestGoalState;
      while (cur !== -1) {
        gridNodes.push(cur >> 1);
        cur = parent[cur]!;
      }
      gridNodes.reverse();

      for (let i = 0; i < gridNodes.length - 1; i++) {
        const a = gridNodes[i]!;
        const b = gridNodes[i + 1]!;
        if (b === a + 1) hUsage[a]!++;
        else if (b === a - 1) hUsage[b]!++;
        else if (b === a + W) vUsage[a]!++;
        else if (b === a - W) vUsage[b]!++;
      }

      return gridNodes.map((n) => {
        const ix = n % W;
        const iy = (n - ix) / W;
        return { x: xs[ix]!, y: ys[iy]! };
      });
    };

    // Route shortest Manhattan edges first for cleaner channel utilization
    const order = edges.map((_, i) => i).sort((a, b) => {
      const ea = edges[a]!;
      const eb = edges[b]!;
      return (
        Math.abs(ea.src.x - ea.dst.x) +
        Math.abs(ea.src.y - ea.dst.y) -
        (Math.abs(eb.src.x - eb.dst.x) + Math.abs(eb.src.y - eb.dst.y))
      );
    });

    const routes: Point[][] = new Array<Point[]>(edges.length);
    const minStub = Math.min(this.stubLength, Math.max(this.stubLength >= 14 ? 14 : 2, Math.round(this.stubLength * 0.65)));
    const clearance = Math.max(4, Math.round(this.padding * 0.65));

    for (const i of order) {
      const e = edges[i]!;
      const { s1, s2 } = stubs[i]!;
      const srcDir = angleToCardinalUnit(e.srcAngle);
      const dstDir = angleToCardinalUnit(e.dstAngle);
      const srcAxis = Math.abs(Math.cos((e.srcAngle * Math.PI) / 180)) >= 0.5 ? 0 : 1;
      const dstAxis = Math.abs(Math.cos((e.dstAngle * Math.PI) / 180)) >= 0.5 ? 0 : 1;
      const chain = [s1, ...e.waypoints, s2];
      const full: Point[] = [e.src];

      for (let k = 0; k < chain.length - 1; k++) {
        const a = chain[k]!;
        const b = chain[k + 1]!;
        const sub = findGridPath(a, b, k === 0 ? srcAxis : 0, k === chain.length - 2 ? dstAxis : 0);
        const firstSub = sub[0]!;
        if (Math.abs(a.x - firstSub.x) > 0.5 || Math.abs(a.y - firstSub.y) > 0.5) {
          full.push(a);
          const firstOutward = (firstSub.x - e.src.x) * srcDir.x + (firstSub.y - e.src.y) * srcDir.y;
          const aOutward = (a.x - e.src.x) * srcDir.x + (a.y - e.src.y) * srcDir.y;
          if (k === 0 && firstOutward < aOutward - 0.5) {
            full.push(srcAxis === 0 ? { x: a.x, y: firstSub.y } : { x: firstSub.x, y: a.y });
          } else {
            full.push(srcAxis === 0 ? { x: firstSub.x, y: a.y } : { x: a.x, y: firstSub.y });
          }
        }
        for (const p of sub) full.push(p);
        const lastSub = sub[sub.length - 1]!;
        if (Math.abs(b.x - lastSub.x) > 0.5 || Math.abs(b.y - lastSub.y) > 0.5) {
          const lastOutward = (lastSub.x - e.dst.x) * dstDir.x + (lastSub.y - e.dst.y) * dstDir.y;
          const bOutward = (b.x - e.dst.x) * dstDir.x + (b.y - e.dst.y) * dstDir.y;
          if (k === chain.length - 2 && lastOutward < bOutward - 0.5) {
            full.push(dstAxis === 0 ? { x: b.x, y: lastSub.y } : { x: lastSub.x, y: b.y });
          } else {
            full.push(dstAxis === 0 ? { x: lastSub.x, y: b.y } : { x: b.x, y: lastSub.y });
          }
          full.push(b);
        }
      }
      full.push(e.dst);
      let cleaned = this.smoothStaircases(simplifyPolyline(full), obstacles, e, minStub, clearance, frameBounds, effBorderMargin);
      if (this.straightenJogThreshold > 0) {
        const straightened = straightenOrthogonalRoute(cleaned, obstacles, {
          maxJogPx: this.straightenJogThreshold,
          endpointSnapTolerancePx: this.endpointSnapTolerancePx,
          clearance,
          minStubPx: minStub,
          srcAngleDeg: e.srcAngle,
          dstAngleDeg: e.dstAngle,
          ignoreObstacleIndices: makeIgnoreSet(e),
        });
        if (routeClearsFrameBounds(straightened, frameBounds, effBorderMargin)) {
          cleaned = straightened;
        }
      }
      routes[i] = cleaned;
    }

    this.nudgeParallelSegments(routes, edges, obstacles, minStub, clearance, frameBounds, effBorderMargin);

    if (this.straightenJogThreshold > 0) {
      const maxJog = this.straightenJogThreshold;
      for (let i = 0; i < routes.length; i++) {
        const pts = routes[i]!;
        if (pts.length < 4) continue;
        let hasShortSeg = false;
        for (let k = 1; k < pts.length - 2; k++) {
          const dx = Math.abs(pts[k + 1]!.x - pts[k]!.x);
          const dy = Math.abs(pts[k + 1]!.y - pts[k]!.y);
          if (Math.max(dx, dy) <= maxJog) {
            hasShortSeg = true;
            break;
          }
        }
        if (!hasShortSeg) continue;
        const e = edges[i]!;
        const others = routes.filter((_, idx) => idx !== i);
        const candidate = straightenOrthogonalRoute(pts, obstacles, {
          maxJogPx: maxJog,
          endpointSnapTolerancePx: this.endpointSnapTolerancePx,
          clearance,
          minStubPx: minStub,
          srcAngleDeg: e.srcAngle,
          dstAngleDeg: e.dstAngle,
          ignoreObstacleIndices: makeIgnoreSet(e),
          otherRoutes: others,
        });
        if (routeClearsFrameBounds(candidate, frameBounds, effBorderMargin)) {
          routes[i] = candidate;
        }
      }
    }

    return routes.map(simplifyPolyline);
  }

  /** Collapse redundant 3-segment Z/L staircase jogs only when port exits and all obstacles remain clear. */
  private smoothStaircases(
    pts: Point[],
    obstacles: ObstacleBox[],
    edge: TargetEdge,
    minStub: number,
    clearance: number,
    frameBounds?: RoutingSnapshot['frameBounds'],
    borderMargin = 0,
  ): Point[] {
    let cur = pts;
    const srcDir = angleToCardinalUnit(edge.srcAngle);
    const dstDir = angleToCardinalUnit(edge.dstAngle);
    const ignore = makeIgnoreSet(edge);

    for (let pass = 0; pass < 2 && cur.length >= 6; pass++) {
      let changed = false;
      for (let i = 1; i + 3 < cur.length; i++) {
        const p0 = cur[i - 1]!;
        const p1 = cur[i]!;
        const p3 = cur[i + 2]!;
        const p4 = cur[i + 3]!;
        const firstHoriz = Math.abs(p0.y - p1.y) < 0.5;
        const thirdHoriz = Math.abs(p3.y - p4.y) < 0.5;
        if (firstHoriz === thirdHoriz) continue;

        const corner: Point = firstHoriz ? { x: p3.x, y: p0.y } : { x: p0.x, y: p3.y };
        const candidate = simplifyPolyline([...cur.slice(0, i), corner, ...cur.slice(i + 2)]);
        if (
          preservesPortExit(candidate, srcDir, dstDir, minStub) &&
          routeClearsObstacles(candidate, obstacles, clearance, ignore) &&
          routeClearsFrameBounds(candidate, frameBounds, borderMargin)
        ) {
          cur = candidate;
          changed = true;
          break;
        }
      }
      if (!changed) break;
    }
    return cur;
  }

  private nudgeParallelSegments(
    routes: Point[][],
    edges: TargetEdge[],
    obstacles: ObstacleBox[],
    minStub: number,
    clearance: number,
    frameBounds?: RoutingSnapshot['frameBounds'],
    borderMargin = 0,
  ): void {
    if (this.nudgeSpacing <= 0) return;

    const srcDirs = edges.map((e) => angleToCardinalUnit(e.srcAngle));
    const dstDirs = edges.map((e) => angleToCardinalUnit(e.dstAngle));
    const ignores = edges.map((e) => makeIgnoreSet(e));

    blockEqualSpaceRoutes(routes, obstacles, {
      smallGap: Math.max(10, this.nudgeSpacing),
      wallMargin: Math.max(4, clearance),
      southWallMargin: Math.max(4, clearance, this.labelClearance - 2),
      minStubPx: minStub,
      southMinStubPx: Math.max(minStub, this.labelClearance),
      maxIterations: 2,
      routeConstraints: edges.map((e) => ({
        srcAngleDeg: e.srcAngle,
        dstAngleDeg: e.dstAngle,
        pinnedPoints: e.waypoints,
      })),
      validateRoute: (r, cand) =>
        preservesPortExit(cand, srcDirs[r]!, dstDirs[r]!, minStub) &&
        routeClearsObstacles(cand, obstacles, Math.max(3, Math.round(clearance * 0.75)), ignores[r]) &&
        routeClearsFrameBounds(cand, frameBounds, borderMargin),
    });
  }
}

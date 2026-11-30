import type { Point } from '@webgme-viz/diagram-core';

export interface CrossingPoint {
  x: number;
  y: number;
  segmentIndex: number;
}

export interface PathBuildOptions {
  bezier?: boolean;
  cornerRadius?: number;
  crossings?: CrossingPoint[];
  jumpRadius?: number;
}

/**
 * Detects orthogonal crossings where a horizontal segment of edge B crosses
 * a vertical segment of an earlier edge A, returning crossing points keyed by edge ID.
 */
export function computeSegmentCrossings(
  routes: ReadonlyMap<string, Point[]>,
): Map<string, CrossingPoint[]> {
  const crossings = new Map<string, CrossingPoint[]>();
  const entries = Array.from(routes.entries());

  for (let i = 0; i < entries.length; i++) {
    const [, ptsA] = entries[i]!;
    for (let j = i + 1; j < entries.length; j++) {
      const [idB, ptsB] = entries[j]!;
      for (let sa = 0; sa < ptsA.length - 1; sa++) {
        const a1 = ptsA[sa]!;
        const a2 = ptsA[sa + 1]!;
        const aVert = Math.abs(a1.x - a2.x) < 0.5;
        const aHoriz = Math.abs(a1.y - a2.y) < 0.5;
        if (!aVert && !aHoriz) continue;

        for (let sb = 0; sb < ptsB.length - 1; sb++) {
          const b1 = ptsB[sb]!;
          const b2 = ptsB[sb + 1]!;
          const bVert = Math.abs(b1.x - b2.x) < 0.5;
          const bHoriz = Math.abs(b1.y - b2.y) < 0.5;

          if (aVert && bHoriz) {
            const x = a1.x;
            const y = b1.y;
            const inA = y > Math.min(a1.y, a2.y) + 4 && y < Math.max(a1.y, a2.y) - 4;
            const inB = x > Math.min(b1.x, b2.x) + 4 && x < Math.max(b1.x, b2.x) - 4;
            if (inA && inB) {
              const list = crossings.get(idB) ?? [];
              list.push({ x, y, segmentIndex: sb });
              crossings.set(idB, list);
            }
          } else if (aHoriz && bVert) {
            const x = b1.x;
            const y = a1.y;
            const inA = x > Math.min(a1.x, a2.x) + 4 && x < Math.max(a1.x, a2.x) - 4;
            const inB = y > Math.min(b1.y, b2.y) + 4 && y < Math.max(b1.y, b2.y) - 4;
            if (inA && inB) {
              const list = crossings.get(idB) ?? [];
              list.push({ x, y, segmentIndex: sb });
              crossings.set(idB, list);
            }
          }
        }
      }
    }
  }

  return crossings;
}

/**
 * Converts a routed polyline into an SVG `<path d="...">` string with optional
 * cubic Bezier smoothing, rounded corners, and line-jump crossing arcs.
 */
export function pointsToSvgPath(points: readonly Point[], options: PathBuildOptions = {}): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0]!.x} ${points[0]!.y}`;

  // Cubic Bezier curve when 4 control points are provided in bezier mode
  if (options.bezier && points.length === 4) {
    const [p0, c1, c2, p3] = points as [Point, Point, Point, Point];
    return `M ${p0.x} ${p0.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p3.x} ${p3.y}`;
  }

  const jumpR = options.jumpRadius ?? 5;
  const cornerR = options.cornerRadius ?? 0;
  const crossingsBySeg = new Map<number, CrossingPoint[]>();
  for (const c of options.crossings ?? []) {
    const arr = crossingsBySeg.get(c.segmentIndex) ?? [];
    arr.push(c);
    crossingsBySeg.set(c.segmentIndex, arr);
  }

  const cmds: string[] = [`M ${points[0]!.x} ${points[0]!.y}`];

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.001) continue;

    // Reserve space at start/end of this segment for corner rounding arcs so jump bumps never overlap corners
    let startReserve = 0;
    if (cornerR > 0 && i > 0) {
      const prevLen = Math.hypot(p0.x - points[i - 1]!.x, p0.y - points[i - 1]!.y);
      const rPrev = Math.min(cornerR, prevLen / 2, len / 2);
      if (rPrev > 0.5) startReserve = rPrev;
    }
    let endReserve = 0;
    if (cornerR > 0 && i < points.length - 2) {
      const p2 = points[i + 2]!;
      const nextLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const rNext = Math.min(cornerR, len / 2, nextLen / 2);
      if (rNext > 0.5) endReserve = rNext;
    }

    // Emit jump-crossing arcs along this segment if any (skipping any arc that would clip a corner or overlap another bump)
    const segCrossings = crossingsBySeg.get(i);
    if (segCrossings && segCrossings.length > 0 && len > jumpR * 2 + startReserve + endReserve) {
      const ux = dx / len;
      const uy = dy / len;
      const sorted = [...segCrossings]
        .map((c) => ({ c, dist: Math.hypot(c.x - p0.x, c.y - p0.y) }))
        .sort((a, b) => a.dist - b.dist);
      let cursorDist = startReserve;
      const maxEndDist = len - endReserve;
      for (const { c, dist } of sorted) {
        if (dist - jumpR < cursorDist - 0.01 || dist + jumpR > maxEndDist + 0.01) {
          continue;
        }
        const beforeX = c.x - ux * jumpR;
        const beforeY = c.y - uy * jumpR;
        const afterX = c.x + ux * jumpR;
        const afterY = c.y + uy * jumpR;
        cmds.push(`L ${beforeX} ${beforeY}`);
        cmds.push(`A ${jumpR} ${jumpR} 0 0 1 ${afterX} ${afterY}`);
        cursorDist = dist + jumpR;
      }
    }

    // Apply corner rounding if there is a next segment
    if (endReserve > 0.5 && i < points.length - 2) {
      const p2 = points[i + 2]!;
      const nextLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const beforeX = p1.x - (dx / len) * endReserve;
      const beforeY = p1.y - (dy / len) * endReserve;
      const afterX = p1.x + ((p2.x - p1.x) / nextLen) * endReserve;
      const afterY = p1.y + ((p2.y - p1.y) / nextLen) * endReserve;
      cmds.push(`L ${beforeX} ${beforeY}`);
      cmds.push(`Q ${p1.x} ${p1.y} ${afterX} ${afterY}`);
      continue;
    }

    cmds.push(`L ${p1.x} ${p1.y}`);
  }

  return cmds.join(' ');
}

export function computeLabelAnchor(
  points: readonly Point[],
  placement: 'src' | 'mid' | 'dst' = 'mid',
  offsetX = 0,
  offsetY = -8,
): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return { x: points[0]!.x + offsetX, y: points[0]!.y + offsetY };

  let total = 0;
  const segLens: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const l = Math.hypot(points[i + 1]!.x - points[i]!.x, points[i + 1]!.y - points[i]!.y);
    segLens.push(l);
    total += l;
  }

  const ratio = placement === 'src' ? 0.15 : placement === 'dst' ? 0.85 : 0.5;
  let target = total * ratio;

  for (let i = 0; i < segLens.length; i++) {
    const l = segLens[i]!;
    if (target <= l || i === segLens.length - 1) {
      const t = l > 0 ? Math.min(1, target / l) : 0;
      const a = points[i]!;
      const b = points[i + 1]!;
      return {
        x: a.x + (b.x - a.x) * t + offsetX,
        y: a.y + (b.y - a.y) * t + offsetY,
      };
    }
    target -= l;
  }

  return { x: points[0]!.x + offsetX, y: points[0]!.y + offsetY };
}

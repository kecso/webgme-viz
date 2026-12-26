import type { Point } from '@webgme-viz/diagram-core';

/** One edge of a fan: the edges of a group leave the same side of the same box. */
export interface FanEdgeRoute {
  id: string;
  points: readonly Point[];
}

export interface FanRoute {
  /** The edge's whole route with its first run moved onto the shared one (selection, labels and the hit area use it) */
  full: Point[];
  /** The part after the fork: what the edge draws in its own colour */
  branch: Point[];
}

export interface FanTrunk {
  /** The shared run, from the box to the fork */
  trunk: Point[];
  fork: Point;
  routes: Map<string, FanRoute>;
}

const EPS = 0.75;

/**
 * Edges that leave the same box on the same side and run out horizontally share one run to a fork, and only
 * then part. Returns `null` when the routes do not allow it (they do not all start the same way, or the shared
 * run would be too short to see), so they are drawn as they are.
 */
export function fanTrunk(edges: readonly FanEdgeRoute[], minRun = 8): FanTrunk | null {
  if (edges.length < 2) return null;
  let dir = 0;
  let startX = 0;
  for (const e of edges) {
    const p = e.points;
    if (p.length < 3) return null;
    const [a, b, c] = [p[0]!, p[1]!, p[2]!];
    if (Math.abs(a.y - b.y) > EPS || Math.abs(a.x - b.x) <= EPS || Math.abs(b.x - c.x) > EPS) return null;
    const d = Math.sign(b.x - a.x);
    if (dir === 0) {
      dir = d;
      startX = a.x;
    } else if (d !== dir || Math.abs(a.x - startX) > 1.5) return null;
  }
  const y = edges.reduce((s, e) => s + e.points[0]!.y, 0) / edges.length;
  const bends = edges.map((e) => e.points[1]!.x);
  const forkX = dir > 0 ? Math.min(...bends) : Math.max(...bends);
  if (Math.abs(forkX - startX) < minRun) return null;
  const start = { x: startX, y };
  const fork = { x: forkX, y };
  const routes = new Map<string, FanRoute>();
  for (const e of edges) {
    const bend = { x: e.points[1]!.x, y };
    const rest = e.points.slice(2);
    const full = [start, bend, ...rest];
    const branch = [fork, ...(Math.abs(bend.x - forkX) <= EPS ? [] : [bend]), ...rest];
    routes.set(e.id, { full, branch });
  }
  return { trunk: [start, fork], fork, routes };
}

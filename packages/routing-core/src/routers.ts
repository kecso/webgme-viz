import type { Point } from '@webgme-viz/diagram-core';
import {
  EDGE_STRIDE,
  OBSTACLE_STRIDE,
  PORT_STRIDE,
  type IRouteEngine,
  type RouterCapabilities,
  type RoutingResult,
  type RoutingSnapshot,
} from './types.js';

interface DecodedPort {
  ownerIdx: number;
  x: number;
  y: number;
  angleDeg: number;
}

interface DecodedObstacle {
  idx: number;
  x: number;
  y: number;
  w: number;
  h: number;
  pad: number;
}

function readPort(ports: Float32Array, portIdx: number): DecodedPort {
  const off = portIdx * PORT_STRIDE;
  return {
    ownerIdx: ports[off + 1]!,
    x: ports[off + 2]!,
    y: ports[off + 3]!,
    angleDeg: ports[off + 5]!,
  };
}

function readObstacles(obstacles: Float32Array): DecodedObstacle[] {
  const out: DecodedObstacle[] = [];
  for (let off = 0; off < obstacles.length; off += OBSTACLE_STRIDE) {
    out.push({
      idx: obstacles[off]!,
      x: obstacles[off + 1]!,
      y: obstacles[off + 2]!,
      w: obstacles[off + 3]!,
      h: obstacles[off + 4]!,
      pad: obstacles[off + 5]!,
    });
  }
  return out;
}

function stubFromPort(port: DecodedPort, stubLen: number): Point {
  const rad = (port.angleDeg * Math.PI) / 180;
  return {
    x: port.x + Math.round(Math.cos(rad) * stubLen),
    y: port.y + Math.round(Math.sin(rad) * stubLen),
  };
}

function segmentIntersectsRect(a: Point, b: Point, obs: DecodedObstacle): boolean {
  const rx1 = obs.x - obs.pad;
  const ry1 = obs.y - obs.pad;
  const rx2 = obs.x + obs.w + obs.pad;
  const ry2 = obs.y + obs.h + obs.pad;
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  return maxX > rx1 && minX < rx2 && maxY > ry1 && minY < ry2;
}

function simplifyCollinear(pts: Point[]): Point[] {
  if (pts.length <= 2) return pts;
  const result: Point[] = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = result[result.length - 1]!;
    const curr = pts[i]!;
    const next = pts[i + 1]!;
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) < 0.5) continue;
    const collinearX = Math.abs(prev.x - curr.x) < 0.5 && Math.abs(curr.x - next.x) < 0.5;
    const collinearY = Math.abs(prev.y - curr.y) < 0.5 && Math.abs(curr.y - next.y) < 0.5;
    if (!collinearX && !collinearY) result.push(curr);
  }
  const last = pts[pts.length - 1]!;
  const tail = result[result.length - 1]!;
  if (Math.hypot(last.x - tail.x, last.y - tail.y) >= 0.5) result.push(last);
  return result;
}

function packResult(
  epoch: number,
  routed: Array<{ edgeIdx: number; pts: Point[] }>,
  startTime: number,
): RoutingResult {
  const edgeIndex: number[] = [];
  const points: number[] = [];

  for (const item of routed) {
    const pointOffset = points.length / 2;
    for (const p of item.pts) {
      points.push(p.x, p.y);
    }
    edgeIndex.push(item.edgeIdx, pointOffset, item.pts.length);
  }

  return {
    epoch,
    edgeIndex: new Uint32Array(edgeIndex),
    points: new Float32Array(points),
    durationMs: performance.now() - startTime,
  };
}

function iterateTargetEdges(
  snapshot: RoutingSnapshot,
  fn: (edgeIdx: number, src: DecodedPort, dst: DecodedPort, waypoints: Point[]) => void,
): void {
  const dirtySet =
    snapshot.dirtyEdges && snapshot.dirtyEdges.length > 0
      ? new Set(snapshot.dirtyEdges)
      : null;

  for (let off = 0; off < snapshot.edges.length; off += EDGE_STRIDE) {
    const edgeIdx = snapshot.edges[off]!;
    if (dirtySet && !dirtySet.has(edgeIdx)) continue;
    const src = readPort(snapshot.ports, snapshot.edges[off + 1]!);
    const dst = readPort(snapshot.ports, snapshot.edges[off + 2]!);
    const wpOff = snapshot.edges[off + 3]!;
    const wpCount = snapshot.edges[off + 4]!;
    const waypoints: Point[] = [];
    for (let i = 0; i < wpCount; i++) {
      const base = (wpOff + i) * 2;
      waypoints.push({ x: snapshot.waypoints[base]!, y: snapshot.waypoints[base + 1]! });
    }
    fn(edgeIdx, src, dst, waypoints);
  }
}

/** Fast straight-line router supporting user-pinned waypoints. */
export class StraightRouter implements IRouteEngine {
  readonly id = 'straight';
  readonly capabilities: RouterCapabilities = {
    obstacleAvoidance: false,
    orthogonal: false,
    incremental: true,
    customWaypoints: true,
  };

  async route(snapshot: RoutingSnapshot): Promise<RoutingResult> {
    const t0 = performance.now();
    const routed: Array<{ edgeIdx: number; pts: Point[] }> = [];
    iterateTargetEdges(snapshot, (edgeIdx, src, dst, waypoints) => {
      routed.push({
        edgeIdx,
        pts: [{ x: src.x, y: src.y }, ...waypoints, { x: dst.x, y: dst.y }],
      });
    });
    return packResult(snapshot.epoch, routed, t0);
  }

  dispose(): void {
    // Stateless
  }
}

/** Smooth tangent-aware Bezier anchor router (emits start + exit handles + end). */
export class BezierRouter implements IRouteEngine {
  readonly id = 'bezier';
  readonly capabilities: RouterCapabilities = {
    obstacleAvoidance: false,
    orthogonal: false,
    incremental: true,
    customWaypoints: true,
  };

  constructor(private readonly handleLength = 50) {}

  async route(snapshot: RoutingSnapshot): Promise<RoutingResult> {
    const t0 = performance.now();
    const routed: Array<{ edgeIdx: number; pts: Point[] }> = [];
    iterateTargetEdges(snapshot, (edgeIdx, src, dst, waypoints) => {
      if (waypoints.length > 0) {
        routed.push({
          edgeIdx,
          pts: [{ x: src.x, y: src.y }, ...waypoints, { x: dst.x, y: dst.y }],
        });
        return;
      }
      const dist = Math.hypot(dst.x - src.x, dst.y - src.y);
      const len = Math.min(this.handleLength, Math.max(20, dist * 0.35));
      const c1 = stubFromPort(src, len);
      const c2 = stubFromPort(dst, len);
      routed.push({
        edgeIdx,
        pts: [{ x: src.x, y: src.y }, c1, c2, { x: dst.x, y: dst.y }],
      });
    });
    return packResult(snapshot.epoch, routed, t0);
  }

  dispose(): void {
    // Stateless
  }
}

/**
 * Lightweight synchronous orthogonal Manhattan router with port exit stubs,
 * custom via-point support, and simple obstacle detouring.
 * Ideal as the zero-dep 60fps drag-preview & fallback router alongside WASM engines.
 */
export class OrthogonalManhattanRouter implements IRouteEngine {
  readonly id = 'orthogonal-manhattan';
  readonly capabilities: RouterCapabilities = {
    obstacleAvoidance: true,
    orthogonal: true,
    incremental: true,
    customWaypoints: true,
  };

  constructor(private readonly stubLength = 18) {}

  async route(snapshot: RoutingSnapshot): Promise<RoutingResult> {
    const t0 = performance.now();
    const obstacles = readObstacles(snapshot.obstacles);
    const routed: Array<{ edgeIdx: number; pts: Point[] }> = [];

    iterateTargetEdges(snapshot, (edgeIdx, src, dst, waypoints) => {
      const pStart: Point = { x: src.x, y: src.y };
      const pEnd: Point = { x: dst.x, y: dst.y };
      const s1 = stubFromPort(src, this.stubLength);
      const s2 = stubFromPort(dst, this.stubLength);

      const chain = [s1, ...waypoints, s2];
      const full: Point[] = [pStart];

      for (let i = 0; i < chain.length - 1; i++) {
        const a = chain[i]!;
        const b = chain[i + 1]!;
        full.push(a);

        const isSrcHorizontal = Math.abs(Math.cos((src.angleDeg * Math.PI) / 180)) >= 0.5;
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;

        // Build candidate 2-bend orthogonal elbow
        let elbows: Point[] = isSrcHorizontal
          ? [{ x: midX, y: a.y }, { x: midX, y: b.y }]
          : [{ x: a.x, y: midY }, { x: b.x, y: midY }];

        // Lightweight obstacle detour check against non-endpoint obstacles
        const candidateSegs: Array<[Point, Point]> = [
          [a, elbows[0]!],
          [elbows[0]!, elbows[1]!],
          [elbows[1]!, b],
        ];
        const blocking = obstacles.find(
          (obs) =>
            obs.idx !== src.ownerIdx &&
            obs.idx !== dst.ownerIdx &&
            candidateSegs.some(([u, v]) => segmentIntersectsRect(u, v, obs)),
        );

        if (blocking) {
          const topY = blocking.y - blocking.pad - 10;
          const bottomY = blocking.y + blocking.h + blocking.pad + 10;
          const detourY =
            Math.abs(a.y - topY) + Math.abs(b.y - topY) <=
            Math.abs(a.y - bottomY) + Math.abs(b.y - bottomY)
              ? topY
              : bottomY;
          elbows = [
            { x: a.x, y: detourY },
            { x: b.x, y: detourY },
          ];
        }

        full.push(...elbows);
      }

      full.push(s2, pEnd);
      routed.push({ edgeIdx, pts: simplifyCollinear(full) });
    });

    return packResult(snapshot.epoch, routed, t0);
  }

  dispose(): void {
    // Stateless
  }
}

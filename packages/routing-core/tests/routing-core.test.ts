import { describe, expect, it } from 'vitest';
import { SideMask, type SceneEdge, type SceneNode } from '@webgme-viz/diagram-core';
import {
  BezierRouter,
  OrthogonalManhattanRouter,
  StraightRouter,
  WorkerRouteEngine,
  attachWorkerRouterHandler,
  computeSegmentCrossings,
  packRoutingSnapshot,
  pointsToSvgPath,
  unpackRoutingResult,
  type WorkerLike,
} from '../src/index.js';

const nodes: SceneNode[] = [
  {
    id: 'A',
    name: 'A',
    displayName: 'A',
    x: 0,
    y: 100,
    w: 100,
    h: 60,
    ports: [
      {
        id: 'A_out',
        ownerNodeId: 'A',
        name: 'out',
        localX: 100,
        localY: 30,
        angleDeg: 0,
        sideMask: SideMask.E,
        kind: 'fixed',
      },
    ],
  },
  {
    id: 'Blocker',
    name: 'Blocker',
    displayName: 'Blocker',
    x: 170,
    y: 80,
    w: 100,
    h: 100,
    ports: [],
  },
  {
    id: 'B',
    name: 'B',
    displayName: 'B',
    x: 340,
    y: 100,
    w: 100,
    h: 60,
    ports: [
      {
        id: 'B_in',
        ownerNodeId: 'B',
        name: 'in',
        localX: 0,
        localY: 30,
        angleDeg: 180,
        sideMask: SideMask.W,
        kind: 'fixed',
      },
    ],
  },
];

const edges: SceneEdge[] = [
  {
    id: 'e1',
    kind: 'signal',
    src: { nodeId: 'A', portId: 'A_out' },
    dst: { nodeId: 'B', portId: 'B_in' },
  },
];

describe('@webgme-viz/routing-core', () => {
  it('packs TypedArrays, detours around obstacles in OrthogonalManhattanRouter, and unpacks cleanly', async () => {
    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({ epoch: 1, nodes, edges });
    expect(snapshot.obstacles.length).toBe(3 * 6);
    expect(snapshot.edges.length).toBe(6);

    const ortho = new OrthogonalManhattanRouter();
    const res = await ortho.route(snapshot);
    const routes = unpackRoutingResult(res, edgeIdByIndex);
    const pts = routes.get('e1')!;

    expect(pts.length).toBeGreaterThanOrEqual(4);
    expect(pts[0]).toEqual({ x: 100, y: 130 });
    expect(pts[pts.length - 1]).toEqual({ x: 340, y: 130 });
    // Should detour above or below Blocker (y in [80..180])
    const hasDetour = pts.some((p) => p.y < 80 || p.y > 180);
    expect(hasDetour).toBe(true);
  });

  it('supports StraightRouter, BezierRouter, and SVG crossing jump-arcs', async () => {
    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({ epoch: 1, nodes, edges });
    const straight = unpackRoutingResult(await new StraightRouter().route(snapshot), edgeIdByIndex);
    expect(straight.get('e1')).toEqual([
      { x: 100, y: 130 },
      { x: 340, y: 130 },
    ]);

    const bezier = unpackRoutingResult(await new BezierRouter().route(snapshot), edgeIdByIndex);
    expect(bezier.get('e1')?.length).toBe(4);
    expect(pointsToSvgPath(bezier.get('e1')!, { bezier: true })).toContain(' C ');

    const crossMap = computeSegmentCrossings(
      new Map([
        ['v', [{ x: 50, y: 0 }, { x: 50, y: 100 }]],
        ['h', [{ x: 0, y: 50 }, { x: 100, y: 50 }]],
      ]),
    );
    expect(crossMap.get('h')?.length).toBe(1);
    const d = pointsToSvgPath(
      [{ x: 0, y: 50 }, { x: 100, y: 50 }],
      { crossings: crossMap.get('h') },
    );
    expect(d).toContain(' A 5 5 ');
  });

  it('transfers TypedArrays across WorkerRouteEngine and cancels stale epochs', async () => {
    const hostListeners = new Set<(ev: MessageEvent) => void>();
    const workerListeners = new Set<(ev: MessageEvent) => void>();

    const mockWorker: WorkerLike = {
      postMessage(msg) {
        setTimeout(() => {
          for (const fn of workerListeners) fn({ data: msg } as MessageEvent);
        }, 5);
      },
      addEventListener(_t, fn) {
        hostListeners.add(fn);
      },
      removeEventListener(_t, fn) {
        hostListeners.delete(fn);
      },
      terminate() {
        hostListeners.clear();
        workerListeners.clear();
      },
    };

    attachWorkerRouterHandler(
      {
        addEventListener(_t, fn) {
          workerListeners.add(fn as (ev: MessageEvent) => void);
        },
        postMessage(msg) {
          for (const fn of hostListeners) fn({ data: msg } as MessageEvent);
        },
      },
      new OrthogonalManhattanRouter(),
    );

    const workerEngine = new WorkerRouteEngine(mockWorker, { id: 'mock-wasm-worker' });
    const s1 = packRoutingSnapshot({ epoch: 1, nodes, edges });
    const s2 = packRoutingSnapshot({ epoch: 2, nodes, edges });

    const p1 = workerEngine.route(s1.snapshot).catch((e: Error) => e.message);
    const p2 = workerEngine.route(s2.snapshot);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toContain('superseded');
    expect(r2.epoch).toBe(2);
    expect(unpackRoutingResult(r2, s2.edgeIdByIndex).get('e1')?.length).toBeGreaterThanOrEqual(4);
    workerEngine.dispose();
  });
});

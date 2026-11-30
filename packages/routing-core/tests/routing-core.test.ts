import { describe, expect, it } from 'vitest';
import { SideMask, type SceneEdge, type SceneNode } from '@webgme-viz/diagram-core';
import {
  BezierRouter,
  OrthogonalManhattanRouter,
  StraightRouter,
  WorkerRouteEngine,
  attachWorkerRouterHandler,
  computeLabelAnchor,
  computeSegmentCrossings,
  packRoutingSnapshot,
  pointsToSvgPath,
  unpackRoutingResult,
  type IRouteEngine,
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
      {
        id: 'A_top',
        ownerNodeId: 'A',
        name: 'top',
        localX: 50,
        localY: 0,
        angleDeg: 270,
        sideMask: SideMask.N,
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
      {
        id: 'B_bot',
        ownerNodeId: 'B',
        name: 'bot',
        localX: 50,
        localY: 60,
        angleDeg: 90,
        sideMask: SideMask.S,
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
  it('packs TypedArrays (including waypoints, node-center endpoints, dirtyEdgeIds) and detours around obstacles', async () => {
    const multiEdges: SceneEdge[] = [
      ...edges,
      {
        id: 'e_wp',
        kind: 'signal',
        src: { nodeId: 'A', portId: 'A_top' },
        dst: { nodeId: 'B', portId: 'B_bot' },
        waypoints: [{ x: 220, y: 20 }],
      },
      {
        id: 'e_center',
        kind: 'signal',
        src: { nodeId: 'A' },
        dst: { nodeId: 'B' },
      },
      {
        id: 'e_missing',
        kind: 'signal',
        src: { nodeId: 'NOPE' },
        dst: { nodeId: 'B' },
      },
    ];

    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({
      epoch: 1,
      nodes,
      edges: multiEdges,
      dirtyEdgeIds: new Set(['e1', 'e_wp', 'e_center']),
    });
    expect(snapshot.obstacles.length).toBe(3 * 6);
    expect(edgeIdByIndex).toEqual(['e1', 'e_wp', 'e_center']);

    const ortho = new OrthogonalManhattanRouter();
    const res = await ortho.route(snapshot);
    const routes = unpackRoutingResult(res, edgeIdByIndex);
    const pts = routes.get('e1')!;

    expect(pts.length).toBeGreaterThanOrEqual(4);
    expect(pts[0]).toEqual({ x: 100, y: 130 });
    expect(pts[pts.length - 1]).toEqual({ x: 340, y: 130 });
    expect(pts.some((p) => p.y < 80 || p.y > 180)).toBe(true);

    // Waypoint edge routes through x=220 column
    const wpPts = routes.get('e_wp')!;
    expect(wpPts.some((p) => p.x === 220)).toBe(true);
    ortho.dispose();

    // Vertical detour case (obstacle between N/S ports)
    const vNodes: SceneNode[] = [
      { id: 'T', name: 'T', displayName: 'T', x: 100, y: 0, w: 80, h: 40, ports: [] },
      { id: 'M', name: 'M', displayName: 'M', x: 120, y: 90, w: 80, h: 60, ports: [] },
      { id: 'Bt', name: 'Bt', displayName: 'Bt', x: 200, y: 240, w: 80, h: 40, ports: [] },
    ];
    const vPack = packRoutingSnapshot({
      epoch: 2,
      nodes: vNodes,
      edges: [{ id: 'ev', kind: 'k', src: { nodeId: 'T' }, dst: { nodeId: 'Bt' } }],
    });
    const vPts = unpackRoutingResult(await ortho.route(vPack.snapshot), vPack.edgeIdByIndex).get('ev')!;
    expect(vPts.length).toBeGreaterThanOrEqual(4);
  });

  it('supports StraightRouter, BezierRouter, rounded corners, bidirectional crossings, and label anchors', async () => {
    const wpEdges: SceneEdge[] = [
      ...edges,
      {
        id: 'e_wp',
        kind: 'signal',
        src: { nodeId: 'A', portId: 'A_top' },
        dst: { nodeId: 'B', portId: 'B_bot' },
        waypoints: [{ x: 200, y: 40 }],
      },
    ];
    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({ epoch: 1, nodes, edges: wpEdges });
    const straightRouter = new StraightRouter();
    const straight = unpackRoutingResult(await straightRouter.route(snapshot), edgeIdByIndex);
    expect(straight.get('e1')).toEqual([
      { x: 100, y: 130 },
      { x: 340, y: 130 },
    ]);
    expect(straight.get('e_wp')?.length).toBe(3);
    straightRouter.dispose();

    const bezierRouter = new BezierRouter();
    const bezier = unpackRoutingResult(await bezierRouter.route(snapshot), edgeIdByIndex);
    expect(bezier.get('e1')?.length).toBe(4);
    expect(pointsToSvgPath(bezier.get('e1')!, { bezier: true })).toContain(' C ');
    bezierRouter.dispose();

    // Post-processing: empty, single point, rounded corners, both crossing orientations
    expect(pointsToSvgPath([])).toBe('');
    expect(pointsToSvgPath([{ x: 5, y: 6 }])).toBe('M 5 6');
    const rounded = pointsToSvgPath(
      [
        { x: 0, y: 0 },
        { x: 0, y: 0 }, // zero-length segment skipped
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
      { cornerRadius: 8 },
    );
    expect(rounded).toContain(' Q 100 0 ');

    const crossMap = computeSegmentCrossings(
      new Map([
        ['v', [{ x: 50, y: 0 }, { x: 50, y: 100 }]],
        ['h', [{ x: 0, y: 50 }, { x: 100, y: 50 }]],
        ['v2', [{ x: 75, y: 0 }, { x: 75, y: 100 }]],
        ['diag', [{ x: 0, y: 0 }, { x: 100, y: 100 }]],
      ]),
    );
    expect(crossMap.get('h')?.length).toBe(1);
    expect(crossMap.get('v2')?.length).toBe(1);
    const d = pointsToSvgPath(
      [{ x: 0, y: 50 }, { x: 100, y: 50 }],
      { crossings: crossMap.get('h') },
    );
    expect(d).toContain(' A 5 5 ');

    // Crossing too close to a rounded corner or overlapping an adjacent jump arc is skipped cleanly
    const cornerSafe = pointsToSvgPath(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 80 },
      ],
      {
        cornerRadius: 6,
        jumpRadius: 5,
        crossings: [
          { x: 40, y: 0, segmentIndex: 0 },
          { x: 44, y: 0, segmentIndex: 0 }, // overlaps previous jump arc -> skipped
          { x: 96, y: 0, segmentIndex: 0 }, // clips corner reserve -> skipped
        ],
      },
    );
    expect(cornerSafe.match(/ A 5 5 /g)?.length).toBe(1);

    // Label anchors: empty, single, src, mid, dst
    expect(computeLabelAnchor([])).toEqual({ x: 0, y: 0 });
    expect(computeLabelAnchor([{ x: 10, y: 20 }], 'mid', 2, -4)).toEqual({ x: 12, y: 16 });
    const line = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ];
    expect(computeLabelAnchor(line, 'src', 0, 0).x).toBeCloseTo(30, 5);
    expect(computeLabelAnchor(line, 'mid', 0, 0)).toEqual({ x: 100, y: 0 });
    expect(computeLabelAnchor(line, 'dst', 0, 0).y).toBeCloseTo(70, 5);
  });

  it('transfers TypedArrays across WorkerRouteEngine and handles cancellation, abort, worker errors, and dispose', async () => {
    const hostListeners = new Set<(ev: MessageEvent) => void>();
    const workerListeners = new Set<(ev: MessageEvent) => void>();
    let failEpoch: number | null = null;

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

    const ortho = new OrthogonalManhattanRouter();
    const wrappedEngine: IRouteEngine = {
      id: 'wrapped',
      capabilities: ortho.capabilities,
      async route(snap) {
        if (failEpoch === snap.epoch) {
          throw new Error('WASM boom');
        }
        return ortho.route(snap);
      },
      dispose() {},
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
      wrappedEngine,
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

    // Pre-aborted signal
    const preAbort = new AbortController();
    preAbort.abort();
    await expect(
      workerEngine.route(packRoutingSnapshot({ epoch: 3, nodes, edges }).snapshot, preAbort.signal),
    ).rejects.toThrow('aborted');

    // Mid-flight abort
    const midAbort = new AbortController();
    const midPromise = workerEngine.route(
      packRoutingSnapshot({ epoch: 4, nodes, edges }).snapshot,
      midAbort.signal,
    );
    midAbort.abort();
    await expect(midPromise).rejects.toThrow('aborted');

    // Worker error propagation (Error + non-Error string throw)
    failEpoch = 5;
    await expect(
      workerEngine.route(packRoutingSnapshot({ epoch: 5, nodes, edges }).snapshot),
    ).rejects.toThrow('WASM boom');

    // Ignored null / non-route messages on both worker and host
    for (const fn of workerListeners) fn({ data: null } as MessageEvent);
    for (const fn of workerListeners) fn({ data: { type: 'noop' } } as MessageEvent);
    for (const fn of hostListeners) fn({ data: null } as MessageEvent);
    for (const fn of hostListeners) fn({ data: { type: 'result', epoch: 999 } } as MessageEvent);

    // Default options constructor + non-Error rejection + out-of-order stale response
    const defaultWorkerListeners = new Set<(ev: MessageEvent) => void>();
    const defaultHostListeners = new Set<(ev: MessageEvent) => void>();
    const manualWorker: WorkerLike = {
      postMessage() {},
      addEventListener(_t, fn) {
        defaultHostListeners.add(fn);
      },
      removeEventListener(_t, fn) {
        defaultHostListeners.delete(fn);
      },
      terminate() {},
    };
    attachWorkerRouterHandler(
      {
        addEventListener(_t, fn) {
          defaultWorkerListeners.add(fn as (ev: MessageEvent) => void);
        },
        postMessage(msg) {
          for (const fn of defaultHostListeners) fn({ data: msg } as MessageEvent);
        },
      },
      {
        id: 'throws-string',
        capabilities: ortho.capabilities,
        route() {
          return Promise.reject('raw string err');
        },
        dispose() {},
      },
    );
    const defaultEngine = new WorkerRouteEngine(manualWorker);
    const errP = defaultEngine.route(packRoutingSnapshot({ epoch: 1, nodes, edges }).snapshot);
    for (const fn of defaultWorkerListeners) {
      fn({ data: { type: 'route', snapshot: packRoutingSnapshot({ epoch: 1, nodes, edges }).snapshot } } as MessageEvent);
    }
    await expect(errP).rejects.toThrow('raw string err');

    // Out-of-order stale result rejected cleanly
    const staleP = defaultEngine.route(packRoutingSnapshot({ epoch: 2, nodes, edges }).snapshot);
    const newerP = defaultEngine.route(packRoutingSnapshot({ epoch: 3, nodes, edges }).snapshot);
    await expect(staleP).rejects.toThrow('superseded');
    defaultEngine.dispose();
    await expect(newerP).rejects.toThrow('disposed');

    // Dispose rejects in-flight requests cleanly
    const pendingOnDispose = workerEngine.route(packRoutingSnapshot({ epoch: 6, nodes, edges }).snapshot);
    workerEngine.dispose();
    await expect(pendingOnDispose).rejects.toThrow('disposed');
  });

  it('distributes multiple portless edges evenly along whole box sides and honors EndpointRef.sideMask hints', async () => {
    const portlessNodes: SceneNode[] = [
      { id: 'Parent', name: 'Parent', displayName: 'Parent', x: 150, y: 20, w: 180, h: 80, ports: [] },
      { id: 'ChildL', name: 'ChildL', displayName: 'ChildL', x: 20, y: 200, w: 140, h: 70, ports: [] },
      { id: 'ChildR', name: 'ChildR', displayName: 'ChildR', x: 300, y: 200, w: 140, h: 70, ports: [] },
    ];
    const portlessEdges: SceneEdge[] = [
      {
        id: 'inhL',
        kind: 'inheritance',
        src: { nodeId: 'ChildL', sideMask: SideMask.N },
        dst: { nodeId: 'Parent', sideMask: SideMask.S },
      },
      {
        id: 'inhR',
        kind: 'inheritance',
        src: { nodeId: 'ChildR', sideMask: SideMask.N },
        dst: { nodeId: 'Parent', sideMask: SideMask.S },
      },
      {
        id: 'ptr1',
        kind: 'pointer',
        src: { nodeId: 'ChildL', sideMask: SideMask.E | SideMask.W },
        dst: { nodeId: 'ChildR', sideMask: SideMask.E | SideMask.W },
      },
      {
        id: 'ptr2',
        kind: 'pointer',
        src: { nodeId: 'ChildL' },
        dst: { nodeId: 'ChildR' },
      },
    ];

    const packed = packRoutingSnapshot({ epoch: 1, nodes: portlessNodes, edges: portlessEdges });
    const straight = new StraightRouter();
    const res = unpackRoutingResult(await straight.route(packed.snapshot), packed.edgeIdByIndex);
    straight.dispose();

    // Both inheritance edges attach to Parent's S side (y = 100) at distinct ordered X coordinates!
    const dstL = res.get('inhL')!.at(-1)!;
    const dstR = res.get('inhR')!.at(-1)!;
    expect(dstL.y).toBe(100);
    expect(dstR.y).toBe(100);
    expect(dstL.x).toBeLessThan(dstR.x);

    // Both parallel pointer edges between ChildL and ChildR spread vertically along E/W sides!
    const p1Src = res.get('ptr1')![0]!;
    const p2Src = res.get('ptr2')![0]!;
    expect(p1Src.x).toBe(160);
    expect(p2Src.x).toBe(160);
    expect(p1Src.y).not.toBe(p2Src.y);
  });
});

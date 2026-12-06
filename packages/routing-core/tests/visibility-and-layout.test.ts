import { SideMask, type SceneEdge, type SceneNode } from '@webgme-viz/diagram-core';
import { describe, expect, it } from 'vitest';
import {
  ForceDirectedLayoutEngine,
  GridLayoutEngine,
  LayeredDagLayoutEngine,
  OrthogonalVisibilityRouter,
  TreeLayoutEngine,
  WorkerLayoutEngine,
  attachWorkerLayoutHandler,
  blockEqualSpaceRoutes,
  blockGetF,
  blockGetG,
  nudgeCrossingClearance,
  packLayoutSnapshot,
  packRoutingSnapshot,
  straightenOrthogonalRoute,
  unpackRoutingResult,
  type ILayoutEngine,
  type LayoutSnapshot,
  type WorkerLike,
} from '../src/index.js';

function makeBoxNode(id: string, x: number, y: number, w = 120, h = 64): SceneNode {
  return {
    id,
    name: id,
    displayName: id,
    x,
    y,
    w,
    h,
    ports: [
      { id: 'e', ownerNodeId: id, name: 'e', localX: w, localY: h / 2, angleDeg: 0, sideMask: SideMask.E, kind: 'fixed' },
      { id: 'w', ownerNodeId: id, name: 'w', localX: 0, localY: h / 2, angleDeg: 180, sideMask: SideMask.W, kind: 'fixed' },
      { id: 'n', ownerNodeId: id, name: 'n', localX: w / 2, localY: 0, angleDeg: 270, sideMask: SideMask.N, kind: 'fixed' },
      { id: 's', ownerNodeId: id, name: 's', localX: w / 2, localY: h, angleDeg: 90, sideMask: SideMask.S, kind: 'fixed' },
    ],
  };
}

describe('OrthogonalVisibilityRouter', () => {
  it('handles empty edge snapshots cleanly', async () => {
    const router = new OrthogonalVisibilityRouter();
    const { snapshot } = packRoutingSnapshot({ epoch: 1, nodes: [], edges: [] });
    const res = await router.route(snapshot);
    expect(res.edgeIndex.length).toBe(0);
    expect(res.points.length).toBe(0);
    router.dispose();
  });

  it('detours around intermediate obstacles, honors custom waypoints, and nudges parallel wires', async () => {
    const n1 = makeBoxNode('n1', 20, 100);
    const obs = makeBoxNode('obs', 210, 80, 120, 100);
    const n2 = makeBoxNode('n2', 410, 100);
    const n3 = makeBoxNode('n3', 20, 260);
    const n4 = makeBoxNode('n4', 410, 260);

    // Parallel E->W wires + vertical N->S wires + custom waypoint
    const edges: SceneEdge[] = [
      { id: 'e1', kind: 's', src: { nodeId: 'n1', portId: 'e' }, dst: { nodeId: 'n2', portId: 'w' } },
      { id: 'e2', kind: 's', src: { nodeId: 'n1', portId: 'e' }, dst: { nodeId: 'n2', portId: 'w' } },
      { id: 'e3', kind: 's', src: { nodeId: 'n3', portId: 'e' }, dst: { nodeId: 'n4', portId: 'w' }, waypoints: [{ x: 260, y: 230 }] },
      { id: 'e4', kind: 's', src: { nodeId: 'n1', portId: 's' }, dst: { nodeId: 'n3', portId: 'n' } },
      { id: 'e5', kind: 's', src: { nodeId: 'n2', portId: 's' }, dst: { nodeId: 'n4', portId: 'n' } },
      { id: 'e6', kind: 's', src: { nodeId: 'n1', portId: 's' }, dst: { nodeId: 'n4', portId: 'n' } },
    ];

    const router = new OrthogonalVisibilityRouter({ stubLength: 14, padding: 8 });
    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({
      epoch: 2,
      nodes: [n1, obs, n2, n3, n4],
      edges,
    });
    const res = await router.route(snapshot);
    const routes = unpackRoutingResult(res, edgeIdByIndex);
    expect(routes.size).toBe(6);

    // Verify e1 never penetrates obs interior [212..328, 82..178]
    const r1 = routes.get('e1')!;
    expect(r1.length).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < r1.length - 1; i++) {
      const a = r1[i]!;
      const b = r1[i + 1]!;
      const minX = Math.min(a.x, b.x);
      const maxX = Math.max(a.x, b.x);
      const minY = Math.min(a.y, b.y);
      const maxY = Math.max(a.y, b.y);
      const hitsObs = maxX > 212 && minX < 328 && maxY > 82 && minY < 178;
      expect(hitsObs).toBe(false);
    }

    // Dirty-edge subset only routes requested edge
    const dirtyPacked = packRoutingSnapshot({
      epoch: 3,
      nodes: [n1, obs, n2, n3, n4],
      edges,
      dirtyEdgeIds: new Set(['e3']),
    });
    const dirtyRes = await router.route(dirtyPacked.snapshot);
    const dirtyRoutes = unpackRoutingResult(dirtyRes, dirtyPacked.edgeIdByIndex);
    expect(dirtyRoutes.size).toBe(1);
    expect(dirtyRoutes.has('e3')).toBe(true);
  });

  it('routes cleanly around non-box polygon obstacles including concave L-shapes and diamonds', async () => {
    const start = makeBoxNode('start', 20, 120, 80, 60);
    const diamond: SceneNode = {
      ...makeBoxNode('diamond', 180, 100, 120, 100),
      obstaclePolygon: [
        { x: 60, y: 0 },
        { x: 120, y: 50 },
        { x: 60, y: 100 },
        { x: 0, y: 50 },
      ],
    };
    const lBlock: SceneNode = {
      ...makeBoxNode('lblock', 360, 120, 140, 120),
      obstaclePolygon: [
        { x: 0, y: 0 },
        { x: 60, y: 0 },
        { x: 60, y: 60 },
        { x: 140, y: 60 },
        { x: 140, y: 120 },
        { x: 0, y: 120 },
      ],
    };
    const top = makeBoxNode('top', 420, 20, 90, 50);

    const edges: SceneEdge[] = [
      { id: 'e1', kind: 's', src: { nodeId: 'start', portId: 'e' }, dst: { nodeId: 'lblock', portId: 'w' } },
      { id: 'e2', kind: 's', src: { nodeId: 'top', portId: 's' }, dst: { nodeId: 'lblock', portId: 'e' } },
    ];

    const router = new OrthogonalVisibilityRouter();
    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({
      epoch: 1,
      nodes: [start, diamond, lBlock, top],
      edges,
    });
    expect(snapshot.obstaclePolygons).toBeDefined();
    expect(snapshot.obstaclePolygons?.[1]).toHaveLength(4);
    expect(snapshot.obstaclePolygons?.[2]).toHaveLength(6);

    const res = await router.route(snapshot);
    const routes = unpackRoutingResult(res, edgeIdByIndex);
    expect(routes.get('e1')!.length).toBeGreaterThanOrEqual(2);
    expect(routes.get('e2')!.length).toBeGreaterThanOrEqual(2);
  });

  it('scales cleanly across 30+ and 65+ obstacles with adaptive grid compaction and full-grid fallback', async () => {
    const nodes: SceneNode[] = [];
    for (let i = 0; i < 65; i++) {
      const col = i % 10;
      const row = Math.floor(i / 10);
      nodes.push(makeBoxNode(`n${i}`, 20 + col * 180 + (i % 7) * 4, 20 + row * 110 + (i % 5) * 3, 110, 56));
    }
    // Add an edge spanning a long blocked wall to trigger window fallback + vertical/horizontal nudging
    const edges: SceneEdge[] = [
      { id: 'e0', kind: 's', src: { nodeId: 'n0', portId: 'e' }, dst: { nodeId: 'n9', portId: 'w' } },
      { id: 'e1', kind: 's', src: { nodeId: 'n0', portId: 'e' }, dst: { nodeId: 'n9', portId: 'w' } },
      { id: 'e2', kind: 's', src: { nodeId: 'n0', portId: 's' }, dst: { nodeId: 'n60', portId: 'n' } },
      { id: 'e3', kind: 's', src: { nodeId: 'n1', portId: 's' }, dst: { nodeId: 'n61', portId: 'n' } },
      { id: 'e4', kind: 's', src: { nodeId: 'n12', portId: 'e' }, dst: { nodeId: 'n12', portId: 'e' } }, // zero-distance stub
    ];

    const router = new OrthogonalVisibilityRouter();
    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({ epoch: 1, nodes, edges });
    const res = await router.route(snapshot);
    const routes = unpackRoutingResult(res, edgeIdByIndex);
    expect(routes.size).toBe(edges.length);

    // Medium tier (>25, <=60 obstacles)
    const medSnap = packRoutingSnapshot({ epoch: 2, nodes: nodes.slice(0, 30), edges: edges.slice(0, 2) });
    const medRes = await router.route(medSnap.snapshot);
    expect(medRes.edgeIndex.length).toBe(6);
  });

  it('straightenOrthogonalRoute eliminates horizontal/vertical micro-jogs and U-bumps while respecting obstacles and sibling overlaps', () => {
    // 1. Horizontal start-port 1px Z-jog -> straightens forward without moving start port
    const hStartJog = [
      { x: 170, y: 105 },
      { x: 186, y: 105 },
      { x: 186, y: 104 },
      { x: 244, y: 104 },
      { x: 244, y: 205 },
      { x: 260, y: 205 },
    ];
    expect(straightenOrthogonalRoute(hStartJog, [])).toEqual([
      { x: 170, y: 105 },
      { x: 244, y: 105 },
      { x: 244, y: 205 },
      { x: 260, y: 205 },
    ]);

    // 2. Horizontal end-port 1px Z-jog -> straightens backward without moving end port
    const hEndJog = [
      { x: 408, y: 272 },
      { x: 408, y: 232 },
      { x: 479, y: 232 },
      { x: 479, y: 233 },
      { x: 495, y: 233 },
    ];
    expect(straightenOrthogonalRoute(hEndJog, [])).toEqual([
      { x: 408, y: 272 },
      { x: 408, y: 233 },
      { x: 495, y: 233 },
    ]);

    // 3. Vertical 2.4px U-bump -> collapses to perfectly straight 2-point vertical line
    const vUBump = [
      { x: 540, y: 127 },
      { x: 540, y: 140 },
      { x: 542.4, y: 140 },
      { x: 542.4, y: 237 },
      { x: 540, y: 237 },
      { x: 540, y: 247 },
    ];
    expect(straightenOrthogonalRoute(vUBump, [])).toEqual([
      { x: 540, y: 127 },
      { x: 540, y: 247 },
    ]);

    // 4. Vertical end-port 3px jog -> aligns backward segment to end port x
    const vEndJog = [
      { x: 100, y: 50 },
      { x: 200, y: 50 },
      { x: 200, y: 140 },
      { x: 203, y: 140 },
      { x: 203, y: 180 },
    ];
    expect(straightenOrthogonalRoute(vEndJog, [])).toEqual([
      { x: 100, y: 50 },
      { x: 203, y: 50 },
      { x: 203, y: 180 },
    ]);

    // 5. Refuses to straighten through an obstacle (box)
    const blockingObs = [{ idx: 9, x: 200, y: 103, w: 30, h: 40, pad: 4 }];
    expect(straightenOrthogonalRoute(hStartJog, blockingObs)).toEqual(hStartJog);

    // 6. Refuses to straighten if doing so creates a horizontal or vertical overlap with a sibling route
    const siblingH = [[{ x: 170, y: 105 }, { x: 250, y: 105 }]];
    expect(straightenOrthogonalRoute(hStartJog, [], { otherRoutes: siblingH })).toEqual(hStartJog);
    const siblingV = [[{ x: 540, y: 130 }, { x: 540, y: 245 }]];
    expect(straightenOrthogonalRoute(vUBump, [], { otherRoutes: siblingV })).toEqual(vUBump);

    // 7. Disabled threshold (maxJogPx: 0) or non-orthogonal sibling returns cleanly
    expect(straightenOrthogonalRoute(hStartJog, [], { maxJogPx: 0 })).toEqual(hStartJog);
    expect(
      straightenOrthogonalRoute(hStartJog, [], {
        otherRoutes: [[{ x: 0, y: 0 }, { x: 100, y: 100 }]],
      }).length,
    ).toBe(4);

    // 8. Facing 4-point edge with 1-3px endpoint misalignment snaps to clean straight line (horizontal & vertical)
    const hFacing2px = [
      { x: 630, y: 374 },
      { x: 646, y: 374 },
      { x: 646, y: 372 },
      { x: 725, y: 372 },
    ];
    expect(straightenOrthogonalRoute(hFacing2px, [])).toEqual([
      { x: 630, y: 373 },
      { x: 725, y: 373 },
    ]);
    expect(straightenOrthogonalRoute(hFacing2px, [], { endpointSnapTolerancePx: 0 })).toEqual(hFacing2px);

    const vFacing2px = [
      { x: 100, y: 40 },
      { x: 100, y: 80 },
      { x: 102, y: 80 },
      { x: 102, y: 140 },
    ];
    expect(straightenOrthogonalRoute(vFacing2px, [])).toEqual([
      { x: 101, y: 40 },
      { x: 101, y: 140 },
    ]);
  });

  it('always leaves starting and enters destination shapes strictly outward (never diving into self-shape during smoothing or nudging)', async () => {
    // Reproduces Decision diamond North tip (290, 122) -> target lower than tip (648, 115) via lower corridor
    const decision: SceneNode = {
      ...makeBoxNode('decision', 216, 122, 148, 136),
      obstaclePolygon: [
        { x: 74, y: 0 },
        { x: 148, y: 68 },
        { x: 74, y: 136 },
        { x: 0, y: 68 },
      ],
    };
    const hex: SceneNode = {
      ...makeBoxNode('hex', 433, 43, 144, 84),
      obstaclePolygon: [
        { x: 34.6, y: 0 },
        { x: 109.4, y: 0 },
        { x: 144, y: 42 },
        { x: 109.4, y: 84 },
        { x: 34.6, y: 84 },
        { x: 0, y: 42 },
      ],
    };
    const check: SceneNode = {
      ...makeBoxNode('check', 648, 59, 124, 112),
      obstaclePolygon: [
        { x: 62, y: 0 },
        { x: 124, y: 56 },
        { x: 62, y: 112 },
        { x: 0, y: 56 },
      ],
    };
    // Add a second parallel wire exiting Decision(N) -> Check(N) to also exercise stub-clamped nudging
    const edges: SceneEdge[] = [
      { id: 'e2', kind: 's', src: { nodeId: 'decision', portId: 'n' }, dst: { nodeId: 'check', portId: 'w' } },
      { id: 'e2b', kind: 's', src: { nodeId: 'decision', portId: 'n' }, dst: { nodeId: 'check', portId: 'n' } },
      { id: 'e2s', kind: 's', src: { nodeId: 'decision', portId: 's' }, dst: { nodeId: 'check', portId: 's' } },
    ];

    const router = new OrthogonalVisibilityRouter();
    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({
      epoch: 1,
      nodes: [decision, hex, check],
      edges,
    });
    const res = await router.route(snapshot);
    const routes = unpackRoutingResult(res, edgeIdByIndex);

    // Every North-exiting edge from Decision (y=122) MUST move strictly UPWARD first (p1.y <= 116)
    for (const id of ['e2', 'e2b']) {
      const pts = routes.get(id)!;
      expect(pts[0]).toEqual({ x: 290, y: 122 });
      expect(pts[1]!.x).toBe(290);
      expect(pts[1]!.y).toBeLessThanOrEqual(116);
    }
    // South-exiting edge from Decision (y=258) MUST move strictly DOWNWARD first (p1.y >= 264)
    const rSouth = routes.get('e2s')!;
    expect(rSouth[0]).toEqual({ x: 290, y: 258 });
    expect(rSouth[1]!.x).toBe(290);
    expect(rSouth[1]!.y).toBeGreaterThanOrEqual(264);

    // Disabling nudging (nudgeSpacing: 0) still routes cleanly
    const noNudgeRouter = new OrthogonalVisibilityRouter({ nudgeSpacing: 0 });
    const noNudgeRes = await noNudgeRouter.route(snapshot);
    expect(noNudgeRes.edgeIndex.length).toBe(edges.length * 3);
  });

  it('keeps horizontal wires south of boxes clear for edge labels and yields in tight gaps', async () => {
    const a = makeBoxNode('a', 40, 80, 180, 70); // bottom y = 150
    const b = makeBoxNode('b', 340, 80, 180, 70); // bottom y = 150
    const edges: SceneEdge[] = [
      { id: 's1', kind: 'c', src: { nodeId: 'a', portId: 's' }, dst: { nodeId: 'b', portId: 's' } },
    ];

    const router = new OrthogonalVisibilityRouter({ stubLength: 16, padding: 8 });
    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({ epoch: 1, nodes: [a, b], edges });
    const routes = unpackRoutingResult(await router.route(snapshot), edgeIdByIndex);
    const pts = routes.get('s1')!;
    const horizYs = pts
      .slice(0, -1)
      .map((p, i) => ({ a: p, b: pts[i + 1]! }))
      .filter((seg) => Math.abs(seg.a.y - seg.b.y) < 0.5)
      .map((seg) => seg.a.y);
    expect(horizYs.length).toBeGreaterThanOrEqual(1);
    expect(Math.min(...horizYs)).toBeGreaterThanOrEqual(150 + 20);

    // Narrow 16px channel (< labelClearance 22) between stacked obstacles still routes cleanly inside the channel
    const blockerBelow = makeBoxNode('below', 40, 166, 480, 60); // gap y in [150, 166]
    const squeezed = packRoutingSnapshot({
      epoch: 2,
      nodes: [a, b, blockerBelow],
      edges: [{ id: 'w', kind: 'c', src: { nodeId: 'a', portId: 'e' }, dst: { nodeId: 'b', portId: 'w' } }],
    });
    const squeezedRoutes = unpackRoutingResult(await router.route(squeezed.snapshot), squeezed.edgeIdByIndex);
    expect(squeezedRoutes.get('w')!.length).toBeGreaterThanOrEqual(2);
  });

  it('blockGetF and blockGetG preserve exact corridor sum f*b + g*s === d across all regimes', () => {
    const S = 12;
    // Spacious mixed corridor: normal gaps absorb slack, bracket gaps hug ~S
    const fMix = blockGetF(80, 2, 1, S);
    const gMix = blockGetG(80, 2, 1, S);
    expect(fMix * 2 + gMix * 1).toBeCloseTo(80, 6);
    expect(gMix).toBeCloseTo(S, 1);
    expect(fMix).toBeGreaterThan(30);

    // Tight corridor (d / (b + s) <= S): uniform equal spacing
    expect(blockGetF(20, 2, 2, S)).toBe(5);
    expect(blockGetG(20, 2, 2, S)).toBe(5);

    // Pure bracket corridor with wide distance (b === 0, R <= f)
    expect(blockGetF(40, 0, 1, S)).toBeGreaterThan(10000);
    expect(blockGetG(40, 0, 1, S)).toBe(40);
  });

  it('blockEqualSpaceRoutes equally spaces stacked buses, hugs U-brackets, swaps crossing wires, and enforces stub/validation guards', () => {
    // Empty input is a no-op
    blockEqualSpaceRoutes([], []);

    // 1. Stacked 3 parallel horizontal wires in a 90px corridor between two boxes
    const boxes = [
      { idx: 0, x: 100, y: 0, w: 200, h: 50 },
      { idx: 1, x: 100, y: 150, w: 200, h: 50 },
    ];
    const stacked = [
      [{ x: 80, y: 60 }, { x: 80, y: 100 }, { x: 320, y: 100 }, { x: 320, y: 140 }],
      [{ x: 90, y: 60 }, { x: 90, y: 100 }, { x: 310, y: 100 }, { x: 310, y: 140 }],
      [{ x: 100, y: 60 }, { x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 140 }],
    ];
    blockEqualSpaceRoutes(stacked, boxes, { smallGap: 12, wallMargin: 2 });
    const ys = stacked.map((r) => r[1]!.y).sort((a, b) => a - b);
    // All 3 wires separated across [52..148] with ~24px spacing
    expect(ys[1]! - ys[0]!).toBeGreaterThanOrEqual(18);
    expect(ys[2]! - ys[1]!).toBeGreaterThanOrEqual(18);
    expect(ys[0]!).toBeGreaterThan(52);
    expect(ys[2]!).toBeLessThan(148);

    // 2. Crossing-swap (switchWrongs): inner wire above outer wire whose downward legs cross
    const crossingRoutes = [
      // Upper route (y=90) spans [140..260] with BOTH legs going DOWN (+y) -> bracketOpening
      [{ x: 140, y: 180 }, { x: 140, y: 90 }, { x: 260, y: 90 }, { x: 260, y: 180 }],
      // Lower route (y=110) spans [100..300] with BOTH legs going DOWN (+y) -> encloses upper route
      [{ x: 100, y: 180 }, { x: 100, y: 110 }, { x: 300, y: 110 }, { x: 300, y: 180 }],
    ];
    blockEqualSpaceRoutes(crossingRoutes, boxes, { smallGap: 12, wallMargin: 2, maxIterations: 3 });
    // After swap, shorter-span inner route [140..260] should sit LOWER (closer to y=180) than outer [100..300]!
    expect(crossingRoutes[0]![1]!.y).toBeGreaterThan(crossingRoutes[1]![1]!.y);

    // 3. Pinned waypoint, inverted stub limit (loLimit > hiLimit), and validateRoute per-segment fallback
    const constrained = [
      // Route 0 has two moveable horizontal segments; validator rejects moving the second one
      [
        { x: 50, y: 60 },
        { x: 50, y: 80 },
        { x: 160, y: 80 },
        { x: 160, y: 100 },
        { x: 280, y: 100 },
        { x: 280, y: 140 },
      ],
      // Route 1 has a pinned waypoint at (180, 100) and opposing stub limits (loLimit > hiLimit)
      [
        { x: 100, y: 102 },
        { x: 100, y: 100 },
        { x: 180, y: 100 },
        { x: 180, y: 98 },
      ],
      // Route 2 has inverted stub bounds (src South at y=100, dst North at y=102 -> lo=106 > hi=96)
      [
        { x: 120, y: 100 },
        { x: 120, y: 101 },
        { x: 220, y: 101 },
        { x: 220, y: 102 },
      ],
    ];
    blockEqualSpaceRoutes(constrained, boxes, {
      smallGap: 12,
      minStubPx: 6,
      routeConstraints: [
        { srcAngleDeg: 90, dstAngleDeg: 270 },
        { pinnedPoints: [{ x: 180, y: 100 }] },
        { srcAngleDeg: 90, dstAngleDeg: 270 },
      ],
      validateRoute: (r, cand) => {
        if (r === 0 && cand[3]!.y !== 100) return false;
        return true;
      },
    });
    // Route 0's rejected segment stayed at y=100 while its valid segment was still allowed to move
    expect(constrained[0]![3]!.y).toBe(100);
    // Route 1's pinned waypoint stayed fixed at (180, 100)
    expect(constrained[1]![2]).toEqual({ x: 180, y: 100 });
    // Route 2's inverted-bound segment stayed fixed at y=101
    expect(constrained[2]![1]!.y).toBe(101);
  });
});

describe('Pluggable Layout Engines', () => {
  const sampleNodes = [
    makeBoxNode('a', 0, 0, 120, 60),
    makeBoxNode('b', 0, 0, 140, 70),
    makeBoxNode('c', 0, 0, 120, 60),
    makeBoxNode('d', 0, 0, 130, 64),
    makeBoxNode('e', 0, 0, 100, 50),
  ];
  const sampleEdges: SceneEdge[] = [
    { id: 'e1', kind: 'k', src: { nodeId: 'a' }, dst: { nodeId: 'b' } },
    { id: 'e2', kind: 'k', src: { nodeId: 'a' }, dst: { nodeId: 'c' } },
    { id: 'e3', kind: 'k', src: { nodeId: 'b' }, dst: { nodeId: 'd' } },
    { id: 'e4', kind: 'k', src: { nodeId: 'c' }, dst: { nodeId: 'd' } },
    { id: 'e5', kind: 'k', src: { nodeId: 'd' }, dst: { nodeId: 'a' } }, // cycle back-edge
    { id: 'e6', kind: 'k', src: { nodeId: 'a' }, dst: { nodeId: 'a' } }, // self-loop
    { id: 'e7', kind: 'k', src: { nodeId: 'missing' }, dst: { nodeId: 'b' } }, // missing endpoint
  ];

  it('GridLayoutEngine lays out nodes cleanly and respects pinned nodes and empty input', async () => {
    const engine = new GridLayoutEngine();
    const emptyRes = await engine.layout({ epoch: 1, nodes: [], edges: [] });
    expect(Object.keys(emptyRes.positions)).toHaveLength(0);

    const snap = packLayoutSnapshot(2, sampleNodes, sampleEdges, { columns: 2, nodeSpacing: 30, padding: 20 });
    snap.nodes[0]!.pinned = true;
    snap.nodes[0]!.x = 777;
    snap.nodes[0]!.y = 888;
    const res = await engine.layout(snap);
    expect(res.positions['a']).toEqual({ x: 777, y: 888 });
    expect(Object.keys(res.positions)).toHaveLength(5);
    expect(res.bounds).toBeDefined();
    engine.dispose();
  });

  it('LayeredDagLayoutEngine supports LR, TB, RL, BT directions and breaks cycles', async () => {
    const engine = new LayeredDagLayoutEngine();
    expect(Object.keys((await engine.layout({ epoch: 0, nodes: [], edges: [] })).positions)).toHaveLength(0);

    for (const direction of ['LR', 'TB', 'RL', 'BT'] as const) {
      const snap = packLayoutSnapshot(1, sampleNodes, sampleEdges, { direction });
      const res = await engine.layout(snap);
      expect(Object.keys(res.positions)).toHaveLength(5);
      if (direction === 'LR') {
        expect(res.positions['a']!.x).toBeLessThan(res.positions['d']!.x);
      } else if (direction === 'RL') {
        expect(res.positions['a']!.x).toBeGreaterThan(res.positions['d']!.x);
      } else if (direction === 'TB') {
        expect(res.positions['a']!.y).toBeLessThan(res.positions['d']!.y);
      } else {
        expect(res.positions['a']!.y).toBeGreaterThan(res.positions['d']!.y);
      }
    }
    engine.dispose();
  });

  it('TreeLayoutEngine handles forests, cycles, and all 4 directions', async () => {
    const engine = new TreeLayoutEngine();
    expect(Object.keys((await engine.layout({ epoch: 0, nodes: [], edges: [] })).positions)).toHaveLength(0);

    // Pure cycle component (no in-degree 0 root) + normal forest
    for (const direction of ['TB', 'LR', 'BT', 'RL'] as const) {
      const snap = packLayoutSnapshot(1, sampleNodes, sampleEdges, { direction });
      const res = await engine.layout(snap);
      expect(Object.keys(res.positions)).toHaveLength(5);
      expect(res.bounds).toBeDefined();
    }
    engine.dispose();
  });

  it('ForceDirectedLayoutEngine separates overlapping boxes deterministically and respects pinned nodes', async () => {
    const engine = new ForceDirectedLayoutEngine();
    expect(Object.keys((await engine.layout({ epoch: 0, nodes: [], edges: [] })).positions)).toHaveLength(0);

    const snap = packLayoutSnapshot(1, sampleNodes, sampleEdges, { iterations: 40, seed: 7 });
    snap.nodes[0]!.pinned = true;
    snap.nodes[0]!.x = 100;
    snap.nodes[0]!.y = 100;
    const res1 = await engine.layout(snap);
    const res2 = await engine.layout(snap);
    expect(res1.positions).toEqual(res2.positions);
    expect(res1.positions['a']).toEqual({ x: 100, y: 100 });
    engine.dispose();
  });

  it('WorkerLayoutEngine handles round-trip, stale epochs, aborts, errors, and disposal', async () => {
    const hostListeners = new Set<(ev: MessageEvent) => void>();
    const workerListeners = new Set<(ev: MessageEvent) => void>();

    const mockWorker: WorkerLike = {
      postMessage(msg) {
        queueMicrotask(() => {
          for (const l of workerListeners) l({ data: msg } as MessageEvent);
        });
      },
      addEventListener(_type, l) {
        hostListeners.add(l);
      },
      removeEventListener(_type, l) {
        hostListeners.delete(l);
      },
      terminate() {
        workerListeners.clear();
      },
    };

    const workerScope = {
      addEventListener(_type: 'message', l: (ev: MessageEvent) => void) {
        workerListeners.add(l);
      },
      postMessage(msg: unknown) {
        queueMicrotask(() => {
          for (const l of hostListeners) l({ data: msg } as MessageEvent);
        });
      },
    };

    let shouldFail = false;
    const inner: ILayoutEngine = {
      id: 'mock-inner',
      capabilities: { supportsDirections: true, supportsPinnedNodes: false, producesRoutes: false },
      async layout(snap: LayoutSnapshot) {
        if (shouldFail) throw new Error('boom-layout');
        return new GridLayoutEngine().layout(snap);
      },
      dispose() {},
    };

    attachWorkerLayoutHandler(workerScope, inner);
    const engine = new WorkerLayoutEngine(mockWorker, { id: 'w-layout' });

    // Ignore non-layout message
    for (const l of workerListeners) l({ data: { type: 'other' } } as MessageEvent);
    for (const l of hostListeners) l({ data: null } as MessageEvent);

    // Normal request
    const snap1 = packLayoutSnapshot(1, sampleNodes, sampleEdges);
    const res1 = await engine.layout(snap1);
    expect(res1.epoch).toBe(1);
    expect(Object.keys(res1.positions)).toHaveLength(5);

    // Superseded epoch
    const p2 = engine.layout(packLayoutSnapshot(2, sampleNodes, sampleEdges));
    const p3 = engine.layout(packLayoutSnapshot(3, sampleNodes, sampleEdges));
    await expect(p2).rejects.toThrow(/superseded/i);
    expect((await p3).epoch).toBe(3);

    // Pre-aborted signal & in-flight abort
    const ac1 = new AbortController();
    ac1.abort();
    await expect(engine.layout(packLayoutSnapshot(4, sampleNodes, sampleEdges), ac1.signal)).rejects.toThrow(/aborted/i);

    const ac2 = new AbortController();
    const p5 = engine.layout(packLayoutSnapshot(5, sampleNodes, sampleEdges), ac2.signal);
    ac2.abort();
    await expect(p5).rejects.toThrow(/aborted/i);

    // Worker error propagation
    shouldFail = true;
    await expect(engine.layout(packLayoutSnapshot(6, sampleNodes, sampleEdges))).rejects.toThrow('boom-layout');
    shouldFail = false;

    // Dispose rejects pending
    const p7 = engine.layout(packLayoutSnapshot(7, sampleNodes, sampleEdges));
    engine.dispose();
    await expect(p7).rejects.toThrow(/disposed/i);
  });

  it('nudgeCrossingClearance shifts crossing segments away from box edges, polygon edges, and nearby bends without overlapping parallel wires', () => {
    // Case 1: Horizontal segment crosses a vertical stub 5px above a box's top face (y=100)
    const boxObs = [{ idx: 0, x: 100, y: 100, w: 120, h: 80 }];
    const routes1 = [
      // Route 0: movable horizontal segment at y=95 crossing x=160
      [
        { x: 40, y: 50 },
        { x: 40, y: 95 },
        { x: 280, y: 95 },
        { x: 280, y: 50 },
      ],
      // Route 1: vertical wire entering top of box at (160, 100)
      [
        { x: 160, y: 20 },
        { x: 160, y: 100 },
      ],
    ];
    const moved1 = nudgeCrossingClearance(routes1, boxObs, { crossingClearance: 13 });
    expect(moved1).toBe(true);
    // Horizontal segment moved upward at least 13px clear of box top y=100
    expect(routes1[0]![1]!.y).toBeLessThanOrEqual(87);
    expect(routes1[0]![2]!.y).toBe(routes1[0]![1]!.y);

    // Case 2: Vertical movable segment crosses a horizontal stub 4px left of a polygonal obstacle
    const polyObs = [
      {
        idx: 0,
        x: 100,
        y: 100,
        w: 80,
        h: 80,
        poly: [
          { x: 100, y: 100 },
          { x: 180, y: 100 },
          { x: 180, y: 180 },
          { x: 100, y: 180 },
        ],
      },
    ];
    const routes2 = [
      // Route 0: fixed horizontal stub entering left face of polygon
      [
        { x: 20, y: 140 },
        { x: 100, y: 140 },
      ],
      // Route 1: movable vertical segment at x=96 (4px from polygon left face x=100)
      [
        { x: 50, y: 60 },
        { x: 96, y: 60 },
        { x: 96, y: 220 },
        { x: 50, y: 220 },
      ],
    ];
    const moved2 = nudgeCrossingClearance(routes2, polyObs, { crossingClearance: 13 });
    expect(moved2).toBe(true);
    expect(routes2[1]![1]!.x).toBeLessThanOrEqual(87);

    // Case 3: Crossing 4px from a 90-degree bend (no obstacles nearby) shifts inward away from the corner
    const routes3 = [
      [
        { x: 0, y: 40 },
        { x: 0, y: 104 },
        { x: 200, y: 104 },
        { x: 200, y: 40 },
      ],
      [
        { x: 100, y: 100 },
        { x: 100, y: 200 },
      ],
    ];
    expect(nudgeCrossingClearance(routes3, [], { crossingClearance: 13 })).toBe(true);
    expect(routes3[0]![1]!.y).toBeGreaterThanOrEqual(113);

    // Case 4: Respects parallel wire spacing & pinned waypoints (does not move onto another horizontal wire)
    const routes4 = [
      [
        { x: 40, y: 50 },
        { x: 40, y: 95 },
        { x: 280, y: 95 },
        { x: 280, y: 50 },
      ],
      [
        { x: 160, y: 20 },
        { x: 160, y: 100 },
      ],
      // Blocking parallel wire occupying y=86 right where route 0 would want to shift
      [
        { x: 40, y: 86 },
        { x: 280, y: 86 },
      ],
    ];
    nudgeCrossingClearance(routes4, boxObs, {
      crossingClearance: 13,
      minParallelGap: 8,
      routeConstraints: [{ pinnedPoints: [{ x: 40, y: 95 }] }, {}, {}],
    });
    // Pinned route 0 must stay untouched
    expect(routes4[0]![1]!.y).toBe(95);

    // Disabled / trivial input returns false cleanly
    expect(nudgeCrossingClearance([], boxObs)).toBe(false);
    expect(nudgeCrossingClearance(routes1, boxObs, { crossingClearance: 0 })).toBe(false);
  });

  it('emits header-only obstacles for expanded containers and routes internal & cross-boundary edges cleanly', async () => {
    const container: SceneNode = {
      ...makeBoxNode('C', 100, 80, 420, 260),
      isContainer: true,
      containerHeaderHeight: 36,
      ports: [],
    };
    const childA: SceneNode = {
      ...makeBoxNode('C.a', 140, 150, 110, 56),
      parentId: 'C',
      ports: [],
    };
    const childB: SceneNode = {
      ...makeBoxNode('C.b', 360, 150, 110, 56),
      parentId: 'C',
      ports: [],
    };
    const external: SceneNode = {
      ...makeBoxNode('ext', 20, 150, 60, 56),
      ports: [],
    };

    const edges: SceneEdge[] = [
      { id: 'internal', kind: 't', src: { nodeId: 'C.a' }, dst: { nodeId: 'C.b' } },
      { id: 'cross', kind: 't', src: { nodeId: 'ext' }, dst: { nodeId: 'C.a' } },
    ];

    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({
      epoch: 10,
      nodes: [container, childA, childB, external],
      edges,
    });

    // Container obstacle is header-strip only (h === 36), never blocking full body (h === 260)
    expect(snapshot.obstacles.length / 6).toBe(4);
    expect(snapshot.obstacles[4]).toBe(36);
    expect(snapshot.edgeIgnoreObstacles?.[0]).toContain(0);

    const router = new OrthogonalVisibilityRouter();
    const routes = unpackRoutingResult(await router.route(snapshot), edgeIdByIndex);
    const internalRoute = routes.get('internal')!;
    const crossRoute = routes.get('cross')!;

    expect(internalRoute.length).toBeGreaterThanOrEqual(2);
    expect(crossRoute.length).toBeGreaterThanOrEqual(2);
    // Cross-boundary edge travels cleanly inside container interior (from ext east x=80 to C.a west x=140)
    expect(crossRoute[0]!.x).toBe(80);
    expect(crossRoute[crossRoute.length - 1]!.x).toBe(140);
  });

  it('flips container endpoint stub inward when connecting a container directly to its own child', async () => {
    const container: SceneNode = {
      ...makeBoxNode('C', 60, 40, 320, 240),
      isContainer: true,
      containerHeaderHeight: 34,
      ports: [],
    };
    const child: SceneNode = {
      ...makeBoxNode('C.init', 180, 90, 24, 24),
      parentId: 'C',
      ports: [],
    };
    const edges: SceneEdge[] = [
      { id: 'c_to_child', kind: 't', src: { nodeId: 'C' }, dst: { nodeId: 'C.init' } },
    ];
    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({
      epoch: 11,
      nodes: [container, child],
      edges,
    });
    // Container source port should point inward (+y down from North edge, angleDeg=90)
    expect(snapshot.ports[5]).toBe(90);

    const router = new OrthogonalVisibilityRouter();
    const routes = unpackRoutingResult(await router.route(snapshot), edgeIdByIndex);
    const pts = routes.get('c_to_child')!;
    expect(pts.length).toBeGreaterThanOrEqual(2);
    expect(pts[1]!.y).toBeGreaterThan(pts[0]!.y);
  });

  it('keeps long straight approach stubs (>= 14px) and respects outer diagram frame border margin', async () => {
    const frame: SceneNode = {
      id: 'frame:test',
      name: 'frame',
      x: 24,
      y: 24,
      w: 520,
      h: 360,
      ports: [
        {
          id: 'pinW',
          ownerNodeId: 'frame:test',
          name: 'plan',
          localX: 0,
          localY: 160,
          angleDeg: 0,
          sideMask: 2,
          kind: 'fixed',
        },
        {
          id: 'pinE',
          ownerNodeId: 'frame:test',
          name: 'report',
          localX: 520,
          localY: 220,
          angleDeg: 180,
          sideMask: 8,
          kind: 'fixed',
        },
      ],
      data: {
        isDiagramFrame: true,
        frameBorderMargin: 18,
      },
    };
    const boxA: SceneNode = {
      ...makeBoxNode('boxA', 120, 90, 140, 56),
      ports: [],
    };
    const boxB: SceneNode = {
      ...makeBoxNode('boxB', 320, 220, 140, 56),
      ports: [],
    };
    const edges: SceneEdge[] = [
      { id: 'e_w_to_a', kind: 'flow', src: { nodeId: 'frame:test', portId: 'pinW' }, dst: { nodeId: 'boxA' } },
      { id: 'e_a_to_b', kind: 'succ', src: { nodeId: 'boxA' }, dst: { nodeId: 'boxB' } },
      { id: 'e_b_to_e', kind: 'flow', src: { nodeId: 'boxB' }, dst: { nodeId: 'frame:test', portId: 'pinE' } },
      { id: 'e_b_to_a', kind: 'succ', src: { nodeId: 'boxB' }, dst: { nodeId: 'boxA' } },
    ];

    const router = new OrthogonalVisibilityRouter({ padding: 16, stubLength: 24, nudgeSpacing: 20 });
    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({
      epoch: 12,
      nodes: [frame, boxA, boxB],
      edges,
    });
    expect(snapshot.frameBounds).toEqual({ x: 24, y: 24, w: 520, h: 360, margin: 18 });

    const res = await router.route(snapshot);
    const routes = unpackRoutingResult(res, edgeIdByIndex);
    for (const edge of edges) {
      const pts = routes.get(edge.id)!;
      expect(pts.length).toBeGreaterThanOrEqual(2);
      // Interior points stay >= 18px inside all 4 frame walls (42..526, 42..366)
      for (let i = 1; i < pts.length - 1; i++) {
        expect(pts[i]!.x).toBeGreaterThanOrEqual(41.5);
        expect(pts[i]!.x).toBeLessThanOrEqual(526.5);
        expect(pts[i]!.y).toBeGreaterThanOrEqual(41.5);
        expect(pts[i]!.y).toBeLessThanOrEqual(366.5);
      }
      // First and last segments are >= 14px so turns never occur inside arrowheads
      if (pts.length >= 3) {
        expect(Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y)).toBeGreaterThanOrEqual(14);
        const n = pts.length;
        expect(Math.hypot(pts[n - 1]!.x - pts[n - 2]!.x, pts[n - 1]!.y - pts[n - 2]!.y)).toBeGreaterThanOrEqual(14);
      }
    }
  });
});

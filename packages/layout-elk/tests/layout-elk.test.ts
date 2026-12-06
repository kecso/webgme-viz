import { describe, expect, it } from 'vitest';
import { SideMask, type SceneEdge, type SceneNode } from '@webgme-viz/diagram-core';
import {
  OrthogonalVisibilityRouter,
  packLayoutSnapshot,
  packRoutingSnapshot,
  unpackRoutingResult,
} from '@webgme-viz/routing-core';
import { ElkLayoutEngine } from '../src/index.js';

function makeNode(
  id: string,
  opts: Partial<SceneNode> = {},
): SceneNode {
  return {
    id,
    name: id,
    displayName: id,
    x: 0,
    y: 0,
    w: 120,
    h: 60,
    ports: [],
    ...opts,
  };
}

describe('ElkLayoutEngine', () => {
  it('lays out a flat port-connected graph deterministically across directions', async () => {
    const engine = new ElkLayoutEngine();
    expect(engine.id).toBe('elk-layered');
    expect(engine.capabilities).toEqual({
      supportsDirections: true,
      supportsPinnedNodes: true,
      producesRoutes: false,
    });

    const empty = await engine.layout({ epoch: 1, nodes: [], edges: [] });
    expect(empty.positions).toEqual({});

    const nodes: SceneNode[] = [
      makeNode('b', {
        ports: [
          {
            id: 'in',
            ownerNodeId: 'b',
            name: 'in',
            localX: 0,
            localY: 30,
            angleDeg: 180,
            sideMask: SideMask.W,
            kind: 'fixed',
          },
        ],
        data: { layoutOrderIndex: 2 },
      }),
      makeNode('a', {
        ports: [
          {
            id: 'out',
            ownerNodeId: 'a',
            name: 'out',
            localX: 120,
            localY: 30,
            angleDeg: 0,
            sideMask: SideMask.E,
            kind: 'fixed',
          },
        ],
        data: { layoutOrderIndex: 1 },
      }),
    ];
    const edges: SceneEdge[] = [
      {
        id: 'e1',
        kind: 'signal',
        src: { nodeId: 'a', portId: 'out' },
        dst: { nodeId: 'b', portId: 'in' },
      },
    ];

    const lrSnap = packLayoutSnapshot(2, nodes, edges, { direction: 'LR', padding: 30 });
    const lrRes = await engine.layout(lrSnap);
    expect(lrRes.positions['a']!.x).toBeLessThan(lrRes.positions['b']!.x);
    expect(lrRes.bounds).toBeDefined();

    const tbSnap = packLayoutSnapshot(3, nodes, edges, { direction: 'TB' });
    const tbRes = await engine.layout(tbSnap);
    expect(tbRes.positions['a']!.y).toBeLessThan(tbRes.positions['b']!.y);

    engine.dispose();
  });

  it('honors partition hints, pinned node overrides, and aborts cleanly', async () => {
    const engine = new ElkLayoutEngine();
    const nodes: SceneNode[] = [
      makeNode('p1', { x: 15, y: 25, data: { layoutPinned: true, layoutPartition: 0 } }),
      makeNode('n2', { data: { layoutPartition: 1 } }),
      makeNode('n3', { data: { layoutPartition: 0 } }),
    ];
    const edges: SceneEdge[] = [
      { id: 'e_missing', kind: 'assoc', src: { nodeId: 'p1' }, dst: { nodeId: 'ghost' } },
      { id: 'e1', kind: 'assoc', src: { nodeId: 'n3' }, dst: { nodeId: 'n2' } },
    ];
    const snap = packLayoutSnapshot(4, nodes, edges, { direction: 'LR' });
    const res = await engine.layout(snap);
    expect(res.positions['p1']).toEqual({ x: 15, y: 25 });
    expect(res.positions['n3']!.x).toBeLessThan(res.positions['n2']!.x);

    const abort = new AbortController();
    abort.abort();
    await expect(engine.layout(snap, abort.signal)).rejects.toThrow('aborted');
  });

  it('places top-left corner nodes outside ELK and pushes flow nodes below without overlap', async () => {
    const engine = new ElkLayoutEngine();
    const nodes: SceneNode[] = [
      makeNode('note_corner', { w: 220, h: 95, data: { layoutCorner: 'top-left' } }),
      makeNode('n1', { w: 140, h: 70 }),
      makeNode('n2', { w: 140, h: 70 }),
    ];
    const edges: SceneEdge[] = [{ id: 'e1', kind: 'flow', src: { nodeId: 'n1' }, dst: { nodeId: 'n2' } }];
    const snap = packLayoutSnapshot(5, nodes, edges, { direction: 'LR', padding: 30, nodeSpacing: 50 });
    const res = await engine.layout(snap);

    expect(res.positions['note_corner']).toEqual({ x: 30, y: 30 });
    const cornerBottom = 30 + 95;
    expect(res.positions['n1']!.y).toBeGreaterThanOrEqual(cornerBottom + 24);
    expect(res.positions['n2']!.y).toBeGreaterThanOrEqual(cornerBottom + 24);
    expect(res.positions['n1']!.x).toBeLessThan(res.positions['n2']!.x);
  });

  it('sizes diagram frame around inner nodes, positions boundary ports, and routes inward cleanly', async () => {
    const engine = new ElkLayoutEngine();
    const frameNode = makeNode('frame', {
      w: 220,
      h: 120,
      ports: [
        {
          id: 'pIn',
          ownerNodeId: 'frame',
          name: 'pIn',
          localX: 0,
          localY: 90,
          angleDeg: 0,
          sideMask: SideMask.E,
          kind: 'fixed',
          data: { frameSide: 'W', shape: 'square' },
        },
        {
          id: 'pOut',
          ownerNodeId: 'frame',
          name: 'pOut',
          localX: 220,
          localY: 90,
          angleDeg: 180,
          sideMask: SideMask.W,
          kind: 'fixed',
          data: { frameSide: 'E', shape: 'square' },
        },
      ],
      data: {
        isDiagramFrame: true,
        framePadding: 36,
        frameInset: { w: 180, h: 64 },
      },
    });
    const innerA = makeNode('innerA', {
      w: 140,
      h: 70,
      ports: [
        {
          id: 'aIn',
          ownerNodeId: 'innerA',
          name: 'aIn',
          localX: 0,
          localY: 35,
          angleDeg: 180,
          sideMask: SideMask.W,
          kind: 'fixed',
        },
      ],
    });
    const innerB = makeNode('innerB', {
      w: 140,
      h: 70,
      ports: [
        {
          id: 'bOut',
          ownerNodeId: 'innerB',
          name: 'bOut',
          localX: 140,
          localY: 35,
          angleDeg: 0,
          sideMask: SideMask.E,
          kind: 'fixed',
        },
      ],
    });
    const edges: SceneEdge[] = [
      { id: 'e_in', kind: 'flow', src: { nodeId: 'frame', portId: 'pIn' }, dst: { nodeId: 'innerA', portId: 'aIn' } },
      { id: 'e_mid', kind: 'flow', src: { nodeId: 'innerA' }, dst: { nodeId: 'innerB' } },
      { id: 'e_out', kind: 'flow', src: { nodeId: 'innerB', portId: 'bOut' }, dst: { nodeId: 'frame', portId: 'pOut' } },
    ];
    const nodes: SceneNode[] = [frameNode, innerA, innerB];
    const snap = packLayoutSnapshot(6, nodes, edges, { direction: 'LR', padding: 30, nodeSpacing: 40 });
    const res = await engine.layout(snap);

    const fPos = res.positions['frame']!;
    const fSize = res.sizes!['frame']!;
    expect(fPos).toEqual({ x: 30, y: 30 });
    expect(fSize.w).toBeGreaterThan(220);
    expect(fSize.h).toBeGreaterThan(150);

    // Inner nodes pushed below the 64px top-left inset & padded inside frame
    for (const inner of [innerA, innerB]) {
      const p = res.positions[inner.id]!;
      inner.x = p.x;
      inner.y = p.y;
      expect(p.x).toBeGreaterThanOrEqual(fPos.x + 36);
      expect(p.y).toBeGreaterThanOrEqual(fPos.y + 64 + 24);
      expect(p.x + inner.w).toBeLessThanOrEqual(fPos.x + fSize.w - 36);
      expect(p.y + inner.h).toBeLessThanOrEqual(fPos.y + fSize.h - 36);
    }

    frameNode.x = fPos.x;
    frameNode.y = fPos.y;
    frameNode.w = fSize.w;
    frameNode.h = fSize.h;
    const pPos = res.portPositions!['frame']!;
    expect(pPos['pIn']!.localX).toBe(0);
    expect(pPos['pIn']!.localY).toBeGreaterThan(64);
    expect(pPos['pIn']!.angleDeg).toBe(0);
    expect(pPos['pOut']!.localX).toBe(fSize.w);
    expect(pPos['pOut']!.angleDeg).toBe(180);

    for (const port of frameNode.ports) {
      Object.assign(port, pPos[port.id]!);
    }

    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({ epoch: 6, nodes, edges });
    // Frame outer box is omitted as obstacle; only the 180x64 upper-left inset + innerA + innerB = 3 obstacles
    expect(snapshot.obstacles.length / 6).toBe(3);

    const router = new OrthogonalVisibilityRouter();
    const routes = unpackRoutingResult(await router.route(snapshot), edgeIdByIndex);
    const inRoute = routes.get('e_in');
    const outRoute = routes.get('e_out');
    expect(inRoute && inRoute.length >= 2).toBe(true);
    expect(outRoute && outRoute.length >= 2).toBe(true);
    // Inward stub goes right from frame's West border into innerA
    expect(inRoute![1]!.x).toBeGreaterThan(inRoute![0]!.x);
    // Inward stub from East frame border goes left toward innerB
    expect(outRoute![outRoute!.length - 2]!.x).toBeLessThan(outRoute![outRoute!.length - 1]!.x);
  });

  it('supports dual-corner frame insets (top-left + top-right) and empty-interior frames with boundary ports', async () => {
    const engine = new ElkLayoutEngine();
    const emptyFrame = makeNode('leafFrame', {
      w: 220,
      h: 120,
      ports: [
        {
          id: 'wPort',
          ownerNodeId: 'leafFrame',
          name: 'wPort',
          localX: 0,
          localY: 60,
          angleDeg: 0,
          sideMask: SideMask.E,
          kind: 'fixed',
          data: { frameSide: 'W', shape: 'square' },
        },
        {
          id: 'ePort',
          ownerNodeId: 'leafFrame',
          name: 'ePort',
          localX: 220,
          localY: 60,
          angleDeg: 180,
          sideMask: SideMask.W,
          kind: 'fixed',
          data: { frameSide: 'E', shape: 'square' },
        },
      ],
      data: {
        isDiagramFrame: true,
        framePadding: 36,
        frameInset: { w: 200, h: 24 },
        frameTopRightInset: { w: 170, h: 68 },
      },
    });
    const snap = packLayoutSnapshot(7, [emptyFrame], [], { direction: 'LR', padding: 28 });
    const res = await engine.layout(snap);

    expect(res.positions['leafFrame']).toEqual({ x: 28, y: 28 });
    const sz = res.sizes!['leafFrame']!;
    expect(sz.w).toBeGreaterThanOrEqual(200 + 170 + 32);
    expect(sz.h).toBeGreaterThanOrEqual(68 + 24 + 36 + 60);
    const pPos = res.portPositions!['leafFrame']!;
    expect(pPos['wPort']!.localX).toBe(0);
    expect(pPos['wPort']!.localY).toBeGreaterThan(24);
    expect(pPos['ePort']!.localX).toBe(sz.w);
    expect(pPos['ePort']!.localY).toBeGreaterThan(68);

    emptyFrame.x = 28;
    emptyFrame.y = 28;
    emptyFrame.w = sz.w;
    emptyFrame.h = sz.h;
    const { snapshot } = packRoutingSnapshot({ epoch: 7, nodes: [emptyFrame], edges: [] });
    // Both top-left (200x24) and top-right (170x68) header insets become routing obstacles
    expect(snapshot.obstacles.length / 6).toBe(2);
    expect(snapshot.obstacles[6 + 1]).toBe(28 + sz.w - 170);
  });

  it('lays out multi-level nested compound containers with world coordinates, sizes, and enclosing frames', async () => {
    const engine = new ElkLayoutEngine();
    const nodes: SceneNode[] = [
      makeNode('frame', {
        w: 300,
        h: 220,
        data: { isDiagramFrame: true, framePadding: 32, frameInset: { w: 160, h: 28 } },
      }),
      makeNode('outer', {
        w: 160,
        h: 90,
        isContainer: true,
        containerHeaderHeight: 36,
        data: { containerPadding: 20, layoutOrderIndex: 2 },
      }),
      makeNode('inner', {
        parentId: 'outer',
        w: 130,
        h: 70,
        isContainer: true,
        containerHeaderHeight: 32,
        data: { containerPadding: 16, layoutOrderIndex: 3 },
      }),
      makeNode('leafA', {
        parentId: 'inner',
        w: 90,
        h: 44,
        data: { layoutOrderIndex: 4 },
      }),
      makeNode('leafB', {
        parentId: 'inner',
        w: 90,
        h: 44,
        data: { layoutOrderIndex: 5 },
      }),
      makeNode('extIn', {
        w: 100,
        h: 48,
        data: { layoutOrderIndex: 1 },
      }),
      makeNode('extOut', {
        w: 100,
        h: 48,
        data: { layoutOrderIndex: 6 },
      }),
    ];
    const edges: SceneEdge[] = [
      { id: 'e_enter', kind: 'transition', src: { nodeId: 'extIn' }, dst: { nodeId: 'leafA' } },
      { id: 'e_inner', kind: 'transition', src: { nodeId: 'leafA' }, dst: { nodeId: 'leafB' } },
      { id: 'e_exit', kind: 'transition', src: { nodeId: 'leafB' }, dst: { nodeId: 'extOut' } },
    ];

    const snap = packLayoutSnapshot(8, nodes, edges, { direction: 'LR', padding: 28 });
    const res = await engine.layout(snap);

    const outerPos = res.positions['outer']!;
    const outerSz = res.sizes!['outer']!;
    const innerPos = res.positions['inner']!;
    const innerSz = res.sizes!['inner']!;
    const leafAPos = res.positions['leafA']!;
    const leafBPos = res.positions['leafB']!;

    // Outer container grew to wrap inner container + header height
    expect(outerSz.w).toBeGreaterThan(160);
    expect(outerSz.h).toBeGreaterThan(90);
    expect(innerPos.x).toBeGreaterThanOrEqual(outerPos.x + 20);
    expect(innerPos.y).toBeGreaterThanOrEqual(outerPos.y + 36 + 20);
    expect(innerPos.x + innerSz.w).toBeLessThanOrEqual(outerPos.x + outerSz.w);
    expect(innerPos.y + innerSz.h).toBeLessThanOrEqual(outerPos.y + outerSz.h);

    // 3rd-level leaves sit strictly inside inner container bounds in world coordinates
    for (const lp of [leafAPos, leafBPos]) {
      expect(lp.x).toBeGreaterThanOrEqual(innerPos.x + 16);
      expect(lp.y).toBeGreaterThanOrEqual(innerPos.y + 32 + 16);
      expect(lp.x + 90).toBeLessThanOrEqual(innerPos.x + innerSz.w);
      expect(lp.y + 44).toBeLessThanOrEqual(innerPos.y + innerSz.h);
    }
    // LR layout inside inner places leafA left of leafB
    expect(leafAPos.x).toBeLessThan(leafBPos.x);

    // Enclosing diagram frame wraps grown outer container and external flow nodes
    const framePos = res.positions['frame']!;
    const frameSz = res.sizes!['frame']!;
    expect(outerPos.x).toBeGreaterThanOrEqual(framePos.x + 32);
    expect(outerPos.x + outerSz.w).toBeLessThanOrEqual(framePos.x + frameSz.w);
    expect(outerPos.y + outerSz.h).toBeLessThanOrEqual(framePos.y + frameSz.h);
  });

  it('lays out sibling compound containers with INCLUDE_CHILDREN by default and supports opt-in SEPARATE_CHILDREN', async () => {
    const engine = new ElkLayoutEngine();
    const nodes: SceneNode[] = [
      makeNode('c1', {
        w: 140,
        h: 80,
        isContainer: true,
        containerHeaderHeight: 34,
        data: { containerDirection: 'TB', containerPadding: 20 },
      }),
      makeNode('c1_a', { parentId: 'c1', w: 96, h: 42 }),
      makeNode('c1_b', { parentId: 'c1', w: 96, h: 42 }),
      makeNode('c2', {
        w: 140,
        h: 80,
        isContainer: true,
        containerHeaderHeight: 34,
        data: { containerDirection: 'TB', containerPadding: 20 },
      }),
      makeNode('c2_a', { parentId: 'c2', w: 96, h: 42 }),
    ];
    const edges: SceneEdge[] = [
      { id: 'e1', kind: 't', src: { nodeId: 'c1_a' }, dst: { nodeId: 'c1_b' } },
      { id: 'e2', kind: 't', src: { nodeId: 'c1_b' }, dst: { nodeId: 'c2_a' } },
    ];

    // Default 'include' aligns cross-boundary flow globally under root direction ('LR' / 'TB')
    const snapLR = packLayoutSnapshot(9, nodes, edges, { direction: 'LR' });
    const resLR = await engine.layout(snapLR);
    const p1 = resLR.positions['c1']!;
    const s1 = resLR.sizes!['c1']!;
    const p2 = resLR.positions['c2']!;
    const s2 = resLR.sizes!['c2']!;

    expect(resLR.positions['c1_a']!.x).toBeLessThan(resLR.positions['c1_b']!.x);
    expect(resLR.positions['c1_b']!.x).toBeLessThan(resLR.positions['c2_a']!.x);
    const disjointX = p1.x + s1.w <= p2.x || p2.x + s2.w <= p1.x;
    const disjointY = p1.y + s1.h <= p2.y || p2.y + s2.h <= p1.y;
    expect(disjointX || disjointY).toBe(true);

    const snapTB = packLayoutSnapshot(10, nodes, edges, { direction: 'TB' });
    const resTB = await engine.layout(snapTB);
    expect(resTB.positions['c1_a']!.y).toBeLessThan(resTB.positions['c1_b']!.y);
    expect(resTB.positions['c1_b']!.y).toBeLessThan(resTB.positions['c2_a']!.y);

    // Opt-in hierarchyHandling: 'separate' honors per-container direction and keeps outer order
    const separateEngine = new ElkLayoutEngine({ hierarchyHandling: 'separate' });
    const resSep = await separateEngine.layout(snapLR);
    expect(resSep.positions['c1_a']!.y).toBeLessThan(resSep.positions['c1_b']!.y);
    expect(resSep.positions['c1']!.x).toBeLessThan(resSep.positions['c2']!.x);

    const collapsedNodes: SceneNode[] = [
      makeNode('s0', { w: 120, h: 60 }),
      makeNode('s1', { w: 160, h: 80 }),
      makeNode('s2', { w: 120, h: 60 }),
      makeNode('fault', { w: 120, h: 60 }),
    ];
    const collapsedEdges: SceneEdge[] = [
      { id: 'o0', kind: 't', src: { nodeId: 's0' }, dst: { nodeId: 's1' } },
      { id: 'o1', kind: 't', src: { nodeId: 's1' }, dst: { nodeId: 's2' } },
      { id: 'o2', kind: 't', src: { nodeId: 's1' }, dst: { nodeId: 'fault' } },
      { id: 'o3', kind: 't', src: { nodeId: 'fault' }, dst: { nodeId: 's2' } },
    ];
    const expandedNodes: SceneNode[] = [
      makeNode('s0', { w: 120, h: 60 }),
      makeNode('s1', { w: 160, h: 80, isContainer: true, containerHeaderHeight: 36 }),
      makeNode('s1_a', { parentId: 's1', w: 100, h: 48 }),
      makeNode('s1_b', { parentId: 's1', w: 100, h: 48 }),
      makeNode('s2', { w: 120, h: 60 }),
      makeNode('fault', { w: 120, h: 60 }),
    ];
    const expandedEdges: SceneEdge[] = [
      { id: 'o0', kind: 't', src: { nodeId: 's0' }, dst: { nodeId: 's1' } },
      { id: 'i1', kind: 't', src: { nodeId: 's1_a' }, dst: { nodeId: 's1_b' } },
      { id: 'o1', kind: 't', src: { nodeId: 's1_b' }, dst: { nodeId: 's2' } },
      { id: 'o2', kind: 't', src: { nodeId: 's1_b' }, dst: { nodeId: 'fault' } },
      { id: 'o3', kind: 't', src: { nodeId: 'fault' }, dst: { nodeId: 's2' } },
    ];
    const resCollapsed = await separateEngine.layout(packLayoutSnapshot(11, collapsedNodes, collapsedEdges, { direction: 'LR' }));
    const resExpanded = await separateEngine.layout(packLayoutSnapshot(12, expandedNodes, expandedEdges, { direction: 'LR' }));
    expect(resExpanded.positions['s0']!.x).toBeLessThan(resExpanded.positions['s1']!.x);
    expect(resExpanded.positions['s1']!.x).toBeLessThan(resExpanded.positions['s2']!.x);
    expect(
      Math.sign(resCollapsed.positions['fault']!.y - resCollapsed.positions['s1']!.y),
    ).toBe(Math.sign(resExpanded.positions['fault']!.y - resExpanded.positions['s1']!.y));
  });

  it('snaps West/East/South ports onto resized compound container boundaries inside TB flow', async () => {
    const engine = new ElkLayoutEngine();
    const nodes: SceneNode[] = [
      makeNode('act', {
        w: 180,
        h: 120,
        isContainer: true,
        containerHeaderHeight: 36,
        data: { containerPadding: 20 },
        ports: [
          {
            id: 'inPin',
            ownerNodeId: 'act',
            name: 'plan',
            localX: 0,
            localY: 60,
            angleDeg: 180,
            sideMask: SideMask.W,
            kind: 'fixed',
          },
          {
            id: 'outPin',
            ownerNodeId: 'act',
            name: 'packet',
            localX: 180,
            localY: 60,
            angleDeg: 0,
            sideMask: SideMask.E,
            kind: 'fixed',
          },
        ],
      }),
      makeNode('step1', { parentId: 'act', w: 150, h: 52 }),
      makeNode('step2', { parentId: 'act', w: 150, h: 52 }),
    ];
    const edges: SceneEdge[] = [
      { id: 'seq', kind: 'succ', src: { nodeId: 'step1' }, dst: { nodeId: 'step2' } },
    ];
    const res = await engine.layout(packLayoutSnapshot(14, nodes, edges, { direction: 'TB' }));
    const actSize = res.sizes!['act']!;
    const actPorts = res.portPositions!['act']!;
    expect(actSize.w).toBeGreaterThan(180);
    expect(actPorts['inPin']!.localX).toBe(0);
    expect(actPorts['outPin']!.localX).toBe(actSize.w);
    expect(actPorts['inPin']!.localY).toBeGreaterThanOrEqual(52);
    expect(actPorts['outPin']!.localY).toBeLessThanOrEqual(actSize.h - 14);
    expect(res.positions['step1']!.y).toBeLessThan(res.positions['step2']!.y);
  });
});

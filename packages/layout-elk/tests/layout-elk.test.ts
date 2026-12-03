import { describe, expect, it } from 'vitest';
import { SideMask, type SceneEdge, type SceneNode } from '@webgme-viz/diagram-core';
import { packLayoutSnapshot } from '@webgme-viz/routing-core';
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
});

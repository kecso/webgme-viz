import { describe, expect, it } from 'vitest';
import { SideMask } from '@webgme-viz/diagram-core';
import {
  TERRITORY_EVENT_COMPLETE,
  TERRITORY_EVENT_LOAD,
  TERRITORY_EVENT_UPDATE,
  TerritoryController,
  WebGMEVisualizer,
  type GmeClientLike,
  type GmeNodeLike,
  type INodeScope,
  type TerritoryEvent,
  type TerritoryPatterns,
} from '../src/index.js';

function createMockNode(
  id: string,
  opts: {
    parentId?: string | null;
    name?: string;
    children?: string[];
    registry?: Record<string, unknown>;
    sets?: Record<string, string[]>;
  } = {},
): GmeNodeLike {
  return {
    getId: () => id,
    getParentId: () => opts.parentId ?? null,
    getChildrenIds: () => opts.children ?? [],
    getAttribute: (k) => (k === 'name' ? opts.name ?? id : undefined),
    getRegistry: (k) => opts.registry?.[k],
    getSetNames: () => Object.keys(opts.sets ?? {}),
    getMemberIds: (setName) => opts.sets?.[setName] ?? [],
  };
}

class MockGmeClient implements GmeClientLike {
  private nodes = new Map<string, GmeNodeLike>();
  private loadedInClient = new Set<string>();
  private callbacks = new Map<string, (events: TerritoryEvent[]) => void>();
  public updateLog: TerritoryPatterns[] = [];
  private nextId = 1;

  put(node: GmeNodeLike): void {
    this.nodes.set(node.getId(), node);
  }

  addUI(_ctx: unknown, callback: (events: TerritoryEvent[]) => void): string {
    const id = `t_${this.nextId++}`;
    this.callbacks.set(id, callback);
    return id;
  }

  removeUI(territoryId: string): void {
    this.callbacks.delete(territoryId);
  }

  updateTerritory(territoryId: string, patterns: TerritoryPatterns): void {
    this.updateLog.push(patterns);
    const cb = this.callbacks.get(territoryId);
    if (!cb) return;
    const events: TerritoryEvent[] = [];
    for (const [rootId, rule] of Object.entries(patterns)) {
      const node = this.nodes.get(rootId);
      if (node) {
        this.loadedInClient.add(rootId);
        events.push({ eid: rootId, etype: TERRITORY_EVENT_LOAD });
        if ((rule.children ?? 0) >= 1) {
          for (const cid of node.getChildrenIds()) {
            if (this.nodes.has(cid)) {
              this.loadedInClient.add(cid);
              events.push({ eid: cid, etype: TERRITORY_EVENT_LOAD });
            }
          }
        }
      }
    }
    events.push({ eid: null, etype: TERRITORY_EVENT_COMPLETE });
    cb(events);
  }

  triggerUpdate(territoryId: string, nodeId: string): void {
    const cb = this.callbacks.get(territoryId);
    cb?.([
      { eid: nodeId, etype: TERRITORY_EVENT_UPDATE },
      { eid: null, etype: TERRITORY_EVENT_COMPLETE },
    ]);
  }

  getNode(nodeId: string): GmeNodeLike | null {
    if (!this.loadedInClient.has(nodeId)) return null;
    return this.nodes.get(nodeId) ?? null;
  }
}

describe('@webgme-viz/visualizer: TerritoryController & Pluggable INodeScope', () => {
  it('handles 2-stage reactive MetaSheet pattern expansion without duplicate renders', async () => {
    const client = new MockGmeClient();
    client.put(
      createMockNode('', {
        name: 'ROOT',
        sets: { MetaSheet1: ['/m1', '/m2'] },
      }),
    );
    client.put(createMockNode('/m1', { parentId: '', name: 'Block' }));
    client.put(createMockNode('/m2', { parentId: '', name: 'Port' }));

    // A 2-stage scope: Stage 1 loads ROOT -> Stage 2 expands to all members of MetaSheet1
    const metaScope: INodeScope = {
      id: 'meta-sheet-scope',
      resolvePatterns(ctx, c) {
        const patterns: TerritoryPatterns = { '': { children: 0 } };
        const root = c.getNode('');
        const sheetName = ctx.activeTabId ?? 'MetaSheet1';
        for (const memberId of root?.getMemberIds?.(sheetName) ?? []) {
          patterns[memberId] = { children: 0 };
        }
        return patterns;
      },
      project(_ctx, c, loadedIds) {
        const nodes = Array.from(loadedIds)
          .filter((id) => id !== '')
          .map((id, i) => ({
            id,
            name: String(c.getNode(id)?.getAttribute('name') ?? id),
            displayName: String(c.getNode(id)?.getAttribute('name') ?? id),
            x: i * 200,
            y: 40,
            w: 140,
            h: 90,
            ports: [],
          }));
        return { nodes, edges: [] };
      },
      applyIntent() {},
    };

    const readyBatches: number[] = [];
    const ctrl = new TerritoryController(
      client,
      metaScope,
      { activeObjectId: '', activeTabId: 'MetaSheet1' },
      {
        onBatchReady: (b) => readyBatches.push(b.loadedIds.size),
      },
    );

    ctrl.start();
    // Allow microtask Stage-2 updateTerritory to flush
    await Promise.resolve();
    await Promise.resolve();

    // Two updateTerritory calls: Stage 1 ({ '': { children: 0 } }), Stage 2 (+ /m1, /m2)
    expect(client.updateLog.length).toBe(2);
    expect(Object.keys(client.updateLog[0]!)).toEqual(['']);
    expect(Object.keys(client.updateLog[1]!).sort()).toEqual(['', '/m1', '/m2']);
    // Only emitted ready ONCE after Stage 2 stabilized (no flicker!)
    expect(readyBatches).toEqual([3]);
    expect(ctrl.getStatus()).toBe('ready');

    ctrl.destroy();
  });

  it('orchestrates WebGMEVisualizer end-to-end with meta-aware helpers and external DnD', async () => {
    const client = new MockGmeClient();
    client.put(createMockNode('/model', { name: 'System', children: ['/model/a', '/model/b'] }));
    client.put(createMockNode('/model/a', { parentId: '/model', name: 'Producer' }));
    client.put(createMockNode('/model/b', { parentId: '/model', name: 'Consumer' }));

    const droppedActions: string[] = [];

    const scope: INodeScope = {
      id: 'model-scope',
      resolvePatterns(ctx) {
        return ctx.activeObjectId ? { [ctx.activeObjectId]: { children: 1 } } : {};
      },
      project(_ctx, c, loadedIds) {
        const nodes = ['/model/a', '/model/b']
          .filter((id) => loadedIds.has(id))
          .map((id, idx) => ({
            id,
            name: String(c.getNode(id)?.getAttribute('name')),
            displayName: String(c.getNode(id)?.getAttribute('name')),
            x: idx * 240,
            y: 50,
            w: 120,
            h: 60,
            ports: [
              {
                id: `${id}/p`,
                ownerNodeId: id,
                name: idx === 0 ? 'out' : 'in',
                localX: idx === 0 ? 120 : 0,
                localY: 30,
                angleDeg: idx === 0 ? 0 : 180,
                sideMask: idx === 0 ? SideMask.E : SideMask.W,
                kind: 'fixed' as const,
                metaType: idx === 0 ? 'OutputPort' : 'InputPort',
              },
            ],
          }));
        return {
          nodes,
          edges:
            nodes.length === 2
              ? [
                  {
                    id: '/model/conn1',
                    kind: 'signal',
                    src: { nodeId: '/model/a', portId: '/model/a/p' },
                    dst: { nodeId: '/model/b', portId: '/model/b/p' },
                  },
                ]
              : [],
        };
      },
      applyIntent() {},
      filterValidConnectionTargets(src, candidates) {
        // Only allow connecting from /model/a/p to /model/b/p
        return candidates.filter((c) => c.portId === '/model/b/p' && c.portId !== src.portId);
      },
      queryDropActions(payload, target) {
        if (target.kind === 'canvas' && payload.items.length > 0) {
          return [{ id: 'create', effect: 'DRAG_CREATE_INSTANCE', label: 'Create instance here' }];
        }
        return [];
      },
      executeDropAction(action, payload) {
        droppedActions.push(`${action.effect}:${payload.items.join(',')}`);
      },
    };

    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        id: 'model-editor',
        scope,
        capabilities: {
          allowRotation: true,
          connectToConnection: true,
          allowDragCopy: true,
          editableTabs: false,
        },
      },
      initialContext: { activeObjectId: '/model' },
    });

    viz.start();
    await new Promise((r) => setTimeout(r, 10));

    expect(viz.engine.getNodes().length).toBe(2);
    expect(viz.engine.getEdge('/model/conn1')?.routedPoints?.length).toBeGreaterThanOrEqual(2);

    // Meta-aware connection highlighting
    const draft = viz.startConnectionFrom({ nodeId: '/model/a', portId: '/model/a/p' }, { x: 140, y: 80 });
    expect(Array.from(draft.validTargetKeys)).toEqual(['/model/b::/model/b/p']);

    // Standardized cross-widget drop evaluation & execution
    const payload = { version: 1 as const, items: ['/meta/Sensor'], effects: ['DRAG_CREATE_INSTANCE' as const] };
    const fb = viz.evaluateDrop(payload, { kind: 'canvas', worldPos: { x: 100, y: 200 } });
    expect(fb.accepted).toBe(true);
    await viz.executeDrop(fb.actions[0]!, payload, { kind: 'canvas', worldPos: { x: 100, y: 200 } });
    expect(droppedActions).toEqual(['DRAG_CREATE_INSTANCE:/meta/Sensor']);

    viz.destroy();
  });
});

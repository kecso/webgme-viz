import { describe, expect, it, vi } from 'vitest';
import { SideMask } from '@webgme-viz/diagram-core';
import {
  GridLayoutEngine,
  LayeredDagLayoutEngine,
  OrthogonalManhattanRouter,
  StraightRouter,
  type ILayoutEngine,
} from '@webgme-viz/routing-core';
import {
  TERRITORY_EVENT_COMPLETE,
  TERRITORY_EVENT_INCOMPLETE,
  TERRITORY_EVENT_LOAD,
  TERRITORY_EVENT_UNLOAD,
  TERRITORY_EVENT_UPDATE,
  TerritoryController,
  WebGMEVisualizer,
  mergeTerritoryPatterns,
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
  public readOnly = false;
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

  emitRaw(territoryId: string, events: TerritoryEvent[]): void {
    this.callbacks.get(territoryId)?.(events);
  }

  getNode(nodeId: string): GmeNodeLike | null {
    if (!this.loadedInClient.has(nodeId)) return null;
    return this.nodes.get(nodeId) ?? null;
  }

  isProjectReadOnly(): boolean {
    return this.readOnly;
  }
}

describe('@webgme-viz/visualizer: TerritoryController & Pluggable INodeScope', () => {
  it('merges territory patterns taking max children depth and handles empty, incomplete, unload, and shape extra patterns', async () => {
    expect(mergeTerritoryPatterns({ '/a': { children: 1 } }, { '/a': { children: 3 }, '/b': { children: 0 } })).toEqual({
      '/a': { children: 3 },
      '/b': { children: 0 },
    });
    expect(mergeTerritoryPatterns({ '/a': { children: 1 } })).toEqual({ '/a': { children: 1 } });

    const client = new MockGmeClient();
    client.put(createMockNode('/a', { name: 'A' }));
    client.put(createMockNode('/extra', { name: 'Extra' }));

    const statuses: string[] = [];
    const batches: Array<{ loaded: number; unloaded: number }> = [];

    let returnEmpty = true;
    const scope: INodeScope = {
      id: 'dynamic-scope',
      resolvePatterns: () => (returnEmpty ? {} : { '/a': { children: 0 } }),
      project: () => ({ nodes: [], edges: [] }),
      applyIntent: () => {},
    };

    const ctrl = new TerritoryController(
      client,
      scope,
      { activeObjectId: null, activeTabId: null },
      {
        maxExpansionDepth: 2,
        shapeContributor: {
          getExtraPatterns: (loaded) => (loaded.has('/a') ? { '/extra': { children: 0 } } : {}),
        },
        onStatusChange: (s) => statuses.push(s),
        onBatchReady: (b) => batches.push({ loaded: b.loadedIds.size, unloaded: b.unloadedIds.size }),
      },
    );

    ctrl.start();
    ctrl.start(); // idempotent
    expect(ctrl.getStatus()).toBe('ready');
    expect(batches).toEqual([{ loaded: 0, unloaded: 0 }]);

    // Switch to non-empty context -> loads /a, then shapeContributor expands to /extra
    returnEmpty = false;
    ctrl.setContext({ activeObjectId: '/a' });
    await Promise.resolve();
    await Promise.resolve();

    expect(ctrl.getLoadedIds().has('/extra')).toBe(true);
    expect(Object.keys(ctrl.getActivePatterns()).sort()).toEqual(['/a', '/extra']);

    // Simulate INCOMPLETE, UPDATE, UNLOAD, empty event batches
    client.emitRaw('t_1', []);
    client.emitRaw('t_1', [{ eid: null, etype: TERRITORY_EVENT_INCOMPLETE }]);
    client.emitRaw('t_1', [
      { eid: '/a', etype: TERRITORY_EVENT_UPDATE },
      { eid: '/extra', etype: TERRITORY_EVENT_UNLOAD },
      { eid: null, etype: TERRITORY_EVENT_COMPLETE },
    ]);
    expect(batches.at(-1)?.unloaded).toBe(1);

    ctrl.refreshPatterns();
    ctrl.destroy();
    expect(ctrl.getStatus()).toBe('idle');
    expect(statuses).toContain('loading');
  });

  it('handles 2-stage reactive MetaSheet pattern expansion without duplicate renders and guards expansion depth', async () => {
    const client = new MockGmeClient();
    client.put(
      createMockNode('', {
        name: 'ROOT',
        sets: { MetaSheet1: ['/m1', '/m2'] },
      }),
    );
    client.put(createMockNode('/m1', { parentId: '', name: 'Block' }));
    client.put(createMockNode('/m2', { parentId: '', name: 'Port' }));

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
      { onBatchReady: (b) => readyBatches.push(b.loadedIds.size) },
    );

    ctrl.start();
    await Promise.resolve();
    await Promise.resolve();

    expect(client.updateLog.length).toBe(2);
    expect(Object.keys(client.updateLog[0]!)).toEqual(['']);
    expect(Object.keys(client.updateLog[1]!).sort()).toEqual(['', '/m1', '/m2']);
    expect(readyBatches).toEqual([3]);
    expect(ctrl.getStatus()).toBe('ready');

    // Runaway expansion scope stops at maxExpansionDepth
    let counter = 0;
    const runawayScope: INodeScope = {
      id: 'runaway',
      resolvePatterns: () => ({ [`/step_${counter++}`]: { children: 0 } }),
      project: () => ({ nodes: [], edges: [] }),
      applyIntent: () => {},
    };
    ctrl.setScope(runawayScope);
    client.emitRaw('t_1', [{ eid: '/x', etype: TERRITORY_EVENT_LOAD }]);
    await Promise.resolve();
    ctrl.destroy();
  });

  it('orchestrates WebGMEVisualizer end-to-end with meta-aware helpers, reconnection, tabs, routers, search, and guardrails', async () => {
    const client = new MockGmeClient();
    client.put(createMockNode('/model', { name: 'System', children: ['/model/a', '/model/b'] }));
    client.put(createMockNode('/model/a', { parentId: '/model', name: 'Producer' }));
    client.put(createMockNode('/model/b', { parentId: '/model', name: 'Consumer' }));

    const droppedActions: string[] = [];
    const appliedIntents: string[] = [];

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
          tabs: [{ id: 'All', title: 'All' }, { id: 'Tab2', title: 'Tab2' }],
          activeTabId: 'All',
        };
      },
      applyIntent(intent) {
        appliedIntents.push(intent.type);
      },
      filterValidConnectionTargets(src, candidates) {
        return candidates.filter((c) => c.portId === '/model/b/p' && c.portId !== src.portId);
      },
      filterValidReconnectionTargets(_edgeId, _end, candidates) {
        return candidates.filter((c) => c.nodeId === '/model/b');
      },
      getPossibleConnectionTypes() {
        return [{ id: '/meta/Sig', label: 'Signal' }];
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
      searchNode(node, q) {
        return node.name.toLowerCase().includes(q);
      },
      canDragNode: (id) => id === '/model/a',
      canCopyNode: (id) => id === '/model/a',
    };

    const metricsSpy = vi.fn();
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
      onRouteMetrics: metricsSpy,
    });

    viz.start();
    await new Promise((r) => setTimeout(r, 10));

    expect(viz.getFlavor().id).toBe('model-editor');
    expect(viz.getContext().activeObjectId).toBe('/model');
    expect(viz.engine.getNodes().length).toBe(2);
    expect(viz.engine.getEdge('/model/conn1')?.routedPoints?.length).toBeGreaterThanOrEqual(2);
    expect(metricsSpy).toHaveBeenCalled();

    // Hot-swap router
    viz.setRouter(new StraightRouter());
    await new Promise((r) => setTimeout(r, 5));

    // Meta-aware connection & reconnection & choices
    const draft = viz.startConnectionFrom({ nodeId: '/model/a', portId: '/model/a/p' }, { x: 140, y: 80 });
    expect(Array.from(draft.validTargetKeys)).toEqual(['/model/b::/model/b/p']);
    expect(viz.startReconnect('/model/conn1', 'dst', { x: 200, y: 80 })?.mode).toBe('reconnect-dst');
    expect(
      viz.getPossibleConnectionTypes({ nodeId: '/model/a' }, { nodeId: '/model/b' }),
    ).toEqual([{ id: '/meta/Sig', label: 'Signal' }]);

    // Search & guardrails
    expect(viz.search('prod')).toEqual(['/model/a']);
    expect(viz.canDragNode('/model/a')).toBe(true);
    expect(viz.canDragNode('/model/b')).toBe(false);
    expect(viz.canCopyNode('/model/a')).toBe(true);

    // selectTab intent updates context
    viz.engine.dispatchIntent({ type: 'selectTab', tabId: 'Tab2' });
    expect(viz.getContext().activeTabId).toBe('Tab2');
    expect(appliedIntents).toContain('selectTab');

    // Swap flavor with allowDragCopy: true and minimal scope (default hooks)
    viz.setFlavor({
      id: 'minimal',
      scope: {
        id: 'min',
        resolvePatterns: () => ({}),
        project: () => ({ nodes: [], edges: [] }),
        applyIntent: () => {},
      },
      capabilities: {
        allowRotation: false,
        connectToConnection: false,
        allowDragCopy: true,
        editableTabs: false,
      },
    });
    expect(viz.canCopyNode('/model/a')).toBe(true);
    expect(viz.canDragNode('/model/a')).toBe(true);
    expect(viz.startConnectionFrom({ nodeId: '/a' }, { x: 0, y: 0 }).mode).toBe('create');
    expect(viz.startReconnect('/missing', 'src', { x: 0, y: 0 })).toBeNull();
    viz.engine.readOnly = true;
    expect(viz.canDragNode('/model/a')).toBe(false);
    expect(viz.getPossibleConnectionTypes({ nodeId: '/a' }, { nodeId: '/b' })).toEqual([]);
    expect(viz.evaluateDrop({ version: 1, items: ['/x'], effects: ['DRAG_COPY'] }, { kind: 'canvas', worldPos: { x: 0, y: 0 } }).accepted).toBe(false);

    // Switch back via setScope, test throwing router is caught cleanly, and execute drop
    viz.engine.readOnly = false;
    viz.setScope(scope);
    viz.setRouter({
      id: 'failing-router',
      capabilities: { obstacleAvoidance: false, orthogonal: false, incremental: false, customWaypoints: false },
      route: () => Promise.reject(new Error('cancelled')),
      dispose: () => {},
    });
    await new Promise((r) => setTimeout(r, 5));

    const payload = { version: 1 as const, items: ['/meta/Sensor'], effects: ['DRAG_CREATE_INSTANCE' as const] };
    const fb = viz.evaluateDrop(payload, { kind: 'canvas', worldPos: { x: 100, y: 200 } });
    expect(fb.accepted).toBe(true);
    await viz.executeDrop(fb.actions[0]!, payload, { kind: 'canvas', worldPos: { x: 100, y: 200 } });
    expect(droppedActions).toEqual(['DRAG_CREATE_INSTANCE:/meta/Sensor']);

    viz.destroy();
  });

  it('supports flavor nodeDragMode (live/ghost/disabled), ghost threshold, external drops when drag disabled, and pluggable ILayoutEngine', async () => {
    const client = new MockGmeClient();
    client.put(createMockNode('/sys', { name: 'Sys', children: ['/sys/a', '/sys/b'] }));
    client.put(createMockNode('/sys/a', { parentId: '/sys', name: 'A' }));
    client.put(createMockNode('/sys/b', { parentId: '/sys', name: 'B' }));

    const intents: string[] = [];
    const drops: string[] = [];

    const scope: INodeScope = {
      id: 'auto-layout-scope',
      resolvePatterns: () => ({ '/sys': { children: 1 } }),
      project: () => ({
        nodes: [
          { id: '/sys/a', name: 'A', displayName: 'A', x: 0, y: 0, w: 120, h: 60, ports: [] },
          { id: '/sys/b', name: 'B', displayName: 'B', x: 0, y: 0, w: 120, h: 60, ports: [] },
        ],
        edges: [{ id: '/sys/e1', kind: 'k', src: { nodeId: '/sys/a' }, dst: { nodeId: '/sys/b' } }],
      }),
      applyIntent: (intent) => {
        intents.push(intent.type);
      },
      queryDropActions: (payload) =>
        payload.items.map((item) => ({
          id: `drop:${item}`,
          effect: 'DRAG_CREATE_INSTANCE',
          label: `Add ${item}`,
        })),
      executeDropAction: (action) => {
        drops.push(action.id);
      },
    };

    const layoutMetrics = vi.fn();
    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        id: 'auto-dag-flavor',
        scope,
        capabilities: {
          allowRotation: false,
          connectToConnection: false,
          allowDragCopy: false,
          editableTabs: false,
          nodeDragMode: 'disabled',
        },
        defaultLayout: new LayeredDagLayoutEngine(),
        defaultLayoutOptions: { direction: 'LR' },
        autoLayout: true,
        persistLayout: false,
      },
      onLayoutMetrics: layoutMetrics,
    });

    viz.start();
    await new Promise((r) => setTimeout(r, 15));

    // Auto-layout ran without persisting moveNodes and positioned A left of B
    expect(layoutMetrics).toHaveBeenCalled();
    expect(intents).not.toContain('moveNodes');
    expect(viz.engine.getNode('/sys/a')!.x).toBeLessThan(viz.engine.getNode('/sys/b')!.x);

    // On-diagram node drag is disabled, but external drop from outside still works!
    expect(viz.getNodeDragMode()).toBe('disabled');
    expect(viz.canDragNode('/sys/a')).toBe(false);
    const payload = { version: 1 as const, items: ['/meta/Node'], effects: ['DRAG_CREATE_INSTANCE' as const] };
    const fb = viz.evaluateDrop(payload, { kind: 'canvas', worldPos: { x: 50, y: 50 } });
    expect(fb.accepted).toBe(true);
    await viz.executeDrop(fb.actions[0]!, payload, { kind: 'canvas', worldPos: { x: 50, y: 50 } });
    expect(drops).toEqual(['drop:/meta/Node']);

    // Runtime drag mode override & ghost threshold fallback
    viz.setNodeDragMode('ghost');
    expect(viz.getNodeDragMode()).toBe('ghost');
    expect(viz.canDragNode('/sys/a')).toBe(true);

    viz.setNodeDragMode(null);
    viz.setFlavor({
      id: 'threshold-flavor',
      scope,
      capabilities: {
        allowRotation: false,
        connectToConnection: false,
        allowDragCopy: false,
        editableTabs: false,
        nodeDragMode: 'live',
        ghostDragNodeThreshold: 2,
      },
    });
    expect(viz.getNodeDragMode()).toBe('ghost');

    // Fast two-tier live drag reroute
    viz.setDragPreviewRouter(new OrthogonalManhattanRouter());
    await viz.rerouteForDrag(new Set(['/sys/e1']));

    // Swap layout engine, apply with persist: true
    const grid = new GridLayoutEngine();
    viz.setLayoutEngine(grid, { columns: 1 });
    expect(viz.getLayoutEngine()).toBe(grid);
    expect(await viz.applyLayout({ persist: true })).toBe(true);
    expect(intents).toContain('moveNodes');

    // Combined layout+routes engine (e.g. ELK-like plugin)
    const combinedEngine: ILayoutEngine = {
      id: 'combined',
      capabilities: { supportsDirections: true, supportsPinnedNodes: false, producesRoutes: true },
      async layout(snap) {
        return {
          epoch: snap.epoch,
          positions: { '/sys/a': { x: 10, y: 20 }, '/sys/b': { x: 300, y: 20 } },
          routes: { '/sys/e1': [{ x: 130, y: 50 }, { x: 300, y: 50 }] },
        };
      },
      dispose() {},
    };
    expect(await viz.applyLayout({ engine: combinedEngine, persist: false })).toBe(true);
    expect(viz.engine.getEdge('/sys/e1')?.routedPoints).toEqual([
      { x: 130, y: 50 },
      { x: 300, y: 50 },
    ]);

    // Failing layout & null layout return false cleanly
    const failingLayout: ILayoutEngine = {
      id: 'fail-layout',
      capabilities: { supportsDirections: false, supportsPinnedNodes: false, producesRoutes: false },
      layout: () => Promise.reject(new Error('layout failed')),
      dispose() {},
    };
    expect(await viz.applyLayout({ engine: failingLayout })).toBe(false);
    viz.setLayoutEngine(null);
    expect(await viz.applyLayout()).toBe(false);

    viz.destroy();
  });
});

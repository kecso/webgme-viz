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
  GmeWorkspaceStore,
  TerritoryController,
  WebGMEVisualizer,
  compileDeclarativeAction,
  isActionFormFieldVisible,
  mergeTerritoryPatterns,
  validateActionFormValues,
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
    const seen = new Set<string>();
    const visit = (rootId: string, rule: { children?: number; sets?: number | Record<string, number> }) => {
      const node = this.nodes.get(rootId);
      if (!node) return;
      if (!seen.has(rootId)) {
        seen.add(rootId);
        this.loadedInClient.add(rootId);
        events.push({ eid: rootId, etype: TERRITORY_EVENT_LOAD });
      }
      if ((rule.children ?? 0) >= 1) {
        for (const cid of node.getChildrenIds()) {
          visit(cid, { children: (rule.children ?? 0) - 1 });
        }
      }
      if (typeof rule.sets === 'number' && rule.sets >= 0) {
        for (const setName of node.getSetNames?.() ?? []) {
          for (const memberId of node.getMemberIds?.(setName) ?? []) {
            visit(memberId, { children: rule.sets });
          }
        }
      } else if (rule.sets && typeof rule.sets === 'object') {
        for (const [setName, depth] of Object.entries(rule.sets)) {
          if (typeof depth === 'number' && depth >= 0) {
            for (const memberId of node.getMemberIds?.(setName) ?? []) {
              visit(memberId, { children: depth });
            }
          }
        }
      }
    };
    for (const [rootId, rule] of Object.entries(patterns)) {
      visit(rootId, rule);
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

  it('validates JSON ActionFormSchemas, compiles DeclarativeActionSpecs, and routes SVG click/edgeAction triggers and fallback modals', async () => {
    // 1. Schema validation across all field types & conditional visibility
    const schema = {
      fields: [
        { name: 'name', label: 'Name', type: 'text' as const, required: true, pattern: '^[a-zA-Z_]+$' },
        { name: 'agree', label: 'Confirm', type: 'boolean' as const, required: true },
        { name: 'mode', label: 'Mode', type: 'select' as const, options: [{ value: 'auto', label: 'Auto' }, { value: 'custom', label: 'Custom' }] },
        { name: 'count', label: 'Count', type: 'number' as const, min: 1, max: 10, visibleWhen: { field: 'mode', equals: 'custom' } },
        { name: 'summary', label: 'Summary', type: 'readonly-list' as const },
      ],
    };
    expect(validateActionFormValues(schema, { name: '', agree: false, mode: 'custom', count: 'abc' })).toEqual({
      valid: false,
      errors: {
        name: 'Name is required.',
        agree: 'Confirm is required.',
        count: 'Count must be a valid number.',
      },
    });
    expect(validateActionFormValues(schema, { name: '123', agree: true, mode: 'custom', count: 0 }).errors).toEqual({
      name: 'Name has an invalid format.',
      count: 'Count must be at least 1.',
    });
    expect(validateActionFormValues(schema, { name: 'valid_name', agree: true, mode: 'custom', count: 99 }).errors).toEqual({
      count: 'Count must be at most 10.',
    });
    // Conditional field skipped when visibleWhen does not match
    expect(validateActionFormValues(schema, { name: 'valid_name', agree: true, mode: 'auto', count: 99 })).toEqual({
      valid: true,
      errors: {},
    });

    // Multi-condition AND visibility (`equals`, `notEquals`, `in`) & `validateRegExp`
    const regexSchema = {
      fields: [
        { name: 'type', label: 'Type', type: 'select' as const },
        { name: 'isEnum', label: 'Enum', type: 'boolean' as const },
        {
          name: 'regexp',
          label: 'RegExp',
          type: 'text' as const,
          validateRegExp: true,
          visibleWhen: [
            { field: 'type', in: ['string'] },
            { field: 'isEnum', notEquals: true },
          ],
        },
      ],
    };
    expect(isActionFormFieldVisible(regexSchema.fields[2]!, { type: 'string', isEnum: false })).toBe(true);
    expect(isActionFormFieldVisible(regexSchema.fields[2]!, { type: 'string', isEnum: true })).toBe(false);
    expect(isActionFormFieldVisible(regexSchema.fields[2]!, { type: 'integer', isEnum: false })).toBe(false);
    expect(validateActionFormValues(regexSchema, { type: 'string', isEnum: false, regexp: '^[A-Z]+$' })).toEqual({
      valid: true,
      errors: {},
    });
    expect(validateActionFormValues(regexSchema, { type: 'string', isEnum: false, regexp: '[unclosed' })).toEqual({
      valid: false,
      errors: { regexp: 'RegExp must be a valid regular expression.' },
    });

    // `anyOf` OR-of-AND visibility rule (e.g. Default Value visible for integer/float even if multiline was true)
    const defaultField = {
      name: 'default',
      label: 'Default',
      type: 'text' as const,
      visibleWhen: {
        anyOf: [
          { field: 'type', in: ['integer', 'float'] },
          [
            { field: 'type', equals: 'string' },
            { field: 'multiline', notEquals: true },
          ],
        ],
      },
    };
    expect(isActionFormFieldVisible(defaultField, { type: 'integer', multiline: true })).toBe(true);
    expect(isActionFormFieldVisible(defaultField, { type: 'string', multiline: true })).toBe(false);
    expect(isActionFormFieldVisible(defaultField, { type: 'string', multiline: false })).toBe(true);
    expect(isActionFormFieldVisible(defaultField, { type: 'boolean', multiline: false })).toBe(false);

    // 2. DeclarativeActionSpec compilation + WebGMEVisualizer edgeAction, svgClickId, targetKinds & fallback modal
    const mutations: string[] = [];
    const attrs: Record<string, Record<string, unknown>> = { '/n1': { name: 'Alpha' } };
    const regs: Record<string, Record<string, unknown>> = { '/n1': { color: '#fff', isAbstract: false } };
    const client = new MockGmeClient();
    client.put({
      getId: () => '/n1',
      getParentId: () => '',
      getChildrenIds: () => [],
      getAttribute: (k) => attrs['/n1']?.[k],
      getRegistry: (k) => regs['/n1']?.[k],
    });
    client.startTransaction = (m) => mutations.push(`tx:start:${m}`);
    client.completeTransaction = (m) => mutations.push(`tx:end:${m}`);
    client.setAttribute = (id, k, v) => {
      attrs[id] = { ...(attrs[id] ?? {}), [k]: v };
      mutations.push(`setAttr:${id}:${k}=${String(v)}`);
    };
    client.setRegistry = (id, k, v) => {
      regs[id] = { ...(regs[id] ?? {}), [k]: v };
      mutations.push(`setReg:${id}:${k}=${String(v)}`);
    };
    client.setAttributeMeta = (id, name, s) => {
      mutations.push(`setAttrMeta:${id}:${name}:${String(s['type'])}:${String(s['default'] ?? '')}`);
    };

    const dispatched: string[] = [];
    const scope: INodeScope = {
      id: 'decl-scope',
      resolvePatterns: () => ({ '/n1': { children: 0 } }),
      project: () => ({
        nodes: [{ id: '/n1', name: 'Alpha', displayName: 'Alpha', metaType: 'Block', x: 0, y: 0, w: 120, h: 60, ports: [] }],
        edges: [{ id: '/e1', kind: 'containment', src: { nodeId: '/n1' }, dst: { nodeId: '/n1' } }],
      }),
      applyIntent: (intent) => {
        dispatched.push(intent.type);
      },
    };

    const editNodeSpec = compileDeclarativeAction({
      id: 'decl:edit-node',
      label: 'Edit Node',
      surfaces: ['node-context', 'svg-trigger'],
      svgAction: 'edit-node-btn',
      targetKinds: ['Block'],
      requiresWritable: true,
      form: {
        fields: [
          { name: 'name', label: 'Name', type: 'text', defaultValue: 'Def' },
          { name: 'color', label: 'Color', type: 'text', defaultValue: '#000' },
          { name: 'attrName', label: 'Attr', type: 'text', defaultValue: 'rate' },
          { name: 'attrType', label: 'Type', type: 'text', defaultValue: 'float' },
          { name: 'attrDef', label: 'Default', type: 'text', defaultValue: '1' },
        ],
      },
      mutations: [
        { op: 'setAttribute', attr: 'name', valueFrom: 'name' },
        { op: 'setRegistry', reg: 'color', valueFrom: 'color' },
        { op: 'setRegistry', reg: 'tag', value: 'static-tag' },
        { op: 'toggleRegistryBool', reg: 'isAbstract' },
        { op: 'setAttributeMeta', nameFrom: 'attrName', typeFrom: 'attrType', defaultFrom: 'attrDef' },
      ],
    });
    const deleteNodeSpec = compileDeclarativeAction({
      id: 'decl:del-node',
      label: 'Delete Node',
      surfaces: ['node-context', 'svg-trigger'],
      svgClickId: 'trash-badge',
      mutations: [{ op: 'deleteNode' }],
    });
    const deleteEdgeSpec = compileDeclarativeAction({
      id: 'decl:del-edge',
      label: 'Delete Edge',
      surfaces: ['edge-context', 'svg-trigger'],
      svgAction: 'remove-edge',
      targetKinds: ['containment'],
      mutations: [{ op: 'deleteEdge' }],
    });
    const filterSpec = compileDeclarativeAction({
      id: 'decl:filter',
      label: 'Toggle Filter',
      surfaces: ['toolbar'],
      mutations: [{ op: 'setContextFilter', key: 'containment', toggle: true }],
    });
    const fixedFilterSpec = compileDeclarativeAction({
      id: 'decl:filter-off',
      label: 'Set Filter Off',
      surfaces: ['toolbar'],
      mutations: [{ op: 'setContextFilter', key: 'containment', value: false }],
    });
    const noopSpec = compileDeclarativeAction({
      id: 'decl:noop',
      label: 'Noop',
      surfaces: ['toolbar'],
    });
    const hiddenAction = {
      id: 'decl:hidden',
      label: 'Hidden',
      surfaces: ['node-context' as const],
      isVisible: () => false,
      run: () => {},
    };
    const dynamicLabelAction = {
      id: 'decl:dyn-label',
      label: 'Static Fallback',
      surfaces: ['node-context' as const],
      resolveLabel: (_ctx: unknown, _c: unknown, target?: { node?: { name: string } }) =>
        `Inspect ${target?.node?.name ?? 'Unknown'}`,
      run: () => {},
    };

    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        id: 'decl-flavor',
        scope,
        actions: [
          editNodeSpec,
          deleteNodeSpec,
          deleteEdgeSpec,
          filterSpec,
          fixedFilterSpec,
          noopSpec,
          hiddenAction,
          dynamicLabelAction,
        ],
        capabilities: { allowRotation: false, connectToConnection: false, allowDragCopy: false, editableTabs: false },
      },
      initialContext: { activeObjectId: '/n1' },
    });
    viz.start();

    // Target filtering, dynamic resolveActionLabel, isVisible & isActionEnabled
    expect(viz.getActions('node-context', { nodeId: '/n1' }).map((a) => a.id)).toEqual([
      'decl:edit-node',
      'decl:del-node',
      'decl:dyn-label',
    ]);
    expect(viz.resolveActionLabel(editNodeSpec, { nodeId: '/n1' })).toBe('Edit Node');
    expect(viz.resolveActionLabel(dynamicLabelAction, { nodeId: '/n1' })).toBe('Inspect Alpha');
    expect(viz.getActions('edge-context', { edgeId: '/e1' }).map((a) => a.id)).toEqual(['decl:del-edge']);
    expect(viz.isActionEnabled(editNodeSpec, { nodeId: '/n1' })).toBe(true);
    expect(viz.isActionEnabled(deleteEdgeSpec, { nodeId: '/n1' })).toBe(false);
    expect(await viz.invokeAction('decl:hidden', { nodeId: '/n1' })).toBe(false);

    // Fallback modal handler cancellation vs submission
    let modalResponse: Record<string, unknown> | null = null;
    viz.setDefaultModalHandler(() => modalResponse);
    expect(await viz.invokeAction('edit-node-btn', { nodeId: '/n1' })).toBe(true);
    expect(mutations).toEqual([]); // cancelled cleanly

    modalResponse = { name: 'Beta', color: '#123', attrName: 'freq', attrType: 'integer', attrDef: '50' };
    expect(await viz.invokeAction('edit-node-btn', { nodeId: '/n1' })).toBe(true);
    expect(mutations).toContain('setAttr:/n1:name=Beta');
    expect(mutations).toContain('setReg:/n1:color=#123');
    expect(mutations).toContain('setReg:/n1:tag=static-tag');
    expect(mutations).toContain('setReg:/n1:isAbstract=true');
    expect(mutations).toContain('setAttrMeta:/n1:freq:integer:50');

    // SVG click trigger & edgeAction intent dispatch
    viz.engine.dispatchIntent({ type: 'nodeAction', nodeId: '/n1', action: 'trash-badge', trigger: 'click' });
    viz.engine.dispatchIntent({ type: 'edgeAction', edgeId: '/e1', action: 'remove-edge', trigger: 'action' });
    viz.engine.dispatchIntent({ type: 'edgeAction', edgeId: '/e1', action: 'unmatched-edge-action' });
    await Promise.resolve();
    expect(dispatched).toContain('deleteSelection');
    expect(dispatched).toContain('edgeAction');

    // Filter toggle, static filter, noop, and read-only guard
    await viz.invokeAction('decl:filter');
    expect(viz.getContext().filterState?.['containment']).toBe(false);
    await viz.invokeAction('decl:filter');
    expect(viz.getContext().filterState?.['containment']).toBe(true);
    await viz.invokeAction('decl:filter-off');
    expect(viz.getContext().filterState?.['containment']).toBe(false);
    await viz.invokeAction('decl:noop');

    client.readOnly = true;
    expect(viz.isActionEnabled(editNodeSpec, { nodeId: '/n1' })).toBe(false);
    expect(await viz.invokeAction('decl:edit-node', { nodeId: '/n1' })).toBe(false);
    viz.setDefaultModalHandler(null);
    viz.destroy();
  });

  it('merges sets rules immutably, canonicalizes nested set keys, and loads sets in a single stage', async () => {
    const baseRule = { '/v1': { children: 0, sets: { exposed: 1, extra: 0 } } };
    const mergedNamed = mergeTerritoryPatterns(baseRule, {
      '/v1': { children: 1, sets: { exposed: 0, refs: 2 } },
    });
    expect(mergedNamed).toEqual({
      '/v1': { children: 1, sets: { exposed: 1, extra: 0, refs: 2 } },
    });
    // Mutating merged output must not mutate caller input
    expect(baseRule['/v1'].sets).toEqual({ exposed: 1, extra: 0 });

    expect(mergeTerritoryPatterns({ '/v': { children: 0, sets: 0 } }, { '/v': { children: 0, sets: 2 } })).toEqual({
      '/v': { children: 0, sets: 2 },
    });
    expect(
      mergeTerritoryPatterns({ '/v': { children: 0, sets: 1 } }, { '/v': { children: 0, sets: { a: 3 } } }),
    ).toEqual({ '/v': { children: 0, sets: 3 } });
    expect(
      mergeTerritoryPatterns({ '/v': { children: 0, sets: { a: 0 } } }, { '/v': { children: 0, sets: 2 } }),
    ).toEqual({ '/v': { children: 0, sets: 2 } });

    const client = new MockGmeClient();
    client.put(createMockNode('/view', { name: 'View', sets: { exposed: ['/m1'] } }));
    client.put(createMockNode('/m1', { name: 'Member1', children: ['/p1'] }));
    client.put(createMockNode('/p1', { parentId: '/m1', name: 'Port1' }));

    let flippedOrder = false;
    const batches: number[] = [];
    const scope: INodeScope = {
      id: 'set-scope',
      resolvePatterns: () => ({
        '/view': {
          children: 0,
          sets: flippedOrder ? { b: 0, exposed: 1 } : { exposed: 1, b: 0 },
        },
      }),
      project: () => ({ nodes: [], edges: [] }),
      applyIntent: () => {},
    };

    const ctrl = new TerritoryController(
      client,
      scope,
      { activeObjectId: '/view', activeTabId: null },
      { onBatchReady: (p) => batches.push(p.loadedIds.size) },
    );

    ctrl.start();
    await Promise.resolve();
    expect(client.updateLog).toHaveLength(1);
    expect(batches).toEqual([3]);
    expect(Array.from(ctrl.getLoadedIds()).sort()).toEqual(['/m1', '/p1', '/view']);

    // Key-order-only change inside `sets` canonicalizes identically -> zero extra updateTerritory
    flippedOrder = true;
    ctrl.refreshPatterns();
    await Promise.resolve();
    expect(client.updateLog).toHaveLength(1);

    ctrl.destroy();
  });

  it('merge view badges: conflicts inside are loud and go to their element, an opposing edit goes there', async () => {
    const calls: Array<[string, string]> = [];
    const client = new MockGmeClient() as MockGmeClient & {
      isDiffMergeActive?: () => boolean;
      diffBadgeAction?: (nodeId: string, action: string) => void;
    };
    client.isDiffMergeActive = () => true;
    client.diffBadgeAction = (nodeId, action) => calls.push([nodeId, action]);
    client.put({
      ...createMockNode('/root', { name: 'Root', children: ['/a', '/b'] }),
      getDiffStatus: () => 'unchanged',
    });
    client.put({
      ...createMockNode('/a', { parentId: '/root', name: 'A' }),
      getDiffStatus: () => 'unchanged',
      getSubtreeDiffSummary: () => ({ descendantChanges: 2, descendantConflicts: 2, byStatus: {} }),
      getOpposingEdits: () => ['/b', '/elsewhere'],
    });
    client.put({
      ...createMockNode('/b', { parentId: '/root', name: 'B' }),
      getDiffStatus: () => 'unchanged',
      getOpposingEdits: () => ['/a'],
    });
    const scope: INodeScope = {
      id: 'badge-scope',
      resolvePatterns: (ctx) => (ctx.activeObjectId ? { [ctx.activeObjectId]: { children: 1 } } : {}),
      project: (_ctx, _client, loadedIds) => ({
        nodes: loadedIds.has('/a')
          ? [
              { id: '/a', x: 0, y: 0, w: 80, h: 40, label: 'A', ports: [] },
              { id: '/b', x: 120, y: 0, w: 80, h: 40, label: 'B', ports: [] },
            ]
          : [],
        edges: [],
      }),
      applyIntent: () => {},
    };
    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        id: 'badge-flavor',
        scope,
        capabilities: { allowRotation: false, connectToConnection: false, allowDragCopy: false, editableTabs: false, nodeDragMode: 'disabled' },
        defaultLayout: { id: 'none', layout: (_s) => ({ nodes: _s.nodes, edges: _s.edges }) } as unknown as ILayoutEngine,
        autoLayout: false,
        persistLayout: false,
      },
      initialContext: { activeObjectId: '/root' },
    });
    viz.start();
    await Promise.resolve();
    const badges = viz.engine.getNodes().find((n) => n.id === '/a')?.badges ?? [];
    const inside = badges.find((b) => b.text === '▼2');
    const opposing = badges.find((b) => b.text === '⇄2');
    expect(inside).toMatchObject({ tone: 'alert', strong: true, action: 'diff:descendants' });
    expect(opposing).toMatchObject({ tone: 'both', strong: true, action: 'diff:opposing' });

    viz.engine.dispatchIntent({ type: 'nodeAction', nodeId: '/a', action: 'diff:opposing', trigger: 'action' });
    await Promise.resolve();
    expect(calls).toEqual([['/a', 'diff:opposing']]);
    viz.destroy();
  });

  it('merge view badges: a conflict with its choice is quiet and the tooltip says which side was picked', async () => {
    const client = new MockGmeClient() as MockGmeClient & { isDiffMergeActive?: () => boolean };
    client.isDiffMergeActive = () => true;
    client.put({ ...createMockNode('/root', { name: 'Root', children: ['/a', '/b'] }), getDiffStatus: () => 'unchanged' });
    client.put({
      ...createMockNode('/a', { parentId: '/root', name: 'A' }),
      getDiffStatus: () => 'unchanged',
      getSubtreeDiffSummary: () => ({
        directConflicts: 0, descendantConflicts: 2, softViolations: 0, addedDescendants: 0, modifiedDescendants: 0,
        deletedDescendants: 0, droppedCount: 0, decidedConflicts: 2, decidedChoices: ['mine', 'mine'],
      }),
      getOpposingEdits: () => ['/b'],
      getOpposingCount: () => 1,
      getOpposingDecision: () => ({ decided: true, choices: ['none'] }),
    });
    client.put({
      ...createMockNode('/b', { parentId: '/root', name: 'B' }),
      getDiffStatus: () => 'unchanged',
      getSubtreeDiffSummary: () => ({
        directConflicts: 0, descendantConflicts: 3, softViolations: 0, addedDescendants: 0, modifiedDescendants: 0,
        deletedDescendants: 0, droppedCount: 0, decidedConflicts: 1, decidedChoices: ['theirs'],
      }),
      getOpposingEdits: () => ['/a'],
      getOpposingCount: () => 1,
      getOpposingDecision: () => ({ decided: false, choices: [] }),
    });
    const scope: INodeScope = {
      id: 'decided-badge-scope',
      resolvePatterns: (ctx) => (ctx.activeObjectId ? { [ctx.activeObjectId]: { children: 1 } } : {}),
      project: (_ctx, _client, loadedIds) => ({
        nodes: loadedIds.has('/a')
          ? [
              { id: '/a', x: 0, y: 0, w: 80, h: 40, label: 'A', ports: [] },
              { id: '/b', x: 120, y: 0, w: 80, h: 40, label: 'B', ports: [] },
            ]
          : [],
        edges: [],
      }),
      applyIntent: () => {},
    };
    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        id: 'decided-badge-flavor',
        scope,
        capabilities: { allowRotation: false, connectToConnection: false, allowDragCopy: false, editableTabs: false, nodeDragMode: 'disabled' },
        defaultLayout: { id: 'none', layout: (_s) => ({ nodes: _s.nodes, edges: _s.edges }) } as unknown as ILayoutEngine,
        autoLayout: false,
        persistLayout: false,
      },
      initialContext: { activeObjectId: '/root' },
    });
    viz.start();
    await Promise.resolve();
    const badgesOf = (id: string) => viz.engine.getNodes().find((n) => n.id === id)?.badges ?? [];
    // All decided: muted, not strong, still a button; the tooltip says what was picked.
    const inside = badgesOf('/a').find((b) => b.text === '▼2');
    const opposing = badgesOf('/a').find((b) => b.text === '⇄1');
    expect(inside).toMatchObject({ tone: 'muted', action: 'diff:descendants' });
    expect(inside?.strong).toBeUndefined();
    expect(inside?.title).toContain('Decided: keep mine.');
    expect(opposing).toMatchObject({ tone: 'muted', action: 'diff:opposing' });
    expect(opposing?.title).toContain('Decided: keep neither.');
    // Partly decided: loud again, with the number still to decide.
    const left = badgesOf('/b').find((b) => b.text === '▼2');
    expect(left).toMatchObject({ tone: 'alert', strong: true });
    expect(left?.title).toContain('1 of 3 decided');
    expect(badgesOf('/b').find((b) => b.text === '⇄1')).toMatchObject({ tone: 'both', strong: true });
    viz.destroy();
  });

  it('merge view badges: inside, then opposing, on an element with a status and on one without', async () => {
    const client = new MockGmeClient() as MockGmeClient & { isDiffMergeActive?: () => boolean };
    client.isDiffMergeActive = () => true;
    client.put({ ...createMockNode('/root', { name: 'Root', children: ['/a', '/b'] }), getDiffStatus: () => 'unchanged' });
    const both = (status: 'unchanged' | 'modified') => ({
      getDiffStatus: () => status,
      getSubtreeDiffSummary: () => ({
        directConflicts: 0, descendantConflicts: 1, softViolations: 0, addedDescendants: 0, modifiedDescendants: 0,
        deletedDescendants: 0, droppedCount: 0, decidedConflicts: 0, decidedChoices: [],
      }),
      getOpposingEdits: () => ['/other'],
      getOpposingCount: () => 1,
      getOpposingDecision: () => ({ decided: false, choices: [] }),
    });
    client.put({ ...createMockNode('/a', { parentId: '/root', name: 'A' }), ...both('unchanged') });
    client.put({ ...createMockNode('/b', { parentId: '/root', name: 'B' }), ...both('modified') });
    const scope: INodeScope = {
      id: 'badge-order-scope',
      resolvePatterns: (ctx) => (ctx.activeObjectId ? { [ctx.activeObjectId]: { children: 1 } } : {}),
      project: (_ctx, _client, loadedIds) => ({
        nodes: loadedIds.has('/a')
          ? [
              { id: '/a', x: 0, y: 0, w: 80, h: 40, label: 'A', ports: [] },
              { id: '/b', x: 120, y: 0, w: 80, h: 40, label: 'B', ports: [] },
            ]
          : [],
        edges: [],
      }),
      applyIntent: () => {},
    };
    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        id: 'badge-order-flavor',
        scope,
        capabilities: { allowRotation: false, connectToConnection: false, allowDragCopy: false, editableTabs: false, nodeDragMode: 'disabled' },
        defaultLayout: { id: 'none', layout: (_s) => ({ nodes: _s.nodes, edges: _s.edges }) } as unknown as ILayoutEngine,
        autoLayout: false,
        persistLayout: false,
      },
      initialContext: { activeObjectId: '/root' },
    });
    viz.start();
    await Promise.resolve();
    const texts = (id: string) => (viz.engine.getNodes().find((n) => n.id === id)?.badges ?? []).map((b) => b.text).filter((x) => x === '▼1' || x === '⇄1');
    expect(texts('/a')).toEqual(['▼1', '⇄1']);
    expect(texts('/b')).toEqual(['▼1', '⇄1']);
    viz.destroy();
  });

  it('merge view badges: a box that holds conflicts no diagram below shows gets one "!" that lists them all', async () => {
    const client = new MockGmeClient() as MockGmeClient & { isDiffMergeActive?: () => boolean };
    client.isDiffMergeActive = () => true;
    client.put({ ...createMockNode('/root', { name: 'Root', children: ['/a', '/b', '/c'] }), getDiffStatus: () => 'unchanged' });
    const conflict = (n: number, kind: string, summary: string) => ({
      conflictId: 'c' + n, kind, position: n, total: 2, summary, primaryPath: '/x', allowedChoices: ['mine', 'theirs'] as const,
    });
    const holding = (status: 'unchanged' | 'modified', deeper: boolean, held: ReturnType<typeof conflict>[]) => ({
      getDiffStatus: () => status,
      hasDeeperDiagram: () => deeper,
      getHeldConflicts: () => held,
      getSubtreeDiffSummary: () => ({
        directConflicts: 0, descendantConflicts: held.length, softViolations: 0, addedDescendants: 0, modifiedDescendants: 0,
        deletedDescendants: 0, droppedCount: 0, decidedConflicts: 0, decidedChoices: [],
      }),
    });
    const two = [conflict(1, 'OBSTRUCTION', 'Mine removes the port'), conflict(2, 'SET_DELETE', 'Theirs removes the port')];
    client.put({ ...createMockNode('/a', { parentId: '/root', name: 'A' }), ...holding('unchanged', false, two) });
    client.put({ ...createMockNode('/b', { parentId: '/root', name: 'B' }), ...holding('modified', false, [two[1]!]) });
    client.put({ ...createMockNode('/c', { parentId: '/root', name: 'C' }), ...holding('unchanged', true, two) });
    const scope: INodeScope = {
      id: 'held-scope',
      resolvePatterns: (ctx) => (ctx.activeObjectId ? { [ctx.activeObjectId]: { children: 1 } } : {}),
      project: (_ctx, _client, loadedIds) => ({
        nodes: loadedIds.has('/a')
          ? ['/a', '/b', '/c'].map((id, i) => ({ id, x: i * 120, y: 0, w: 80, h: 40, label: id, ports: [] }))
          : [],
        edges: [],
      }),
      applyIntent: () => {},
    };
    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        id: 'held-flavor',
        scope,
        capabilities: { allowRotation: false, connectToConnection: false, allowDragCopy: false, editableTabs: false, nodeDragMode: 'disabled' },
        defaultLayout: { id: 'none', layout: (_s) => ({ nodes: _s.nodes, edges: _s.edges }) } as unknown as ILayoutEngine,
        autoLayout: false,
        persistLayout: false,
      },
      initialContext: { activeObjectId: '/root' },
    });
    viz.start();
    await Promise.resolve();
    const badgesOf = (id: string) => viz.engine.getNodes().find((n) => n.id === id)?.badges ?? [];
    // Both clashes on one badge, each named in the tooltip.
    const a = badgesOf('/a').filter((b) => b.text.startsWith('!'));
    expect(a).toHaveLength(1);
    expect(a[0]?.text).toBe('!1,2/2');
    expect(a[0]?.title).toContain('Conflict 1/2 · OBSTRUCTION: Mine removes the port');
    expect(a[0]?.title).toContain('Conflict 2/2 · SET_DELETE: Theirs removes the port');
    // An element with a status keeps it and gets the conflicts beside it.
    expect(badgesOf('/b').map((x) => x.text)).toEqual(expect.arrayContaining(['~', '!2/2']));
    // Where going inside opens a diagram, the badge of the conflicts inside speaks, not this one.
    expect(badgesOf('/c').map((x) => x.text)).toEqual(['▼2']);
    viz.destroy();
  });

  it('supports Layer 1 protectedMode, transient highlights, reproject, focusNode/fitToContent, and Aim 2 diff enrichment', async () => {
    let diffActive = true;
    const client = new MockGmeClient() as MockGmeClient & { isDiffMergeActive?: () => boolean };
    client.isDiffMergeActive = () => diffActive;

    const makeDiffNode = (
      id: string,
      opts: Parameters<typeof createMockNode>[1] & {
        diffStatus?: 'unchanged' | 'added' | 'modified' | 'deleted' | 'moved' | 'conflicted' | 'soft-warning';
        descendantConflicts?: number;
        movePathBefore?: string;
      },
    ): GmeNodeLike => ({
      ...createMockNode(id, opts),
      getDiffStatus: () => opts.diffStatus ?? 'unchanged',
      getSubtreeDiffSummary: () =>
        opts.descendantConflicts !== undefined
          ? {
              descendantChanges: opts.descendantConflicts,
              descendantConflicts: opts.descendantConflicts,
              byStatus: {},
            }
          : null,
      getMoveInfo: () =>
        opts.movePathBefore ? { pathBefore: opts.movePathBefore, parentAfter: '/root' } : null,
    });

    client.put(makeDiffNode('/root', { name: 'Root', children: ['/a', '/b', '/c', '/d', '/e', '/f', '/g', '/edge1'], diffStatus: 'unchanged', descendantConflicts: 2 }));
    client.put(makeDiffNode('/a', { parentId: '/root', name: 'Added', diffStatus: 'added' }));
    client.put(makeDiffNode('/b', { parentId: '/root', name: 'Mod', diffStatus: 'modified', descendantConflicts: 1 }));
    client.put(makeDiffNode('/c', { parentId: '/root', name: 'Del', diffStatus: 'deleted' }));
    client.put(makeDiffNode('/d', { parentId: '/root', name: 'Mov', diffStatus: 'moved' }));
    client.put(makeDiffNode('/e', { parentId: '/root', name: 'Conf', diffStatus: 'conflicted', movePathBefore: '/old/Conf' }));
    client.put(makeDiffNode('/f', { parentId: '/root', name: 'Soft', diffStatus: 'soft-warning' }));
    client.put(makeDiffNode('/g', { parentId: '/root', name: 'Plain', diffStatus: 'unchanged' }));
    client.put(makeDiffNode('/edge1', { parentId: '/root', name: 'EdgeDel', diffStatus: 'deleted' }));

    let projectCount = 0;
    const scope: INodeScope = {
      id: 'diff-scope',
      resolvePatterns: (ctx) => (ctx.activeObjectId ? { [ctx.activeObjectId]: { children: 1 } } : {}),
      project: (_ctx, _client, loadedIds) => {
        projectCount++;
        const childIds = ['/a', '/b', '/c', '/d', '/e', '/f', '/g'].filter((id) => loadedIds.has(id));
        return {
          nodes: childIds.map((id, i) => ({
            id,
            x: i * 100,
            y: 20,
            w: 80,
            h: 40,
            label: id,
            ports: [],
          })),
          edges: loadedIds.has('/edge1')
            ? [{ id: '/edge1', src: { nodeId: '/a' }, dst: { nodeId: '/b' }, waypoints: [] }]
            : [],
        };
      },
      applyIntent: () => {},
    };

    const throwingLayout: ILayoutEngine = {
      id: 'failing',
      layout: () => {
        throw new Error('layout failure test');
      },
    };

    const ws = new GmeWorkspaceStore();
    ws.setClient(client);

    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        id: 'diff-flavor',
        scope,
        capabilities: {
          allowRotation: false,
          connectToConnection: false,
          allowDragCopy: false,
          editableTabs: false,
          nodeDragMode: 'disabled',
        },
        defaultLayout: throwingLayout,
        autoLayout: true,
        persistLayout: false,
      },
      initialContext: { activeObjectId: '/root' },
    });
    const unregViz = ws.registerEditor('main', viz, { activate: true });

    viz.start();
    await Promise.resolve();

    // Auto-enrich populated statuses, ghost on deleted, badges, and fallback layout survived throw
    const nodes = viz.engine.getNodes();
    const edges = viz.engine.getEdges();
    expect(nodes.find((n) => n.id === '/c')?.ghost).toBe(true);
    expect(nodes.find((n) => n.id === '/e')?.badges?.some((b) => b.text === 'M')).toBe(true);
    expect(nodes.find((n) => n.id === '/b')?.badges?.some((b) => b.text === '▼1')).toBe(true);
    expect(edges.find((e) => e.id === '/edge1')?.ghost).toBe(true);

    // focusNode & fitToContent
    expect(viz.focusNode('/a', { w: 800, h: 600 })).toBe(true);
    expect(viz.focusNode('/missing')).toBe(false);
    expect(viz.fitToContent({ w: 800, h: 600 })).toBe(true);

    // Workspace Option B coordination: protectedMode, transientHighlights, requestReproject
    const prevProjects = projectCount;
    ws.setProtectedMode(true);
    ws.setProtectedMode(true); // idempotent no-op
    expect(ws.getState().protectedMode).toBe(true);
    expect(viz.engine.readOnly).toBe(true);

    ws.setTransientHighlights({ '/e': 'conflicted' });
    expect(viz.engine.getEntityHighlightChannels('/e')).toContain('conflicted');
    ws.clearTransientHighlights();
    expect(viz.engine.getEntityHighlightChannels('/e')).not.toContain('conflicted');

    ws.requestReproject();
    expect(projectCount).toBeGreaterThan(prevProjects);

    diffActive = false;
    ws.setProtectedMode(false);
    ws.requestReproject();
    expect(viz.engine.readOnly).toBe(false);

    unregViz();
    viz.destroy();
    ws.dispose();
  });

  it('commits reprojected scene cleanly on await reproject() and preserves pending scene if applyLayout() runs immediately', async () => {
    let expanded = false;
    const client = {
      addUI: (_ui: unknown, onEvents: (ev: Array<{ eid: string; etype: string }>) => void) => {
        queueMicrotask(() => onEvents([{ eid: '/root', etype: 'load' }]));
        return 'u1';
      },
      removeUI: () => {},
      updateTerritory: () => {},
      getNode: (id: string) =>
        id === '/root'
          ? {
              getId: () => '/root',
              getAttribute: () => 'Root',
              getParentId: () => null,
              getChildrenIds: () => ['/s1'],
              getPointerId: () => null,
              getPointerNames: () => [],
              getSetNames: () => [],
              getMemberIds: () => [],
              getRegistry: () => undefined,
              isMetaNode: () => false,
            }
          : null,
      isProjectReadOnly: () => false,
      isCommitReadOnly: () => false,
    };

    const scope = {
      id: 'stv-race-scope',
      resolvePatterns: () => ({ '/root': { children: 1 } }),
      project: () => ({
        nodes: expanded
          ? [
              { id: '/s1', name: 'InFlight', x: 0, y: 0, w: 200, h: 120, isContainer: true, ports: [] },
              { id: '/s1/takeoff', parentId: '/s1', name: 'Takeoff', x: 10, y: 30, w: 90, h: 50, ports: [] },
            ]
          : [{ id: '/s1', name: 'InFlight', x: 0, y: 0, w: 120, h: 60, ports: [] }],
        edges: [],
      }),
      filterValidConnectionTargets: () => [],
      getPossibleConnectionTypes: () => [],
      applyIntent: () => {},
    };

    const asyncLayout = {
      id: 'async-mock',
      capabilities: { supportsDirections: true, supportsPinnedNodes: false, producesRoutes: false },
      layout: async (snap: { epoch: number; nodes: ReadonlyArray<{ id: string }> }) => {
        await new Promise((r) => setTimeout(r, 10));
        const positions: Record<string, { x: number; y: number }> = {};
        snap.nodes.forEach((n, i) => {
          positions[n.id] = { x: 40 + i * 20, y: 40 };
        });
        return { epoch: snap.epoch, positions, durationMs: 10 };
      },
    };

    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        id: 'stv-race-flavor',
        scope,
        capabilities: {
          allowRotation: false,
          connectToConnection: false,
          allowDragCopy: false,
          editableTabs: false,
          nodeDragMode: 'disabled',
        },
        defaultLayout: asyncLayout,
        autoLayout: true,
        persistLayout: false,
      },
      initialContext: { activeObjectId: '/root' },
    });

    viz.start();
    await new Promise((r) => setTimeout(r, 30));
    expect(viz.engine.getNodes().map((n) => n.id)).toEqual(['/s1']);

    // Simulate clicking [+]: toggle expanded, reproject(), AND call applyLayout() immediately afterwards
    expanded = true;
    const pReproject = viz.reproject();
    const pApply = viz.applyLayout();
    await Promise.all([pReproject, pApply]);

    expect(viz.engine.getNodes().map((n) => n.id)).toEqual(['/s1', '/s1/takeoff']);
    viz.destroy();
  });
});

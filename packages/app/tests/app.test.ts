import { describe, expect, it, vi } from 'vitest';
import {
  ToolbarRegistry,
  createMultiEditorToolbarCoordinator,
} from '@webgme-viz/toolbar';
import {
  CONTEXT_REQUEST_EVENT,
  GmeWorkspaceStore,
  WebGMEVisualizer,
  createContextKey,
  provideContext,
  requestContext,
  type ContextEventTargetLike,
  type GmeClientLike,
  type GmeNodeLike,
  type ModalHostLike,
  type RegisteredModalHandler,
  type VisualizationFlavor,
  type WorkspaceEditorLike,
  type WorkspaceEditorSelection,
} from '@webgme-viz/visualizer';
import {
  createStaticClientConnector,
  createWebGmeBrowserConnector,
  type WebGmeNativeClientLike,
} from '../src/index.js';

class FakeEventTarget implements ContextEventTargetLike {
  private listeners = new Map<string, Set<(ev: Event) => void>>();
  constructor(public parent: FakeEventTarget | null = null) {}

  addEventListener(type: string, listener: (ev: Event) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (ev: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(ev: Event): boolean {
    let stopped = false;
    const origStop = ev.stopPropagation.bind(ev);
    Object.defineProperty(ev, 'stopPropagation', {
      configurable: true,
      value: () => {
        stopped = true;
        origStop();
      },
    });

    let cur: FakeEventTarget | null = this;
    while (cur && !stopped) {
      for (const fn of cur.listeners.get(ev.type) ?? []) {
        fn(ev);
      }
      cur = cur.parent;
    }
    return true;
  }
}

class MinimalClient implements GmeClientLike {
  public readOnly = false;
  addUI(): string {
    return 't1';
  }
  removeUI(): void {}
  updateTerritory(): void {}
  isProjectReadOnly(): boolean {
    return this.readOnly;
  }
  getNode(id: string): GmeNodeLike | null {
    return {
      getId: () => id,
      getParentId: () => null,
      getBaseId: () => null,
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? id : undefined),
      getRegistry: () => undefined,
    };
  }
}

function makeVisualizer(client: GmeClientLike, actionId: string, activeObjectId: string): WebGMEVisualizer {
  const flavor: VisualizationFlavor = {
    id: `flavor-${actionId}`,
    capabilities: {
      allowRotation: false,
      connectToConnection: false,
      allowDragCopy: false,
      editableTabs: false,
    },
    scope: {
      id: `scope-${actionId}`,
      getTerritoryPatterns: (ctx) => (ctx.activeObjectId ? { [ctx.activeObjectId]: { children: 1 } } : {}),
      project: () => ({ nodes: [], edges: [] }),
      applyIntent: () => {},
    },
    actions: [
      {
        id: actionId,
        label: actionId,
        surfaces: ['toolbar'],
        run: () => {},
      },
    ],
  };
  return new WebGMEVisualizer({
    client,
    flavor,
    initialContext: { activeObjectId, activeTabId: null },
  });
}

describe('@webgme-viz/app: W3C Context Protocol, GmeWorkspaceStore & Connectors', () => {
  it('delivers context across nested DOM trees, supports live updates, one-shot requests, and late-upgrade retry', async () => {
    const keyA = createContextKey<string>('test:key-a');
    const keyOther = createContextKey<string>('test:key-other');

    const root = new FakeEventTarget();
    const nested = new FakeEventTarget(root);
    const child = new FakeEventTarget(nested);

    let rootVal = 'root-1';
    let rootNotify: (() => void) | null = null;
    const stopRoot = provideContext(root, keyA, () => rootVal, (n) => {
      rootNotify = n;
      return () => {
        rootNotify = null;
      };
    });

    // Child receives root value when nested has no provider
    const seen: string[] = [];
    const unsubChild = requestContext(child, keyA, (v) => seen.push(v), true);
    expect(seen).toEqual(['root-1']);

    rootVal = 'root-2';
    rootNotify?.();
    expect(seen).toEqual(['root-1', 'root-2']);

    // Unrelated context events are ignored by provider
    const unrelatedSeen: string[] = [];
    requestContext(child, keyOther, (v) => unrelatedSeen.push(v), false);
    expect(unrelatedSeen).toEqual([]);

    // One-shot (subscribe=false) does not receive subsequent updates
    const onceSeen: string[] = [];
    requestContext(child, keyA, (v) => onceSeen.push(v), false);
    rootVal = 'root-3';
    rootNotify?.();
    expect(onceSeen).toEqual(['root-2']);
    expect(seen).toEqual(['root-1', 'root-2', 'root-3']);

    // Nested provider shadows root provider (stopPropagation isolates subtrees!)
    const stopNested = provideContext(nested, keyA, () => 'nested-isolated');
    const nestedChildSeen: string[] = [];
    requestContext(child, keyA, (v) => nestedChildSeen.push(v), false);
    expect(nestedChildSeen).toEqual(['nested-isolated']);

    unsubChild();
    rootVal = 'root-4';
    rootNotify?.();
    expect(seen).toEqual(['root-1', 'root-2', 'root-3']); // unsubscribed

    stopNested();
    stopRoot();

    // Late-upgrading provider: child requests before provider mounts, microtask retry discovers it!
    const lateParent = new FakeEventTarget();
    const lateChild = new FakeEventTarget(lateParent);
    const lateSeen: string[] = [];
    const unsubLate = requestContext(lateChild, keyA, (v) => lateSeen.push(v), true);
    expect(lateSeen).toEqual([]);
    const stopLate = provideContext(lateParent, keyA, () => 'late-value');
    await Promise.resolve();
    expect(lateSeen).toEqual(['late-value']);

    // Ignore malformed event with no detail
    lateParent.dispatchEvent(new Event(CONTEXT_REQUEST_EVENT));

    unsubLate();
    stopLate();
  });

  it('coordinates client lifecycle, multiple editors, modal handlers, selection, and isolated toolbar registries in GmeWorkspaceStore', async () => {
    const ws = new GmeWorkspaceStore();
    const toolbarRegistry = new ToolbarRegistry();
    const coordinator = createMultiEditorToolbarCoordinator(toolbarRegistry);
    ws.setToolbarRegistry(toolbarRegistry, coordinator);
    expect(ws.getToolbarRegistry()).toBe(toolbarRegistry);

    const client = new MinimalClient();
    const disconnectSpy = vi.fn();
    const staticConn = createStaticClientConnector(client, {
      projectId: 'guest+Demo',
      branchName: 'master',
      onDisconnect: disconnectSpy,
    });

    const states: string[] = [];
    const unsubWs = ws.subscribe((st) => states.push(`${st.status}:${st.activeEditorId ?? '-'}`));

    await ws.connect(staticConn, { projectId: 'guest+Demo', branchName: 'master' });
    expect(ws.getClient()).toBe(client);
    expect(ws.getState().status).toBe('connected');
    expect(ws.getState().projectId).toBe('guest+Demo');
    expect(ws.getState().branchName).toBe('master');

    // Error handling during connect
    await expect(
      ws.connect({
        connect: () => Promise.reject(new Error('network down')),
      }),
    ).rejects.toThrow('network down');
    expect(ws.getState().status).toBe('error');
    expect(ws.getState().errorMessage).toBe('network down');
    expect(disconnectSpy).toHaveBeenCalledTimes(1);

    // Re-attach client directly
    ws.setClient(client, { projectId: 'guest+Demo', branchName: 'dev' });
    expect(ws.getState().status).toBe('connected');
    expect(ws.getState().branchName).toBe('dev');

    // Register modal handler BEFORE canvas mounts AND verify it propagates to existing & future canvases
    const canvas1Handlers = new Map<string, RegisteredModalHandler>();
    const canvas2Handlers = new Map<string, RegisteredModalHandler>();
    const viz1 = makeVisualizer(client, 'act:model', '/m');
    const viz2 = makeVisualizer(client, 'act:meta', '');

    const canvas1: ModalHostLike = {
      getVisualizer: () => viz1,
      registerModalHandler: (k, h) => {
        canvas1Handlers.set(k, h);
        return () => canvas1Handlers.delete(k);
      },
    };
    const canvas2: ModalHostLike = {
      getVisualizer: () => viz2,
      registerModalHandler: (k, h) => {
        canvas2Handlers.set(k, h);
        return () => canvas2Handlers.delete(k);
      },
    };

    const propHandler = vi.fn().mockResolvedValue(null);
    const unsubPropModal = ws.registerModalHandler('property-editor', propHandler);

    const unreg1 = ws.registerEditor('ed1', viz1, { canvas: canvas1 });
    ws.registerEditor('ed1', viz1, { canvas: canvas1 }); // idempotent re-register
    ws.registerEditor('ed2', viz2, { canvas: canvas2, activate: false });

    expect(ws.getEditors().map((e) => e.editorId)).toEqual(['ed1', 'ed2']);
    expect(ws.getActiveEditor()?.editorId).toBe('ed1');
    expect(canvas1Handlers.has('property-editor')).toBe(true);
    expect(canvas2Handlers.has('property-editor')).toBe(true);
    expect(toolbarRegistry.getVisibleItems().map((i) => i.id)).toEqual(['act:model']);

    // Register another modal handler AFTER canvases mounted -> propagates immediately to both!
    const createHandler = vi.fn().mockResolvedValue(null);
    const unsubCreateModal = ws.registerModalHandler('part-browser', createHandler);
    expect(canvas1Handlers.has('part-browser')).toBe(true);
    expect(canvas2Handlers.has('part-browser')).toBe(true);

    // Selection & activeObject sync (engine only accepts ids present in its scene)
    const mkNode = (id: string) => ({ id, name: id, displayName: id, x: 0, y: 0, w: 10, h: 10 });
    viz1.engine.setScene(
      [mkNode('/m/n1'), mkNode('/m/n2')],
      [{ id: '/m/e1', kind: 'conn', src: { nodeId: '/m/n1' }, dst: { nodeId: '/m/n2' } }],
    );
    ws.setSelection(['/m/n1', '/m/ghost'], ['/m/e1']);
    expect(ws.getState().selectionNodeIds).toEqual(['/m/n1']);
    expect(ws.getState().selectionEdgeIds).toEqual(['/m/e1']);

    viz1.engine.setSelection(['/m/n2'], []);
    expect(ws.getState().selectionNodeIds).toEqual(['/m/n2']);

    ws.setActiveObject('/m/sub');
    expect(ws.getState().activeObjectId).toBe('/m/sub');
    expect(viz1.getContext().activeObjectId).toBe('/m/sub');

    // Switch active editor to ed2 -> toolbar automatically switches to MetaEditor action!
    ws.setActiveEditor('ed2');
    expect(ws.getActiveEditor()?.editorId).toBe('ed2');
    expect(toolbarRegistry.getVisibleItems().map((i) => i.id)).toEqual(['act:meta']);

    // Unknown editor id ignored
    ws.setActiveEditor('does-not-exist');
    expect(ws.getActiveEditor()?.editorId).toBe('ed2');

    // Unregister modal handler removes it from all canvases
    unsubPropModal();
    expect(canvas1Handlers.has('property-editor')).toBe(false);
    expect(canvas2Handlers.has('property-editor')).toBe(false);
    unsubCreateModal();

    // Unregister active editor falls back to remaining editor
    ws.unregisterEditor('ed2');
    ws.unregisterEditor('missing');
    expect(ws.getActiveEditor()?.editorId).toBe('ed1');
    expect(toolbarRegistry.getVisibleItems().map((i) => i.id)).toEqual(['act:model']);

    // Also test setToolbarRegistry after editors exist
    const reg2 = new ToolbarRegistry();
    ws.setToolbarRegistry(reg2, createMultiEditorToolbarCoordinator(reg2));
    expect(reg2.getVisibleItems().map((i) => i.id)).toEqual(['act:model']);

    unreg1();
    expect(ws.getActiveEditor()).toBeNull();
    expect(states.length).toBeGreaterThan(0);

    unsubWs();
    await ws.disconnect();
    expect(ws.getClient()).toBeNull();
    ws.dispose();
    viz1.destroy();
    viz2.destroy();
  });

  it('connects and disconnects via createWebGmeBrowserConnector with error propagation', async () => {
    // Missing constructor throws clear message
    await expect(createWebGmeBrowserConnector().connect({ projectId: 'p' })).rejects.toThrow(
      /WebGME browser Client constructor not found/,
    );

    const log: string[] = [];
    let failConnect = false;
    let failSelect = false;

    class FakeNativeClient extends MinimalClient implements WebGmeNativeClientLike {
      constructor(public cfg?: Record<string, unknown>) {
        super();
        log.push(`ctor:${String(cfg?.['serverUrl'] ?? '')}:${JSON.stringify(cfg?.['server'] ?? null)}`);
      }
      connectToDatabase(cb: (err: unknown) => void): void {
        log.push('connect');
        cb(failConnect ? 'db-err' : null);
      }
      selectProject(pid: string, branch: string | null | undefined, cb: (err: unknown) => void): void {
        log.push(`select:${pid}@${branch}`);
        cb(failSelect ? new Error('proj-err') : null);
      }
      disconnectFromDatabase(cb?: (err: unknown) => void): void {
        log.push('disconnect');
        cb?.(null);
      }
    }

    const connector = createWebGmeBrowserConnector({ ClientCtor: FakeNativeClient });
    const res = await connector.connect({
      serverUrl: 'https://gme.example.com',
      projectId: 'guest+Test',
      branchName: 'main',
    });
    expect(res.projectId).toBe('guest+Test');
    expect(res.branchName).toBe('main');
    await res.disconnect?.();
    expect(log).toEqual([
      'ctor:https://gme.example.com:{"protocol":"https","host":"gme.example.com","port":443}',
      'connect',
      'select:guest+Test@main',
      'disconnect',
    ]);

    // Explicit port + pre-existing server config object is merged; http default port
    const merged = createWebGmeBrowserConnector({
      ClientCtor: FakeNativeClient,
      gmeConfig: { server: { port: 1, keep: true } },
    });
    log.length = 0;
    await merged.connect({ serverUrl: 'http://localhost:8888' });
    await merged.connect({ serverUrl: 'http://gme.test' });
    expect(log.filter((l) => l.startsWith('ctor'))).toEqual([
      'ctor:http://localhost:8888:{"port":8888,"keep":true,"protocol":"http","host":"localhost"}',
      'ctor:http://gme.test:{"port":80,"keep":true,"protocol":"http","host":"gme.test"}',
    ]);

    // The stock browser Client only talks to the page origin: cross-origin serverUrl is rejected
    const g = globalThis as Record<string, unknown>;
    g['GME'] = { classes: { Client: FakeNativeClient } };
    g['location'] = { origin: 'http://localhost:8888' };
    try {
      await expect(
        createWebGmeBrowserConnector().connect({ serverUrl: 'http://other.example:9999', projectId: 'p' }),
      ).rejects.toThrow(/connects to the page origin \(http:\/\/localhost:8888\)/);
      await expect(
        createWebGmeBrowserConnector().connect({ serverUrl: 'http://localhost:8888', projectId: 'p' }),
      ).resolves.toMatchObject({ projectId: 'p' });
    } finally {
      delete g['GME'];
      delete g['location'];
    }

    failConnect = true;
    await expect(connector.connect({})).rejects.toThrow('db-err');
    failConnect = false;
    failSelect = true;
    await expect(connector.connect({ projectId: 'guest+Fail' })).rejects.toThrow('proj-err');
  });
});

describe('GmeWorkspaceStore non-visualizer editors and reveal/hover sync', () => {
  it('registers WorkspaceEditorLike doubles, switches active editors, and coordinates reveal/hover', () => {
    const client = {
      getProjectId: () => 'guest+Workspace',
      getActiveBranchName: () => 'master',
      getNode: () => null,
      addUI: () => 'ui-1',
      removeUI: () => {},
      updateTerritory: () => {},
    } as unknown as GmeClientLike;

    const canvasRoot = {
      setContext: vi.fn(),
    };
    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        id: 'diagram',
        displayName: 'Diagram',
      } as VisualizationFlavor,
    });
    const engineSelectSpy = vi.spyOn(viz.engine, 'setSelection');
    viz.setContext({ activeObjectId: '/root' });
    void canvasRoot;

    let customActiveId: string | null = '/doc';
    let customSel: WorkspaceEditorSelection = { nodeIds: ['/a'], edgeIds: ['/e1'] };
    const selListeners = new Set<(sel: WorkspaceEditorSelection) => void>();
    const revealCalls: string[] = [];
    const hoverCalls: Array<string | null> = [];

    const textLike: WorkspaceEditorLike = {
      kind: 'text',
      getClient: () => client,
      getActiveObjectId: () => customActiveId,
      setActiveObject: (nodeId) => {
        customActiveId = nodeId;
      },
      getSelection: () => customSel,
      setSelection: (nodeIds, edgeIds) => {
        customSel = { nodeIds: [...nodeIds], edgeIds: [...(edgeIds ?? [])] };
      },
      onSelectionChange: (fn) => {
        selListeners.add(fn);
        return () => selListeners.delete(fn);
      },
      revealNode: (nodeId) => revealCalls.push(nodeId),
      setHoveredNode: (nodeId) => hoverCalls.push(nodeId),
    };

    const minimalLike: WorkspaceEditorLike = {
      getSelection: () => ({ nodeIds: ['/minimal'] }),
      onSelectionChange: () => () => {},
    };

    const ws = new GmeWorkspaceStore();
    const bridge = createMultiEditorToolbarCoordinator(new ToolbarRegistry());
    const bridgeSetActive = vi.spyOn(bridge, 'setActiveEditor');
    ws.setToolbarRegistry(null, bridge);

    const unsubViz = ws.registerEditor('diagram', viz, { activate: true });
    ws.registerEditor('text', textLike, { activate: false });
    ws.registerEditor('minimal', minimalLike, { activate: false });

    // Trigger toolbar re-wiring with mixed visualizer + WorkspaceEditorLike entries
    ws.setToolbarRegistry(new ToolbarRegistry(), bridge);

    // Selection emitted while inactive is ignored
    for (const fn of selListeners) fn({ nodeIds: ['/ignored'] });
    expect(ws.getState().activeEditorId).toBe('diagram');

    // Switch active editor to WorkspaceEditorLike
    ws.setActiveEditor('text');
    expect(bridgeSetActive).toHaveBeenLastCalledWith(null);
    expect(ws.getState().activeEditorId).toBe('text');
    expect(ws.getState().activeObjectId).toBe('/doc');
    expect(ws.getState().selectionNodeIds).toEqual(['/a']);
    expect(ws.getState().selectionEdgeIds).toEqual(['/e1']);

    // Active editor emits selection
    for (const fn of selListeners) fn({ nodeIds: ['/b'] });
    expect(ws.getState().selectionNodeIds).toEqual(['/b']);
    expect(ws.getState().selectionEdgeIds).toEqual([]);

    // Workspace drives setActiveObject & setSelection on WorkspaceEditorLike
    ws.setActiveObject('/doc2');
    expect(customActiveId).toBe('/doc2');
    expect(ws.getState().activeObjectId).toBe('/doc2');

    ws.setSelection(['/c'], ['/e2']);
    expect(ws.getState().selectionNodeIds).toEqual(['/c']);
    expect(ws.getState().selectionEdgeIds).toEqual(['/e2']);

    // Minimal editor fallback without setSelection/getActiveObjectId
    ws.setActiveEditor('minimal');
    expect(ws.getState().activeObjectId).toBe('/doc2');
    expect(ws.getState().selectionNodeIds).toEqual(['/minimal']);
    ws.setSelection(['/m2']);
    expect(ws.getState().selectionNodeIds).toEqual(['/m2']);
    ws.setSelection(['/m3'], ['/me']);
    expect(ws.getState().selectionEdgeIds).toEqual(['/me']);

    // Targeted revealNode for both WorkspaceEditorLike and WebGMEVisualizer
    ws.revealNode('/target-1', { editorId: 'text' });
    expect(revealCalls).toEqual(['/target-1']);
    ws.revealNode('/target-2', { editorId: 'diagram' });
    expect(engineSelectSpy).toHaveBeenCalledWith(['/target-2'], []);

    // Broadcast revealNode with excludeEditorId
    ws.revealNode('/target-3', { excludeEditorId: 'diagram' });
    expect(revealCalls).toEqual(['/target-1', '/target-3']);
    ws.revealNode('/target-4', { excludeEditorId: 'text' });
    expect(engineSelectSpy).toHaveBeenCalledWith(['/target-4'], []);

    // Hovered node sync (dedupes repeat calls)
    ws.setHoveredNode('/hover-1');
    ws.setHoveredNode('/hover-1');
    expect(hoverCalls).toEqual(['/hover-1']);
    expect(ws.getState().hoveredNodeId).toBe('/hover-1');
    ws.setHoveredNode(null);
    expect(hoverCalls).toEqual(['/hover-1', null]);

    unsubViz();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolbarRegistry } from '@webgme-viz/toolbar';
import {
  GmeWorkspaceStore,
  WebGMEVisualizer,
  createContextKey,
  requestContext,
  type ContextEventTargetLike,
  type ContextRequestEventDetail,
  type GmeClientLike,
  type GmeNodeLike,
  type GmeWorkspaceToolbarBridge,
  type ModalHostLike,
  type RegisteredModalHandler,
  type VisualizationFlavor,
} from '@webgme-viz/visualizer';
import {
  createStaticClientConnector,
  createWebGmeBrowserConnector,
  type WebGmeNativeClientLike,
} from '../src/index.js';

/** Single-node event target: records listeners, no bubbling needed here. */
class SoloTarget implements ContextEventTargetLike {
  readonly listeners = new Set<(ev: Event) => void>();
  addEventListener(_t: string, l: (ev: Event) => void): void {
    this.listeners.add(l);
  }
  removeEventListener(_t: string, l: (ev: Event) => void): void {
    this.listeners.delete(l);
  }
  dispatchEvent(ev: Event): boolean {
    for (const l of this.listeners) l(ev);
    return true;
  }
}

function makeClient(opts: { projectRO?: boolean; commitRO?: boolean; noRO?: boolean } = {}): GmeClientLike {
  const node = (id: string): GmeNodeLike => ({
    getId: () => id,
    getParentId: () => null,
    getBaseId: () => null,
    getChildrenIds: () => [],
    getAttribute: (k) => (k === 'name' ? id : undefined),
    getRegistry: () => undefined,
  });
  const base: GmeClientLike = {
    addUI: () => 't1',
    removeUI: () => {},
    updateTerritory: () => {},
    getNode: node,
  };
  if (opts.noRO) return base;
  return {
    ...base,
    isProjectReadOnly: () => Boolean(opts.projectRO),
    isCommitReadOnly: () => Boolean(opts.commitRO),
  };
}

function makeVisualizer(client: GmeClientLike, id: string, activeObjectId = '/m'): WebGMEVisualizer {
  const flavor: VisualizationFlavor = {
    id: `flavor-${id}`,
    capabilities: { allowRotation: false, connectToConnection: false, allowDragCopy: false, editableTabs: false },
    scope: {
      id: `scope-${id}`,
      getTerritoryPatterns: () => ({}),
      project: () => ({ nodes: [], edges: [] }),
      applyIntent: () => {},
    },
    actions: [],
  };
  return new WebGMEVisualizer({ client, flavor, initialContext: { activeObjectId, activeTabId: null } });
}

const mkNode = (id: string) => ({ id, name: id, displayName: id, x: 0, y: 0, w: 10, h: 10 });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('requestContext edge cases', () => {
  it('is a safe no-op when CustomEvent is unavailable (SSR / Node)', () => {
    vi.stubGlobal('CustomEvent', undefined);
    const cb = vi.fn();
    const stop = requestContext(new SoloTarget(), createContextKey<string>('t:ssr'), cb);
    expect(() => stop()).not.toThrow();
    expect(cb).not.toHaveBeenCalled();
  });

  it('ignores provider callbacks delivered after the requester disposed', () => {
    const key = createContextKey<string>('t:late-cb');
    const host = new SoloTarget();
    let captured: ContextRequestEventDetail<string>['callback'] | null = null;
    host.addEventListener('context-request', (ev) => {
      captured = (ev as CustomEvent<ContextRequestEventDetail<string>>).detail.callback;
    });
    const cb = vi.fn();
    const stop = requestContext(host, key, cb);
    stop();
    captured!('too-late');
    expect(cb).not.toHaveBeenCalled();
  });

  it('skips the microtask retry when disposed before it fires', async () => {
    const host = new SoloTarget();
    const seen = vi.fn();
    host.addEventListener('context-request', seen);
    const stop = requestContext(host, createContextKey<string>('t:retry'), vi.fn());
    expect(seen).toHaveBeenCalledTimes(1);
    stop();
    await Promise.resolve();
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe('connector edge cases', () => {
  it('static connector falls back to defaults, then null', async () => {
    const client = makeClient();
    const withDefaults = createStaticClientConnector(client, { projectId: 'p', branchName: 'b' });
    expect(await withDefaults.connect({})).toMatchObject({ projectId: 'p', branchName: 'b' });

    const bare = createStaticClientConnector(client);
    const res = await bare.connect({});
    expect(res).toMatchObject({ projectId: null, branchName: null, disconnect: undefined });
  });

  it('browser connector uses globalThis.GME.classes.Client, skips project selection, and omits disconnect when unsupported', async () => {
    const selectProject = vi.fn();
    const ctorArgs: unknown[] = [];
    class GlobalClient {
      constructor(cfg?: Record<string, unknown>) {
        ctorArgs.push(cfg);
        return Object.assign(this, makeClient(), {
          connectToDatabase: (cb: (e: unknown) => void) => cb(null),
          selectProject,
        }) as unknown as GlobalClient;
      }
    }
    vi.stubGlobal('GME', { classes: { Client: GlobalClient as unknown as new () => WebGmeNativeClientLike } });

    const res = await createWebGmeBrowserConnector().connect({});
    expect(ctorArgs[0]).toEqual({});
    expect(selectProject).not.toHaveBeenCalled();
    expect(res.projectId).toBeNull();
    expect(res.branchName).toBeNull();
    expect(res.disconnect).toBeUndefined();
  });

  it('browser connector wraps non-Error callback failures', async () => {
    class FailingClient {
      constructor() {
        return Object.assign(this, makeClient(), {
          connectToDatabase: (cb: (e: unknown) => void) => cb('socket closed'),
          selectProject: vi.fn(),
        }) as unknown as FailingClient;
      }
    }
    const connector = createWebGmeBrowserConnector({
      ClientCtor: FailingClient as unknown as new () => WebGmeNativeClientLike,
    });
    await expect(connector.connect({})).rejects.toThrow('socket closed');
  });
});

describe('GmeWorkspaceStore edge cases', () => {
  it('derives readOnly from either project or commit flags and tolerates clients without them', () => {
    const ws = new GmeWorkspaceStore();
    ws.setClient(makeClient({ commitRO: true }));
    expect(ws.getState().readOnly).toBe(true);
    ws.setClient(makeClient({ projectRO: true }));
    expect(ws.getState().readOnly).toBe(true);
    ws.setClient(makeClient({ noRO: true }));
    expect(ws.getState().readOnly).toBe(false);

    ws.setClient(makeClient(), { projectId: 'p', branchName: 'b' });
    ws.setClient(null);
    expect(ws.getState()).toMatchObject({ status: 'disconnected', projectId: 'p', branchName: 'b' });
  });

  it('connect handles results without disconnect/meta and non-Error rejections', async () => {
    const ws = new GmeWorkspaceStore();
    await ws.connect({ connect: async () => ({ client: makeClient() }) });
    expect(ws.getState()).toMatchObject({ status: 'connected', projectId: null, branchName: null });

    await ws.connect({ connect: async () => ({ client: makeClient() }) }, { projectId: 'p', branchName: 'b' });
    expect(ws.getState()).toMatchObject({ projectId: 'p', branchName: 'b' });

    await expect(
      ws.connect({
        connect: async () => {
          throw 'boom';
        },
      }),
    ).rejects.toBe('boom');
    expect(ws.getState()).toMatchObject({ status: 'error', errorMessage: 'boom' });

    await ws.disconnect();
    expect(ws.getState().status).toBe('disconnected');
    await ws.disconnect(); // already disconnected -> no state churn
  });

  it('adopts the visualizer client, ignores non-active selection, and falls back when no editor/client is active', () => {
    const ws = new GmeWorkspaceStore();
    const listener = vi.fn();
    const unsubListener = ws.subscribe(listener);

    // No editors: selection & activeObject land in state only
    ws.setSelection(['/x']);
    expect(ws.getState().selectionNodeIds).toEqual(['/x']);
    expect(ws.getState().selectionEdgeIds).toEqual([]);
    ws.setActiveObject('/root');
    expect(ws.getState().activeObjectId).toBe('/root');
    expect(ws.getActiveEditor()).toBeNull();

    // No client yet -> setActiveEditor(null) keeps status
    ws.setActiveEditor(null);
    expect(ws.getState().status).toBe('disconnected');

    const client = makeClient();
    const vizA = makeVisualizer(client, 'a');
    const vizB = makeVisualizer(client, 'b', '/other');
    ws.registerEditor('a', vizA);
    expect(ws.getClient()).toBe(client); // adopted from visualizer
    ws.registerEditor('b', vizB, { activate: false });

    // Selection on non-active editor B is ignored
    vizB.engine.setScene([mkNode('/b1')], []);
    vizB.engine.setSelection(['/b1']);
    expect(ws.getState().selectionNodeIds).toEqual([]);

    // Explicit editorId for setActiveObject targets B without switching focus
    ws.setActiveObject('/b-root', { editorId: 'b' });
    expect(vizB.getContext().activeObjectId).toBe('/b-root');
    expect(ws.getActiveEditor()?.editorId).toBe('a');

    // Unregister non-active editor -> active stays
    ws.unregisterEditor('b');
    ws.unregisterEditor('b'); // unknown -> no-op
    expect(ws.getActiveEditor()?.editorId).toBe('a');

    unsubListener();
    const before = listener.mock.calls.length;
    ws.setSelection([]);
    expect(listener.mock.calls.length).toBe(before);
    ws.dispose();
    expect(ws.getEditors()).toEqual([]);
  });

  it('swaps toolbar registries/bridges and re-binds existing editors', () => {
    const ws = new GmeWorkspaceStore();
    const client = makeClient();
    ws.registerEditor('a', makeVisualizer(client, 'a'));
    ws.registerEditor('b', makeVisualizer(client, 'b'), { activate: false });

    const registry = new ToolbarRegistry();
    ws.setToolbarRegistry(registry);
    expect(ws.getToolbarRegistry()).toBe(registry);

    const unsubs = { a: vi.fn(), b: vi.fn() };
    const bridge: GmeWorkspaceToolbarBridge = {
      registerEditor: vi.fn((id: string) => unsubs[id as 'a' | 'b']),
      setActiveEditor: vi.fn(),
      dispose: vi.fn(),
    };
    ws.setToolbarRegistry(registry, bridge);
    expect(bridge.registerEditor).toHaveBeenCalledWith('a', expect.anything(), { activate: true });
    expect(bridge.registerEditor).toHaveBeenCalledWith('b', expect.anything(), { activate: false });

    ws.setToolbarRegistry(null, null);
    expect(bridge.dispose).toHaveBeenCalledTimes(1);
    ws.dispose();
    expect(unsubs.a).toHaveBeenCalled();
    expect(unsubs.b).toHaveBeenCalled();
  });

  it('modal handlers skip canvas-less editors, replace per kind, and stale unsubscribers are inert', () => {
    const ws = new GmeWorkspaceStore();
    const client = makeClient();
    const handlers = new Map<string, RegisteredModalHandler>();
    const removed = vi.fn();
    const canvas: ModalHostLike = {
      getVisualizer: () => null,
      registerModalHandler: (k, h) => {
        handlers.set(k, h);
        return () => {
          removed(k);
          handlers.delete(k);
        };
      },
    };
    ws.registerEditor('plain', makeVisualizer(client, 'plain')); // no canvas
    ws.registerEditor('withCanvas', makeVisualizer(client, 'c'), { canvas, activate: false });

    const h1 = vi.fn().mockResolvedValue(null);
    const h2 = vi.fn().mockResolvedValue(null);
    const unsub1 = ws.registerModalHandler('pe', h1);
    const unsub2 = ws.registerModalHandler('pe', h2); // replaces h1 on the canvas
    expect(removed).toHaveBeenCalledTimes(1);
    expect(handlers.get('pe')).toBe(h2);

    unsub1(); // stale -> must not remove h2
    expect(handlers.get('pe')).toBe(h2);
    unsub2();
    expect(handlers.has('pe')).toBe(false);
    ws.dispose();
  });
});

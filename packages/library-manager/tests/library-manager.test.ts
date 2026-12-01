import { describe, expect, it, vi } from 'vitest';
import type { GmeNodeLike, ToolbarButtonItemLike, ToolbarRegistryLike } from '@webgme-viz/visualizer';
import {
  LibraryManagerController,
  canRefreshFromOrigin,
  collectLibraries,
  createClientLibraryService,
  errorMessage,
  formatLibraryOrigin,
  getLibraryCapabilities,
  isLibraryActionAvailable,
  isTopLevelLibrary,
  isWebGmeLibraryClient,
  parseProjectUrl,
  toClientLibraryArgument,
  validateLibraryName,
  wireLibraryManager,
  type LibraryManagerElementLike,
  type LibraryManagerEvent,
  type LibraryOrigin,
  type LibraryServiceLike,
  type WebGmeLibraryClientLike,
} from '../src/index.js';

type Cb = (err: unknown) => void;

/** Callback-style fake of the classic webgme-engine library API. */
class FakeLibraryClient implements WebGmeLibraryClientLike {
  libs = new Map<string, { rootId: string; origin: LibraryOrigin | null; concepts: string[]; sheets: number }>();
  calls: Array<[string, ...unknown[]]> = [];
  territories = new Map<string, () => void>();
  failNext: string | null = null;
  private seq = 1;

  constructor() {
    this.install('SignalLib', { projectId: 'guest+Signals', branchName: 'master', commitHash: '#abc1234def' }, ['Block', 'Filter'], 2);
    this.install('SignalLib.Units', null, ['Meter'], 0);
  }

  install(name: string, origin: LibraryOrigin | null, concepts: string[], sheets: number): void {
    this.libs.set(name, { rootId: `/L${this.seq++}`, origin, concepts, sheets });
  }

  addUI(_ctx: unknown, cb: () => void): string {
    const id = `t${this.seq++}`;
    this.territories.set(id, cb);
    return id;
  }
  removeUI(id: string): void {
    this.territories.delete(id);
  }
  updateTerritory(id: string, patterns: unknown): void {
    this.calls.push(['updateTerritory', patterns]);
    this.territories.get(id)?.();
  }
  fire(): void {
    for (const cb of this.territories.values()) cb();
  }
  getNode(id: string): GmeNodeLike | null {
    if (id === '') {
      return {
        getId: () => '',
        getParentId: () => null,
        getChildrenIds: () => [],
        getAttribute: () => 'ROOT',
        getRegistry: () => undefined,
        getLibraryRootId: (name) => this.libs.get(name)?.rootId ?? null,
      };
    }
    const lib = Array.from(this.libs.entries()).find(([, l]) => l.rootId === id);
    if (lib) {
      return {
        getId: () => id,
        getParentId: () => '',
        getChildrenIds: () => [],
        getAttribute: () => lib[0],
        getRegistry: (k) => (k === 'MetaSheets' ? Array.from({ length: lib[1].sheets }, (_, i) => ({ SetID: `s${i}` })) : undefined),
      };
    }
    return null;
  }
  getAllMetaNodes(): GmeNodeLike[] {
    const out: GmeNodeLike[] = [];
    for (const [name, lib] of this.libs) {
      for (const c of lib.concepts) {
        out.push({
          getId: () => `${lib.rootId}/${c}`,
          getParentId: () => lib.rootId,
          getChildrenIds: () => [],
          getAttribute: () => c,
          getRegistry: () => undefined,
          getNamespace: () => name,
        });
      }
    }
    out.push({ getId: () => '/p', getParentId: () => '', getChildrenIds: () => [], getAttribute: () => 'P', getRegistry: () => undefined });
    return out;
  }
  getLibraryNames(): string[] {
    return Array.from(this.libs.keys());
  }
  getLibraryInfo(name: string): LibraryOrigin | null {
    return this.libs.get(name)?.origin ?? null;
  }
  addLibrary(name: string, arg: string | LibraryOrigin, cb: Cb): void {
    this.calls.push(['addLibrary', name, arg]);
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      cb(e);
      return;
    }
    this.install(name, typeof arg === 'string' ? null : arg, ['X'], 1);
    cb(null);
  }
  updateLibrary(name: string, arg: string | LibraryOrigin | null, cb: Cb): void {
    this.calls.push(['updateLibrary', name, arg]);
    cb(null);
  }
  removeLibrary(name: string): void {
    this.calls.push(['removeLibrary', name]);
    for (const k of [...this.libs.keys()]) if (k === name || k.startsWith(`${name}.`)) this.libs.delete(k);
  }
  renameLibrary(oldName: string, newName: string): void {
    this.calls.push(['renameLibrary', oldName, newName]);
    if (newName === 'Boom') throw new Error('core refused');
    const lib = this.libs.get(oldName)!;
    this.libs.delete(oldName);
    this.libs.set(newName, lib);
  }
  getProjects(_opts: Record<string, unknown>, cb: (err: unknown, list?: Array<{ _id: string; branches?: Record<string, string> }>) => void): void {
    cb(null, [{ _id: 'guest+Signals', branches: { master: '#1' } }, { _id: 'guest+Bare' }]);
  }
}

describe('@webgme-viz/library-manager: core helpers', () => {
  it('validates names, parses project URLs and converts sources to client arguments', () => {
    expect(validateLibraryName('')).toMatch(/required/);
    expect(validateLibraryName('a.b')).toMatch(/"\."/);
    expect(validateLibraryName('a b')).toMatch(/letters/);
    expect(validateLibraryName('Sig', ['Sig'])).toMatch(/already exists/);
    expect(validateLibraryName(' My_Lib-2 ')).toBeNull();

    expect(parseProjectUrl('')).toBeNull();
    expect(parseProjectUrl('http://x/?branch=master')).toBeNull();
    expect(parseProjectUrl('http://x/')).toBeNull();
    expect(parseProjectUrl('http://x/?project=guest%2BLib&branch=dev&node=%2F1#frag')).toEqual({ projectId: 'guest+Lib', branchName: 'dev' });
    expect(parseProjectUrl('?project=guest%2BLib&commit=%23abc')).toEqual({ projectId: 'guest+Lib', commitHash: '#abc' });

    expect(toClientLibraryArgument({ kind: 'file', blobHash: ' abc ' })).toBe('abc');
    expect(() => toClientLibraryArgument({ kind: 'file', blobHash: ' ' })).toThrow(/package/);
    expect(toClientLibraryArgument({ kind: 'seed', seedName: 'EmptyProject' })).toBe('EmptyProject');
    expect(() => toClientLibraryArgument({ kind: 'seed', seedName: '' })).toThrow(/seed/);
    expect(toClientLibraryArgument({ kind: 'url', url: '/?project=a%2Bb' })).toEqual({ projectId: 'a+b' });
    expect(() => toClientLibraryArgument({ kind: 'url', url: 'nope' })).toThrow(/project id/);
    expect(toClientLibraryArgument({ kind: 'project', projectId: 'a+b' })).toEqual({ projectId: 'a+b', branchName: 'master' });
    expect(toClientLibraryArgument({ kind: 'project', projectId: 'a+b', branchName: 'dev', commitHash: '#c' })).toEqual({ projectId: 'a+b', commitHash: '#c' });
    expect(() => toClientLibraryArgument({ kind: 'project', projectId: '' })).toThrow(/source project/);

    expect(formatLibraryOrigin(null)).toMatch(/file/);
    expect(formatLibraryOrigin({ projectId: 'a+b', branchName: 'master', commitHash: '#abcdef123' })).toBe('a+b · branch master @ abcdef1');
    expect(formatLibraryOrigin({ projectId: 'a+b' })).toBe('a+b · commit');
    expect(canRefreshFromOrigin({ projectId: 'a', branchName: 'm' })).toBe(true);
    expect(canRefreshFromOrigin({ projectId: 'a' })).toBe(false);
    expect(canRefreshFromOrigin(null)).toBe(false);
    expect(isTopLevelLibrary('a')).toBe(true);
    expect(isTopLevelLibrary('a.b')).toBe(false);
    expect(errorMessage(new Error('e'))).toBe('e');
    expect(errorMessage('s')).toBe('s');
    expect(errorMessage({ message: 'm' })).toBe('m');
    expect(errorMessage(7)).toBe('7');
  });

  it('collects libraries with nesting, origins, concepts and sheet counts', () => {
    const libs = collectLibraries(new FakeLibraryClient());
    expect(libs).toEqual([
      {
        name: 'SignalLib',
        shortName: 'SignalLib',
        parent: null,
        depth: 0,
        rootId: '/L1',
        origin: { projectId: 'guest+Signals', branchName: 'master', commitHash: '#abc1234def' },
        metaNodeIds: ['/L1/Block', '/L1/Filter'],
        sheetCount: 2,
      },
      {
        name: 'SignalLib.Units',
        shortName: 'Units',
        parent: 'SignalLib',
        depth: 1,
        rootId: '/L2',
        origin: null,
        metaNodeIds: ['/L2/Meter'],
        sheetCount: 0,
      },
    ]);
    const bare = collectLibraries({
      addUI: () => 't',
      removeUI: () => {},
      updateTerritory: () => {},
      getNode: () => null,
      getLibraryNames: () => ['Lonely'],
    });
    expect(bare[0]).toMatchObject({ rootId: null, origin: null, metaNodeIds: [], sheetCount: 0 });
    expect(collectLibraries({ addUI: () => 't', removeUI: () => {}, updateTerritory: () => {}, getNode: () => null })).toEqual([]);
  });

  it('gates actions by capability, config, nesting, origin and read-only state', () => {
    const caps = getLibraryCapabilities(createClientLibraryService(new FakeLibraryClient(), { restBaseUrl: false }));
    expect(caps).toEqual({ add: true, update: true, remove: true, rename: true, sourceProjects: true, seeds: false });
    const [top, nested] = collectLibraries(new FakeLibraryClient());
    const can = (action: Parameters<typeof isLibraryActionAvailable>[0], extra: Partial<Parameters<typeof isLibraryActionAvailable>[1]> = {}) =>
      isLibraryActionAvailable(action, { capabilities: caps, library: top, ...extra });
    expect(['add', 'update', 'refresh', 'remove', 'rename', 'view', 'follow'].every((a) => can(a as never))).toBe(true);
    expect(can('remove', { library: nested })).toBe(false);
    expect(can('refresh', { library: nested })).toBe(false);
    expect(can('view', { library: nested })).toBe(true);
    expect(can('follow', { library: nested })).toBe(false);
    expect(can('add', { readOnly: true })).toBe(false);
    expect(can('rename', { readOnly: true })).toBe(false);
    expect(can('view', { library: null })).toBe(false);
    expect(can('rename', { config: { hiddenActions: ['rename'] } })).toBe(false);
    expect(Object.values(getLibraryCapabilities(null)).some(Boolean)).toBe(false);
  });
});

describe('@webgme-viz/library-manager: classic client adapter', () => {
  it('maps the classic library API onto promises and watches ROOT for changes', async () => {
    const c = new FakeLibraryClient();
    expect(isWebGmeLibraryClient(c)).toBe(true);
    expect(isWebGmeLibraryClient({})).toBe(false);
    expect(isWebGmeLibraryClient(null)).toBe(false);
    const svc = createClientLibraryService(c, { restBaseUrl: false });
    expect(svc.listLibraries().map((l) => l.name)).toEqual(['SignalLib', 'SignalLib.Units']);

    const changes = vi.fn();
    const off = svc.onChange!(changes);
    expect(c.calls.at(-1)).toEqual(['updateTerritory', { '': { children: 1 } }]);
    c.fire();
    expect(changes).toHaveBeenCalledTimes(2);
    off();
    c.fire();
    expect(changes).toHaveBeenCalledTimes(2);

    await svc.addLibrary!(' PlantLib ', { kind: 'project', projectId: 'guest+Plant', branchName: 'dev' });
    expect(c.calls.at(-1)).toEqual(['addLibrary', 'PlantLib', { projectId: 'guest+Plant', branchName: 'dev' }]);
    await svc.updateLibrary!('PlantLib', null);
    expect(c.calls.at(-1)).toEqual(['updateLibrary', 'PlantLib', null]);
    await svc.updateLibrary!('PlantLib', { kind: 'file', blobHash: 'f'.repeat(40) });
    expect(c.calls.at(-1)).toEqual(['updateLibrary', 'PlantLib', 'f'.repeat(40)]);
    await svc.renameLibrary!('PlantLib', ' Plant2 ');
    expect(c.calls.at(-1)).toEqual(['renameLibrary', 'PlantLib', 'Plant2']);
    await expect(svc.renameLibrary!('Plant2', 'Boom')).rejects.toThrow('core refused');
    await svc.removeLibrary!('Plant2');
    expect(c.libs.has('Plant2')).toBe(false);
    c.failNext = 'server says no';
    await expect(svc.addLibrary!('X', { kind: 'seed', seedName: 's' })).rejects.toThrow('server says no');
    await expect(svc.addLibrary!('Y', { kind: 'url', url: 'bad' })).rejects.toThrow(/project id/);

    expect(await svc.listSourceProjects!()).toEqual([
      { id: 'guest+Signals', branches: { master: '#1' } },
      { id: 'guest+Bare', branches: {} },
    ]);
    expect(svc.listSeeds).toBeUndefined();
  });

  it('supports configured seeds, REST seeds, custom source projects and minimal clients', async () => {
    const c = new FakeLibraryClient();
    const custom = createClientLibraryService(c, {
      seeds: ['A', 'B'],
      listSourceProjects: async () => [{ id: 'x+y', branches: {} }],
    });
    expect(await custom.listSeeds!()).toEqual(['A', 'B']);
    expect(await custom.listSourceProjects!()).toEqual([{ id: 'x+y', branches: {} }]);

    const fetch = vi.fn(async (url: string) => ({ ok: url.endsWith('/seeds'), status: 200, json: async () => ['S1', 2] }));
    const rest = createClientLibraryService(c, { restBaseUrl: 'srv/api/', fetch });
    expect(await rest.listSeeds!()).toEqual(['S1', '2']);
    expect(fetch).toHaveBeenCalledWith('srv/api/seeds', { method: 'GET', credentials: 'include' });
    const notOk = createClientLibraryService(c, { fetch: async () => ({ ok: false, status: 500, json: async () => [] }) });
    expect(await notOk.listSeeds!()).toEqual([]);
    const weird = createClientLibraryService(c, { fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
    expect(await weird.listSeeds!()).toEqual([]);
    const broken = createClientLibraryService(c, {
      fetch: async () => {
        throw new Error('offline');
      },
    });
    expect(await broken.listSeeds!()).toEqual([]);

    const minimal = createClientLibraryService(
      { addUI: () => 't', removeUI: () => {}, updateTerritory: () => {}, getNode: () => null },
      { restBaseUrl: false },
    );
    expect(Object.values(getLibraryCapabilities(minimal)).some(Boolean)).toBe(false);
    expect(minimal.listLibraries()).toEqual([]);
    const emptyProjects = createClientLibraryService(
      {
        addUI: () => 't',
        removeUI: () => {},
        updateTerritory: () => {},
        getNode: () => null,
        getProjects: (_o, cb) => cb(null, undefined),
      },
      { restBaseUrl: false },
    );
    expect(await emptyProjects.listSourceProjects!()).toEqual([]);
  });
});

describe('@webgme-viz/library-manager: LibraryManagerController', () => {
  it('lists, adds, updates, refreshes, renames, removes and views libraries', async () => {
    const c = new FakeLibraryClient();
    const svc = createClientLibraryService(c, { restBaseUrl: false, seeds: ['Seed1'] });
    const ctl = new LibraryManagerController({ service: svc });
    const events: LibraryManagerEvent[] = [];
    ctl.onEvent((e) => events.push(e));
    const seen = vi.fn();
    const unsub = ctl.subscribe(seen);
    expect(ctl.getState().libraries.map((l) => l.name)).toEqual(['SignalLib', 'SignalLib.Units']);
    expect(ctl.getService()).toBe(svc);
    expect(ctl.getLibrary(null)).toBeNull();

    await ctl.loadSources();
    expect(ctl.getState().seeds).toEqual(['Seed1']);
    expect(ctl.getState().sourceProjects.map((p) => p.id)).toEqual(['guest+Signals', 'guest+Bare']);

    expect(await ctl.addLibrary('bad.name', { kind: 'seed', seedName: 'Seed1' })).toBe(false);
    expect(ctl.getState().error).toMatch(/"\."/);
    expect(await ctl.addLibrary('SignalLib', { kind: 'seed', seedName: 'Seed1' })).toBe(false);
    expect(await ctl.addLibrary('Units', { kind: 'seed', seedName: 'Seed1' })).toBe(true);
    expect(await ctl.addLibrary('UrlLib', { kind: 'url', url: 'http://h/' })).toBe(false);
    expect(ctl.getState().error).toMatch(/project id/);
    expect(await ctl.addLibrary('Plant', { kind: 'project', projectId: 'guest+Plant', branchName: 'master' })).toBe(true);
    expect(ctl.getState().notice).toBe('Library "Plant" added.');
    expect(ctl.getState().libraries.map((l) => l.name)).toContain('Plant');
    c.failNext = 'quota exceeded';
    expect(await ctl.addLibrary('Q', { kind: 'seed', seedName: 'Seed1' })).toBe(false);
    expect(ctl.getState().error).toBe('quota exceeded');
    ctl.clearMessages();
    ctl.clearMessages();
    expect(ctl.getState().error).toBeNull();

    expect(await ctl.updateLibrary('Plant', { kind: 'file', blobHash: 'b'.repeat(40) })).toBe(true);
    expect(await ctl.updateLibrary('Plant', { kind: 'file', blobHash: '' })).toBe(false);
    expect(await ctl.updateLibrary('SignalLib.Units', { kind: 'seed', seedName: 'Seed1' })).toBe(false);
    expect(await ctl.refreshFromOrigin('SignalLib')).toBe(true);
    expect(ctl.getState().notice).toMatch(/refreshed from guest\+Signals \/ master/);
    expect(await ctl.refreshFromOrigin('Units')).toBe(false);
    expect(ctl.getState().error).toMatch(/no origin branch/);

    expect(ctl.view('SignalLib')).toBe(true);
    expect(ctl.getState().viewing).toBe('SignalLib');
    expect(await ctl.renameLibrary('SignalLib', 'Signals')).toBe(true);
    expect(ctl.getState().viewing).toBe('Signals');
    expect(await ctl.renameLibrary('Signals', 'Signals')).toBe(true);
    expect(await ctl.renameLibrary('Signals', 'Plant')).toBe(false);
    expect(await ctl.renameLibrary('Signals', 'Boom')).toBe(false);
    expect(ctl.getState().error).toBe('core refused');
    expect(await ctl.removeLibrary('Signals')).toBe(true);
    expect(ctl.getState().viewing).toBeNull();
    expect(ctl.view('Nope')).toBe(false);
    expect(ctl.view(null)).toBe(true);
    expect(await ctl.removeLibrary('Units')).toBe(true);

    expect(events.map((e) => e.type)).toEqual(['added', 'added', 'updated', 'updated', 'renamed', 'removed', 'removed']);
    c.fire();
    expect(seen).toHaveBeenCalled();
    unsub();
  });

  it('honors read-only mode, config, missing services and refresh failures', async () => {
    const c = new FakeLibraryClient();
    const ctl = new LibraryManagerController({
      service: createClientLibraryService(c, { restBaseUrl: false }),
      config: { sources: ['file'] },
      readOnly: true,
    });
    expect(ctl.isReadOnly()).toBe(true);
    expect(await ctl.addLibrary('A', { kind: 'file', blobHash: 'h' })).toBe(false);
    ctl.setReadOnly(false);
    ctl.setReadOnly(false);
    expect(await ctl.addLibrary('A', { kind: 'seed', seedName: 's' })).toBe(false);
    expect(ctl.getState().error).toMatch(/disabled/);
    expect(await ctl.addLibrary('A', { kind: 'file', blobHash: 'h' })).toBe(true);
    ctl.setConfig({ hiddenActions: ['remove'] });
    expect(ctl.getConfig().hiddenActions).toEqual(['remove']);
    expect(await ctl.removeLibrary('A')).toBe(false);

    const failing: LibraryServiceLike = {
      listLibraries: () => {
        throw new Error('not loaded');
      },
    };
    const ctl2 = new LibraryManagerController({ service: failing });
    expect(ctl2.getState().error).toBe('not loaded');
    expect(await ctl2.updateLibrary('x', { kind: 'file', blobHash: 'h' })).toBe(false);
    expect(await ctl2.refreshFromOrigin('x')).toBe(false);
    expect(await ctl2.renameLibrary('x', 'y')).toBe(false);
    await ctl2.loadSources();

    const empty = new LibraryManagerController();
    empty.refresh();
    await empty.loadSources();
    expect(await empty.addLibrary('a', { kind: 'file', blobHash: 'h' })).toBe(false);
    empty.setService(null);
    const other = { listLibraries: () => [] } satisfies LibraryServiceLike;
    empty.setService(other);
    empty.setService(other);
    expect(empty.getService()).toBe(other);
    empty.dispose();
    expect(empty.getService()).toBeNull();
  });
});

describe('@webgme-viz/library-manager: wireLibraryManager', () => {
  function fakeElement() {
    const controller = new LibraryManagerController();
    const listeners = new Map<string, (ev: Event) => void>();
    const el: LibraryManagerElementLike = {
      mode: 'popup',
      config: {},
      controller,
      setService: (s) => controller.setService(s),
      setClient: vi.fn(),
      openPopup: vi.fn(),
      close: vi.fn(),
      viewLibrary: (name) => void controller.view(name),
      render: vi.fn(),
      addEventListener: (t, fn) => listeners.set(t, fn),
      removeEventListener: (t) => listeners.delete(t),
    };
    return { el, controller, listeners };
  }

  it('wires service, client, callbacks and a live toolbar button', async () => {
    expect(() => wireLibraryManager()).toThrow(/element/);
    const { el, controller, listeners } = fakeElement();
    const c = new FakeLibraryClient();
    const items: ToolbarButtonItemLike[][] = [];
    const unregister = vi.fn();
    const registry: ToolbarRegistryLike = {
      registerSource: (_s, list) => {
        items.push([...list]);
        return unregister;
      },
    };
    const onChange = vi.fn();
    const onFollowOrigin = vi.fn();
    const onFocusPanel = vi.fn();
    const wired = wireLibraryManager({
      element: el,
      client: c,
      service: createClientLibraryService(c, { restBaseUrl: false }),
      config: { hiddenActions: ['follow'] },
      toolbarRegistry: registry,
      onChange,
      onFollowOrigin,
      onFocusPanel,
    });
    expect(el.setClient).toHaveBeenCalledWith(c);
    expect(el.config).toEqual({ hiddenActions: ['follow'] });
    expect(items.at(-1)?.[0]).toMatchObject({ id: 'global:libraries', label: 'Libraries (2)', group: 'project' });
    items.at(-1)![0]!.onClick();
    expect(el.openPopup).toHaveBeenCalledTimes(1);
    wired.setMode('panel');
    items.at(-1)![0]!.onClick();
    expect(onFocusPanel).toHaveBeenCalledTimes(1);

    await controller.addLibrary('Plant', { kind: 'seed', seedName: 's' });
    expect(items.at(-1)?.[0]?.label).toBe('Libraries (3)');
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ type: 'added', name: 'Plant' }));
    const count = items.length;
    controller.clearMessages();
    expect(items.length).toBe(count);

    listeners.get('gme-library-follow')?.({ detail: { name: 'SignalLib', origin: { projectId: 'p' } } } as unknown as Event);
    listeners.get('gme-library-follow')?.({ detail: {} } as unknown as Event);
    expect(onFollowOrigin).toHaveBeenCalledTimes(1);
    expect(onFollowOrigin).toHaveBeenCalledWith('SignalLib', { projectId: 'p' });

    wired.viewLibrary('SignalLib');
    expect(controller.getState().viewing).toBe('SignalLib');
    wired.setConfig({});
    wired.setClient(null);
    const other = { listLibraries: () => [] };
    wired.setService(other);
    expect(controller.getService()).toBe(other);
    wired.openPopup();
    wired.close();
    wired.dispose();
    expect(unregister).toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it('supports static toolbar labels and minimal wiring', () => {
    const { el } = fakeElement();
    const items: ToolbarButtonItemLike[] = [];
    const wired = wireLibraryManager({
      element: el,
      toolbarRegistry: { registerSource: (_s, list) => (items.push(...list), () => {}) },
      toolbarButton: { label: 'Libs', id: 'x:libs', group: 'g', title: 't', priority: 1, sourceId: 'src' },
    });
    expect(items[0]).toMatchObject({ id: 'x:libs', label: 'Libs', title: 't' });
    wired.setMode('panel');
    items[0]!.onClick();
    wired.dispose();
  });
});

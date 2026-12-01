import { describe, expect, it, vi } from 'vitest';
import {
  GmeWorkspaceStore,
  type GmeClientLike,
  type GmeNodeLike,
  type ToolbarRegistryLike,
  type WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import {
  InMemoryPluginService,
  PluginRunnerController,
  addValidPlugin,
  buildDefaultPluginConfig,
  createClientPluginService,
  filterPluginIdsByConfig,
  formatValidPlugins,
  inspectValidPlugins,
  parseValidPlugins,
  removeValidPlugin,
  resetInstanceValidPlugins,
  resolveConceptNodeId,
  resolveExecutionSide,
  resolveManageTargetNode,
  resolvePluginTarget,
  setNodeValidPlugins,
  validatePluginConfig,
  wirePluginRunner,
  type PluginMetadata,
  type PluginRunnerElementLike,
} from '../src/index.js';

interface FakeNodeRecord {
  id: string;
  name: string;
  baseId?: string | null;
  metaTypeId?: string | null;
  isMeta?: boolean;
  isLibrary?: boolean;
  ownReg: Record<string, unknown>;
}

class FakePluginClient implements GmeClientLike {
  public readonly nodes = new Map<string, FakeNodeRecord>();
  public readOnly = false;
  public commitReadOnly = false;
  public runServerCalls: Array<{ pluginId: string; context: Record<string, unknown> }> = [];
  public runBrowserCalls: Array<{ pluginId: string; context: Record<string, unknown> }> = [];
  public abortCalls: string[] = [];
  public serverResult: unknown = {
    success: true,
    pluginId: 'CodeGen',
    pluginName: 'CodeGen',
    messages: [{ severity: 'info', message: 'ok', activeNode: { id: '/m/p1', name: 'P1' } }],
    artifacts: ['hash123'],
    commits: [{ commitHash: '#c1', branchName: 'master', status: 'SYNCED' }],
  };
  public serverErr: unknown = null;

  put(rec: FakeNodeRecord): void {
    this.nodes.set(rec.id, rec);
  }
  addUI(): string {
    return 't1';
  }
  removeUI(): void {}
  updateTerritory(): void {}
  isProjectReadOnly(): boolean {
    return this.readOnly;
  }
  isCommitReadOnly(): boolean {
    return this.commitReadOnly;
  }
  getActiveBranchName(): string | null {
    return 'master';
  }
  getActiveCommitHash(): string | null {
    return '#abc';
  }
  setRegistry(nodeId: string, name: string, value: unknown): void {
    const rec = this.nodes.get(nodeId);
    if (rec) rec.ownReg[name] = value;
  }
  delRegistry(nodeId: string, name: string): void {
    const rec = this.nodes.get(nodeId);
    if (rec) delete rec.ownReg[name];
  }
  startTransaction(): void {}
  completeTransaction(): void {}
  filterPlugins(pluginIds: readonly string[], nodePath = ''): string[] {
    const node = this.getNode(nodePath);
    const valid = parseValidPlugins(node?.getRegistry('validPlugins'));
    return valid.filter((id) => pluginIds.includes(id));
  }
  getCurrentPluginContext(
    pluginId?: string,
    activeNodeId = '',
    activeSelectionIds: readonly string[] = [],
  ): Record<string, unknown> {
    return {
      managerConfig: {
        project: 'guest+Demo',
        branchName: 'master',
        commitHash: '#abc',
        activeNode: activeNodeId,
        activeSelection: [...activeSelectionIds],
        namespace: '',
      },
      pluginConfig: null,
      pluginId,
    };
  }
  runServerPlugin(
    pluginId: string,
    context: Record<string, unknown>,
    cb: (err: unknown, result?: unknown) => void,
  ): void {
    this.runServerCalls.push({ pluginId, context });
    cb(this.serverErr, this.serverResult);
  }
  runBrowserPlugin(
    pluginId: string,
    context: Record<string, unknown>,
    cb: (err: unknown, result?: unknown) => void,
  ): void {
    this.runBrowserCalls.push({ pluginId, context });
    cb(null, { success: true, pluginId, pluginName: pluginId, messages: [], artifacts: [] });
  }
  abortPlugin(executionId: string): void {
    this.abortCalls.push(executionId);
  }
  getNode(id: string): GmeNodeLike | null {
    const rec = this.nodes.get(id);
    if (!rec) return null;
    const resolveReg = (k: string): unknown => {
      let cur: FakeNodeRecord | undefined = rec;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (k in cur.ownReg) return cur.ownReg[k];
        cur = cur.baseId ? this.nodes.get(cur.baseId) : undefined;
      }
      return undefined;
    };
    return {
      getId: () => rec.id,
      getParentId: () => null,
      getBaseId: () => rec.baseId ?? null,
      getMetaTypeId: rec.metaTypeId !== undefined ? () => rec.metaTypeId! : undefined,
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? rec.name : undefined),
      getRegistry: resolveReg,
      getOwnRegistry: (k) => rec.ownReg[k],
      isMetaNode: () => Boolean(rec.isMeta),
      isLibraryElement: () => Boolean(rec.isLibrary),
    };
  }
}

function seedHierarchy(client: FakePluginClient): void {
  client.put({ id: '', name: 'ROOT', isMeta: true, ownReg: { validPlugins: 'RootCheck' } });
  client.put({
    id: '/meta/Block',
    name: 'Block',
    isMeta: true,
    ownReg: { validPlugins: 'Validator CodeGen' },
  });
  client.put({
    id: '/meta/LibBlock',
    name: 'LibBlock',
    isMeta: true,
    isLibrary: true,
    ownReg: { validPlugins: 'Validator' },
  });
  client.put({
    id: '/m',
    name: 'SystemModel',
    baseId: '',
    metaTypeId: '',
    ownReg: { validPlugins: 'ModelStats' },
  });
  client.put({
    id: '/m/p1',
    name: 'Processor1',
    baseId: '/meta/Block',
    metaTypeId: '/meta/Block',
    ownReg: {},
  });
  client.put({
    id: '/m/libInst',
    name: 'ImportedBlock',
    baseId: '/meta/LibBlock',
    metaTypeId: '/meta/LibBlock',
    ownReg: {},
  });
  client.put({
    id: '/m/derived',
    name: 'DerivedNoMetaGetter',
    baseId: '/m/p1',
    ownReg: {},
  });
  client.put({
    id: '/m/e1',
    name: 'SignalEdge',
    baseId: '/meta/Block',
    metaTypeId: '/meta/Block',
    ownReg: {},
  });
}

describe('@webgme-viz/plugin-runner: Core, Concept/Instance Management & Config Validation', () => {
  it('parses, formats, and filters validPlugins strings', () => {
    expect(parseValidPlugins(undefined)).toEqual([]);
    expect(parseValidPlugins('  ')).toEqual([]);
    expect(parseValidPlugins('A   B  A C')).toEqual(['A', 'B', 'C']);
    expect(formatValidPlugins([' A ', 'B', '', 'A'])).toBe('A B');
    expect(filterPluginIdsByConfig(['A', 'B', 'C'], { allowedPluginIds: ['A', 'C'], hiddenPluginIds: ['C'] })).toEqual([
      'A',
    ]);
  });

  it('resolves selection-or-context vs context-only targets and walks concept chains', () => {
    const client = new FakePluginClient();
    seedHierarchy(client);

    expect(resolveConceptNodeId('/m/p1', null)).toBeNull();
    expect(resolveConceptNodeId('/missing', client)).toBeNull();
    expect(resolveConceptNodeId('', client)).toBe('');
    expect(resolveConceptNodeId('/meta/Block', client)).toBe('/meta/Block');
    expect(resolveConceptNodeId('/m/derived', client)).toBe('/meta/Block'); // walks base chain

    // Default policy ('active-node') always targets activeObjectId while passing selection as activeSelection
    const defaultTarget = resolvePluginTarget(
      { selectionNodeIds: ['/m/p1'], selectionEdgeIds: [], activeObjectId: '/m' },
      client,
    );
    expect(defaultTarget).toMatchObject({
      targetNodeId: '/m',
      targetName: 'SystemModel',
      source: 'context',
      activeSelection: ['/m/p1'],
    });

    // Opt-in 'selection-or-active': selected node wins over active node
    const selTarget = resolvePluginTarget(
      { selectionNodeIds: ['/m/p1'], selectionEdgeIds: [], activeObjectId: '/m' },
      client,
      { targetPolicy: 'selection-or-active' },
    );
    expect(selTarget).toMatchObject({
      targetNodeId: '/m/p1',
      targetName: 'Processor1',
      source: 'selection',
      conceptNodeId: '/meta/Block',
      conceptName: 'Block',
      isSameAsConcept: false,
      conceptReadOnly: false,
    });

    // Opt-in 'selection-or-active': edge selection wins when no node is selected
    const edgeTarget = resolvePluginTarget(
      { selectionNodeIds: [], selectionEdgeIds: ['/m/e1'], activeObjectId: '/m' },
      client,
      { targetPolicy: 'selection-or-active' },
    );
    expect(edgeTarget).toMatchObject({ targetNodeId: '/m/e1', source: 'selection' });

    // Opt-in 'selection-or-active' with no selection -> falls back to active node
    const ctxTarget = resolvePluginTarget(
      { selectionNodeIds: [], selectionEdgeIds: [], activeObjectId: '/m' },
      client,
      { targetPolicy: 'selection-or-active' },
    );
    expect(ctxTarget).toMatchObject({ targetNodeId: '/m', targetName: 'SystemModel', source: 'context' });

    // Library concept is read-only, so manage target defaults to instance
    const libTarget = resolvePluginTarget(
      { selectionNodeIds: ['/m/libInst'], selectionEdgeIds: [], activeObjectId: '/m' },
      client,
      { targetPolicy: 'selection-or-active' },
    );
    expect(libTarget.conceptReadOnly).toBe(true);
    expect(libTarget.conceptReadOnlyReason).toContain('library');
    expect(resolveManageTargetNode(libTarget, null, {})).toMatchObject({
      scope: 'instance',
      nodeId: '/m/libInst',
      writable: true,
    });
    expect(resolveManageTargetNode(libTarget, 'concept', { manageTargetMode: 'concept' })).toMatchObject({
      scope: 'concept',
      writable: false,
    });
    expect(resolveManageTargetNode(selTarget, null, { allowManageValidPlugins: false })).toMatchObject({
      allowed: false,
      writable: false,
    });
    expect(resolveManageTargetNode(selTarget, null, { manageTargetMode: 'instance' })).toMatchObject({
      scope: 'instance',
      nodeId: '/m/p1',
    });
    expect(resolveManageTargetNode(selTarget, null, { defaultManageTarget: 'instance' })).toMatchObject({
      scope: 'instance',
    });
  });

  it('edits validPlugins on concept or instance and resets instance overrides', () => {
    const client = new FakePluginClient();
    seedHierarchy(client);

    const target = resolvePluginTarget(
      { selectionNodeIds: ['/m/p1'], selectionEdgeIds: [], activeObjectId: '/m' },
      client,
      { targetPolicy: 'selection-or-active' },
    );
    // Initially inherits Validator & CodeGen from /meta/Block
    expect(inspectValidPlugins(target, client)).toMatchObject({
      effectivePlugins: ['Validator', 'CodeGen'],
      instanceOwnPlugins: null,
      conceptPlugins: ['Validator', 'CodeGen'],
      hasInstanceOverride: false,
    });

    // Edit on concept -> affects instance automatically
    addValidPlugin(client, '/meta/Block', 'ExtraTool');
    addValidPlugin(client, '/meta/Block', 'ExtraTool'); // idempotent
    expect(inspectValidPlugins(target, client).effectivePlugins).toEqual(['Validator', 'CodeGen', 'ExtraTool']);

    // Edit on instance -> creates own override without mutating concept
    removeValidPlugin(client, '/m/p1', 'CodeGen');
    expect(inspectValidPlugins(target, client)).toMatchObject({
      effectivePlugins: ['Validator', 'ExtraTool'],
      conceptPlugins: ['Validator', 'CodeGen', 'ExtraTool'],
      hasInstanceOverride: true,
    });

    // Reset instance override -> inherits from concept again
    resetInstanceValidPlugins(client, '/m/p1');
    expect(inspectValidPlugins(target, client)).toMatchObject({
      effectivePlugins: ['Validator', 'CodeGen', 'ExtraTool'],
      hasInstanceOverride: false,
    });

    // Filter against available plugins list (with and without client.filterPlugins)
    expect(inspectValidPlugins(target, client, ['Validator']).effectivePlugins).toEqual(['Validator']);
    const noFilterClient = { ...client, filterPlugins: undefined, getNode: client.getNode.bind(client) } as GmeClientLike;
    expect(inspectValidPlugins(target, noFilterClient, ['CodeGen']).effectivePlugins).toEqual(['CodeGen']);
    setNodeValidPlugins(client, '/meta/Block', ['Validator']);
    expect(parseValidPlugins(client.getNode('/meta/Block')?.getRegistry('validPlugins'))).toEqual(['Validator']);
  });

  it('builds configStructure defaults, validates inputs, and resolves execution side', () => {
    const meta: PluginMetadata = {
      id: 'Demo',
      name: 'Demo',
      configStructure: [
        { name: 'species', valueType: 'string', value: 'Horse', regex: '^[a-zA-Z]+$', regexMessage: 'Letters only' },
        { name: 'age', valueType: 'integer', value: 3, minValue: 1, maxValue: 10 },
        { name: 'ratio', valueType: 'number', value: 0.5 },
        { name: 'flag', valueType: 'boolean' },
        { name: 'count', valueType: 'number' },
        { name: 'note', valueType: 'string' },
        { name: 'tags', valueType: 'sortable', value: ['a', 'b'] },
        { name: 'ro', valueType: 'string', value: 'x', readOnly: true, regex: '^never$' },
        { name: 'badRe', valueType: 'string', value: 'x', regex: '[unclosed' },
      ],
    };
    const defaults = buildDefaultPluginConfig(meta);
    expect(defaults).toMatchObject({
      species: 'Horse',
      age: 3,
      ratio: 0.5,
      flag: false,
      count: 0,
      note: '',
      tags: ['a', 'b'],
    });
    expect(validatePluginConfig(meta, defaults)).toEqual({});
    expect(validatePluginConfig(meta, { ...defaults, species: '123', age: 2.5 })).toEqual({
      species: 'Letters only',
      age: 'Must be an integer.',
    });
    expect(validatePluginConfig(meta, { ...defaults, age: 0, ratio: Number.NaN })).toEqual({
      age: 'Must be >= 1.',
      ratio: 'Must be a valid number.',
    });
    expect(validatePluginConfig(meta, { ...defaults, age: 99 })).toEqual({
      age: 'Must be <= 10.',
    });

    const both = { runBrowser: true, runServer: true, abort: false };
    expect(resolveExecutionSide(meta, 'auto', both)).toBe('server');
    expect(resolveExecutionSide(meta, 'browser', both)).toBe('browser');
    expect(resolveExecutionSide({ ...meta, disableServerSideExecution: true }, 'server', both)).toBe('browser');
    expect(resolveExecutionSide({ ...meta, disableBrowserSideExecution: true }, 'browser', both)).toBe('server');
    expect(
      resolveExecutionSide({ ...meta, disableServerSideExecution: true, disableBrowserSideExecution: true }, 'auto', both),
    ).toBeNull();
  });
});

describe('@webgme-viz/plugin-runner: Service, Controller & Wiring', () => {
  it('adapts live webgme-engine client + REST endpoints via createClientPluginService', async () => {
    const client = new FakePluginClient();
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'api/plugins') {
        return { ok: true, status: 200, json: async () => ['CodeGen', 'Validator'] };
      }
      if (url === 'api/plugins/CodeGen/metadata') {
        return { ok: true, status: 200, json: async () => ({ id: 'CodeGen', name: 'Code Generator', version: '1.2.0' }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const svc = createClientPluginService(client, { fetch: fetchMock });
    expect(await svc.listAvailablePlugins()).toEqual(['CodeGen', 'Validator']);
    expect(await svc.listAvailablePlugins()).toEqual(['CodeGen', 'Validator']); // cached
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const meta = await svc.getPluginMetadata('CodeGen');
    expect(meta).toMatchObject({ id: 'CodeGen', name: 'Code Generator', version: '1.2.0' });
    expect(await svc.getPluginMetadata('CodeGen')).toBe(meta); // cached
    expect(await svc.getPluginMetadata('Missing')).toEqual({ id: 'Missing', name: 'Missing' });

    const serverRes = await svc.runPlugin({
      pluginId: 'CodeGen',
      activeNodeId: '/m/p1',
      activeSelection: ['/m/p1'],
      pluginConfig: { lang: 'ts' },
      executionSide: 'server',
    });
    expect(serverRes).toMatchObject({ success: true, artifacts: ['hash123'] });
    expect(serverRes.messages[0]?.activeNode?.id).toBe('/m/p1');

    const browserRes = await svc.runPlugin({
      pluginId: 'CodeGen',
      activeNodeId: '/m/p1',
      activeSelection: [],
      executionSide: 'browser',
    });
    expect(browserRes.success).toBe(true);

    client.serverErr = new Error('worker crashed');
    const errRes = await svc.runPlugin({
      pluginId: 'CodeGen',
      activeNodeId: '/m/p1',
      activeSelection: [],
    });
    expect(errRes.success).toBe(false);
    expect(errRes.error).toBe('worker crashed');
    client.serverErr = null;

    svc.abortPlugin?.('exec-1');
    expect(client.abortCalls).toEqual(['exec-1']);
    expect(svc.blobDownloadUrl?.('h1')).toBe('rest/blob/download/h1');

    // Bare client with REST disabled & no runners
    const bareClient: GmeClientLike = {
      addUI: () => 't',
      removeUI: () => {},
      updateTerritory: () => {},
      getNode: () => null,
    };
    const bareSvc = createClientPluginService(bareClient, { restBaseUrl: false });
    expect(await bareSvc.listAvailablePlugins()).toEqual([]);
    await expect(
      bareSvc.runPlugin({ pluginId: 'X', activeNodeId: '', activeSelection: [] }),
    ).rejects.toThrow(/does not support/);
  });

  it('coordinates selection/context targeting, concept/instance management, execution, notifications & toolbar items', async () => {
    const client = new FakePluginClient();
    seedHierarchy(client);
    const ws = new GmeWorkspaceStore();
    const ctrl = new PluginRunnerController();
    const svc = new InMemoryPluginService([
      {
        metadata: {
          id: 'Validator',
          name: 'Validator',
          configStructure: [{ name: 'limit', valueType: 'integer', value: 5, minValue: 1 }],
        },
        run: (req) => ({
          success: true,
          messages: [{ message: `Validated ${req.activeNodeId}` }],
        }),
      },
      {
        metadata: { id: 'CodeGen', name: 'Code Generator', writeAccessRequired: true },
        run: () => {
          throw new Error('disk full');
        },
      },
      {
        metadata: { id: 'ModelStats', name: 'Model Stats' },
        run: () => ({ success: true, messages: [{ message: 'stats ok' }], artifacts: ['art1'] }),
      },
    ]);
    svc.register({
      metadata: { id: 'ExtraTool', name: 'Extra Tool' },
      run: () => ({ success: true, messages: [] }),
    });

    ctrl.setWorkspace(ws);
    ctrl.setClient(client);
    ctrl.setService(svc);
    await ctrl.refreshAvailablePlugins();

    // Default policy ('active-node'): stays on active node (/m) even when /m/p1 is selected
    ctrl.setTargetInput({ selectionNodeIds: ['/m/p1'], selectionEdgeIds: [], activeObjectId: '/m' });
    expect(ctrl.getState().validInfo.effectivePlugins).toEqual(['ModelStats']);

    // Opt-in 'selection-or-active': switches to /m/p1 when selected, falls back to /m when unselected
    ctrl.setConfig({ targetPolicy: 'selection-or-active', showInlineRunButtons: true, maxInlineRunButtons: 2 });
    ctrl.setTargetInput({ selectionNodeIds: [], selectionEdgeIds: [], activeObjectId: '/m' });
    expect(ctrl.getState().validInfo.effectivePlugins).toEqual(['ModelStats']);

    ctrl.setTargetInput({ selectionNodeIds: ['/m/p1'], selectionEdgeIds: [], activeObjectId: '/m' });
    expect(ctrl.getState().validInfo.effectivePlugins).toEqual(['Validator', 'CodeGen']);

    // Build toolbar items (adapts to selection when configured & supports showInlineRunButtons)
    const openSpy = vi.fn();
    const tbItems = ctrl.buildToolbarItems(openSpy);
    expect(tbItems.map((i) => i.id)).toEqual([
      'plugin-runner:open',
      'plugin-runner:run:Validator',
      'plugin-runner:run:CodeGen',
    ]);
    expect(tbItems[0]?.badgeText).toBe('2');
    await tbItems[0]?.onClick();
    expect(openSpy).toHaveBeenCalledWith('run');
    await tbItems[1]?.onClick();
    expect(openSpy).toHaveBeenCalledWith('run', 'Validator');

    // Manage valid plugins: default scope is concept (/meta/Block) -> adds ExtraTool to concept
    expect(ctrl.toggleValidPlugin('ExtraTool', true)).toBe(true);
    expect(ctrl.getState().validInfo.conceptPlugins).toContain('ExtraTool');

    // Switch to instance scope -> remove CodeGen only on /m/p1, then reset back to inherited
    ctrl.setManageTarget('instance');
    expect(ctrl.toggleValidPlugin('CodeGen', false)).toBe(true);
    expect(ctrl.getState().validInfo.hasInstanceOverride).toBe(true);
    expect(ctrl.getState().validInfo.effectivePlugins).toEqual(['Validator', 'ExtraTool']);
    expect(ctrl.resetInstanceOverride()).toBe(true);
    expect(ctrl.getState().validInfo.hasInstanceOverride).toBe(false);

    // Config validation failure blocks run
    expect(await ctrl.runPlugin('Validator', { limit: 0 })).toBeNull();
    expect(ctrl.getState().errorMessage).toContain('limit');

    // Successful run stores result, switches to results tab, and pushes workspace notification
    const okRes = await ctrl.runPlugin('Validator', { limit: 3 });
    expect(okRes?.success).toBe(true);
    expect(ctrl.getState().activeTab).toBe('results');
    expect(ws.getState().notifications.at(-1)?.severity).toBe('success');

    // Failing plugin produces error result & error notification
    const failRes = await ctrl.runPlugin('CodeGen');
    expect(failRes?.success).toBe(false);
    expect(failRes?.error).toBe('disk full');
    expect(ws.getState().notifications.at(-1)?.severity).toBe('error');

    // Read-only blocks writeAccessRequired plugins
    client.readOnly = true;
    expect(await ctrl.runPlugin('CodeGen')).toBeNull();
    expect(ctrl.getState().errorMessage).toContain('write access');
    expect(ctrl.toggleValidPlugin('Validator', false)).toBe(false);
    client.readOnly = false;

    // Disabling management hides manage tab & blocks toggle
    ctrl.setActiveTab('manage');
    ctrl.setConfig({ allowManageValidPlugins: false });
    expect(ctrl.getState().activeTab).toBe('run');
    expect(ctrl.toggleValidPlugin('Validator', false)).toBe(false);

    // Unknown plugin returns error result from InMemoryPluginService
    const unknown = await svc.runPlugin({ pluginId: 'Nope', activeNodeId: '', activeSelection: [] });
    expect(unknown.success).toBe(false);

    ctrl.clearResults();
    expect(ctrl.getState().results).toEqual([]);
  });

  it('wires <gme-plugin-runner> imperatively via wirePluginRunner', () => {
    expect(() => wirePluginRunner()).toThrow();
    const el: PluginRunnerElementLike = {
      mode: 'popup',
      config: {},
      service: null,
      setClient: vi.fn(),
      attachVisualizer: vi.fn(),
      detachVisualizer: vi.fn(),
      bindToolbarRegistry: vi.fn(),
      open: vi.fn(),
      close: vi.fn(),
      render: vi.fn(),
    };
    const svc = new InMemoryPluginService();
    const client = new FakePluginClient();
    const viz = {} as WebGMEVisualizer;
    const tb: ToolbarRegistryLike = { registerSource: () => () => {} };

    const wired = wirePluginRunner({
      element: el,
      mode: 'panel',
      config: { manageTargetMode: 'concept' },
      service: svc,
      client,
      visualizer: viz,
      toolbarRegistry: tb,
    });
    expect(el.mode).toBe('panel');
    expect(el.setClient).toHaveBeenCalledWith(client);
    expect(el.attachVisualizer).toHaveBeenCalledWith(viz);
    expect(el.bindToolbarRegistry).toHaveBeenCalledWith(tb);

    wired.setMode('popup');
    wired.setConfig({ allowManageValidPlugins: false });
    wired.setService(null);
    wired.setVisualizer(viz);
    wired.open('manage', 'Validator');
    expect(el.open).toHaveBeenCalledWith('manage', 'Validator');
    wired.close();
    wired.dispose();
    expect(el.bindToolbarRegistry).toHaveBeenCalledWith(null);
    expect(el.detachVisualizer).toHaveBeenCalled();
  });

  it('covers controller/service edge cases (no-service, thrown run, fallback context, 0-valid manage shortcut)', async () => {
    const ctrl = new PluginRunnerController();
    const events = vi.fn();
    const unsub = ctrl.subscribe(events);

    expect(ctrl.getConfig()).toEqual({});
    expect(ctrl.getService()).toBeNull();
    expect(await ctrl.refreshAvailablePlugins()).toEqual([]);
    expect(await ctrl.loadMetadata('Ghost')).toEqual({ id: 'Ghost', name: 'Ghost' });
    expect(ctrl.toggleValidPlugin('Ghost')).toBe(false);
    expect(ctrl.resetInstanceOverride()).toBe(false);
    expect(await ctrl.runPlugin('Ghost')).toBeNull();
    expect(ctrl.getState().errorMessage).toContain('No plugin service');

    // 0 valid plugins -> toolbar open button opens 'manage' tab directly
    const openSpy = vi.fn();
    const [zeroBtn] = ctrl.buildToolbarItems(openSpy);
    await zeroBtn?.onClick();
    expect(openSpy).toHaveBeenCalledWith('manage');

    ctrl.selectPlugin('Ghost');
    ctrl.refresh();
    expect(ctrl.getState().selectedPluginId).toBe('Ghost');

    // Service throwing on listAvailablePlugins and runPlugin + disabled execution side
    const failingSvc = {
      capabilities: { runBrowser: false, runServer: true, abort: false },
      listAvailablePlugins: async () => {
        throw new Error('catalog offline');
      },
      getPluginMetadata: async (id: string) => ({
        id,
        name: id,
        disableServerSideExecution: id === 'BrowserOnly',
      }),
      runPlugin: async () => {
        throw 'unexpected reject';
      },
    };
    const ws = new GmeWorkspaceStore();
    ctrl.setWorkspace(ws);
    ctrl.setService(failingSvc);
    expect(await ctrl.refreshAvailablePlugins()).toEqual([]);
    expect(ctrl.getState().errorMessage).toBe('catalog offline');
    expect(await ctrl.runPlugin('BrowserOnly')).toBeNull();
    expect(ctrl.getState().errorMessage).toContain('cannot run');
    expect(await ctrl.runPlugin('Throws')).toBeNull();
    expect(ws.getState().notifications.at(-1)?.severity).toBe('error');

    // Implicit toggle (without explicit boolean) on concept node + reset blocked on concept
    const client = new FakePluginClient();
    seedHierarchy(client);
    ctrl.setClient(client);
    ctrl.setConfig({ targetPolicy: 'selection-or-active' });
    ctrl.setTargetInput({ selectionNodeIds: ['/meta/Block'], selectionEdgeIds: [], activeObjectId: '' });
    expect(ctrl.toggleValidPlugin('Validator')).toBe(true); // removes Validator
    expect(ctrl.toggleValidPlugin('Validator')).toBe(true); // adds it back
    expect(ctrl.resetInstanceOverride()).toBe(false); // same as concept

    // Project read-only reason & no-concept reason
    client.readOnly = true;
    const roTarget = resolvePluginTarget(
      { selectionNodeIds: ['/m/p1'], selectionEdgeIds: [], activeObjectId: '/m' },
      client,
      { targetPolicy: 'selection-or-active' },
    );
    expect(roTarget.conceptReadOnlyReason).toContain('read-only');
    client.readOnly = false;
    const noConcept = resolvePluginTarget(
      { selectionNodeIds: ['/unknown'], selectionEdgeIds: [], activeObjectId: '/m' },
      client,
      { targetPolicy: 'selection-or-active' },
    );
    expect(noConcept.conceptReadOnlyReason).toContain('No META concept');
    expect(resolveManageTargetNode(noConcept, 'concept', { manageTargetMode: 'concept' }).writable).toBe(false);
    expect(resolveManageTargetNode({ ...noConcept, instanceReadOnly: true }, 'instance', { manageTargetMode: 'instance' }).reason).toContain('read-only');

    // createClientPluginService: fallback context (no getCurrentPluginContext), fetch exception, static options, missing runner
    const minimalRunnerClient: GmeClientLike = {
      addUI: () => 't',
      removeUI: () => {},
      updateTerritory: () => {},
      getNode: () => null,
      runServerPlugin: (_id, _ctx, cb) => cb('raw error'),
    };
    const svcWithThrowFetch = createClientPluginService(minimalRunnerClient, {
      fetch: async () => {
        throw new Error('net err');
      },
      availablePlugins: ['P1'],
      metadataById: { P1: { id: 'P1', name: 'Plugin One' } },
    });
    expect(await svcWithThrowFetch.listAvailablePlugins()).toEqual(['P1']);
    expect(await svcWithThrowFetch.getPluginMetadata('P1')).toMatchObject({ name: 'Plugin One' });
    expect(await svcWithThrowFetch.getPluginMetadata('P2')).toEqual({ id: 'P2', name: 'P2' });
    const rawErrRes = await svcWithThrowFetch.runPlugin({
      pluginId: 'P1',
      activeNodeId: '',
      activeSelection: [],
    });
    expect(rawErrRes).toMatchObject({ success: false, error: 'raw error' });
    await expect(
      svcWithThrowFetch.runPlugin({
        pluginId: 'P1',
        activeNodeId: '',
        activeSelection: [],
        executionSide: 'browser',
      }),
    ).rejects.toThrow(/browser-side/);

    const mem = new InMemoryPluginService();
    expect(mem.blobDownloadUrl('abc')).toBe('rest/blob/download/abc');

    // Normalization fallbacks on createClientPluginService (non-object result, partial messages/commits/metadata, browser-only client)
    const browserOnlyClient: GmeClientLike = {
      addUI: () => 't',
      removeUI: () => {},
      updateTerritory: () => {},
      getNode: () => null,
      runBrowserPlugin: (_id, _ctx, cb) =>
        cb(null, {
          success: true,
          messages: [{ message: 'plain', commitHash: '#c9' }],
          commits: [{}],
          projectId: 'p+1',
          startTime: 1,
          finishTime: 2,
        }),
    };
    const bSvc = createClientPluginService(browserOnlyClient, {
      restBaseUrl: 'api/',
      fetch: async (url) => ({
        ok: true,
        status: 200,
        json: async () => (url.endsWith('/plugins') ? 'not-array' : { configStructure: [] }),
      }),
    });
    expect(await bSvc.listAvailablePlugins()).toEqual([]);
    expect(await bSvc.getPluginMetadata('MetaFallback')).toMatchObject({
      id: 'MetaFallback',
      name: 'MetaFallback',
      configStructure: [],
    });
    const bRes = await bSvc.runPlugin({ pluginId: 'MetaFallback', activeNodeId: '', activeSelection: [] });
    expect(bRes).toMatchObject({ success: true, projectId: 'p+1', startTime: 1, finishTime: 2 });

    // Controller: allowManageValidPlugins=false blocks setActiveTab('manage'), running state badge, non-Error throw on catalog & run
    const nonErrSvc = {
      capabilities: { runBrowser: true, runServer: false, abort: false },
      listAvailablePlugins: async () => {
        throw 'str-catalog-err';
      },
      getPluginMetadata: async (id: string) => ({ id, name: id }),
      runPlugin: async () => {
        throw new Error('err-run');
      },
    };
    const ctrl2 = new PluginRunnerController();
    ctrl2.setConfig({ allowManageValidPlugins: false });
    ctrl2.setActiveTab('manage');
    expect(ctrl2.getState().activeTab).toBe('run');
    ctrl2.setService(nonErrSvc);
    expect(await ctrl2.refreshAvailablePlugins()).toEqual([]);
    expect(ctrl2.getState().errorMessage).toBe('str-catalog-err');
    expect(await ctrl2.runPlugin('X')).toBeNull();
    expect(ctrl2.getState().errorMessage).toBe('err-run');

    // InMemoryPluginService non-Error throw & custom result fields
    const mem2 = new InMemoryPluginService([
      {
        metadata: { id: 'StrThrow', name: 'StrThrow' },
        run: () => {
          throw 'boom-str';
        },
      },
      {
        metadata: { id: 'FailRes', name: 'FailRes' },
        run: () => ({ success: false, error: 'bad input', projectId: 'p' }),
      },
    ]);
    expect(await mem2.runPlugin({ pluginId: 'StrThrow', activeNodeId: '', activeSelection: [] })).toMatchObject({
      success: false,
      error: 'boom-str',
    });
    expect(await mem2.runPlugin({ pluginId: 'FailRes', activeNodeId: '', activeSelection: [] })).toMatchObject({
      success: false,
      error: 'bad input',
      projectId: 'p',
    });

    unsub();
    expect(events).toHaveBeenCalled();
  });
});

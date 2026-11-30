import { describe, expect, it } from 'vitest';
import {
  TERRITORY_EVENT_COMPLETE,
  TERRITORY_EVENT_LOAD,
  WebGMEVisualizer,
  type FlavorModalRequest,
  type GmeClientLike,
  type GmeJsonMeta,
  type GmeNodeLike,
  type TerritoryEvent,
  type TerritoryPatterns,
} from '@webgme-viz/visualizer';
import {
  DEFAULT_META_SHEET_ID,
  MetaSheetScope,
  checkMetaConsistency,
  createMetaEditorFlavor,
  decodeMetaEdgeId,
  encodeMetaEdgeId,
  formatMultiplicity,
  parseMultiplicity,
  wouldCreateCycle,
} from '../src/index.js';

interface MockMetaNode {
  id: string;
  name: string;
  baseId?: string | null;
  isAbstract?: boolean;
  isConnection?: boolean;
  isLibraryRoot?: boolean;
  registry: Record<string, unknown>;
  attrs: Record<string, unknown>;
  sets: Record<string, string[]>;
  memberRegistries: Record<string, Record<string, Record<string, unknown>>>;
  ownMeta: GmeJsonMeta;
  mixins: string[];
}

class MockMetaClient implements GmeClientLike {
  public nodes = new Map<string, MockMetaNode>();
  public loaded = new Set<string>();
  public projectReadOnly = false;
  public commitReadOnly = false;
  public useRemoveMemberFallback = false;
  private callbacks = new Map<string, (events: TerritoryEvent[]) => void>();
  private nextId = 1;

  put(data: Partial<MockMetaNode> & { id: string }): MockMetaNode {
    const node: MockMetaNode = {
      id: data.id,
      name: data.name ?? data.id,
      baseId: data.baseId ?? null,
      isAbstract: data.isAbstract ?? false,
      isConnection: data.isConnection ?? false,
      isLibraryRoot: data.isLibraryRoot ?? false,
      registry: data.registry ?? {},
      attrs: data.attrs ?? { name: data.name ?? data.id },
      sets: data.sets ?? {},
      memberRegistries: data.memberRegistries ?? {},
      ownMeta: data.ownMeta ?? {},
      mixins: data.mixins ?? [],
    };
    this.nodes.set(node.id, node);
    return node;
  }

  private wrap(d: MockMetaNode): GmeNodeLike {
    return {
      getId: () => d.id,
      getParentId: () => (d.id === '' ? null : ''),
      getBaseId: () => d.baseId ?? null,
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? d.name : d.attrs[k]),
      getRegistry: (k) => d.registry[k],
      getSetNames: () => Object.keys(d.sets),
      getMemberIds: (setName) => d.sets[setName] ?? [],
      getMemberRegistry: (setName, memberId, regName) =>
        d.memberRegistries[setName]?.[memberId]?.[regName],
      getOwnJsonMeta: () => d.ownMeta,
      getOwnMixinPaths: () => d.mixins,
      isAbstract: () => Boolean(d.isAbstract),
      isConnection: () => Boolean(d.isConnection),
      isLibraryRoot: () => Boolean(d.isLibraryRoot),
    };
  }

  addUI(_ctx: unknown, cb: (events: TerritoryEvent[]) => void): string {
    const id = `t_${this.nextId++}`;
    this.callbacks.set(id, cb);
    return id;
  }

  removeUI(id: string): void {
    this.callbacks.delete(id);
  }

  updateTerritory(id: string, patterns: TerritoryPatterns): void {
    const cb = this.callbacks.get(id);
    if (!cb) return;
    const events: TerritoryEvent[] = [];
    for (const nodeId of Object.keys(patterns)) {
      if (this.nodes.has(nodeId)) {
        this.loaded.add(nodeId);
        events.push({ eid: nodeId, etype: TERRITORY_EVENT_LOAD });
      }
    }
    events.push({ eid: null, etype: TERRITORY_EVENT_COMPLETE });
    cb(events);
  }

  getNode(nodeId: string): GmeNodeLike | null {
    const d = this.nodes.get(nodeId);
    return d ? this.wrap(d) : null;
  }

  isProjectReadOnly(): boolean {
    return this.projectReadOnly;
  }

  isCommitReadOnly(): boolean {
    return this.commitReadOnly;
  }

  startTransaction(): void {}
  completeTransaction(): void {}

  setAttribute(nodeId: string, name: string, value: unknown): void {
    const d = this.nodes.get(nodeId);
    if (!d) return;
    if (name === 'name') d.name = String(value);
    d.attrs[name] = value;
  }

  setRegistry(nodeId: string, name: string, value: unknown): void {
    const d = this.nodes.get(nodeId);
    if (d) d.registry[name] = value;
  }

  setMemberRegistry(
    nodeId: string,
    setName: string,
    memberId: string,
    regName: string,
    value: unknown,
  ): void {
    const d = this.nodes.get(nodeId);
    if (!d) return;
    d.memberRegistries[setName] ??= {};
    d.memberRegistries[setName]![memberId] ??= {};
    d.memberRegistries[setName]![memberId]![regName] = value;
  }

  addMember(nodeId: string, memberId: string, setName: string): void {
    const d = this.nodes.get(nodeId);
    if (!d) return;
    d.sets[setName] ??= [];
    if (!d.sets[setName]!.includes(memberId)) d.sets[setName]!.push(memberId);
  }

  delMember = (nodeId: string, memberId: string, setName: string): void => {
    const d = this.nodes.get(nodeId);
    if (!d || !d.sets[setName]) return;
    d.sets[setName] = d.sets[setName]!.filter((id) => id !== memberId);
  };

  removeMember(nodeId: string, memberId: string, setName: string): void {
    const d = this.nodes.get(nodeId);
    if (!d || !d.sets[setName]) return;
    d.sets[setName] = d.sets[setName]!.filter((id) => id !== memberId);
  }

  createSet(nodeId: string, setName: string): void {
    const d = this.nodes.get(nodeId);
    if (d) d.sets[setName] ??= [];
  }

  deleteSet(nodeId: string, setName: string): void {
    const d = this.nodes.get(nodeId);
    if (d) delete d.sets[setName];
  }

  setChildMeta(nodeId: string, childId: string, min = -1, max = -1): void {
    const d = this.nodes.get(nodeId);
    if (!d) return;
    d.ownMeta.children ??= { items: [] };
    d.ownMeta.children.items ??= [];
    const existing = d.ownMeta.children.items.find((x) => x.id === childId);
    if (existing) {
      existing.min = min;
      existing.max = max;
    } else {
      d.ownMeta.children.items.push({ id: childId, min, max });
    }
  }

  delChildMeta(nodeId: string, childId: string): void {
    const d = this.nodes.get(nodeId);
    if (!d?.ownMeta.children?.items) return;
    d.ownMeta.children.items = d.ownMeta.children.items.filter((x) => x.id !== childId);
  }

  setPointerMetaTarget(
    nodeId: string,
    name: string,
    targetId: string,
    min = -1,
    max = 1,
  ): void {
    const d = this.nodes.get(nodeId);
    if (!d) return;
    d.ownMeta.pointers ??= {};
    d.ownMeta.pointers[name] ??= { min, max, items: [] };
    d.ownMeta.pointers[name]!.max = max;
    const items = (d.ownMeta.pointers[name]!.items ??= []);
    const existing = items.find((x) => x.id === targetId);
    if (existing) {
      existing.min = min;
      existing.max = max;
    } else {
      items.push({ id: targetId, min, max });
    }
  }

  delPointerMetaTarget(nodeId: string, name: string, targetId: string): void {
    const d = this.nodes.get(nodeId);
    const items = d?.ownMeta.pointers?.[name]?.items;
    if (!items) return;
    d!.ownMeta.pointers![name]!.items = items.filter((x) => x.id !== targetId);
  }

  setAttributeMeta(nodeId: string, name: string, schema: Record<string, unknown>): void {
    const d = this.nodes.get(nodeId);
    if (!d) return;
    d.ownMeta.attributes ??= {};
    d.ownMeta.attributes[name] = schema as { type?: string; default?: unknown };
  }

  delAttributeMeta(nodeId: string, name: string): void {
    const d = this.nodes.get(nodeId);
    if (d?.ownMeta.attributes) delete d.ownMeta.attributes[name];
  }

  createNode(params: { parentId: string; baseId: string; position?: { x: number; y: number } }): string {
    const id = `/m/Created_${this.nextId++}`;
    this.put({ id, name: id, registry: params.position ? { position: params.position } : {} });
    return id;
  }

  setAspectMetaTarget(nodeId: string, aspectName: string, targetId: string): void {
    const d = this.nodes.get(nodeId);
    if (!d) return;
    d.ownMeta.aspects ??= {};
    d.ownMeta.aspects[aspectName] ??= [];
    d.ownMeta.aspects[aspectName]!.push(targetId);
  }

  delAspectMeta(nodeId: string, aspectName: string): void {
    const d = this.nodes.get(nodeId);
    if (d?.ownMeta.aspects) delete d.ownMeta.aspects[aspectName];
  }

  setConstraint(nodeId: string, name: string, constraint: Record<string, unknown>): void {
    const d = this.nodes.get(nodeId);
    if (!d) return;
    d.ownMeta.constraints ??= {};
    d.ownMeta.constraints[name] = constraint;
  }

  delConstraint(nodeId: string, name: string): void {
    const d = this.nodes.get(nodeId);
    if (d?.ownMeta.constraints) delete d.ownMeta.constraints[name];
  }

  setBase(nodeId: string, baseId: string): void {
    const d = this.nodes.get(nodeId);
    if (d) d.baseId = baseId;
  }

  delBase(nodeId: string): void {
    const d = this.nodes.get(nodeId);
    if (d) d.baseId = null;
  }

  addMixin(nodeId: string, mixinId: string): void {
    const d = this.nodes.get(nodeId);
    if (d && !d.mixins.includes(mixinId)) d.mixins.push(mixinId);
  }

  delMixin(nodeId: string, mixinId: string): void {
    const d = this.nodes.get(nodeId);
    if (d) d.mixins = d.mixins.filter((m) => m !== mixinId);
  }
}

function seedMetaModel(client: MockMetaClient) {
  client.put({
    id: '',
    name: 'ROOT',
    registry: {
      MetaSheets: [
        { SetID: 'Sheet1', title: 'Core', order: 0 },
        { SetID: 'Sheet2', title: 'Ports', order: 1 },
      ],
    },
    sets: {
      Sheet1: ['/m/Base', '/m/Mixin', '/m/Block', '/m/Port', '/m/Note'],
      Sheet2: ['/m/Port'],
    },
    memberRegistries: {
      Sheet1: {
        '/m/Base': { position: { x: 200, y: 40 } },
        '/m/Block': { position: { x: 100, y: 240 } },
      },
    },
  });

  client.put({
    id: '/m/Base',
    name: 'Base',
    isAbstract: true,
    ownMeta: {
      attributes: { idCode: { type: 'string' } },
      aspects: { Structure: ['/m/Port'] },
      constraints: { UniqueName: { script: 'return true;' } },
      children: { items: [{ id: '/m/Port', min: 0, max: -1 }] },
    },
  });

  client.put({
    id: '/m/Mixin',
    name: 'Tagged',
    isAbstract: true,
    ownMeta: {
      attributes: { tag: { type: 'string' } },
    },
  });

  client.put({
    id: '/m/Block',
    name: 'Block',
    baseId: '/m/Base',
    mixins: ['/m/Mixin'],
    ownMeta: {
      attributes: { gain: { type: 'float' } },
      pointers: {
        base: { max: 1, items: [{ id: '/m/Base' }] },
        ref: { max: 1, items: [{ id: '/m/Port', min: 0, max: 1 }] },
        targets: { max: -1, items: [{ id: '/m/Port', min: 1, max: -1 }] },
      },
    },
  });

  client.put({
    id: '/m/Port',
    name: 'Port',
    ownMeta: {},
  });

  client.put({
    id: '/m/Note',
    name: 'MetaDoc1',
    registry: { isMetaDocItem: true },
    attrs: { documentation: 'Architecture note' },
  });
}

describe('@webgme-viz/flavor-meta: Multiplicity, Edge IDs & Consistency Checker', () => {
  it('formats and parses multiplicities and encodes/decodes meta edge IDs cleanly', () => {
    expect(formatMultiplicity(-1, -1)).toBe('0..*');
    expect(formatMultiplicity(1, 1)).toBe('1');
    expect(formatMultiplicity(1, -1)).toBe('1..*');
    expect(formatMultiplicity(0, 5)).toBe('0..5');

    expect(parseMultiplicity('*')).toEqual({ min: -1, max: -1 });
    expect(parseMultiplicity('3')).toEqual({ min: 3, max: 3 });
    expect(parseMultiplicity('1..*')).toEqual({ min: 1, max: -1 });
    expect(parseMultiplicity('0..5')).toEqual({ min: 0, max: 5 });
    expect(parseMultiplicity('5..2')).toBeNull();
    expect(parseMultiplicity('bad')).toBeNull();
    expect(parseMultiplicity('')).toBeNull();

    const id1 = encodeMetaEdgeId('pointer', '/m/Block', '/m/Port', 'ref');
    expect(decodeMetaEdgeId(id1)).toEqual({
      kind: 'pointer',
      srcId: '/m/Block',
      dstId: '/m/Port',
      relName: 'ref',
    });
    expect(decodeMetaEdgeId('not-a-meta-edge')).toBeNull();
    expect(decodeMetaEdgeId('meta|unknown|a|b')).toBeNull();
  });

  it('detects inheritance cycles, mixin cycles, missing targets, and duplicate mixin attributes', () => {
    const client = new MockMetaClient();
    client.put({ id: '/a', baseId: '/b', mixins: ['/m1', '/m2', '/missing_mixin'] });
    client.put({ id: '/b', baseId: '/a' }); // inheritance cycle!
    client.put({
      id: '/m1',
      mixins: ['/m2'],
      ownMeta: {
        attributes: { shared: { type: 'string' } },
        children: { items: [{ id: '/missing_child' }] },
        pointers: { p: { max: 1, items: [{ id: '/missing_ptr' }] } },
      },
    });
    client.put({
      id: '/m2',
      mixins: ['/m1'], // mixin cycle!
      ownMeta: { attributes: { shared: { type: 'integer' } } }, // duplicate mixin attr on /a!
    });

    expect(wouldCreateCycle('/a', '/a', client, 'inheritance')).toBe(true);
    expect(wouldCreateCycle('/a', '/b', client, 'inheritance')).toBe(true);
    expect(wouldCreateCycle('/m1', '/m2', client, 'mixin')).toBe(true);

    const issues = checkMetaConsistency(['/a', '/b', '/m1', '/m2', '/nonexistent'], client);
    const codes = new Set(issues.map((i) => i.code));
    expect(codes.has('INHERITANCE_CYCLE')).toBe(true);
    expect(codes.has('MIXIN_CYCLE')).toBe(true);
    expect(codes.has('MISSING_TARGET')).toBe(true);
    expect(codes.has('DUPLICATE_MIXIN_ATTRIBUTE')).toBe(true);
  });
});

describe('@webgme-viz/flavor-meta: MetaSheetScope (2-Stage Territory, Projection, Mutations & Tabs)', () => {
  it('runs 2-stage ROOT->Sheet expansion inside WebGMEVisualizer and synthesizes all 5 meta edge kinds + filters', async () => {
    const client = new MockMetaClient();
    seedMetaModel(client);

    // Stage 1 before ROOT is loaded only requests ROOT
    const emptyClient = new MockMetaClient();
    const scopeOnly = new MetaSheetScope();
    expect(scopeOnly.resolvePatterns({ activeObjectId: '', activeTabId: null }, emptyClient)).toEqual({
      '': { children: 0 },
    });
    expect(
      scopeOnly.project({ activeObjectId: '', activeTabId: null }, emptyClient, new Set()).nodes,
    ).toEqual([]);
    expect(scopeOnly.getActiveSheetId({ activeObjectId: '', activeTabId: null }, emptyClient)).toBe(
      DEFAULT_META_SHEET_ID,
    );

    const flavor = createMetaEditorFlavor();
    const viz = new WebGMEVisualizer({
      client,
      flavor,
      initialContext: { activeObjectId: '', activeTabId: 'Sheet1' },
    });

    viz.start();
    await Promise.resolve();
    await Promise.resolve();

    // 4 MetaClassCards + 1 MetaDocNote
    expect(viz.engine.getNodes().length).toBe(5);
    const note = viz.engine.getNode('/m/Note')!;
    expect(note.svgTemplate).toBe('preset:meta-doc-note');
    expect(note.displayName).toBe('Architecture note');

    const block = viz.engine.getNode('/m/Block')!;
    expect(block.svgTemplate).toBe('preset:meta-card');
    expect(block.ports.map((p) => p.name)).toEqual(['N', 'S', 'W', 'E']);

    // All 5 relation edge kinds synthesized: inheritance, mixin, containment, pointer, set
    const edgeKinds = new Set(viz.engine.getEdges().map((e) => e.kind));
    expect(edgeKinds).toEqual(new Set(['inheritance', 'mixin', 'containment', 'pointer', 'set']));

    // Tabs projected from MetaSheets
    expect(viz.engine.getTabs().tabs.map((t) => t.title)).toEqual(['Core', 'Ports']);

    // Filter out inheritance & mixin via filterState
    viz.setContext({ filterState: { inheritance: false, mixin: false } });
    await Promise.resolve();
    const filteredKinds = new Set(viz.engine.getEdges().map((e) => e.kind));
    expect(filteredKinds.has('inheritance')).toBe(false);
    expect(filteredKinds.has('mixin')).toBe(false);
    expect(filteredKinds.has('containment')).toBe(true);

    // Library root sets readOnly = true
    viz.setContext({ libraryRootId: '/lib' });
    expect(flavor.scope.isReadOnly(viz.getContext(), client)).toBe(true);

    viz.destroy();
  });

  it('applies meta-rule mutations, editable MetaSheets tabs, N/S validation, DnD, and search', () => {
    const client = new MockMetaClient();
    seedMetaModel(client);
    const opened: string[] = [];
    const scope = new MetaSheetScope({ onOpenNode: (id) => opened.push(id) });
    const ctx = { activeObjectId: '', activeTabId: 'Sheet1' };

    // openNode & selectTab
    scope.applyIntent({ type: 'openNode', nodeId: '/m/Block' }, ctx, client);
    scope.applyIntent({ type: 'selectTab', tabId: 'Sheet2' }, ctx, client);
    expect(opened).toEqual(['/m/Block']);

    // moveNodes writes member registry on ROOT
    scope.applyIntent({ type: 'moveNodes', moves: [] }, ctx, client);
    scope.applyIntent({ type: 'moveNodes', moves: [{ id: '/m/Block', x: 333, y: 444 }] }, ctx, client);
    expect(client.nodes.get('')?.memberRegistries['Sheet1']?.['/m/Block']?.['position']).toEqual({
      x: 333,
      y: 444,
    });

    // createEdge for all 5 meta relation kinds (+ cycle blocked!)
    scope.applyIntent(
      { type: 'createEdge', src: { nodeId: '/m/Port' }, dst: { nodeId: '/m/Base' }, edgeKind: 'inheritance' },
      ctx,
      client,
    );
    expect(client.nodes.get('/m/Port')?.baseId).toBe('/m/Base');
    // Cycle attempt /m/Base -> /m/Port blocked!
    scope.applyIntent(
      { type: 'createEdge', src: { nodeId: '/m/Base' }, dst: { nodeId: '/m/Port' }, edgeKind: 'inheritance' },
      ctx,
      client,
    );
    expect(client.nodes.get('/m/Base')?.baseId).toBeNull();

    scope.applyIntent(
      { type: 'createEdge', src: { nodeId: '/m/Port' }, dst: { nodeId: '/m/Mixin' }, edgeKind: 'mixin' },
      ctx,
      client,
    );
    expect(client.nodes.get('/m/Port')?.mixins).toContain('/m/Mixin');
    // Cycle attempt /m/Mixin -> /m/Port blocked!
    scope.applyIntent(
      { type: 'createEdge', src: { nodeId: '/m/Mixin' }, dst: { nodeId: '/m/Port' }, edgeKind: 'mixin' },
      ctx,
      client,
    );
    expect(client.nodes.get('/m/Mixin')?.mixins).not.toContain('/m/Port');

    scope.applyIntent(
      { type: 'createEdge', src: { nodeId: '/m/Block' }, dst: { nodeId: '/m/Port' }, edgeKind: 'containment' },
      ctx,
      client,
    );
    expect(client.nodes.get('/m/Block')?.ownMeta.children?.items?.some((x) => x.id === '/m/Port')).toBe(true);

    scope.applyIntent(
      {
        type: 'createEdge',
        src: { nodeId: '/m/Port' },
        dst: { nodeId: '/m/Block' },
        edgeKind: 'pointer',
        connectionTypeId: 'owner',
      },
      ctx,
      client,
    );
    expect(client.nodes.get('/m/Port')?.ownMeta.pointers?.['owner']?.max).toBe(1);

    scope.applyIntent(
      {
        type: 'createEdge',
        src: { nodeId: '/m/Port' },
        dst: { nodeId: '/m/Block' },
        edgeKind: 'set',
        connectionTypeId: 'peers',
      },
      ctx,
      client,
    );
    expect(client.nodes.get('/m/Port')?.ownMeta.pointers?.['peers']?.max).toBe(-1);

    // editNodeLabel & editEdgeLabel (multiplicity)
    scope.applyIntent({ type: 'editNodeLabel', nodeId: '/m/Port', newValue: 'SignalPort' }, ctx, client);
    expect(client.nodes.get('/m/Port')?.name).toBe('SignalPort');

    const contEdgeId = encodeMetaEdgeId('containment', '/m/Block', '/m/Port');
    scope.applyIntent({ type: 'editEdgeLabel', edgeId: contEdgeId, field: 'dstText', newValue: '1..4' }, ctx, client);
    expect(client.nodes.get('/m/Block')?.ownMeta.children?.items?.[0]).toEqual({
      id: '/m/Port',
      min: 1,
      max: 4,
    });

    const ptrEdgeId = encodeMetaEdgeId('pointer', '/m/Port', '/m/Block', 'owner');
    scope.applyIntent({ type: 'editEdgeLabel', edgeId: ptrEdgeId, field: 'dstText', newValue: '0..1' }, ctx, client);
    expect(client.nodes.get('/m/Port')?.ownMeta.pointers?.['owner']?.items?.[0]?.min).toBe(0);

    // Invalid edge ID / invalid multiplicity ignored cleanly
    scope.applyIntent({ type: 'editEdgeLabel', edgeId: 'bad', field: 'dstText', newValue: '1..2' }, ctx, client);
    scope.applyIntent({ type: 'editEdgeLabel', edgeId: contEdgeId, field: 'dstText', newValue: 'nope' }, ctx, client);

    // deleteSelection removes node from sheet AND deletes synthesized meta edges
    scope.applyIntent({ type: 'deleteSelection', nodeIds: [], edgeIds: [] }, ctx, client);
    scope.applyIntent(
      {
        type: 'deleteSelection',
        nodeIds: ['/m/Note'],
        edgeIds: [
          encodeMetaEdgeId('inheritance', '/m/Port', '/m/Base'),
          encodeMetaEdgeId('mixin', '/m/Port', '/m/Mixin'),
          contEdgeId,
          ptrEdgeId,
          'invalid-edge',
        ],
      },
      ctx,
      client,
    );
    expect(client.nodes.get('')?.sets['Sheet1']).not.toContain('/m/Note');
    expect(client.nodes.get('/m/Port')?.baseId).toBeNull();
    expect(client.nodes.get('/m/Port')?.mixins).toEqual([]);
    expect(client.nodes.get('/m/Block')?.ownMeta.children?.items).toEqual([]);

    // Editable MetaSheets tabs: add, rename, reorder, delete
    scope.applyIntent({ type: 'addTab' }, ctx, client);
    expect((client.nodes.get('')?.registry['MetaSheets'] as unknown[]).length).toBe(3);
    scope.applyIntent({ type: 'renameTab', tabId: 'Sheet2', title: 'RenamedPorts' }, ctx, client);
    scope.applyIntent({ type: 'reorderTabs', tabIds: ['Sheet2', 'Sheet1', 'MetaAspectSet_3'] }, ctx, client);
    scope.applyIntent({ type: 'deleteTab', tabId: 'MetaAspectSet_3' }, ctx, client);
    const sheetsAfter = client.nodes.get('')?.registry['MetaSheets'] as Array<{ SetID: string; title: string }>;
    expect(sheetsAfter.map((s) => s.title)).toEqual(['RenamedPorts', 'Core']);

    // N/S inheritance port validation & getPossibleConnectionTypes
    const choices = scope.getPossibleConnectionTypes({ nodeId: '/m/Block' }, { nodeId: '/m/Block' }, ctx, client);
    expect(choices.map((c) => c.edgeKind)).toEqual(['containment', 'pointer', 'set']); // self inheritance/mixin excluded!

    const validInhTargets = scope.filterValidConnectionTargets(
      { nodeId: '/m/Port', portId: '/m/Port::N' },
      [
        { nodeId: '/m/Port', portId: '/m/Port::N' },
        { nodeId: '/m/Base', portId: '/m/Base::S' },
        { nodeId: '/m/Base', portId: '/m/Base::N' },
        { nodeId: '/m/Base', portId: '/m/Base::E' },
      ],
      ctx,
      client,
      'inheritance',
    );
    expect(validInhTargets).toEqual([{ nodeId: '/m/Base', portId: '/m/Base::S' }]);

    const validContTargets = scope.filterValidConnectionTargets(
      { nodeId: '/m/Block' },
      [{ nodeId: '/m/Port' }],
      ctx,
      client,
      'containment',
    );
    expect(validContTargets).toEqual([{ nodeId: '/m/Port' }]);

    // External drop adds node to MetaSheet
    const dropPayload = { version: 1 as const, items: ['/m/Note'], effects: ['DRAG_ADD_MEMBER' as const] };
    const dropTarget = { kind: 'canvas' as const, worldPos: { x: 500, y: 100 } };
    const dropActions = scope.queryDropActions(dropPayload, dropTarget, ctx, client);
    expect(dropActions.length).toBe(1);
    scope.executeDropAction(dropActions[0]!, dropPayload, dropTarget, ctx, client);
    expect(client.nodes.get('')?.sets['Sheet1']).toContain('/m/Note');

    // Guardrails & search
    expect(scope.canDragNode('/m/Block', ctx, client)).toBe(true);
    expect(scope.canCopyNode()).toBe(false);
    expect(scope.canCopyEdge()).toBe(false);

    const proj = scope.project(ctx, client, new Set(['', '/m/Base', '/m/Block']));
    const baseNode = proj.nodes.find((n) => n.id === '/m/Base')!;
    expect(scope.searchNode(baseNode, 'base')).toBe(true);
    expect(scope.searchNode(baseNode, 'idcode')).toBe(true);
    expect(scope.searchNode(baseNode, 'structure')).toBe(true);
    expect(scope.searchNode(baseNode, 'uniquename')).toBe(true);
    expect(scope.searchNode(baseNode, 'nope')).toBe(false);

    // Read-only blocks mutations & drops
    client.projectReadOnly = true;
    expect(scope.queryDropActions(dropPayload, dropTarget, ctx, client)).toEqual([]);
    scope.executeDropAction(dropActions[0]!, dropPayload, dropTarget, ctx, client);
    scope.applyIntent({ type: 'editNodeLabel', nodeId: '/m/Port', newValue: 'Blocked' }, ctx, client);
    expect(client.nodes.get('/m/Port')?.name).toBe('SignalPort');
  });
});

describe('@webgme-viz/flavor-meta: Declarative UI Actions & Decoupled Modal Hooks', () => {
  it('executes built-in mode, filter, consistency, and SVG card attribute/aspect/constraint actions plus custom developer actions', async () => {
    const client = new MockMetaClient();
    seedMetaModel(client);

    const modalRequests: FlavorModalRequest[] = [];
    const customActionLog: string[] = [];

    const flavor = createMetaEditorFlavor({
      onModalRequest: (req) => {
        modalRequests.push(req);
        if (req.kind === 'attribute-details' && req.title.startsWith('Add')) {
          return { name: 'voltage', type: 'float', default: 5 };
        }
        if (req.kind === 'attribute-details' && req.initialData?.['name'] === 'gain') {
          return { name: 'kpGain', type: 'float' };
        }
        if (req.kind === 'attribute-details' && req.initialData?.['name'] === 'kpGain') {
          return { delete: true };
        }
        if (req.kind === 'aspect-details') {
          return { name: 'Power', targetId: '/m/Port' };
        }
        if (req.kind === 'constraint-details') {
          return { name: 'NonZero', script: 'return x !== 0;', priority: 2 };
        }
        return null;
      },
      actions: [
        {
          id: 'dsml:generate-code',
          label: 'Generate Code',
          surfaces: ['toolbar', 'node-context', 'svg-trigger'],
          run: ({ nodeId }) => {
            customActionLog.push(`gen:${nodeId ?? 'all'}`);
          },
        },
      ],
    });

    const viz = new WebGMEVisualizer({
      client,
      flavor,
      initialContext: { activeObjectId: '', activeTabId: 'Sheet1' },
    });
    viz.start();
    await Promise.resolve();

    // Action discovery by surface
    expect(viz.getActions('toolbar').some((a) => a.id === 'meta:mode:inheritance')).toBe(true);
    expect(viz.getActions('toolbar').some((a) => a.id === 'dsml:generate-code')).toBe(true);
    expect(viz.getActions().length).toBeGreaterThan(10);

    // Mode & Filter actions
    await viz.invokeAction('meta:mode:inheritance');
    expect(flavor.scope.activeCreationMode).toBe('inheritance');
    expect(viz.getActions('toolbar').find((a) => a.id === 'meta:mode:inheritance')?.isActive?.(viz.getContext())).toBe(true);

    await viz.invokeAction('meta:filter:mixin');
    expect(viz.getContext().filterState?.['mixin']).toBe(false);
    expect(viz.getActions('toolbar').find((a) => a.id === 'meta:filter:mixin')?.isActive?.(viz.getContext())).toBe(false);

    // Consistency report modal action
    await viz.invokeAction('meta:check-consistency');
    expect(modalRequests.at(-1)?.kind).toBe('consistency-report');

    // Inline SVG card actions dispatched through engine nodeAction intents!
    viz.engine.dispatchIntent({ type: 'nodeAction', nodeId: '/m/Block', action: 'add-attribute' });
    await Promise.resolve();
    await Promise.resolve();
    expect(client.nodes.get('/m/Block')?.ownMeta.attributes?.['voltage']).toEqual({
      type: 'float',
      default: 5,
    });

    // Edit attribute rename via svgActionPrefix 'edit-attribute:'
    await viz.invokeAction('edit-attribute:gain', { nodeId: '/m/Block' });
    expect(client.nodes.get('/m/Block')?.ownMeta.attributes?.['gain']).toBeUndefined();
    expect(client.nodes.get('/m/Block')?.ownMeta.attributes?.['kpGain']).toEqual({ type: 'float' });

    // Edit attribute delete
    await viz.invokeAction('edit-attribute:kpGain', { nodeId: '/m/Block' });
    expect(client.nodes.get('/m/Block')?.ownMeta.attributes?.['kpGain']).toBeUndefined();

    // Add aspect & add constraint
    await viz.invokeAction('add-aspect', { nodeId: '/m/Block' });
    expect(client.nodes.get('/m/Block')?.ownMeta.aspects?.['Power']).toEqual(['/m/Port']);

    await viz.invokeAction('add-constraint', { nodeId: '/m/Block' });
    expect(client.nodes.get('/m/Block')?.ownMeta.constraints?.['NonZero']).toEqual({
      script: 'return x !== 0;',
      priority: 2,
    });

    // Developer specialized custom action works identically via toolbar OR SVG trigger!
    await viz.invokeAction('dsml:generate-code', { nodeId: '/m/Block' });
    expect(customActionLog).toEqual(['gen:/m/Block']);

    // Cancelled / missing-nodeId / empty-attrName / same-name update branches
    await viz.invokeAction('add-attribute'); // missing nodeId -> no-op
    await viz.invokeAction('edit-attribute:', { nodeId: '/m/Block' }); // empty attr name -> no-op
    await viz.invokeAction('edit-attribute:nonexistent', { nodeId: '/m/Block' }); // modal returns null -> no-op
    await viz.invokeAction('add-aspect'); // missing nodeId -> no-op
    await viz.invokeAction('add-constraint'); // missing nodeId -> no-op

    // Flavor without onModalRequest: add-attribute creates default attr_N; edit/aspect/constraint cancel safely
    const noModalViz = new WebGMEVisualizer({
      client,
      flavor: createMetaEditorFlavor(),
      initialContext: { activeObjectId: '', activeTabId: 'Sheet1' },
    });
    noModalViz.start();
    await Promise.resolve();
    await noModalViz.invokeAction('add-attribute', { nodeId: '/m/Port' });
    expect(client.nodes.get('/m/Port')?.ownMeta.attributes?.['attr_1']).toEqual({ type: 'string' });
    await noModalViz.invokeAction('edit-attribute:attr_1', { nodeId: '/m/Port' });
    await noModalViz.invokeAction('add-aspect', { nodeId: '/m/Port' });
    await noModalViz.invokeAction('add-constraint', { nodeId: '/m/Port' });
    // Same-name attribute type update branch + removeMember fallback + single-sheet deleteTab guard
    const sameNameViz = new WebGMEVisualizer({
      client,
      flavor: createMetaEditorFlavor({
        onModalRequest: (req) =>
          req.kind === 'attribute-details' ? { name: 'attr_1', type: 'integer' } : null,
      }),
      initialContext: { activeObjectId: '', activeTabId: 'Sheet1' },
    });
    sameNameViz.start();
    await sameNameViz.invokeAction('edit-attribute:attr_1', { nodeId: '/m/Port' });
    expect(client.nodes.get('/m/Port')?.ownMeta.attributes?.['attr_1']).toEqual({ type: 'integer' });
    sameNameViz.destroy();
    noModalViz.destroy();

    // Single-sheet deleteTab no-op + removeMember fallback + default creationMode pointer/set names
    const singleRootClient = new MockMetaClient();
    singleRootClient.put({ id: '', name: 'ROOT', sets: { MetaAspectSet: ['/a', '/b'] } });
    singleRootClient.put({ id: '/a', name: 'A' });
    singleRootClient.put({ id: '/b', name: 'B' });
    const fallbackScope = new MetaSheetScope();
    const sCtx = { activeObjectId: '', activeTabId: null };
    fallbackScope.applyIntent({ type: 'deleteTab', tabId: 'MetaAspectSet' }, sCtx, singleRootClient);
    fallbackScope.applyIntent({ type: 'createEdge', src: { nodeId: '/a' }, dst: { nodeId: '/b' }, edgeKind: 'pointer' }, sCtx, singleRootClient);
    fallbackScope.applyIntent({ type: 'createEdge', src: { nodeId: '/a' }, dst: { nodeId: '/b' }, edgeKind: 'set' }, sCtx, singleRootClient);
    expect(singleRootClient.nodes.get('/a')?.ownMeta.pointers?.['ptr']).toBeDefined();
    expect(singleRootClient.nodes.get('/a')?.ownMeta.pointers?.['set']).toBeDefined();
    const noDelMemberClient = Object.assign(Object.create(Object.getPrototypeOf(singleRootClient)), singleRootClient);
    noDelMemberClient.delMember = undefined;
    fallbackScope.applyIntent({ type: 'deleteSelection', nodeIds: ['/b'], edgeIds: [] }, sCtx, noDelMemberClient);

    // Read-only disables mutating SVG actions cleanly
    client.projectReadOnly = true;
    expect(await viz.invokeAction('add-attribute', { nodeId: '/m/Block' })).toBe(false);
    expect(await viz.invokeAction('nonexistent-action')).toBe(false);

    viz.destroy();
  });

  it('supports schema-form-driven edge cardinality, relation rename/delete, aspect/constraint edit, create-node, rename, and SVG click abstract toggle', async () => {
    const client = new MockMetaClient();
    client.put({
      id: '',
      name: 'ROOT',
      registry: { MetaSheets: [{ SetID: 'Sheet1', title: 'S1', order: 0 }] },
      sets: { Sheet1: ['/m/Comp', '/m/Port'] },
      memberRegistries: {
        Sheet1: {
          '/m/Comp': { position: { x: 40, y: 40 } },
          '/m/Port': { position: { x: 260, y: 40 } },
        },
      },
    });
    client.put({
      id: '/m/Comp',
      name: 'Comp',
      ownMeta: {
        children: { items: [{ id: '/m/Port', min: 0, max: -1 }] },
        pointers: { ref: { min: 0, max: 1, items: [{ id: '/m/Port', min: 0, max: 1 }] } },
        aspects: { Flow: ['/m/Port'] },
        constraints: { Check: { priority: 1, script: 'return true;' } },
      },
    });
    client.put({ id: '/m/Port', name: 'Port', baseId: '/m/Comp' });

    let nextModal: Record<string, unknown> | null = null;
    const flavor = createMetaEditorFlavor({
      onModalRequest: () => nextModal,
    });
    const viz = new WebGMEVisualizer({
      client,
      flavor,
      initialContext: { activeObjectId: '', activeTabId: 'Sheet1' },
    });
    viz.start();
    await Promise.resolve();
    await Promise.resolve();

    const contEdgeId = encodeMetaEdgeId('containment', '/m/Comp', '/m/Port');
    const ptrEdgeId = encodeMetaEdgeId('pointer', '/m/Comp', '/m/Port', 'ref');
    const inhEdgeId = encodeMetaEdgeId('inheritance', '/m/Port', '/m/Comp');

    // Edge context filtering: inheritance does NOT show cardinality or rename-relation
    expect(viz.getActions('edge-context', { edgeId: inhEdgeId }).map((a) => a.id)).toEqual([
      'meta:delete-relation',
    ]);
    expect(viz.getActions('edge-context', { edgeId: contEdgeId }).map((a) => a.id)).toEqual([
      'meta:edit-cardinality',
      'meta:delete-relation',
    ]);
    expect(viz.getActions('edge-context', { edgeId: ptrEdgeId }).map((a) => a.id)).toEqual([
      'meta:edit-cardinality',
      'meta:rename-relation',
      'meta:delete-relation',
    ]);

    // 1. Containment cardinality via preset + custom + multiplicity string + invalid
    nextModal = { preset: '1..*' };
    await viz.invokeAction('edit-cardinality', { edgeId: contEdgeId });
    expect(client.nodes.get('/m/Comp')?.ownMeta.children?.items?.[0]).toEqual({ id: '/m/Port', min: 1, max: -1 });

    nextModal = { preset: 'custom', min: 2, max: '5' };
    await viz.invokeAction('meta:edit-cardinality', { edgeId: ptrEdgeId });
    expect(client.nodes.get('/m/Comp')?.ownMeta.pointers?.['ref']?.items?.[0]).toEqual({ id: '/m/Port', min: 2, max: 5 });

    nextModal = { multiplicity: '0..1' };
    await viz.invokeAction('meta:edit-cardinality', { edgeId: contEdgeId });
    expect(client.nodes.get('/m/Comp')?.ownMeta.children?.items?.[0]).toEqual({ id: '/m/Port', min: 0, max: 1 });

    // Invalid cardinality (max < min) & cancel -> no-op
    nextModal = { preset: 'custom', min: 5, max: '2' };
    await viz.invokeAction('meta:edit-cardinality', { edgeId: contEdgeId });
    expect(client.nodes.get('/m/Comp')?.ownMeta.children?.items?.[0]?.min).toBe(0);
    nextModal = null;
    await viz.invokeAction('meta:edit-cardinality', { edgeId: contEdgeId });

    // 2. Rename pointer relation & delete relation
    nextModal = { name: 'targetPort' };
    await viz.invokeAction('meta:rename-relation', { edgeId: ptrEdgeId });
    expect(client.nodes.get('/m/Comp')?.ownMeta.pointers?.['targetPort']?.items?.[0]).toEqual({
      id: '/m/Port',
      min: 2,
      max: 5,
    });
    nextModal = { name: 'targetPort' }; // same name -> no-op
    await viz.invokeAction('meta:rename-relation', {
      edgeId: encodeMetaEdgeId('pointer', '/m/Comp', '/m/Port', 'targetPort'),
    });
    await viz.invokeAction('meta:delete-relation', { edgeId: contEdgeId });
    expect(client.nodes.get('/m/Comp')?.ownMeta.children?.items).toEqual([]);

    // 3. Edit & delete aspect + edit & delete constraint
    nextModal = { name: 'DataFlow', targetId: '/m/Port' };
    await viz.invokeAction('edit-aspect:Flow', { nodeId: '/m/Comp' });
    expect(client.nodes.get('/m/Comp')?.ownMeta.aspects?.['Flow']).toBeUndefined();
    expect(client.nodes.get('/m/Comp')?.ownMeta.aspects?.['DataFlow']).toEqual(['/m/Port']);

    nextModal = { delete: true };
    await viz.invokeAction('edit-aspect:DataFlow', { nodeId: '/m/Comp' });
    expect(client.nodes.get('/m/Comp')?.ownMeta.aspects?.['DataFlow']).toBeUndefined();

    nextModal = { name: 'CheckV2', priority: 3, script: 'return 1;' };
    await viz.invokeAction('edit-constraint:Check', { nodeId: '/m/Comp' });
    expect(client.nodes.get('/m/Comp')?.ownMeta.constraints?.['Check']).toBeUndefined();
    expect(client.nodes.get('/m/Comp')?.ownMeta.constraints?.['CheckV2']).toEqual({
      priority: 3,
      script: 'return 1;',
    });

    nextModal = { delete: true };
    await viz.invokeAction('edit-constraint:CheckV2', { nodeId: '/m/Comp' });
    expect(client.nodes.get('/m/Comp')?.ownMeta.constraints?.['CheckV2']).toBeUndefined();

    // 4. Add attribute with enumValues + cancel when modal handler exists
    nextModal = { name: 'dir', type: 'string', enumValues: 'in, out', default: 'in' };
    await viz.invokeAction('add-attribute', { nodeId: '/m/Port' });
    expect(client.nodes.get('/m/Port')?.ownMeta.attributes?.['dir']).toEqual({
      type: 'string',
      default: 'in',
      enum: ['in', 'out'],
    });
    nextModal = null;
    await viz.invokeAction('add-attribute', { nodeId: '/m/Port' }); // cancelled cleanly
    expect(Object.keys(client.nodes.get('/m/Port')?.ownMeta.attributes ?? {})).toEqual(['dir']);

    // 5. Toggle abstract via SVG data-gme-click, rename node, create meta node, remove from sheet
    await viz.invokeAction('meta-header-abstract', { nodeId: '/m/Comp', trigger: 'click' });
    expect(client.nodes.get('/m/Comp')?.registry['isAbstract']).toBe(true);

    nextModal = { name: 'ComponentRenamed' };
    await viz.invokeAction('meta:rename-node', { nodeId: '/m/Comp' });
    expect(client.nodes.get('/m/Comp')?.name).toBe('ComponentRenamed');

    nextModal = { name: 'SensorType', isAbstract: true };
    await viz.invokeAction('meta:create-node');
    const created = Array.from(client.nodes.values()).find((n) => n.name === 'SensorType');
    expect(created).toBeDefined();
    expect(created?.registry['isAbstract']).toBe(true);
    expect(client.nodes.get('')?.sets['Sheet1']).toContain(created!.id);

    await viz.invokeAction('meta:remove-from-sheet', { nodeId: created!.id });
    expect(client.nodes.get('')?.sets['Sheet1']).not.toContain(created!.id);

    // Consistency report modal includes readonly-list form
    await viz.invokeAction('meta:check-consistency');

    // Missing nodeId/edgeId & cancelled modal guards
    nextModal = null;
    await viz.invokeAction('meta:create-node');
    await viz.invokeAction('meta:rename-node');
    await viz.invokeAction('meta:rename-node', { nodeId: '/m/Comp' });
    await viz.invokeAction('meta:toggle-abstract');
    await viz.invokeAction('meta:remove-from-sheet');
    await viz.invokeAction('meta:edit-cardinality');
    await viz.invokeAction('meta:edit-cardinality', { edgeId: 'invalid-edge-id' });
    await viz.invokeAction('meta:rename-relation');
    await viz.invokeAction('meta:rename-relation', { edgeId: contEdgeId });
    await viz.invokeAction('meta:delete-relation');
    await viz.invokeAction('edit-aspect:Flow', { nodeId: '/m/Comp' });
    await viz.invokeAction('edit-constraint:Check', { nodeId: '/m/Comp' });

    viz.destroy();
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { GmeClientLike, GmeJsonMeta, GmeNodeLike, ScopeContext } from '@webgme-viz/visualizer';
import {
  DEFAULT_META_SHEET_ID,
  MetaSheetScope,
  checkMetaConsistency,
  createMetaPartBrowserConfig,
  createMetaEditorFlavor,
  encodeMetaEdgeId,
  isLibraryMetaNode,
  nextMetaSheetId,
  readMetaSheets,
  resolveAllMetaConcepts,
} from '../src/index.js';

interface N {
  id: string;
  name: string;
  baseId?: string | null;
  namespace?: string;
  libElement?: boolean;
  libRoot?: boolean;
  meta?: boolean;
  registry: Record<string, unknown>;
  sets: Record<string, string[]>;
  memberRegs: Record<string, Record<string, Record<string, unknown>>>;
  ownMeta: GmeJsonMeta;
}

class LibClient implements GmeClientLike {
  nodes = new Map<string, N>();
  created = 0;
  calls: string[] = [];
  readOnly = false;

  put(n: Partial<N> & { id: string }): void {
    this.nodes.set(n.id, {
      name: n.id,
      registry: {},
      sets: {},
      memberRegs: {},
      ownMeta: {},
      meta: true,
      ...n,
    } as N);
  }

  addUI(): string {
    return 't';
  }
  removeUI(): void {}
  updateTerritory(): void {}
  isProjectReadOnly(): boolean {
    return this.readOnly;
  }
  getAllMetaNodes(): GmeNodeLike[] {
    return Array.from(this.nodes.values())
      .filter((n) => n.meta)
      .map((n) => this.getNode(n.id)!);
  }
  getNode(id: string): GmeNodeLike | null {
    const d = this.nodes.get(id);
    if (!d) return null;
    return {
      getId: () => d.id,
      getParentId: () => null,
      getBaseId: () => d.baseId ?? null,
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? d.name : undefined),
      getRegistry: (k) => d.registry[k],
      getMemberIds: (s) => d.sets[s] ?? [],
      getMemberRegistry: (s, m, r) => d.memberRegs[s]?.[m]?.[r],
      getOwnJsonMeta: () => d.ownMeta,
      getOwnMixinPaths: () => [],
      isMetaNode: () => Boolean(d.meta),
      isLibraryElement: () => Boolean(d.libElement),
      isLibraryRoot: () => Boolean(d.libRoot),
      getNamespace: () => d.namespace ?? '',
      getFullyQualifiedName: () => (d.namespace ? `${d.namespace}.${d.name}` : d.name),
    };
  }
  startTransaction(): void {}
  completeTransaction(): void {}
  addMember(nodeId: string, memberId: string, setName: string): void {
    this.calls.push(`addMember:${setName}:${memberId}`);
    const d = this.nodes.get(nodeId)!;
    (d.sets[setName] ??= []).push(memberId);
  }
  delMember(nodeId: string, memberId: string, setName: string): void {
    this.calls.push(`delMember:${setName}:${memberId}`);
    const d = this.nodes.get(nodeId)!;
    d.sets[setName] = (d.sets[setName] ?? []).filter((m) => m !== memberId);
  }
  setMemberRegistry(nodeId: string, memberId: string, setName: string, reg: string, value: unknown): void {
    const d = this.nodes.get(nodeId)!;
    ((d.memberRegs[setName] ??= {})[memberId] ??= {})[reg] = value;
  }
  createNode(params: { parentId: string; baseId: string }): string {
    const id = `/new${++this.created}`;
    this.put({ id, name: 'tmp', baseId: params.baseId, meta: false });
    this.calls.push(`createNode:${params.parentId}:${params.baseId}`);
    return id;
  }
  setAttribute(nodeId: string, name: string, value: unknown): void {
    if (name === 'name') this.nodes.get(nodeId)!.name = String(value);
  }
  createSet(nodeId: string, setName: string): void {
    this.nodes.get(nodeId)!.sets[setName] = [];
  }
  deleteSet(nodeId: string, setName: string): void {
    delete this.nodes.get(nodeId)!.sets[setName];
  }
  setRegistry(nodeId: string, name: string, value: unknown): void {
    this.nodes.get(nodeId)!.registry[name] = value;
  }
  setBase(src: string, dst: string): void {
    this.calls.push(`setBase:${src}:${dst}`);
  }
  setChildMeta(src: string, dst: string): void {
    this.calls.push(`setChildMeta:${src}:${dst}`);
  }
  delChildMeta(src: string, dst: string): void {
    this.calls.push(`delChildMeta:${src}:${dst}`);
  }
}

function setup() {
  const c = new LibClient();
  c.put({
    id: '',
    name: 'ROOT',
    meta: false,
    registry: {
      MetaSheets: [
        { SetID: DEFAULT_META_SHEET_ID, title: 'META', order: 0 },
        { SetID: 'MetaAspectSet_3', title: 'Integration', order: 1 },
      ],
    },
    sets: { [DEFAULT_META_SHEET_ID]: ['/p/Comp', '/lib/Block'], MetaAspectSet_3: ['/p/Comp'] },
  });
  c.put({ id: '/p/Comp', name: 'Comp', ownMeta: { children: { items: [{ id: '/lib/Block' }] } } });
  c.put({
    id: '/lib/Block',
    name: 'Block',
    namespace: 'SignalLib',
    libElement: true,
    ownMeta: { children: { items: [{ id: '/p/Comp' }] }, attributes: { k: { type: 'float' } } },
  });
  c.put({ id: '/lib', name: 'SignalLib', libRoot: true, meta: false });
  c.put({ id: '/p/Plain', name: 'Plain', meta: false });
  return c;
}

const ctx = (tab: string | null = null): ScopeContext => ({ activeObjectId: '', activeTabId: tab });

describe('@webgme-viz/flavor-meta: libraries on MetaSheets, drop choices & sheet management', () => {
  it('projects library concepts as namespaced read-only rule endpoints', () => {
    const c = setup();
    const scope = new MetaSheetScope();
    const loaded = new Set(['', '/p/Comp', '/lib/Block']);
    const proj = scope.project(ctx(), c, loaded);
    const block = proj.nodes.find((n) => n.id === '/lib/Block')!;
    expect(block.displayName).toBe('SignalLib.Block');
    expect(block.data).toMatchObject({ isLibraryElement: true, libraryNamespace: 'SignalLib' });
    expect(proj.nodes.find((n) => n.id === '/p/Comp')!.data?.['libraryNamespace']).toBeUndefined();
    const toLib = proj.edges.find((e) => e.src.nodeId === '/p/Comp')!;
    const fromLib = proj.edges.find((e) => e.src.nodeId === '/lib/Block')!;
    expect(toLib.editable).toBe(true);
    expect(fromLib.editable).toBe(false);
    expect(fromLib.labels?.editableDstText).toBe(false);

    expect(isLibraryMetaNode(c, '/lib/Block')).toBe(true);
    expect(isLibraryMetaNode(c, '/lib')).toBe(true);
    expect(isLibraryMetaNode(c, '/p/Comp')).toBe(false);
    expect(isLibraryMetaNode(c, undefined)).toBe(false);
    expect(isLibraryMetaNode(c, '/missing')).toBe(false);

    const candidates = [{ nodeId: '/p/Comp' }, { nodeId: '/lib/Block' }];
    expect(scope.filterValidConnectionTargets({ nodeId: '/lib/Block' }, candidates, ctx(), c, 'containment')).toEqual([]);
    expect(
      scope.filterValidConnectionTargets({ nodeId: '/p/Comp' }, candidates, ctx(), c, 'containment').map((x) => x.nodeId),
    ).toEqual(['/lib/Block']);

    scope.applyIntent({ type: 'createEdge', src: { nodeId: '/lib/Block' }, dst: { nodeId: '/p/Comp' }, edgeKind: 'inheritance' }, ctx(), c);
    scope.applyIntent({ type: 'createEdge', src: { nodeId: '/p/Comp' }, dst: { nodeId: '/lib/Block' }, edgeKind: 'inheritance' }, ctx(), c);
    scope.applyIntent({ type: 'editNodeLabel', nodeId: '/lib/Block', newValue: 'X' }, ctx(), c);
    scope.applyIntent({ type: 'editEdgeLabel', edgeId: fromLib.id, newValue: '1' }, ctx(), c);
    scope.applyIntent(
      { type: 'deleteSelection', nodeIds: ['/lib/Block'], edgeIds: [fromLib.id, toLib.id, 'garbage'] },
      ctx(),
      c,
    );
    expect(c.nodes.get('/lib/Block')!.name).toBe('Block');
    expect(c.calls).toEqual([
      'setBase:/p/Comp:/lib/Block',
      `delMember:${DEFAULT_META_SHEET_ID}:/lib/Block`,
      'delChildMeta:/p/Comp:/lib/Block',
    ]);
  });

  it('lets a type derived from an abstract concept opt out of the inherited abstractness', () => {
    const c = setup();
    c.put({ id: '/p/Abstract', name: 'Abstract', meta: true, registry: { isAbstract: true } });
    c.put({ id: '/p/Concrete', name: 'Concrete', meta: true });
    const scope = new MetaSheetScope();
    const target = { kind: 'canvas' as const, worldPos: { x: 0, y: 0 } };
    const drop = (base: string) => {
      const payload = { version: 1 as const, items: [base], effects: ['DRAG_CREATE_INSTANCE' as const] };
      const derive = scope.queryDropActions(payload, target, { activeObjectId: '', activeTabId: DEFAULT_META_SHEET_ID }, c)
        .find((a) => a.id === 'create-derived-meta-type')!;
      scope.executeDropAction(derive, payload, target, { activeObjectId: '', activeTabId: DEFAULT_META_SHEET_ID }, c);
      return c.nodes.get(`/new${c.created}`)!;
    };
    expect(drop('/p/Abstract').registry['isAbstract']).toBe(false);
    expect(drop('/p/Concrete').registry['isAbstract']).toBeUndefined();
  });

  it('offers "show on this sheet" and "derive new meta type" drop choices', () => {
    const c = setup();
    const scope = new MetaSheetScope();
    const target = { kind: 'canvas' as const, worldPos: { x: 10.4, y: 20.6 } };
    const fromPartBrowser = { version: 1 as const, items: ['/lib/Block'], effects: ['DRAG_CREATE_INSTANCE' as const] };

    const onIntegration = scope.queryDropActions(fromPartBrowser, target, ctx('MetaAspectSet_3'), c);
    expect(onIntegration.map((a) => [a.id, a.label])).toEqual([
      ['add-to-metasheet', 'Show "SignalLib.Block" on this sheet'],
      ['create-derived-meta-type', 'Create new meta type derived from "SignalLib.Block"'],
    ]);
    expect(onIntegration[1]!.meta).toEqual({ confirm: true });
    // Already on META: only derive remains (still confirmed through the chooser)
    expect(scope.queryDropActions(fromPartBrowser, target, ctx(), c).map((a) => a.id)).toEqual(['create-derived-meta-type']);
    // Tree drags of several items only offer "show"
    const fromTree = { version: 1 as const, items: ['/p/Plain', '/p/Comp'], effects: ['DRAG_ADD_MEMBER' as const] };
    expect(scope.queryDropActions(fromTree, target, ctx('MetaAspectSet_3'), c).map((a) => a.label)).toEqual([
      'Show 1 items on this sheet',
    ]);
    expect(scope.queryDropActions(fromTree, { kind: 'node', nodeId: '/p/Comp', worldPos: { x: 0, y: 0 } }, ctx(), c)).toEqual([]);
    expect(scope.queryDropActions({ ...fromPartBrowser, items: [] }, target, ctx(), c)).toEqual([]);
    const docNote = new LibClient();
    docNote.put({ id: '', registry: {}, sets: {} });
    docNote.put({ id: '/doc', registry: { isMetaDocItem: true } });
    expect(scope.queryDropActions({ ...fromPartBrowser, items: ['/doc'] }, target, ctx(), docNote).map((a) => a.id)).toEqual([
      'add-to-metasheet',
    ]);

    scope.executeDropAction(onIntegration[0]!, fromPartBrowser, target, ctx('MetaAspectSet_3'), c);
    expect(c.nodes.get('')!.sets['MetaAspectSet_3']).toEqual(['/p/Comp', '/lib/Block']);
    expect(c.nodes.get('')!.memberRegs['MetaAspectSet_3']!['/lib/Block']!['position']).toEqual({ x: 10, y: 21 });
    expect(c.nodes.get('')!.sets[DEFAULT_META_SHEET_ID]).toEqual(['/p/Comp', '/lib/Block']);

    // Non-meta node shown on a secondary sheet also joins the META set
    scope.executeDropAction(onIntegration[0]!, fromTree, target, ctx('MetaAspectSet_3'), c);
    expect(c.nodes.get('')!.sets[DEFAULT_META_SHEET_ID]).toContain('/p/Plain');

    scope.executeDropAction(onIntegration[1]!, fromPartBrowser, target, ctx('MetaAspectSet_3'), c);
    const derived = c.nodes.get('/new1')!;
    expect(derived).toMatchObject({ name: 'Block_instance', baseId: '/lib/Block' });
    expect(c.nodes.get('')!.sets['MetaAspectSet_3']).toContain('/new1');
    expect(c.nodes.get('')!.sets[DEFAULT_META_SHEET_ID]).toContain('/new1');
    scope.executeDropAction(onIntegration[1]!, fromPartBrowser, target, ctx(), c);
    expect(c.nodes.get('')!.sets[DEFAULT_META_SHEET_ID]!.filter((id) => id === '/new2')).toHaveLength(1);

    const noCreate = setup();
    (noCreate as unknown as { createNode: unknown }).createNode = () => null;
    scope.executeDropAction(onIntegration[1]!, fromPartBrowser, target, ctx(), noCreate);
    expect(noCreate.calls).toEqual([]);

    c.readOnly = true;
    expect(scope.queryDropActions(fromPartBrowser, target, ctx('MetaAspectSet_3'), c)).toEqual([]);
    scope.executeDropAction(onIntegration[0]!, fromPartBrowser, target, ctx(), c);
  });

  it('generates collision-free sheet ids and titled sheets', () => {
    expect(nextMetaSheetId([])).toBe('MetaAspectSet_1');
    expect(
      nextMetaSheetId([
        { SetID: 'MetaAspectSet', title: 'META', order: 0 },
        { SetID: 'MetaAspectSet_3', title: 'B', order: 1 },
      ]),
    ).toBe('MetaAspectSet_4');
    const c = setup();
    const scope = new MetaSheetScope();
    scope.applyIntent({ type: 'addTab', title: '  Wiring ' }, ctx(), c);
    scope.applyIntent({ type: 'addTab' }, ctx(), c);
    expect(readMetaSheets(c.getNode('')).map((s) => [s.SetID, s.title])).toEqual([
      [DEFAULT_META_SHEET_ID, 'META'],
      ['MetaAspectSet_3', 'Integration'],
      ['MetaAspectSet_4', 'Wiring'],
      ['MetaAspectSet_5', 'Sheet 4'],
    ]);
  });

  it('exposes a toolbar sheet dropdown with add / rename / delete actions', async () => {
    const c = setup();
    const flavor = createMetaEditorFlavor();
    const action = (id: string) => flavor.actions!.find((a) => a.id === id)!;
    const sheet = action('meta:sheet');
    expect(sheet.toolbarOptions!(ctx(), c)).toEqual([
      { value: DEFAULT_META_SHEET_ID, label: 'META' },
      { value: 'MetaAspectSet_3', label: 'Integration' },
    ]);
    expect(sheet.toolbarValue!(ctx('MetaAspectSet_3'), c)).toBe('MetaAspectSet_3');
    expect(sheet.toolbarValue!(ctx('bogus'), c)).toBe(DEFAULT_META_SHEET_ID);

    const setContext = vi.fn();
    const base = { client: c, context: ctx(), setContext, hasModalHandler: true };
    await sheet.run({ ...base, payload: 'MetaAspectSet_3', requestModal: async () => null });
    await sheet.run({ ...base, payload: 42, requestModal: async () => null });
    expect(setContext).toHaveBeenCalledTimes(1);
    expect(setContext).toHaveBeenLastCalledWith({ activeTabId: 'MetaAspectSet_3' });

    await action('meta:sheet-add').run({ ...base, requestModal: async () => null });
    expect(readMetaSheets(c.getNode(''))).toHaveLength(2);
    await action('meta:sheet-add').run({ ...base, requestModal: async () => ({ title: 'Wiring' }) });
    expect(setContext).toHaveBeenLastCalledWith({ activeTabId: 'MetaAspectSet_4' });
    await action('meta:sheet-add').run({ ...base, hasModalHandler: false, requestModal: async () => null });
    expect(readMetaSheets(c.getNode('')).at(-1)).toMatchObject({ SetID: 'MetaAspectSet_5', title: 'Sheet 4' });

    const rename = action('meta:sheet-rename');
    const renameCtx = { ...base, context: ctx('MetaAspectSet_4') };
    await rename.run({ ...renameCtx, requestModal: async () => ({ title: 'Wiring' }) });
    await rename.run({ ...renameCtx, requestModal: async () => null });
    await rename.run({ ...renameCtx, requestModal: async () => ({ title: ' Signals ' }) });
    expect(readMetaSheets(c.getNode('')).find((s) => s.SetID === 'MetaAspectSet_4')!.title).toBe('Signals');

    const del = action('meta:sheet-delete');
    expect(del.isEnabled!(ctx(), c)).toBe(true);
    await del.run({ ...renameCtx, requestModal: async () => null });
    expect(readMetaSheets(c.getNode(''))).toHaveLength(4);
    await del.run({ ...renameCtx, requestModal: async () => ({}) });
    expect(readMetaSheets(c.getNode('')).map((s) => s.SetID)).not.toContain('MetaAspectSet_4');
    expect(setContext).toHaveBeenLastCalledWith({ activeTabId: DEFAULT_META_SHEET_ID });

    const single = new LibClient();
    single.put({ id: '', registry: {}, sets: {} });
    expect(del.isEnabled!(ctx(), single)).toBe(false);
    await del.run({ ...base, client: single, requestModal: async () => ({}) });
    c.readOnly = true;
    expect(action('meta:sheet-add').isEnabled!(ctx(), c)).toBe(false);
  });

  it('hides attribute and rule editing for library concepts in flavor actions', () => {
    const c = setup();
    const flavor = createMetaEditorFlavor();
    const action = (id: string) => flavor.actions!.find((a) => a.id === id)!;
    expect(action('add-attribute').isVisible!(ctx(), c, { nodeId: '/lib/Block' })).toBe(false);
    expect(action('add-attribute').isEnabled!(ctx(), c, { nodeId: '/p/Comp' })).toBe(true);
    expect(action('edit-attribute').isEnabled!(ctx(), c, { nodeId: '/lib/Block' })).toBe(false);
    const libRule = encodeMetaEdgeId('containment', '/lib/Block', '/p/Comp');
    const ownRule = encodeMetaEdgeId('containment', '/p/Comp', '/lib/Block');
    for (const id of ['meta:edit-cardinality', 'meta:delete-relation', 'meta:rename-relation']) {
      expect(action(id).isEnabled!(ctx(), c, { edgeId: libRule })).toBe(false);
      expect(action(id).isEnabled!(ctx(), c, { edgeId: ownRule })).toBe(true);
      expect(action(id).isEnabled!(ctx(), c, {})).toBe(true);
    }
    const inspect = action('meta:inspect-builtin');
    expect(inspect.resolveLabel!(ctx(), c, { nodeId: '/lib/Block' })).toBe('Inspect Library Concept...');
    expect(inspect.resolveLabel!(ctx(), c, { nodeId: '/p/Comp' })).toBe('Inspect Built-in Type...');
    expect(inspect.resolveLabel!(ctx(), c, {})).toBe('Inspect Built-in Type...');
  });

  it('describes library concepts in the inspect dialog', async () => {
    const c = setup();
    const flavor = createMetaEditorFlavor();
    const inspect = flavor.actions!.find((a) => a.id === 'meta:inspect-builtin')!;
    const requests: Array<{ title: string; initialData?: Record<string, unknown> }> = [];
    const run = (nodeId: string) =>
      inspect.run({
        client: c,
        context: ctx(),
        nodeId,
        setContext: () => {},
        requestModal: async (r) => {
          requests.push(r);
          return null;
        },
      });
    await run('/lib/Block');
    await run('/p/Comp');
    expect(requests[0]!.title).toBe('Library Concept: SignalLib.Block');
    expect(String((requests[0]!.initialData!['details'] as string[])[1])).toMatch(/Library "SignalLib"/);
    expect(requests[1]!.title).toBe('Built-in Meta Type: Comp');
  });

  it('lists all meta concepts, libraries included, as the default MetaEditor part-browser config', () => {
    const c = setup();
    c.put({ id: '/doc', name: 'Note', registry: { isMetaDocItem: true } });
    c.put({
      id: '/p/Abs',
      name: 'Abs',
      registry: { isAbstract: true, color: '#fff', borderColor: '#000' },
    });
    const items = resolveAllMetaConcepts(c);
    expect(items.map((i) => i.id).sort()).toEqual(['/lib/Block', '/p/Abs', '/p/Comp']);
    expect(items.find((i) => i.id === '/lib/Block')).toMatchObject({
      name: 'SignalLib.Block',
      namespace: 'SignalLib',
      category: 'SignalLib · Library',
    });
    expect(items.find((i) => i.id === '/p/Abs')).toMatchObject({
      name: 'Abs',
      namespace: '',
      category: 'Meta Types',
      isAbstract: true,
      color: '#fff',
    });
    const noMeta: GmeClientLike = { addUI: () => 't', removeUI: () => {}, updateTerritory: () => {}, getNode: () => null };
    expect(resolveAllMetaConcepts(noMeta)).toEqual([]);

    const cfg = createMetaEditorFlavor().partBrowser!;
    expect(cfg.hideAbstract).toBe(false);
    expect(cfg.hideConnections).toBe(false);
    expect(cfg.resolveItems!({ activeObjectId: '', activeTabId: null }, c).length).toBe(3);
    const custom = createMetaPartBrowserConfig({ hideAbstract: true });
    expect(custom.hideAbstract).toBe(true);
    expect(createMetaEditorFlavor({ partBrowser: { libraryFilter: '' } }).partBrowser!.libraryFilter).toBe('');
  });

  it('renders containment, pointer and set rules from the REAL webgme rule format (parallel arrays)', () => {
    const c = new LibClient();
    c.put({
      id: '',
      name: 'ROOT',
      meta: false,
      registry: { MetaSheets: [{ SetID: DEFAULT_META_SHEET_ID, title: 'META', order: 0 }] },
      sets: { [DEFAULT_META_SHEET_ID]: ['/A', '/B', '/Missing'] },
    });
    c.put({
      id: '/A',
      name: 'A',
      ownMeta: {
        children: { min: -1, max: -1, items: ['/B', '/gone'], minItems: [0, -1], maxItems: [3, -1] },
        pointers: {
          target: { min: 1, max: 1, items: ['/B'], minItems: [1], maxItems: [1] },
          many: { min: -1, max: -1, items: ['/B'], minItems: [-1], maxItems: [-1] },
        },
      },
    });
    c.put({ id: '/B', name: 'B' });
    c.put({ id: '/Missing', name: 'Missing' });
    const scope = new MetaSheetScope();
    const proj = scope.project(ctx(), c, new Set(['', '/A', '/B', '/Missing']));
    const byKind = (kind: string) => proj.edges.filter((e) => e.kind === kind);
    expect(byKind('containment').map((e) => [e.dst.nodeId, e.labels?.dstText])).toEqual([['/B', '0..3']]);
    expect(byKind('pointer').map((e) => [e.dst.nodeId, e.labels?.name, e.labels?.dstText])).toEqual([['/B', 'target', '1']]);
    expect(byKind('set').map((e) => [e.dst.nodeId, e.labels?.name, e.labels?.dstText])).toEqual([['/B', 'many', '0..*']]);

    const issues = checkMetaConsistency(['/A'], c);
    expect(issues.map((i) => i.targetId)).toEqual(['/gone']);

    const flavor = createMetaEditorFlavor();
    const cardinality = flavor.actions!.find((a) => a.id === 'meta:edit-cardinality')!;
    const seen: Array<{ initialData?: Record<string, unknown> }> = [];
    return cardinality
      .run({
        client: c,
        context: ctx(),
        edgeId: encodeMetaEdgeId('containment', '/A', '/B'),
        setContext: () => {},
        requestModal: async (r) => {
          seen.push(r);
          return null;
        },
      })
      .then(() => {
        expect(seen[0]!.initialData).toMatchObject({ min: 0, max: '3' });
      });
  });
});

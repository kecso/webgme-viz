import { describe, expect, it, vi } from 'vitest';
import {
  ToolbarRegistry,
  WebGMEVisualizer,
  bindVisualizerToToolbar,
  buildObjectTree,
  createGlobalFunctionHouse,
  createOpenCreateWidgetAction,
  filterObjectTree,
  flattenObjectTree,
  getGlobalToolbarRegistry,
  resolveCreatableItems,
  type FlavorModalRequest,
  type GmeClientLike,
  type GmeNodeLike,
  type VisualizationFlavor,
} from '../src/index.js';

interface FakeNode {
  id: string;
  name?: string;
  parentId?: string | null;
  baseId?: string | null;
  metaTypeId?: string | null;
  childrenIds?: string[];
  validChildrenTypes?: string[];
  ownJsonMetaChildren?: string[];
  isAbstract?: boolean;
  isConnection?: boolean;
  isLibraryRoot?: boolean;
  isLibraryElement?: boolean;
  registry?: Record<string, unknown>;
}

class FakeUiClient implements GmeClientLike {
  public nodes = new Map<string, FakeNode>();
  public metaIds: string[] = [];
  public readOnly = false;
  public commitReadOnly = false;

  put(n: FakeNode): void {
    this.nodes.set(n.id, n);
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

  getAllMetaNodes(): GmeNodeLike[] {
    return this.metaIds.map((id) => this.getNode(id)).filter((n): n is GmeNodeLike => Boolean(n));
  }

  getNode(id: string): GmeNodeLike | null {
    const d = this.nodes.get(id);
    if (!d) return null;
    const node: GmeNodeLike = {
      getId: () => d.id,
      getParentId: () => d.parentId ?? null,
      getBaseId: () => d.baseId ?? null,
      getMetaTypeId: () => d.metaTypeId ?? null,
      getChildrenIds: () => d.childrenIds ?? [],
      getAttribute: (k) => (k === 'name' ? d.name : undefined),
      getRegistry: (k) => d.registry?.[k],
      isAbstract: () => Boolean(d.isAbstract),
      isConnection: () => Boolean(d.isConnection),
      isLibraryRoot: () => Boolean(d.isLibraryRoot),
      isLibraryElement: () => Boolean(d.isLibraryElement),
    };
    if (d.validChildrenTypes) {
      return {
        ...node,
        getValidChildrenTypes: () => d.validChildrenTypes!,
      };
    }
    if (d.ownJsonMetaChildren) {
      return {
        ...node,
        getOwnJsonMeta: () => ({
          children: { items: d.ownJsonMetaChildren!.map((cid) => ({ id: cid })) },
        }),
      };
    }
    return node;
  }
}

describe('@webgme-viz/visualizer: Create Widget Core', () => {
  it('resolves creatable items via getValidChildrenTypes, ownJsonMeta, getAllMetaNodes, custom resolver, and filters', () => {
    const client = new FakeUiClient();
    client.put({ id: '/meta/Block', name: 'Block', registry: { color: '#eff6ff', borderColor: '#2563eb' } });
    client.put({ id: '/meta/Port', name: 'Port' });
    client.put({ id: '/meta/AbstractBase', name: 'AbstractBase', isAbstract: true });
    client.put({ id: '/meta/RegAbstract', name: 'RegAbstract', registry: { isAbstract: true } });
    client.put({ id: '/meta/Signal', name: 'Signal', isConnection: true });
    client.metaIds = ['/meta/Block', '/meta/Port', '/meta/AbstractBase', '/meta/Signal'];

    // 1. Discovery via getValidChildrenTypes (deduplicates, hides abstract & connections by default)
    client.put({
      id: '/model',
      name: 'Model',
      validChildrenTypes: ['/meta/Port', '/meta/Block', '/meta/Block', '/meta/AbstractBase', '/meta/RegAbstract', '/meta/Signal', '/meta/Missing'],
    });
    const defaultItems = resolveCreatableItems(client, { activeObjectId: '/model', activeTabId: null });
    expect(defaultItems.map((i) => i.id)).toEqual(['/meta/Block', '/meta/Missing', '/meta/Port']);
    expect(defaultItems[0]?.color).toBe('#eff6ff');
    expect(defaultItems[0]?.borderColor).toBe('#2563eb');

    // Include abstract & connections + apply whitelist & blacklist
    const allItems = resolveCreatableItems(
      client,
      { activeObjectId: '/model', activeTabId: null },
      { hideAbstract: false, hideConnections: false, hiddenIds: ['/meta/Missing'] },
    );
    expect(allItems.some((i) => i.id === '/meta/Signal' && i.category === 'Connections')).toBe(true);
    expect(allItems.some((i) => i.id === '/meta/AbstractBase' && i.isAbstract)).toBe(true);
    expect(allItems.some((i) => i.id === '/meta/RegAbstract' && i.isAbstract)).toBe(true);
    expect(allItems.some((i) => i.id === '/meta/Missing')).toBe(false);

    const whitelisted = resolveCreatableItems(
      client,
      { activeObjectId: '/model', activeTabId: null },
      { allowedIds: ['/meta/Block'] },
    );
    expect(whitelisted.map((i) => i.id)).toEqual(['/meta/Block']);

    // 2. Fallback to getOwnJsonMeta().children.items
    client.put({
      id: '/metaContainer',
      name: 'MetaContainer',
      ownJsonMetaChildren: ['/meta/Port', '/meta/Block'],
    });
    expect(
      resolveCreatableItems(client, { activeObjectId: '/metaContainer', activeTabId: null }).map((i) => i.id),
    ).toEqual(['/meta/Block', '/meta/Port']);

    // 3. Fallback to client.getAllMetaNodes when active node has no valid-children helpers or is null
    expect(resolveCreatableItems(client, { activeObjectId: null, activeTabId: null }).map((i) => i.id)).toEqual([
      '/meta/Block',
      '/meta/Port',
    ]);

    // 4. Custom resolveItems override (with sorting & filtering still enforced)
    const custom = resolveCreatableItems(
      client,
      { activeObjectId: '/model', activeTabId: null },
      {
        resolveItems: () => [
          { id: 'c2', name: 'Zeta' },
          { id: 'c1', name: 'Alpha', category: 'Custom' },
          { id: 'c3', name: 'HiddenOne' },
        ],
        hiddenIds: ['c3'],
      },
    );
    expect(custom.map((i) => i.id)).toEqual(['c2', 'c1']);
  });

  it('createOpenCreateWidgetAction opens create-widget modal and respects read-only state', async () => {
    const client = new FakeUiClient();
    const action = createOpenCreateWidgetAction({ id: 'custom:create', label: 'Add...', surfaces: ['toolbar'] });
    expect(action.id).toBe('custom:create');
    expect(action.label).toBe('Add...');
    expect(action.surfaces).toEqual(['toolbar']);
    expect(action.isEnabled?.({ activeObjectId: '/m', activeTabId: null }, client)).toBe(true);

    client.readOnly = true;
    expect(action.isEnabled?.({ activeObjectId: '/m', activeTabId: null }, client)).toBe(false);
    client.readOnly = false;
    client.commitReadOnly = true;
    expect(action.isEnabled?.({ activeObjectId: '/m', activeTabId: null }, client)).toBe(false);

    const defAction = createOpenCreateWidgetAction();
    expect(defAction.id).toBe('gme:create-item');
    const seen: FlavorModalRequest[] = [];
    await defAction.run({
      client,
      context: { activeObjectId: '/m', activeTabId: null },
      setContext: () => {},
      hasModalHandler: true,
      requestModal: (req) => {
        seen.push(req);
        return Promise.resolve(null);
      },
    });
    expect(seen).toEqual([{ kind: 'create-widget', title: 'Create Element' }]);
  });
});

describe('@webgme-viz/visualizer: Object Browser / Project Map Core', () => {
  it('builds, filters, and flattens hierarchical project trees with cycle guards and blacklists', () => {
    const client = new FakeUiClient();
    client.put({ id: '/meta/Block', name: 'Block' });
    client.put({ id: '/meta/Conn', name: 'Signal', isConnection: true });
    client.put({
      id: '',
      parentId: null,
      childrenIds: ['/sys', '/meta', '/ghost'],
    });
    client.put({
      id: '/sys',
      name: 'System',
      parentId: '',
      metaTypeId: '/meta/Block',
      childrenIds: ['/sys/b', '/sys/a', '/sys/e1', '/sys'], // includes self-cycle to verify visited guard
    });
    client.put({
      id: '/sys/b',
      name: 'Beta',
      parentId: '/sys',
      baseId: '/meta/UnknownType',
      isLibraryElement: true,
    });
    client.put({
      id: '/sys/a',
      name: 'Alpha',
      parentId: '/sys',
      metaTypeId: '/meta/Block',
      isAbstract: true,
    });
    client.put({
      id: '/sys/e1',
      name: 'Edge1',
      parentId: '/sys',
      metaTypeId: '/meta/Conn',
      isConnection: true,
    });
    client.put({
      id: '/meta',
      name: 'META',
      parentId: '',
      isLibraryRoot: true,
      childrenIds: [],
    });

    // Missing root returns empty array
    expect(buildObjectTree(client, { rootId: '/does-not-exist' })).toEqual([]);

    // Full tree sorted alphabetically with fallback ROOT name
    const tree = buildObjectTree(client);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.name).toBe('ROOT');
    expect(tree[0]?.children.map((c) => c.name)).toEqual(['META', 'System']);
    const sys = tree[0]!.children[1]!;
    expect(sys.children.map((c) => c.name)).toEqual(['Alpha', 'Beta', 'Edge1']);
    expect(sys.children[1]?.metaTypeName).toBe('UnknownType');
    expect(sys.children[1]?.isLibraryElement).toBe(true);
    expect(tree[0]!.children[0]?.isLibraryRoot).toBe(true);

    // Filtering options: hideConnections, hiddenIds, hiddenMetaTypes, maxDepth
    const filteredBuild = buildObjectTree(client, {
      hideConnections: true,
      hiddenIds: ['/meta'],
      hiddenMetaTypes: ['UnknownType'],
    });
    expect(filteredBuild[0]?.children.map((c) => c.id)).toEqual(['/sys']);
    expect(filteredBuild[0]?.children[0]?.children.map((c) => c.id)).toEqual(['/sys/a']);

    const shallow = buildObjectTree(client, { maxDepth: 1 });
    expect(shallow[0]?.children[1]?.children).toEqual([]);
    expect(shallow[0]?.children[1]?.childCount).toBe(4);

    // Search filter keeps matching nodes + ancestors (by name, id, metaTypeName)
    expect(filterObjectTree(tree, '   ')).toHaveLength(1);
    const byName = filterObjectTree(tree, 'alpha');
    expect(byName[0]?.children.map((c) => c.id)).toEqual(['/sys']);
    expect(byName[0]?.children[0]?.children.map((c) => c.id)).toEqual(['/sys/a']);

    const byMeta = filterObjectTree(tree, 'unknowntype');
    expect(byMeta[0]?.children[0]?.children.map((c) => c.id)).toEqual(['/sys/b']);

    const byId = filterObjectTree(tree, '/sys/e1');
    expect(byId[0]?.children[0]?.children.map((c) => c.id)).toEqual(['/sys/e1']);

    // Flatten collapsed vs expanded vs forceExpandAll
    const collapsed = flattenObjectTree(tree, new Set());
    expect(collapsed.map((r) => `${r.depth}:${r.node.id}`)).toEqual(['0:']);

    const partial = flattenObjectTree(tree, new Set(['']));
    expect(partial.map((r) => `${r.depth}:${r.node.id}`)).toEqual(['0:', '1:/meta', '1:/sys']);

    const expandedAll = flattenObjectTree(tree, new Set(), true);
    expect(expandedAll.map((r) => `${r.depth}:${r.node.id}`)).toEqual([
      '0:',
      '1:/meta',
      '1:/sys',
      '2:/sys/a',
      '2:/sys/b',
      '2:/sys/e1',
    ]);
  });
});

describe('@webgme-viz/visualizer: Central Toolbar Registry & Function Houses', () => {
  it('manages active sources, priority ordering, integrator config filters, per-instance overrides, and subscriptions', () => {
    const reg = new ToolbarRegistry();
    const events = vi.fn();
    const unsub = reg.subscribe(events);

    const disposeA = reg.registerSource(
      'src:alpha',
      [
        { id: 'btn:one', kind: 'button', label: 'One', onClick: () => {} },
        { id: 'badge:info', kind: 'badge', text: 'OK' },
      ],
      { priority: 20 },
    );
    reg.registerSource(
      'src:beta',
      [
        { id: 'sw:snap', kind: 'switch', label: 'Snap', checked: true, onChange: () => {} },
        {
          id: 'dd:router',
          kind: 'dropdown',
          value: 'ovr',
          options: [{ value: 'ovr', label: 'OVR' }],
          onChange: () => {},
        },
      ],
      { priority: 10 },
    );
    reg.registerSource(
      'src:inactive',
      [{ id: 'btn:hidden', kind: 'button', label: 'Hidden', onClick: () => {} }],
      { active: false },
    );

    expect(reg.isSourceActive('src:alpha')).toBe(true);
    expect(reg.isSourceActive('src:inactive')).toBe(false);
    expect(reg.isSourceActive('src:missing')).toBe(false);

    // Priority 10 before priority 20, inactive excluded
    expect(reg.getVisibleItems().map((i) => i.id)).toEqual(['sw:snap', 'dd:router', 'btn:one', 'badge:info']);

    // Toggle active (and verify no-op on same state or unknown source)
    const callsBefore = events.mock.calls.length;
    reg.setSourceActive('src:alpha', true);
    reg.setSourceActive('src:missing', true);
    expect(events.mock.calls.length).toBe(callsBefore);

    reg.setSourceActive('src:inactive', true);
    expect(reg.getVisibleItems().some((i) => i.id === 'btn:hidden')).toBe(true);

    // updateSource on both existing and brand-new source
    reg.updateSource('src:inactive', [{ id: 'search:node', kind: 'search', onInput: () => {} }]);
    reg.updateSource('src:late', [{ id: 'btn:late', kind: 'button', label: 'Late', onClick: () => {} }]);
    expect(reg.getVisibleItems().some((i) => i.id === 'search:node')).toBe(true);
    expect(reg.getVisibleItems().some((i) => i.id === 'btn:late')).toBe(true);

    // Global integrator configuration: blacklists + explicit ordering
    reg.configure({
      hiddenIds: ['btn:late'],
      hiddenSources: ['src:inactive'],
      hiddenKinds: ['badge'],
      order: ['btn:one', 'dd:router'],
    });
    expect(reg.getConfig().hiddenIds).toEqual(['btn:late']);
    expect(reg.getVisibleItems().map((i) => i.id)).toEqual(['btn:one', 'dd:router', 'sw:snap']);

    // Per-instance whitelist config override
    const subset = reg.getVisibleItems({
      allowedIds: ['dd:router', 'sw:snap'],
      allowedSources: ['src:beta'],
    });
    expect(subset.map((i) => i.id)).toEqual(['dd:router', 'sw:snap']);

    // Unregister + clear + unsubscribe
    disposeA();
    reg.unregisterSource('src:does-not-exist');
    expect(reg.getVisibleItems().some((i) => i.id === 'btn:one')).toBe(false);

    unsub();
    const afterUnsub = events.mock.calls.length;
    reg.clear();
    expect(events.mock.calls.length).toBe(afterUnsub);
    expect(reg.getVisibleItems()).toEqual([]);
  });

  it('supports getGlobalToolbarRegistry, createGlobalFunctionHouse, and bindVisualizerToToolbar', async () => {
    const globalReg = getGlobalToolbarRegistry();
    expect(getGlobalToolbarRegistry()).toBe(globalReg);
    globalReg.clear();

    const house = createGlobalFunctionHouse(globalReg, 'global:test', [
      { id: 'g:1', kind: 'button', label: 'Run', onClick: () => {} },
    ]);
    expect(globalReg.getVisibleItems().map((i) => i.id)).toEqual(['g:1']);
    house.update([{ id: 'g:2', kind: 'badge', text: 'Ready' }]);
    expect(globalReg.getVisibleItems().map((i) => i.id)).toEqual(['g:2']);
    house.setActive(false);
    expect(globalReg.getVisibleItems()).toEqual([]);
    house.dispose();

    // bindVisualizerToToolbar bridges active flavor toolbar actions
    const client = new FakeUiClient();
    client.put({ id: '/root', name: 'Root', childrenIds: [] });
    const runSpy = vi.fn();
    let activeFlag = false;
    const flavor: VisualizationFlavor = {
      id: 'test-flavor',
      capabilities: {
        allowRotation: false,
        connectToConnection: false,
        allowDragCopy: false,
        editableTabs: false,
      },
      scope: {
        id: 'test-scope',
        getTerritoryPatterns: (ctx) => (ctx.activeObjectId ? { [ctx.activeObjectId]: { children: 1 } } : {}),
        project: () => ({ nodes: [], edges: [] }),
        applyIntent: () => {},
      },
      actions: [
        {
          id: 'act:toggle',
          label: 'Toggle',
          resolveLabel: () => (activeFlag ? 'On' : 'Off'),
          surfaces: ['toolbar'],
          isActive: () => activeFlag,
          isEnabled: () => true,
          run: () => {
            activeFlag = !activeFlag;
            runSpy();
          },
        },
      ],
    };

    const viz = new WebGMEVisualizer({
      client,
      flavor,
      initialContext: { activeObjectId: '/root', activeTabId: null },
    });
    const binding = bindVisualizerToToolbar(viz, globalReg);

    const items = globalReg.getVisibleItems();
    expect(items).toHaveLength(1);
    const btn = items[0]!;
    expect(btn.kind).toBe('button');
    if (btn.kind === 'button') {
      expect(btn.label).toBe('Off');
      expect(btn.active).toBe(false);
      await btn.onClick();
    }
    expect(runSpy).toHaveBeenCalledOnce();
    const updated = globalReg.getVisibleItems()[0]!;
    if (updated.kind === 'button') {
      expect(updated.label).toBe('On');
      expect(updated.active).toBe(true);
    }

    binding.dispose();
    expect(globalReg.getVisibleItems()).toEqual([]);
    viz.destroy();
  });
});

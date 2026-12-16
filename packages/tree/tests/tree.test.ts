import { describe, expect, it, vi } from 'vitest';
import type {
  GmeClientLike,
  GmeJsonMeta,
  GmeNodeLike,
  ToolbarRegistryLike,
  WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import {
  buildInheritanceTree,
  buildObjectBrowserTree,
  buildPointerTargetTree,
  collectAncestorIds,
  collectExpandableIds,
  createInheritanceBrowserFlavor,
  createObjectBrowserFlavor,
  createPointerTargetFlavor,
  filterTree,
  filterTreeByDiffStatus,
  findTreeNode,
  flattenTree,
  hasExplicitPointerRule,
  hasTreeDiffAnnotations,
  INHERITANCE_BROWSER_FLAVOR_ID,
  isValidPointerTargetNode,
  OBJECT_BROWSER_FLAVOR_ID,
  POINTER_TARGET_FLAVOR_ID,
  resolveMetaTypeName,
  resolveNodeDisplayName,
  resolveTreeFlavor,
  wireTree,
  type TreeElementLike,
  type TreeFlavor,
} from '../src/index.js';

interface FakeNode {
  id: string;
  name?: string;
  parentId?: string | null;
  baseId?: string | null;
  metaTypeId?: string | null;
  childrenIds?: string[];
  instancePaths?: string[];
  isMeta?: boolean;
  isAbstract?: boolean;
  isConnection?: boolean;
  isLibraryRoot?: boolean;
  isLibraryElement?: boolean;
  validPointerTargets?: Record<string, string[]>;
  jsonMeta?: GmeJsonMeta;
  types?: string[];
  validTargetOf?: (sourcePath: string, ptrName: string) => boolean;
}

class FakeTreeClient implements GmeClientLike {
  public nodes = new Map<string, FakeNode>();
  public exposeAllMetaNodes = true;

  put(n: FakeNode): void {
    this.nodes.set(n.id, n);
  }
  addUI(): string {
    return 't1';
  }
  removeUI(): void {}
  updateTerritory(): void {}

  getAllMetaNodes(): GmeNodeLike[] {
    if (!this.exposeAllMetaNodes) return [];
    const out: GmeNodeLike[] = [];
    for (const n of this.nodes.values()) {
      if (n.isMeta) {
        const g = this.getNode(n.id);
        if (g) out.push(g);
      }
    }
    return out;
  }

  getNode(id: string): GmeNodeLike | null {
    const d = this.nodes.get(id);
    if (!d) return null;
    return {
      getId: () => d.id,
      getParentId: () => d.parentId ?? null,
      getBaseId: () => d.baseId ?? null,
      getMetaTypeId: () => d.metaTypeId ?? null,
      getChildrenIds: () => d.childrenIds ?? [],
      getInstancePaths: d.instancePaths ? () => d.instancePaths! : undefined,
      getAttribute: (k) => (k === 'name' ? d.name : undefined),
      getRegistry: () => undefined,
      getValidPointerTarget: d.validPointerTargets
        ? (ptr) => d.validPointerTargets![ptr] ?? []
        : undefined,
      getJsonMeta: d.jsonMeta ? () => d.jsonMeta! : undefined,
      isMetaNode: () => Boolean(d.isMeta),
      isAbstract: () => Boolean(d.isAbstract),
      isConnection: () => Boolean(d.isConnection),
      isLibraryRoot: () => Boolean(d.isLibraryRoot),
      isLibraryElement: () => Boolean(d.isLibraryElement),
      isTypeOf: d.types ? (metaId) => d.types!.includes(metaId) : undefined,
      isValidTargetOf: d.validTargetOf,
    };
  }
}

function makeRichClient(): FakeTreeClient {
  const client = new FakeTreeClient();
  client.put({ id: '', parentId: null, childrenIds: ['/meta', '/sys', '/lib'] });
  client.put({ id: '/meta', name: 'META', parentId: '', childrenIds: ['/meta/FCO', '/meta/Block', '/meta/Sensor', '/meta/Conn'] });
  client.put({
    id: '/meta/FCO',
    name: 'FCO',
    parentId: '/meta',
    baseId: null,
    isMeta: true,
    isAbstract: true,
    instancePaths: ['/meta/Block', '/meta/Conn'],
  });
  client.put({
    id: '/meta/Block',
    name: 'Block',
    parentId: '/meta',
    baseId: '/meta/FCO',
    isMeta: true,
  });
  client.put({
    id: '/meta/Sensor',
    name: 'Sensor',
    parentId: '/meta',
    baseId: '/meta/Block',
    isMeta: true,
  });
  client.put({
    id: '/meta/Conn',
    name: 'Signal',
    parentId: '/meta',
    baseId: '/meta/FCO',
    isMeta: true,
    isConnection: true,
  });

  client.put({ id: '/lib', name: 'StdLib', parentId: '', isLibraryRoot: true, childrenIds: ['/lib/LibSensor'] });
  client.put({
    id: '/lib/LibSensor',
    name: 'LibSensor',
    parentId: '/lib',
    baseId: '/meta/Sensor',
    metaTypeId: '/meta/Sensor',
    isLibraryElement: true,
  });

  client.put({
    id: '/sys',
    name: 'System',
    parentId: '',
    baseId: '/meta/Block',
    metaTypeId: '/meta/Block',
    childrenIds: ['/sys/s1', '/sys/b1', '/sys/e1', '/sys/sub'],
  });
  client.put({
    id: '/sys/s1',
    name: 'TempSensor',
    parentId: '/sys',
    baseId: '/meta/Sensor',
    metaTypeId: '/meta/Sensor',
    validPointerTargets: { ref: ['/meta/Block'] },
  });
  client.put({
    id: '/sys/b1',
    name: 'Controller',
    parentId: '/sys',
    baseId: '/meta/Block',
    metaTypeId: '/meta/Block',
    jsonMeta: {
      pointers: {
        sensorRef: { max: 1, items: ['/meta/Sensor'] },
      },
    },
  });
  client.put({
    id: '/sys/e1',
    name: 'Wire1',
    parentId: '/sys',
    baseId: '/meta/Conn',
    metaTypeId: '/meta/Conn',
    isConnection: true,
  });
  client.put({
    id: '/sys/sub',
    name: 'SubFolder',
    parentId: '/sys',
    childrenIds: ['/sys/sub/s2'],
  });
  client.put({
    id: '/sys/sub/s2',
    name: 'DeepSensor',
    parentId: '/sys/sub',
    baseId: '/meta/Sensor',
    metaTypeId: '/meta/Sensor',
  });
  return client;
}

describe('@webgme-viz/tree: Generic Core Utilities', () => {
  it('resolves display names, meta type names, filters, flattens, finds, and collects ancestors/expandables', () => {
    const client = makeRichClient();
    client.put({ id: '/orphan', baseId: '/meta/DoesNotExist' });

    expect(resolveNodeDisplayName(null, '')).toBe('ROOT');
    expect(resolveNodeDisplayName(null, '/x')).toBe('/x');
    expect(resolveNodeDisplayName(client.getNode(''), '')).toBe('ROOT');
    expect(resolveNodeDisplayName(client.getNode('/sys'), '/sys')).toBe('System');
    expect(resolveNodeDisplayName(client.getNode('/orphan'), '/orphan')).toBe('/orphan');

    expect(resolveMetaTypeName(client.getNode('/sys/s1')!, client)).toBe('Sensor');
    expect(resolveMetaTypeName(client.getNode('/orphan')!, client)).toBe('/meta/DoesNotExist');
    expect(resolveMetaTypeName(client.getNode('')!, client)).toBeUndefined();

    const tree = buildObjectBrowserTree(client);
    expect(findTreeNode(tree, '/sys/sub/s2')?.label).toBe('DeepSensor');
    expect(findTreeNode(tree, '/missing')).toBeNull();
    expect(collectAncestorIds(tree, '/sys/sub/s2')).toEqual(['', '/sys', '/sys/sub']);
    expect(collectAncestorIds(tree, '/missing')).toEqual([]);
    expect(collectExpandableIds(tree)).toContain('/sys/sub');
    expect(collectExpandableIds(tree)).not.toContain('/sys/sub/s2');

    // Filter by label, id, badge text, and blank query
    expect(filterTree(tree, '   ')).toHaveLength(1);
    expect(filterTree(tree, 'deepsensor')[0]?.children.map((c) => c.id)).toEqual(['/sys']);
    expect(filterTree(tree, 'Lib')[0]?.children.map((c) => c.id)).toEqual(['/lib']);
    expect(filterTree(tree, '/sys/e1')[0]?.children[0]?.children.map((c) => c.id)).toEqual(['/sys/e1']);

    // Flatten with expanded sets vs forceExpandAll
    expect(flattenTree(tree, new Set()).map((r) => `${r.depth}:${r.node.id}`)).toEqual(['0:']);
    expect(flattenTree(tree, new Set([''])).map((r) => `${r.depth}:${r.node.id}`)).toEqual([
      '0:',
      '1:/meta',
      '1:/lib',
      '1:/sys',
    ]);
    expect(flattenTree(tree, new Set(), true).some((r) => r.node.id === '/sys/sub/s2' && r.depth === 3)).toBe(true);
  });
});

describe('@webgme-viz/tree: Object Browser Flavor', () => {
  it('builds containment tree with filters, cycles, DnD payloads, and visualizer click sync', () => {
    const client = makeRichClient();
    client.put({
      id: '/cycle',
      name: 'Cycle',
      parentId: '',
      childrenIds: ['/cycle'],
    });
    client.nodes.get('')!.childrenIds!.push('/cycle');

    expect(buildObjectBrowserTree(client, { rootId: '/nope' })).toEqual([]);

    const filtered = buildObjectBrowserTree(client, {
      hideConnections: true,
      hiddenIds: ['/meta', '/lib', '/cycle'],
      hiddenMetaTypes: ['Sensor'],
      showTypeBadges: false,
    });
    expect(filtered[0]?.children.map((c) => c.id)).toEqual(['/sys']);
    expect(filtered[0]?.children[0]?.badges).toEqual([]);
    expect(filtered[0]?.children[0]?.children.map((c) => c.id)).toEqual(['/sys/b1', '/sys/sub']);

    const shallow = buildObjectBrowserTree(client, { maxDepth: 1 });
    expect(shallow[0]?.children.find((c) => c.id === '/sys')?.children).toEqual([]);
    expect(shallow[0]?.children.find((c) => c.id === '/sys')?.childCount).toBe(4);

    // Flavor hooks
    const flavor = createObjectBrowserFlavor({ hideConnections: true });
    expect(flavor.id).toBe(OBJECT_BROWSER_FLAVOR_ID);
    const built = flavor.buildTree({ client, config: {} });
    expect(findTreeNode(built, '/sys/e1')).toBeNull();

    const s1 = findTreeNode(built, '/sys/s1')!;
    expect(flavor.getDragPayload?.(s1, { client, config: {} })).toEqual({
      version: 1,
      sourceWidget: 'gme-object-browser',
      items: ['/sys/s1'],
      effects: ['DRAG_ADD_MEMBER', 'DRAG_CREATE_INSTANCE'],
    });

    const setSelection = vi.fn();
    const fakeViz = {
      engine: {
        getNode: (id: string) => (id === '/sys/s1' ? {} : undefined),
        getEdge: (id: string) => (id === '/sys/e1' ? {} : undefined),
        setSelection,
      },
    } as unknown as WebGMEVisualizer;

    flavor.onNodeClick?.(s1, { client, config: {}, visualizer: null });
    flavor.onNodeClick?.(s1, { client, config: {}, visualizer: fakeViz });
    expect(setSelection).toHaveBeenCalledWith(['/sys/s1'], []);

    const e1 = findTreeNode(buildObjectBrowserTree(client), '/sys/e1')!;
    flavor.onNodeClick?.(e1, { client, config: {}, visualizer: fakeViz });
    expect(setSelection).toHaveBeenCalledWith([], ['/sys/e1']);
  });
});

describe('@webgme-viz/tree: Inheritance Browser Flavor', () => {
  it('builds inheritance hierarchy from getInstancePaths and reverse getBaseId with filtering and cycles', () => {
    const client = makeRichClient();

    const tree = buildInheritanceTree(client);
    expect(tree.map((r) => r.id)).toEqual(['/meta/FCO']);
    const fco = tree[0]!;
    expect(fco.badges?.map((b) => b.text)).toEqual(['META', 'Abstract']);
    expect(fco.children.map((c) => c.id)).toEqual(['/meta/Block', '/meta/Conn']);

    const block = fco.children[0]!;
    // META subtypes sort ahead of concrete instances
    expect(block.children.map((c) => c.id)).toEqual(['/meta/Sensor', '/sys/b1', '/sys']);
    const sensor = block.children[0]!;
    expect(sensor.children.map((c) => c.id)).toEqual(['/sys/sub/s2', '/lib/LibSensor', '/sys/s1']);
    expect(sensor.children[0]?.subtitle).toBe('in SubFolder');
    expect(sensor.children[1]?.badges?.map((b) => b.text)).toEqual(['Lib']);

    // metaOnly hides non-meta instances
    const metaOnly = buildInheritanceTree(client, { metaOnly: true });
    expect(findTreeNode(metaOnly, '/meta/Sensor')?.children).toEqual([]);
    expect(findTreeNode(metaOnly, '/sys/s1')).toBeNull();

    // hideConnections + hideLibraries + custom rootId + showLocation: false + maxDepth
    const subTree = buildInheritanceTree(client, {
      rootId: '/meta/Block',
      hideLibraries: true,
      showLocation: false,
    });
    expect(subTree.map((r) => r.id)).toEqual(['/meta/Block']);
    expect(findTreeNode(subTree, '/lib/LibSensor')).toBeNull();
    expect(findTreeNode(subTree, '/sys/sub/s2')?.subtitle).toBeUndefined();

    const noConn = buildInheritanceTree(client, { hideConnections: true, hiddenIds: ['/sys/b1'] });
    expect(findTreeNode(noConn, '/meta/Conn')).toBeNull();
    expect(findTreeNode(noConn, '/sys/b1')).toBeNull();

    expect(buildInheritanceTree(client, { rootId: '/missing' })).toEqual([]);
    expect(buildInheritanceTree(new FakeTreeClient())).toEqual([]);

    // Depth cap preserves directInstanceCount in childCount
    const shallow = buildInheritanceTree(client, { rootId: '/meta/FCO', maxDepth: 0 });
    expect(shallow[0]?.children).toEqual([]);
    expect(shallow[0]?.childCount).toBe(2);

    // Cycle safety (A -> B -> A) and self-base safety
    const cyclic = new FakeTreeClient();
    cyclic.put({ id: '', childrenIds: ['/a', '/b'] });
    cyclic.put({ id: '/a', name: 'A', baseId: '/b' });
    cyclic.put({ id: '/b', name: 'B', baseId: '/a' });
    expect(buildInheritanceTree(cyclic, { rootId: '/a' })[0]?.children.map((c) => c.id)).toEqual(['/b']);
    expect(buildInheritanceTree(cyclic, { rootId: '/a' })[0]?.children[0]?.children).toEqual([]);

    // Plain orphan nodes with includeContainmentRoot when no META/derived exist
    const plain = new FakeTreeClient();
    plain.put({ id: '', childrenIds: ['/x'] });
    plain.put({ id: '/x', name: 'X', parentId: '' });
    expect(buildInheritanceTree(plain, { includeContainmentRoot: true }).map((r) => r.id)).toEqual(['', '/x']);

    // Flavor hooks
    const flavor = createInheritanceBrowserFlavor();
    expect(flavor.id).toBe(INHERITANCE_BROWSER_FLAVOR_ID);
    const roots = flavor.buildTree({ client, config: {} });
    expect(flavor.getDragPayload?.(roots[0]!, { client, config: {} })?.effects).toEqual([
      'DRAG_CREATE_INSTANCE',
      'DRAG_ADD_MEMBER',
    ]);

    const setSelection = vi.fn();
    const fakeViz = {
      engine: {
        getNode: (id: string) => (id === '/sys/s1' ? {} : undefined),
        getEdge: (id: string) => (id === '/sys/e1' ? {} : undefined),
        setSelection,
      },
    } as unknown as WebGMEVisualizer;
    flavor.onNodeClick?.(findTreeNode(roots, '/sys/s1')!, { client, config: {}, visualizer: null });
    flavor.onNodeClick?.(findTreeNode(roots, '/sys/s1')!, { client, config: {}, visualizer: fakeViz });
    expect(setSelection).toHaveBeenCalledWith(['/sys/s1'], []);
    flavor.onNodeClick?.(findTreeNode(roots, '/sys/e1')!, { client, config: {}, visualizer: fakeViz });
    expect(setSelection).toHaveBeenCalledWith([], ['/sys/e1']);
  });
});

describe('@webgme-viz/tree: Pointer Target Flavor & Validation', () => {
  it('validates pointer targets via isValidTargetOf, getValidPointerTarget, jsonMeta, base cycles, and prunes dead branches', () => {
    const client = makeRichClient();

    // /sys/s1 has validPointerTargets: { ref: ['/meta/Block'] }
    expect(hasExplicitPointerRule(client, ['/sys/s1'], 'ref')).toBe(true);
    expect(hasExplicitPointerRule(client, ['/sys/s1'], 'unknownPtr')).toBe(false);
    expect(hasExplicitPointerRule(client, ['/sys/s1'], 'base')).toBe(true);

    // Block and Sensor (derives from Block) are valid; Signal and ROOT are not
    expect(isValidPointerTargetNode(client, ['/sys/s1'], 'ref', '/sys/b1')).toBe(true);
    expect(isValidPointerTargetNode(client, ['/sys/s1'], 'ref', '/sys/sub/s2')).toBe(true);
    expect(isValidPointerTargetNode(client, ['/sys/s1'], 'ref', '/sys/e1')).toBe(false);
    expect(isValidPointerTargetNode(client, ['/sys/s1'], 'ref', '')).toBe(false);
    expect(isValidPointerTargetNode(client, ['/sys/s1'], 'ref', '/missing')).toBe(false);

    // /sys/b1 has jsonMeta.pointers.sensorRef: ['/meta/Sensor']
    expect(isValidPointerTargetNode(client, ['/sys/b1'], 'sensorRef', '/sys/s1')).toBe(true);
    expect(isValidPointerTargetNode(client, ['/sys/b1'], 'sensorRef', '/sys/b1')).toBe(false);
    expect(isValidPointerTargetNode(client, ['/missing'], 'sensorRef', '/sys/s1')).toBe(false);

    // Base pointer prevents ROOT, self, and inheritance cycles
    expect(isValidPointerTargetNode(client, ['/meta/Block'], 'base', '')).toBe(false);
    expect(isValidPointerTargetNode(client, ['/meta/Block'], 'base', '/meta/Block')).toBe(false);
    expect(isValidPointerTargetNode(client, ['/meta/Block'], 'base', '/meta/Sensor')).toBe(false);
    expect(isValidPointerTargetNode(client, ['/meta/Block'], 'base', '/sys/s1')).toBe(false);
    expect(isValidPointerTargetNode(client, ['/meta/Block'], 'base', '/meta/FCO')).toBe(true);

    // Empty sourceNodeIds allows any non-ROOT
    expect(isValidPointerTargetNode(client, [], 'ref', '/sys/s1')).toBe(true);
    expect(isValidPointerTargetNode(client, [], 'ref', '')).toBe(false);

    // Unconstrained pointer allows any non-ROOT
    expect(isValidPointerTargetNode(client, ['/sys/s1'], 'freePtr', '/sys/e1')).toBe(true);
    expect(isValidPointerTargetNode(client, ['/sys/s1'], 'freePtr', '')).toBe(false);

    // Native webgme-engine isValidTargetOf + isTypeOf paths
    client.put({
      id: '/native-ok',
      name: 'NativeOk',
      parentId: '/sys',
      validTargetOf: (src, ptr) => src === '/sys/s1' && ptr === 'nativePtr',
    });
    client.put({
      id: '/native-no',
      name: 'NativeNo',
      parentId: '/sys',
      validTargetOf: () => false,
    });
    client.put({
      id: '/typed',
      name: 'Typed',
      parentId: '/sys',
      types: ['/meta/Block'],
    });
    expect(hasExplicitPointerRule(client, ['/sys/s1'], 'nativePtr', '/native-ok')).toBe(true);
    expect(isValidPointerTargetNode(client, ['/sys/s1'], 'nativePtr', '/native-ok')).toBe(true);
    expect(isValidPointerTargetNode(client, ['/sys/s1'], 'nativePtr', '/native-no')).toBe(false);
    expect(isValidPointerTargetNode(client, ['/sys/s1'], 'ref', '/typed')).toBe(true);

    // Tree pruning (showInvalidNodes: false): keeps ancestor containers leading to valid sensors, prunes /sys/e1 & /sys/b1
    const pruned = buildPointerTargetTree(client, {
      sourceNodeIds: ['/sys/b1'],
      pointerName: 'sensorRef',
      currentTargetId: '/sys/sub/s2',
    });
    expect(pruned).toHaveLength(1);
    expect(pruned[0]?.selectable).toBe(false); // ROOT container is non-selectable
    expect(findTreeNode(pruned, '/sys/e1')).toBeNull();
    expect(findTreeNode(pruned, '/sys/b1')).toBeNull();
    expect(findTreeNode(pruned, '/sys/sub')?.selectable).toBe(false); // ancestor container kept
    const deep = findTreeNode(pruned, '/sys/sub/s2')!;
    expect(deep.selectable).toBe(true);
    expect(deep.meta?.isCurrentTarget).toBe(true);
    expect(deep.badges?.some((b) => b.text === 'Current')).toBe(true);

    // showInvalidNodes: true keeps invalid nodes marked selectable: false with disabledReason
    const full = buildPointerTargetTree(client, {
      sourceNodeIds: ['/sys/b1'],
      pointerName: 'sensorRef',
      showInvalidNodes: true,
      hideConnections: false,
    });
    const wire = findTreeNode(full, '/sys/e1')!;
    expect(wire.selectable).toBe(false);
    expect(wire.disabledReason).toContain('sensorRef');

    // hideConnections + custom isValidTarget predicate + empty pointerName
    const custom = buildPointerTargetTree(client, {
      hideConnections: true,
      hiddenIds: ['/meta', '/lib'],
      isValidTarget: (cand) => cand.getId() === '/sys/b1',
    });
    expect(findTreeNode(custom, '/sys/b1')?.selectable).toBe(true);
    expect(findTreeNode(custom, '/sys/s1')).toBeNull();

    // Flavor & resolver
    const ptrFlavor = createPointerTargetFlavor({ pointerName: 'sensorRef', sourceNodeIds: ['/sys/b1'] });
    expect(ptrFlavor.id).toBe(POINTER_TARGET_FLAVOR_ID);
    expect(ptrFlavor.title).toContain('sensorRef');
    expect(ptrFlavor.buildTree({ client, config: {} }).length).toBe(1);

    expect(resolveTreeFlavor('object-browser').id).toBe(OBJECT_BROWSER_FLAVOR_ID);
    expect(resolveTreeFlavor('inheritance-browser').id).toBe(INHERITANCE_BROWSER_FLAVOR_ID);
    expect(resolveTreeFlavor('pointer-target').id).toBe(POINTER_TARGET_FLAVOR_ID);
    const customFlavor: TreeFlavor = {
      id: 'custom',
      title: 'Custom',
      buildTree: () => [],
    };
    expect(resolveTreeFlavor(customFlavor)).toBe(customFlavor);
  });
});

describe('@webgme-viz/tree: wireTree', () => {
  it('wires flavor, events, toolbar button, openPicker, and cleanup cleanly', async () => {
    expect(() => wireTree()).toThrow();

    const listeners = new Map<string, (ev: Event) => void>();
    const openPickerMock = vi.fn().mockResolvedValue({ confirmed: true, nodeId: '/sys/s1' });
    const el: TreeElementLike = {
      mode: 'panel',
      flavor: 'object-browser',
      config: {},
      setClient: vi.fn(),
      attachVisualizer: vi.fn(),
      detachVisualizer: vi.fn(),
      openPopup: vi.fn(),
      openPicker: openPickerMock,
      close: vi.fn(),
      render: vi.fn(),
      addEventListener: (t, fn) => listeners.set(t, fn),
      removeEventListener: (t) => listeners.delete(t),
    };

    let registeredClick: (() => void) | undefined;
    const unregisterSpy = vi.fn();
    const toolbarRegistry: ToolbarRegistryLike = {
      registerSource: (_src, items) => {
        registeredClick = items[0]?.onClick;
        return unregisterSpy;
      },
      setSourceActive: () => {},
    };

    const onOpenNode = vi.fn();
    const onSelectNode = vi.fn();
    const onPickNode = vi.fn();
    const onFocusPanel = vi.fn();
    const client = makeRichClient();
    const viz = {} as WebGMEVisualizer;

    const wired = wireTree({
      element: el,
      mode: 'popup',
      flavor: 'inheritance-browser',
      config: { metaOnly: true },
      client,
      visualizer: viz,
      toolbarRegistry,
      onOpenNode,
      onSelectNode,
      onPickNode,
      onFocusPanel,
    });

    expect(el.flavor).toBe('inheritance-browser');
    expect(el.setClient).toHaveBeenCalledWith(client);
    expect(el.attachVisualizer).toHaveBeenCalledWith(viz);

    registeredClick?.();
    expect(el.openPopup).toHaveBeenCalledTimes(1);

    wired.setMode('panel');
    registeredClick?.();
    expect(onFocusPanel).toHaveBeenCalledTimes(1);

    listeners.get('gme-tree-open')?.({ detail: { nodeId: '/sys' } } as unknown as Event);
    listeners.get('gme-tree-select')?.({ detail: { nodeId: '/sys/s1' } } as unknown as Event);
    listeners.get('gme-tree-pick')?.({ detail: { nodeId: '/sys/b1' } } as unknown as Event);
    listeners.get('gme-tree-pick')?.({ detail: { nodeId: null } } as unknown as Event);
    expect(onOpenNode).toHaveBeenCalledWith('/sys');
    expect(onSelectNode).toHaveBeenCalledWith('/sys/s1');
    expect(onPickNode).toHaveBeenCalledWith('/sys/b1');
    expect(onPickNode).toHaveBeenCalledWith(null);

    const pickRes = await wired.openPicker({ title: 'Pick' });
    expect(pickRes).toEqual({ confirmed: true, nodeId: '/sys/s1' });

    wired.setFlavor('pointer-target');
    wired.setConfig({ rootId: '/sys' });
    wired.setVisualizer(viz);
    wired.openPopup();
    wired.close();
    wired.refresh();
    wired.dispose();

    expect(unregisterSpy).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
    expect(el.detachVisualizer).toHaveBeenCalled();

    // Element without openPicker returns cancelled result
    const minimalEl: TreeElementLike = {
      mode: 'panel',
      flavor: 'object-browser',
      config: {},
      setClient: vi.fn(),
      attachVisualizer: vi.fn(),
      detachVisualizer: vi.fn(),
      openPopup: vi.fn(),
      close: vi.fn(),
      render: vi.fn(),
    };
    const w2 = wireTree({ element: minimalEl, toolbarRegistry });
    expect(await w2.openPicker()).toEqual({ confirmed: false, nodeId: null });
    w2.dispose();
  });

  it('enriches object-browser nodes with Aim 2 diff statuses, rollup badges, decorateNode, and filters by diff status', () => {
    const client: GmeClientLike & { isDiffMergeActive?: () => boolean } = {
      addUI: () => 't',
      removeUI: () => {},
      updateTerritory: () => {},
      isDiffMergeActive: () => true,
      getNode: (id: string): GmeNodeLike | null => {
        const table: Record<
          string,
          {
            name: string;
            parent: string | null;
            children: string[];
            diff: 'unchanged' | 'added' | 'modified' | 'deleted' | 'moved' | 'conflicted' | 'soft-warning';
            descConflicts?: number;
          }
        > = {
          '': { name: 'ROOT', parent: null, children: ['/a', '/b', '/c', '/d', '/e', '/f'], diff: 'unchanged', descConflicts: 1 },
          '/a': { name: 'Added', parent: '', children: [], diff: 'added' },
          '/b': { name: 'Mod', parent: '', children: [], diff: 'modified' },
          '/c': { name: 'Del', parent: '', children: [], diff: 'deleted' },
          '/d': { name: 'Mov', parent: '', children: [], diff: 'moved' },
          '/e': { name: 'Conf', parent: '', children: [], diff: 'conflicted' },
          '/f': { name: 'Soft', parent: '', children: [], diff: 'soft-warning' },
        };
        const row = table[id];
        if (!row) return null;
        return {
          getId: () => id,
          getParentId: () => row.parent,
          getChildrenIds: () => row.children,
          getAttribute: (k) => (k === 'name' ? row.name : undefined),
          getDiffStatus: () => row.diff,
          getSubtreeDiffSummary: () =>
            row.descConflicts ? { descendantChanges: 1, descendantConflicts: row.descConflicts, byStatus: {} } : null,
        };
      },
    };

    const roots = buildObjectBrowserTree(client, {
      decorateNode: (_gme, base) => (base.id === '/a' ? { icon: '★' } : undefined),
    });

    expect(hasTreeDiffAnnotations(roots)).toBe(true);
    const delNode = findTreeNode(roots, '/c');
    expect(delNode?.ghost).toBe(true);
    expect(delNode?.diffStatus).toBe('deleted');
    expect(findTreeNode(roots, '/a')?.icon).toBe('★');
    expect(findTreeNode(roots, '')?.badges.some((b) => b.text === '▼1')).toBe(true);

    expect(filterTreeByDiffStatus(roots, 'all')).toHaveLength(1);
    const changed = filterTreeByDiffStatus(roots, 'changed');
    expect(changed[0]?.children).toHaveLength(6);
    const conflicts = filterTreeByDiffStatus(roots, 'conflicts');
    expect(conflicts[0]?.children.map((c) => c.id)).toEqual(['/e', '/f']);
  });

  it('filters hiddenRelidPrefixes in object-browser and pointer-target trees and reveals with showHiddenInternals', () => {
    const table: Record<string, { name: string; parent: string | null; children: string[] }> = {
      '': { name: 'ROOT', parent: null, children: ['/pkg'] },
      '/pkg': { name: 'DronePkg', parent: '', children: ['/pkg/Part', '/pkg/-s1'] },
      '/pkg/Part': { name: 'ElectricMotor', parent: '/pkg', children: ['/pkg/Part/shaft', '/pkg/Part/-s2'] },
      '/pkg/Part/shaft': { name: 'shaft', parent: '/pkg/Part', children: [] },
      '/pkg/Part/-s2': { name: 'mirrorBase', parent: '/pkg/Part', children: [] },
      '/pkg/-s1': { name: 'mirrorPkg', parent: '/pkg', children: [] },
    };
    const client: GmeClientLike = {
      addUI: () => 't',
      removeUI: () => {},
      updateTerritory: () => {},
      getNode: (id: string): GmeNodeLike | null => {
        const row = table[id];
        if (!row) return null;
        return {
          getId: () => id,
          getParentId: () => row.parent,
          getChildrenIds: () => row.children,
          getAttribute: (k) => (k === 'name' ? row.name : undefined),
        };
      },
    };

    const hiddenTree = buildObjectBrowserTree(client, { hiddenRelidPrefixes: ['-s'] });
    const pkgNode = findTreeNode(hiddenTree, '/pkg')!;
    expect(pkgNode.children.map((c) => c.id)).toEqual(['/pkg/Part']);
    expect(pkgNode.childCount).toBe(1);
    const partNode = findTreeNode(hiddenTree, '/pkg/Part')!;
    expect(partNode.children.map((c) => c.id)).toEqual(['/pkg/Part/shaft']);
    expect(partNode.childCount).toBe(1);

    // At maxDepth, childCount should also exclude hidden relid prefixes
    const shallowTree = buildObjectBrowserTree(client, { hiddenRelidPrefixes: ['-s'], maxDepth: 1 });
    expect(findTreeNode(shallowTree, '/pkg')?.childCount).toBe(1);

    const rawTree = buildObjectBrowserTree(client, {
      hiddenRelidPrefixes: ['-s'],
      showHiddenInternals: true,
    });
    expect(findTreeNode(rawTree, '/pkg')?.children.map((c) => c.id)).toEqual(['/pkg/Part', '/pkg/-s1']);
    expect(findTreeNode(rawTree, '/pkg/Part')?.children.map((c) => c.id)).toEqual(['/pkg/Part/-s2', '/pkg/Part/shaft']);

    // Pointer target picker also skips -s* mirrors unless showHiddenInternals is true
    const targetTree = buildPointerTargetTree(client, { hiddenRelidPrefixes: ['-s'] });
    expect(findTreeNode(targetTree, '/pkg/-s1')).toBeNull();
    expect(findTreeNode(targetTree, '/pkg/Part/shaft')).not.toBeNull();

    const targetRawTree = buildPointerTargetTree(client, {
      hiddenRelidPrefixes: ['-s'],
      showHiddenInternals: true,
    });
    expect(findTreeNode(targetRawTree, '/pkg/-s1')).not.toBeNull();
  });

  it('supports hideRoot, hiddenNames (e.g. FCO), and hideLibraries while revealing under showHiddenInternals', () => {
    const table: Record<string, { name: string; parent: string | null; children: string[]; isLib?: boolean }> = {
      '': { name: 'ROOT', parent: null, children: ['/1', '/kerml', '/proj'] },
      '/1': { name: 'FCO', parent: '', children: [] },
      '/kerml': { name: 'KerMLStdLibs', parent: '', children: ['/kerml/Scalar'], isLib: true },
      '/kerml/Scalar': { name: 'ScalarValues', parent: '/kerml', children: [] },
      '/proj': { name: 'drone.sysml', parent: '', children: ['/proj/pkg'] },
      '/proj/pkg': { name: 'DronePkg', parent: '/proj', children: [] },
    };
    const client: GmeClientLike = {
      addUI: () => 't',
      removeUI: () => {},
      updateTerritory: () => {},
      getNode: (id: string): GmeNodeLike | null => {
        const row = table[id];
        if (!row) return null;
        return {
          getId: () => id,
          getParentId: () => row.parent,
          getChildrenIds: () => row.children,
          getAttribute: (k) => (k === 'name' ? row.name : undefined),
          isLibraryRoot: () => Boolean(row.isLib),
        };
      },
    };

    const cleanRoots = buildObjectBrowserTree(client, {
      hideRoot: true,
      hiddenNames: ['FCO'],
      hideLibraries: true,
    });
    expect(cleanRoots.map((r) => r.label)).toEqual(['drone.sysml']);

    const withRaw = buildObjectBrowserTree(client, {
      hideRoot: true,
      hiddenNames: ['FCO'],
      hideLibraries: true,
      showHiddenInternals: true,
    });
    expect(withRaw.map((r) => r.label)).toEqual(['drone.sysml', 'FCO', 'KerMLStdLibs']);
  });
});

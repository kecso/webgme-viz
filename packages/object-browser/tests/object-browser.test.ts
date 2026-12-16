import { describe, expect, it, vi } from 'vitest';
import type {
  GmeClientLike,
  GmeNodeLike,
  ToolbarRegistryLike,
  WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import {
  buildObjectTree,
  filterObjectTree,
  flattenObjectTree,
  wireObjectBrowser,
  type ObjectBrowserElementLike,
} from '../src/index.js';

interface FakeNode {
  id: string;
  name?: string;
  parentId?: string | null;
  baseId?: string | null;
  metaTypeId?: string | null;
  childrenIds?: string[];
  isAbstract?: boolean;
  isConnection?: boolean;
  isLibraryRoot?: boolean;
  isLibraryElement?: boolean;
}

class FakeTreeClient implements GmeClientLike {
  public nodes = new Map<string, FakeNode>();
  put(n: FakeNode): void {
    this.nodes.set(n.id, n);
  }
  addUI(): string {
    return 't1';
  }
  removeUI(): void {}
  updateTerritory(): void {}
  getNode(id: string): GmeNodeLike | null {
    const d = this.nodes.get(id);
    if (!d) return null;
    return {
      getId: () => d.id,
      getParentId: () => d.parentId ?? null,
      getBaseId: () => d.baseId ?? null,
      getMetaTypeId: () => d.metaTypeId ?? null,
      getChildrenIds: () => d.childrenIds ?? [],
      getAttribute: (k) => (k === 'name' ? d.name : undefined),
      getRegistry: () => undefined,
      isAbstract: () => Boolean(d.isAbstract),
      isConnection: () => Boolean(d.isConnection),
      isLibraryRoot: () => Boolean(d.isLibraryRoot),
      isLibraryElement: () => Boolean(d.isLibraryElement),
    };
  }
}

describe('@webgme-viz/object-browser: Core & Wiring', () => {
  it('builds, filters, and flattens hierarchical project trees with cycle guards and blacklists', () => {
    const client = new FakeTreeClient();
    client.put({ id: '/meta/Block', name: 'Block' });
    client.put({ id: '/meta/Conn', name: 'Signal', isConnection: true });
    client.put({ id: '', parentId: null, childrenIds: ['/sys', '/meta', '/ghost'] });
    client.put({
      id: '/sys',
      name: 'System',
      parentId: '',
      metaTypeId: '/meta/Block',
      childrenIds: ['/sys/b', '/sys/a', '/sys/e1', '/sys'],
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
    client.put({ id: '/meta', name: 'META', parentId: '', isLibraryRoot: true, childrenIds: [] });

    expect(buildObjectTree(client, { rootId: '/does-not-exist' })).toEqual([]);

    const tree = buildObjectTree(client);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.name).toBe('ROOT');
    expect(tree[0]?.children.map((c) => c.name)).toEqual(['META', 'System']);
    const sys = tree[0]!.children[1]!;
    expect(sys.children.map((c) => c.name)).toEqual(['Alpha', 'Beta', 'Edge1']);
    expect(sys.children[1]?.metaTypeName).toBe('/meta/UnknownType');
    expect(sys.children[1]?.isLibraryElement).toBe(true);
    expect(tree[0]!.children[0]?.isLibraryRoot).toBe(true);

    const filteredBuild = buildObjectTree(client, {
      hideConnections: true,
      hiddenIds: ['/meta'],
      hiddenMetaTypes: ['/meta/UnknownType'],
    });
    expect(filteredBuild[0]?.children.map((c) => c.id)).toEqual(['/sys']);
    expect(filteredBuild[0]?.children[0]?.children.map((c) => c.id)).toEqual(['/sys/a']);

    const shallow = buildObjectTree(client, { maxDepth: 1 });
    expect(shallow[0]?.children[1]?.children).toEqual([]);
    expect(shallow[0]?.children[1]?.childCount).toBe(4);

    expect(filterObjectTree(tree, '   ')).toHaveLength(1);
    expect(filterObjectTree(tree, 'alpha')[0]?.children[0]?.children.map((c) => c.id)).toEqual(['/sys/a']);
    expect(filterObjectTree(tree, 'unknowntype')[0]?.children[0]?.children.map((c) => c.id)).toEqual(['/sys/b']);
    expect(filterObjectTree(tree, '/sys/e1')[0]?.children[0]?.children.map((c) => c.id)).toEqual(['/sys/e1']);

    expect(flattenObjectTree(tree, new Set()).map((r) => `${r.depth}:${r.node.id}`)).toEqual(['0:']);
    expect(flattenObjectTree(tree, new Set([''])).map((r) => `${r.depth}:${r.node.id}`)).toEqual([
      '0:',
      '1:/meta',
      '1:/sys',
    ]);
    expect(flattenObjectTree(tree, new Set(), true).map((r) => `${r.depth}:${r.node.id}`)).toEqual([
      '0:',
      '1:/meta',
      '1:/sys',
      '2:/sys/a',
      '2:/sys/b',
      '2:/sys/e1',
    ]);
  });

  it('wireObjectBrowser wires client/visualizer, events, and optional toolbar button', () => {
    expect(() => wireObjectBrowser()).toThrow();

    const listeners = new Map<string, (ev: Event) => void>();
    const el: ObjectBrowserElementLike = {
      mode: 'popup',
      config: {},
      setClient: vi.fn(),
      attachVisualizer: vi.fn(),
      detachVisualizer: vi.fn(),
      openPopup: vi.fn(),
      close: vi.fn(),
      render: vi.fn(),
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type) => listeners.delete(type),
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
    const onFocusPanel = vi.fn();
    const client = new FakeTreeClient();
    const viz = {} as WebGMEVisualizer;

    const wired = wireObjectBrowser({
      element: el,
      mode: 'popup',
      config: { hideConnections: true },
      client,
      visualizer: viz,
      toolbarRegistry,
      onOpenNode,
      onSelectNode,
      onFocusPanel,
    });

    expect(el.setClient).toHaveBeenCalledWith(client);
    expect(el.attachVisualizer).toHaveBeenCalledWith(viz);

    // Toolbar button opens popup in popup mode
    registeredClick?.();
    expect(el.openPopup).toHaveBeenCalledTimes(1);

    // Switch to panel mode: toolbar button calls onFocusPanel
    wired.setMode('panel');
    registeredClick?.();
    expect(onFocusPanel).toHaveBeenCalledTimes(1);

    // Custom events forwarded to callbacks
    listeners.get('gme-object-open')?.({ detail: { nodeId: '/sys' } } as unknown as Event);
    listeners.get('gme-object-select')?.({ detail: { nodeId: '/sys/a' } } as unknown as Event);
    expect(onOpenNode).toHaveBeenCalledWith('/sys');
    expect(onSelectNode).toHaveBeenCalledWith('/sys/a');

    wired.setConfig({ maxDepth: 4 });
    wired.setVisualizer(viz);
    wired.openPopup();
    wired.close();
    wired.refresh();
    wired.dispose();

    expect(unregisterSpy).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
    expect(el.detachVisualizer).toHaveBeenCalled();
  });
});

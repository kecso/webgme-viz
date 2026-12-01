import { describe, expect, it } from 'vitest';
import type { GmeClientLike, GmeNodeLike } from '@webgme-viz/visualizer';
import {
  PART_BROWSER_ALL_NAMESPACES,
  PART_BROWSER_PROJECT_ONLY,
  filterItemsByLibrary,
  listLibraryNamespaces,
  resolvePartBrowserItems,
} from '../src/index.js';

function node(id: string, name: string, namespace?: string, extra: Partial<GmeNodeLike> = {}): GmeNodeLike {
  return {
    getId: () => id,
    getParentId: () => null,
    getChildrenIds: () => [],
    getAttribute: (k) => (k === 'name' ? name : undefined),
    getRegistry: () => undefined,
    ...(namespace !== undefined ? { getNamespace: () => namespace } : {}),
    ...extra,
  };
}

function client(libraryNames?: string[]): GmeClientLike {
  const nodes = [
    node('/p/Block', 'Block', ''),
    node('/p/Link', 'Link', '', { isConnection: () => true }),
    node('/a/Filter', 'Filter', 'SignalLib', { getFullyQualifiedName: () => 'SignalLib.Filter' }),
    node('/a/Wire', 'Wire', 'SignalLib', { isConnection: () => true }),
    node('/b/Valve', 'Valve', 'SignalLib.Plant'),
    node('/legacy', 'Legacy'),
  ];
  return {
    addUI: () => 't',
    removeUI: () => {},
    updateTerritory: () => {},
    getNode: (id) => nodes.find((n) => n.getId() === id) ?? null,
    getAllMetaNodes: () => nodes,
    ...(libraryNames ? { getLibraryNames: () => libraryNames } : {}),
  };
}

describe('@webgme-viz/part-browser: library-aware part browser', () => {
  it('resolves fully qualified, namespace-grouped items with project types first', () => {
    const items = resolvePartBrowserItems(client(), { activeObjectId: null, activeTabId: null }, { hideConnections: false });
    expect(items.map((i) => [i.name, i.namespace, i.category])).toEqual([
      ['Link', '', 'Connections'],
      ['Block', '', 'Elements'],
      ['Legacy', '', 'Elements'],
      ['SignalLib.Wire', 'SignalLib', 'SignalLib · Connections'],
      ['SignalLib.Filter', 'SignalLib', 'SignalLib · Elements'],
      ['SignalLib.Plant.Valve', 'SignalLib.Plant', 'SignalLib.Plant · Elements'],
    ]);
  });

  it('filters by library like the classic PartBrowser selector and lists namespaces', () => {
    const items = resolvePartBrowserItems(client(), { activeObjectId: null, activeTabId: null });
    expect(filterItemsByLibrary(items).length).toBe(items.length);
    expect(filterItemsByLibrary(items, PART_BROWSER_ALL_NAMESPACES).length).toBe(items.length);
    expect(filterItemsByLibrary(items, PART_BROWSER_PROJECT_ONLY).map((i) => i.name)).toEqual(['Block', 'Legacy']);
    expect(filterItemsByLibrary(items, 'SignalLib').map((i) => i.name)).toEqual(['SignalLib.Filter']);
    expect(filterItemsByLibrary([{ id: 'x', name: 'X' }], '').map((i) => i.id)).toEqual(['x']);

    expect(listLibraryNamespaces(client(['Zed', 'SignalLib']), items)).toEqual(['SignalLib', 'SignalLib.Plant', 'Zed']);
    expect(listLibraryNamespaces(client(), [])).toEqual([]);
    expect(listLibraryNamespaces(null, items)).toEqual(['SignalLib', 'SignalLib.Plant']);
    expect(listLibraryNamespaces(null)).toEqual([]);
  });
});

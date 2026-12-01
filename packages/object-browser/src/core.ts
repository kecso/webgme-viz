import {
  buildObjectBrowserTree,
  filterTree,
  flattenTree,
  type ObjectBrowserFlavorConfig,
  type ObjectBrowserNodeMeta,
  type TreeMode,
  type TreeNode,
} from '@webgme-viz/tree';
import type { GmeClientLike } from '@webgme-viz/visualizer';

export type ObjectBrowserMode = TreeMode;

export interface ObjectTreeNode {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly metaTypeName?: string;
  readonly childCount: number;
  readonly isConnection: boolean;
  readonly isAbstract: boolean;
  readonly isLibraryRoot: boolean;
  readonly isLibraryElement: boolean;
  readonly children: ObjectTreeNode[];
}

export type ObjectBrowserConfig = ObjectBrowserFlavorConfig;

export interface FlattenedTreeRow {
  readonly node: ObjectTreeNode;
  readonly depth: number;
  readonly expanded: boolean;
}

function toObjectTreeNode(node: TreeNode<ObjectBrowserNodeMeta>): ObjectTreeNode {
  return {
    id: node.id,
    name: node.label,
    parentId: node.parentId,
    metaTypeName: node.meta?.metaTypeName,
    childCount: node.childCount,
    isConnection: Boolean(node.meta?.isConnection),
    isAbstract: Boolean(node.meta?.isAbstract),
    isLibraryRoot: Boolean(node.meta?.isLibraryRoot),
    isLibraryElement: Boolean(node.meta?.isLibraryElement),
    children: node.children.map(toObjectTreeNode),
  };
}

function toGenericTreeNode(node: ObjectTreeNode): TreeNode<ObjectBrowserNodeMeta> {
  return {
    id: node.id,
    label: node.name,
    parentId: node.parentId,
    childCount: node.childCount,
    selectable: true,
    searchText: node.metaTypeName,
    meta: {
      metaTypeName: node.metaTypeName,
      isConnection: node.isConnection,
      isAbstract: node.isAbstract,
      isLibraryRoot: node.isLibraryRoot,
      isLibraryElement: node.isLibraryElement,
    },
    children: node.children.map(toGenericTreeNode),
  };
}

/**
 * Builds a hierarchical Project Map / Object Browser tree from a WebGME client
 * starting at `config.rootId` (default `''`), applying optional filters.
 *
 * Delegates to `@webgme-viz/tree`'s `buildObjectBrowserTree`.
 */
export function buildObjectTree(
  client: GmeClientLike,
  config: ObjectBrowserConfig = {},
): ObjectTreeNode[] {
  return buildObjectBrowserTree(client, config).map(toObjectTreeNode);
}

/**
 * Filters a tree by search query, keeping any node whose `name`, `id`, or
 * `metaTypeName` matches as well as all ancestor containers leading to matches.
 */
export function filterObjectTree(
  roots: readonly ObjectTreeNode[],
  query: string,
): ObjectTreeNode[] {
  return filterTree(roots.map(toGenericTreeNode), query).map(toObjectTreeNode);
}

/** Flattens visible tree rows according to the set of expanded container IDs. */
export function flattenObjectTree(
  roots: readonly ObjectTreeNode[],
  expandedIds: ReadonlySet<string>,
  forceExpandAll = false,
): FlattenedTreeRow[] {
  const rows = flattenTree(roots.map(toGenericTreeNode), expandedIds, forceExpandAll);
  return rows.map((row) => ({
    node: toObjectTreeNode(row.node),
    depth: row.depth,
    expanded: row.expanded || (forceExpandAll && row.node.children.length === 0) || expandedIds.has(row.node.id),
  }));
}

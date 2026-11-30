import type { GmeClientLike } from '@webgme-viz/visualizer';

export type ObjectBrowserMode = 'panel' | 'popup';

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

export interface ObjectBrowserConfig {
  /** Root node ID to start the tree from (default `''` for WebGME ROOT) */
  readonly rootId?: string;
  /** Hide connection nodes from the tree (default `false`) */
  readonly hideConnections?: boolean;
  /** Blacklist specific node IDs from the tree */
  readonly hiddenIds?: readonly string[];
  /** Blacklist specific meta type names */
  readonly hiddenMetaTypes?: readonly string[];
  /** Maximum traversal depth (default `12`) */
  readonly maxDepth?: number;
  /** Show child count badges next to containers (default `true`) */
  readonly showCounts?: boolean;
}

export interface FlattenedTreeRow {
  readonly node: ObjectTreeNode;
  readonly depth: number;
  readonly expanded: boolean;
}

/**
 * Builds a hierarchical Project Map / Object Browser tree from a WebGME client
 * starting at `config.rootId` (default `''`), applying optional filters.
 */
export function buildObjectTree(
  client: GmeClientLike,
  config: ObjectBrowserConfig = {},
): ObjectTreeNode[] {
  const rootId = config.rootId ?? '';
  const maxDepth = config.maxDepth ?? 12;
  const hideConnections = config.hideConnections ?? false;
  const hiddenIds = new Set(config.hiddenIds ?? []);
  const hiddenMeta = new Set(config.hiddenMetaTypes ?? []);
  const visited = new Set<string>();

  const buildNode = (id: string, depth: number): ObjectTreeNode | null => {
    if (visited.has(id) || hiddenIds.has(id)) return null;
    const gmeNode = client.getNode(id);
    if (!gmeNode) return null;

    const isConnection = Boolean(gmeNode.isConnection?.());
    if (hideConnections && isConnection) return null;

    const metaTypeId = gmeNode.getMetaTypeId?.() ?? gmeNode.getBaseId?.() ?? null;
    const metaNode = metaTypeId ? client.getNode(metaTypeId) : null;
    const metaTypeName = metaNode
      ? String(metaNode.getAttribute('name') ?? metaTypeId)
      : metaTypeId
        ? metaTypeId.split('/').pop()
        : undefined;
    if (metaTypeName && hiddenMeta.has(metaTypeName)) return null;

    visited.add(id);
    const childIds = gmeNode.getChildrenIds();
    const children: ObjectTreeNode[] = [];
    if (depth < maxDepth) {
      for (const cid of childIds) {
        const child = buildNode(cid, depth + 1);
        if (child) children.push(child);
      }
      children.sort((a, b) => a.name.localeCompare(b.name));
    }

    return {
      id,
      name: String(gmeNode.getAttribute('name') ?? (id === '' ? 'ROOT' : id)),
      parentId: gmeNode.getParentId(),
      metaTypeName,
      childCount: children.length > 0 ? children.length : childIds.length,
      isConnection,
      isAbstract: Boolean(gmeNode.isAbstract?.()),
      isLibraryRoot: Boolean(gmeNode.isLibraryRoot?.()),
      isLibraryElement: Boolean(gmeNode.isLibraryElement?.()),
      children,
    };
  };

  const root = buildNode(rootId, 0);
  return root ? [root] : [];
}

/**
 * Filters a tree by search query, keeping any node whose `name`, `id`, or
 * `metaTypeName` matches as well as all ancestor containers leading to matches.
 */
export function filterObjectTree(
  roots: readonly ObjectTreeNode[],
  query: string,
): ObjectTreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...roots];

  const filterList = (nodes: readonly ObjectTreeNode[]): ObjectTreeNode[] => {
    const out: ObjectTreeNode[] = [];
    for (const node of nodes) {
      const matchedChildren = filterList(node.children);
      const selfMatches =
        node.name.toLowerCase().includes(q) ||
        node.id.toLowerCase().includes(q) ||
        Boolean(node.metaTypeName?.toLowerCase().includes(q));
      if (selfMatches || matchedChildren.length > 0) {
        out.push({
          ...node,
          children: matchedChildren,
        });
      }
    }
    return out;
  };

  return filterList(roots);
}

/** Flattens visible tree rows according to the set of expanded container IDs. */
export function flattenObjectTree(
  roots: readonly ObjectTreeNode[],
  expandedIds: ReadonlySet<string>,
  forceExpandAll = false,
): FlattenedTreeRow[] {
  const rows: FlattenedTreeRow[] = [];
  const walk = (nodes: readonly ObjectTreeNode[], depth: number) => {
    for (const node of nodes) {
      const expanded = forceExpandAll || expandedIds.has(node.id);
      rows.push({ node, depth, expanded });
      if (expanded && node.children.length > 0) {
        walk(node.children, depth + 1);
      }
    }
  };
  walk(roots, 0);
  return rows;
}

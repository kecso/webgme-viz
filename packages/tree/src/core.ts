import type { WebGmeDragPayload } from '@webgme-viz/diagram-core';
import type {
  DiffMergeStatus,
  GmeClientLike,
  GmeNodeLike,
  WebGMEVisualizer,
} from '@webgme-viz/visualizer';

export type TreeMode = 'panel' | 'popup';

export type TreeSelectionMode = 'none' | 'single' | 'multiple';

export type TreeBadgeTone = 'neutral' | 'info' | 'accent' | 'success' | 'warning' | 'danger' | 'muted';

export type TreeDiffFilterMode = 'all' | 'changed' | 'conflicts';

export interface TreeNodeBadge {
  readonly text: string;
  readonly title?: string;
  readonly tone?: TreeBadgeTone;
}

/**
 * Generic tree node rendered by `<gme-tree>` and produced by any `TreeFlavor`.
 */
export interface TreeNode<TMeta = Record<string, unknown>> {
  readonly id: string;
  readonly label: string;
  readonly subtitle?: string;
  /** Short glyph / symbol displayed next to leaf or typed nodes (e.g. `'↗'`, `'◈'`, `'•'`). */
  readonly icon?: string;
  readonly parentId: string | null;
  readonly childCount: number;
  /** Whether clicking/picking this node is allowed (e.g. false for invalid ancestor containers in pointer picker). */
  readonly selectable: boolean;
  /** Optional tooltip explaining why `selectable` is `false`. */
  readonly disabledReason?: string;
  /** Whether dragging this node is enabled when the flavor provides a `WebGmeDragPayload`. */
  readonly draggable?: boolean;
  /** Optional metadata pills rendered to the right of the node label (e.g. meta type, META, Abstract). */
  readonly badges?: readonly TreeNodeBadge[];
  /** Optional diff/merge status for Layer 1 tree decoration & filtering. */
  readonly diffStatus?: DiffMergeStatus;
  /** Optional descendant conflict count rollup. */
  readonly descendantConflicts?: number;
  /** Render row as a deleted/ghost item (dashed/strikethrough). */
  readonly ghost?: boolean;
  /** Extra searchable text matched by `filterTree` in addition to `label`, `id`, and `subtitle`. */
  readonly searchText?: string;
  /** Flavor-specific structured metadata attached to the node. */
  readonly meta?: TMeta;
  readonly children: TreeNode<TMeta>[];
}

export interface FlattenedTreeNode<TMeta = Record<string, unknown>> {
  readonly node: TreeNode<TMeta>;
  readonly depth: number;
  readonly expanded: boolean;
  readonly hasChildren: boolean;
}

export interface TreeFlavorToolbarButtonSpec {
  readonly sourceId: string;
  readonly id: string;
  readonly label: string;
  readonly title?: string;
  readonly group?: string;
  readonly priority?: number;
}

export interface TreeFlavorBuildContext<TConfig = Record<string, unknown>> {
  readonly client: GmeClientLike;
  readonly config: TConfig;
  readonly visualizer?: WebGMEVisualizer | null;
}

/**
 * Pluggable flavor contract driving `<gme-tree>`.
 *
 * Built-in flavors:
 * - `'object-browser'`: WebGME containment / context navigator (`getChildrenIds`)
 * - `'inheritance-browser'`: WebGME inheritance hierarchy (`getBaseId` / `getInstancePaths`)
 * - `'pointer-target'`: Containment tree filtered/annotated for valid pointer targets
 */
export interface TreeFlavor<
  TConfig = Record<string, unknown>,
  TMeta = Record<string, unknown>,
> {
  readonly id: string;
  readonly title: string;
  readonly emptyMessage?: string;
  readonly searchPlaceholder?: string;
  readonly defaultExpandedIds?: readonly string[];
  readonly selectionMode?: TreeSelectionMode;
  readonly showCounts?: boolean;
  readonly toolbarButton?: TreeFlavorToolbarButtonSpec;
  buildTree(ctx: TreeFlavorBuildContext<TConfig>): TreeNode<TMeta>[];
  getDragPayload?(node: TreeNode<TMeta>, ctx: TreeFlavorBuildContext<TConfig>): WebGmeDragPayload | null;
  onNodeClick?(node: TreeNode<TMeta>, ctx: TreeFlavorBuildContext<TConfig>): void;
}

/**
 * Resolves a human-readable display name for a WebGME node.
 */
export function resolveNodeDisplayName(node: GmeNodeLike | null, fallbackId: string): string {
  if (!node) return fallbackId === '' ? 'ROOT' : fallbackId;
  const raw = node.getAttribute('name');
  if (raw !== undefined && raw !== null && String(raw).length > 0) {
    return String(raw);
  }
  return fallbackId === '' ? 'ROOT' : fallbackId;
}

/**
 * Resolves the meta type name of a WebGME node (via `getMetaTypeId` falling back to `getBaseId`).
 */
export function resolveMetaTypeName(
  node: GmeNodeLike,
  client: GmeClientLike,
): string | undefined {
  const metaTypeId = node.getMetaTypeId?.() ?? node.getBaseId?.() ?? null;
  if (!metaTypeId) return undefined;
  const metaNode = client.getNode(metaTypeId);
  if (metaNode) {
    return String(metaNode.getAttribute('name') ?? metaTypeId);
  }
  return metaTypeId.split('/').pop() || metaTypeId;
}

/**
 * Filters a generic tree by case-insensitive query, keeping any node whose
 * `label`, `id`, `subtitle`, `badges`, or `searchText` matches, along with all
 * ancestor containers leading to matches.
 */
export function filterTree<TMeta = Record<string, unknown>>(
  roots: readonly TreeNode<TMeta>[],
  query: string,
): TreeNode<TMeta>[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...roots];

  const filterList = (nodes: readonly TreeNode<TMeta>[]): TreeNode<TMeta>[] => {
    const out: TreeNode<TMeta>[] = [];
    for (const node of nodes) {
      const matchedChildren = filterList(node.children);
      const badgeMatch = node.badges?.some((b) => b.text.toLowerCase().includes(q)) ?? false;
      const selfMatches =
        node.label.toLowerCase().includes(q) ||
        node.id.toLowerCase().includes(q) ||
        Boolean(node.subtitle?.toLowerCase().includes(q)) ||
        Boolean(node.searchText?.toLowerCase().includes(q)) ||
        badgeMatch;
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

/**
 * Returns true if any node in `roots` carries a non-unchanged `diffStatus` or `ghost` flag.
 */
export function hasTreeDiffAnnotations<TMeta = Record<string, unknown>>(
  roots: readonly TreeNode<TMeta>[],
): boolean {
  for (const n of roots) {
    if ((n.diffStatus && n.diffStatus !== 'unchanged') || n.ghost || (n.descendantConflicts ?? 0) > 0) {
      return true;
    }
    if (hasTreeDiffAnnotations(n.children)) return true;
  }
  return false;
}

/**
 * Filters a tree by diff/merge status (`all` | `changed` | `conflicts`), preserving ancestors
 * leading to matching nodes.
 */
export function filterTreeByDiffStatus<TMeta = Record<string, unknown>>(
  roots: readonly TreeNode<TMeta>[],
  mode: TreeDiffFilterMode,
): TreeNode<TMeta>[] {
  if (mode === 'all') return [...roots];
  const matchesNode = (node: TreeNode<TMeta>): boolean => {
    const status = node.diffStatus;
    if (mode === 'conflicts') {
      return status === 'conflicted' || status === 'soft-warning';
    }
    return Boolean((status && status !== 'unchanged') || node.ghost);
  };
  const walk = (nodes: readonly TreeNode<TMeta>[]): TreeNode<TMeta>[] => {
    const out: TreeNode<TMeta>[] = [];
    for (const node of nodes) {
      const matchedChildren = walk(node.children);
      if (matchesNode(node) || matchedChildren.length > 0) {
        out.push({ ...node, children: matchedChildren });
      }
    }
    return out;
  };
  return walk(roots);
}

/**
 * Flattens visible tree rows according to the set of expanded node IDs.
 */
export function flattenTree<TMeta = Record<string, unknown>>(
  roots: readonly TreeNode<TMeta>[],
  expandedIds: ReadonlySet<string>,
  forceExpandAll = false,
): FlattenedTreeNode<TMeta>[] {
  const rows: FlattenedTreeNode<TMeta>[] = [];
  const walk = (nodes: readonly TreeNode<TMeta>[], depth: number) => {
    for (const node of nodes) {
      const hasChildren = node.children.length > 0;
      const expanded = hasChildren && (forceExpandAll || expandedIds.has(node.id));
      rows.push({ node, depth, expanded, hasChildren });
      if (expanded) {
        walk(node.children, depth + 1);
      }
    }
  };
  walk(roots, 0);
  return rows;
}

/**
 * Finds the first node with the given `id` in a tree forest.
 */
export function findTreeNode<TMeta = Record<string, unknown>>(
  roots: readonly TreeNode<TMeta>[],
  id: string,
): TreeNode<TMeta> | null {
  for (const node of roots) {
    if (node.id === id) return node;
    const found = findTreeNode(node.children, id);
    if (found) return found;
  }
  return null;
}

/**
 * Returns the ancestor node IDs (from root down to immediate parent, excluding `targetId`)
 * for the first occurrence of `targetId` in `roots`. Useful for auto-expanding the path
 * to the active node or current pointer target.
 */
export function collectAncestorIds<TMeta = Record<string, unknown>>(
  roots: readonly TreeNode<TMeta>[],
  targetId: string,
): string[] {
  const path: string[] = [];
  const walk = (nodes: readonly TreeNode<TMeta>[]): boolean => {
    for (const node of nodes) {
      if (node.id === targetId) return true;
      path.push(node.id);
      if (walk(node.children)) return true;
      path.pop();
    }
    return false;
  };
  return walk(roots) ? path : [];
}

/**
 * Collects all node IDs in `roots` that have at least one child (for Expand All).
 */
export function collectExpandableIds<TMeta = Record<string, unknown>>(
  roots: readonly TreeNode<TMeta>[],
): string[] {
  const ids: string[] = [];
  const walk = (nodes: readonly TreeNode<TMeta>[]) => {
    for (const node of nodes) {
      if (node.children.length > 0) {
        ids.push(node.id);
        walk(node.children);
      }
    }
  };
  walk(roots);
  return ids;
}

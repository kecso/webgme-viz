import type { GmeClientLike, GmeNodeLike } from '@webgme-viz/visualizer';
import {
  resolveNodeDisplayName,
  type TreeFlavor,
  type TreeNode,
  type TreeNodeBadge,
} from '../core.js';

export const INHERITANCE_BROWSER_FLAVOR_ID = 'inheritance-browser';

export interface InheritanceBrowserConfig {
  /**
   * Optional root node ID to start the inheritance tree from (e.g. FCO `'/1'` or a specific concept).
   * When omitted, automatically discovers all inheritance roots (nodes with no in-graph base).
   */
  readonly rootId?: string;
  /** Containment root used to discover loaded nodes when `getInstancePaths()` is unavailable (default `''`). */
  readonly scanRootId?: string;
  /** Only include META nodes (hide non-meta instances, default `false`). */
  readonly metaOnly?: boolean;
  /** Hide connection nodes from the inheritance tree (default `false`). */
  readonly hideConnections?: boolean;
  /** Hide library elements from the inheritance tree (default `false`). */
  readonly hideLibraries?: boolean;
  /** Include the containment ROOT (`''`) even if it has no inheritance children (default `false`). */
  readonly includeContainmentRoot?: boolean;
  /** Blacklist specific node IDs from the inheritance tree. */
  readonly hiddenIds?: readonly string[];
  /** Maximum inheritance depth (default `16`). */
  readonly maxDepth?: number;
  /** Show direct subtype/instance counts (default `true`). */
  readonly showCounts?: boolean;
  /** Show parent container name as subtitle so users know where each instance lives (default `true`). */
  readonly showLocation?: boolean;
}

export interface InheritanceNodeMeta {
  readonly baseId: string | null;
  readonly containmentParentId: string | null;
  readonly isMeta: boolean;
  readonly isAbstract: boolean;
  readonly isConnection: boolean;
  readonly isLibraryElement: boolean;
  readonly directInstanceCount: number;
}

function collectDiscoveredNodes(
  client: GmeClientLike,
  config: InheritanceBrowserConfig,
): Map<string, GmeNodeLike> {
  const nodes = new Map<string, GmeNodeLike>();
  const queue: string[] = [];

  const enqueue = (id: string | null | undefined) => {
    if (id === null || id === undefined || nodes.has(id)) return;
    const node = client.getNode(id);
    if (!node) return;
    nodes.set(id, node);
    queue.push(id);
  };

  if (config.rootId !== undefined) {
    enqueue(config.rootId);
  }
  for (const metaNode of client.getAllMetaNodes?.() ?? []) {
    const mid = metaNode.getId();
    if (!nodes.has(mid)) {
      nodes.set(mid, metaNode);
      queue.push(mid);
    }
  }
  enqueue(config.scanRootId ?? '');

  let idx = 0;
  while (idx < queue.length) {
    const id = queue[idx++]!;
    const node = nodes.get(id)!;
    for (const cid of node.getChildrenIds()) {
      enqueue(cid);
    }
    for (const instId of node.getInstancePaths?.() ?? []) {
      enqueue(instId);
    }
    const baseId = node.getBaseId?.();
    if (baseId !== null && baseId !== undefined) {
      enqueue(baseId);
    }
  }

  return nodes;
}

/**
 * Builds a WebGME Inheritance Browser tree (FCO → Meta concepts → subtypes → instances)
 * using both `getInstancePaths()` (when supported by `webgme-engine`) and reverse `getBaseId()` links.
 */
export function buildInheritanceTree(
  client: GmeClientLike,
  config: InheritanceBrowserConfig = {},
): TreeNode<InheritanceNodeMeta>[] {
  const maxDepth = config.maxDepth ?? 16;
  const metaOnly = config.metaOnly ?? false;
  const hideConnections = config.hideConnections ?? false;
  const hideLibraries = config.hideLibraries ?? false;
  const includeContainmentRoot = config.includeContainmentRoot ?? false;
  const showLocation = config.showLocation ?? true;
  const hiddenIds = new Set(config.hiddenIds ?? []);

  const allNodes = collectDiscoveredNodes(client, config);
  if (allNodes.size === 0) return [];

  const isIncluded = (id: string, node: GmeNodeLike): boolean => {
    if (hiddenIds.has(id)) return false;
    if (metaOnly && !node.isMetaNode?.()) return false;
    if (hideConnections && node.isConnection?.()) return false;
    if (hideLibraries && (node.isLibraryElement?.() || node.isLibraryRoot?.())) return false;
    return true;
  };

  // Build base -> direct derived children adjacency map
  const childrenByBase = new Map<string, Set<string>>();
  const addEdge = (baseId: string, derivedId: string) => {
    if (baseId === derivedId) return;
    let set = childrenByBase.get(baseId);
    if (!set) {
      set = new Set<string>();
      childrenByBase.set(baseId, set);
    }
    set.add(derivedId);
  };

  for (const [id, node] of allNodes) {
    for (const instId of node.getInstancePaths?.() ?? []) {
      if (allNodes.has(instId)) addEdge(id, instId);
    }
    const baseId = node.getBaseId?.() ?? null;
    if (baseId !== null && allNodes.has(baseId)) {
      addEdge(baseId, id);
    }
  }

  const buildNode = (
    id: string,
    depth: number,
    ancestors: Set<string>,
  ): TreeNode<InheritanceNodeMeta> | null => {
    if (ancestors.has(id)) return null;
    const node = allNodes.get(id);
    if (!node || !isIncluded(id, node)) return null;

    const nextAncestors = new Set(ancestors);
    nextAncestors.add(id);

    const directDerivedIds = Array.from(childrenByBase.get(id) ?? []);
    const children: TreeNode<InheritanceNodeMeta>[] = [];
    if (depth < maxDepth) {
      for (const cid of directDerivedIds) {
        const child = buildNode(cid, depth + 1, nextAncestors);
        if (child) children.push(child);
      }
      children.sort((a, b) => {
        const aMeta = a.meta?.isMeta ? 0 : 1;
        const bMeta = b.meta?.isMeta ? 0 : 1;
        if (aMeta !== bMeta) return aMeta - bMeta;
        return a.label.localeCompare(b.label);
      });
    }

    const isMeta = Boolean(node.isMetaNode?.());
    const isAbstract = Boolean(node.isAbstract?.());
    const isConnection = Boolean(node.isConnection?.());
    const isLibraryElement = Boolean(node.isLibraryElement?.());
    const containmentParentId = node.getParentId();
    const parentNode = containmentParentId !== null ? client.getNode(containmentParentId) : null;
    const subtitle =
      showLocation && containmentParentId !== null && containmentParentId !== ''
        ? `in ${resolveNodeDisplayName(parentNode, containmentParentId)}`
        : undefined;

    const badges: TreeNodeBadge[] = [];
    if (isMeta) badges.push({ text: 'META', tone: 'accent', title: 'Meta concept' });
    if (isAbstract) badges.push({ text: 'Abstract', tone: 'muted', title: 'Abstract type' });
    if (isLibraryElement) badges.push({ text: 'Lib', tone: 'info', title: 'Library element' });

    return {
      id,
      label: resolveNodeDisplayName(node, id),
      subtitle,
      icon: isMeta ? '◈' : isConnection ? '↗' : '○',
      parentId: node.getBaseId?.() ?? null,
      childCount: children.length > 0 ? children.length : directDerivedIds.length,
      selectable: true,
      draggable: true,
      badges,
      searchText: [isMeta ? 'meta' : 'instance', isAbstract ? 'abstract' : ''].filter(Boolean).join(' '),
      meta: {
        baseId: node.getBaseId?.() ?? null,
        containmentParentId,
        isMeta,
        isAbstract,
        isConnection,
        isLibraryElement,
        directInstanceCount: directDerivedIds.length,
      },
      children,
    };
  };

  let rootIds: string[];
  if (config.rootId !== undefined) {
    rootIds = allNodes.has(config.rootId) ? [config.rootId] : [];
  } else {
    rootIds = [];
    for (const [id, node] of allNodes) {
      if (!isIncluded(id, node)) continue;
      const baseId = node.getBaseId?.() ?? null;
      const hasParentInGraph =
        baseId !== null && allNodes.has(baseId) && isIncluded(baseId, allNodes.get(baseId)!);
      if (hasParentInGraph) continue;

      const hasDerived = (childrenByBase.get(id)?.size ?? 0) > 0;
      // Skip pure containment ROOT ('') unless explicitly requested or it actually has inheritance children
      if (id === '' && !includeContainmentRoot && !hasDerived) continue;
      // Skip container folders (e.g. /meta or /m) that have no base AND no inheritance children when other inheritance roots exist
      rootIds.push(id);
    }

    // If there are genuine inheritance roots (META nodes or nodes with derived subtypes), hide unrelated orphan folders with 0 derived children unless they are META
    const hasRichInheritance = rootIds.some(
      (id) => Boolean(allNodes.get(id)?.isMetaNode?.()) || (childrenByBase.get(id)?.size ?? 0) > 0,
    );
    if (hasRichInheritance) {
      rootIds = rootIds.filter(
        (id) => Boolean(allNodes.get(id)?.isMetaNode?.()) || (childrenByBase.get(id)?.size ?? 0) > 0,
      );
    }

    rootIds.sort((a, b) => {
      const na = allNodes.get(a)!;
      const nb = allNodes.get(b)!;
      const aMeta = na.isMetaNode?.() ? 0 : 1;
      const bMeta = nb.isMetaNode?.() ? 0 : 1;
      if (aMeta !== bMeta) return aMeta - bMeta;
      return resolveNodeDisplayName(na, a).localeCompare(resolveNodeDisplayName(nb, b));
    });
  }

  const roots: TreeNode<InheritanceNodeMeta>[] = [];
  for (const rid of rootIds) {
    const tree = buildNode(rid, 0, new Set());
    if (tree) roots.push(tree);
  }
  return roots;
}

/**
 * Creates the Inheritance Browser tree flavor.
 *
 * - Displays the WebGME inheritance hierarchy (`base` → derived types & instances).
 * - Click selects on canvas (if present in active scene) and emits `gme-tree-select`.
 * - Double-click emits `gme-tree-open` (e.g. jump to the type/instance in the editor).
 * - Dragging emits `DRAG_CREATE_INSTANCE` / `DRAG_ADD_MEMBER`.
 */
export function createInheritanceBrowserFlavor(
  defaults: InheritanceBrowserConfig = {},
): TreeFlavor<InheritanceBrowserConfig, InheritanceNodeMeta> {
  return {
    id: INHERITANCE_BROWSER_FLAVOR_ID,
    title: 'Inheritance Browser',
    emptyMessage: 'No inheritance hierarchy found.',
    searchPlaceholder: 'Filter inheritance tree...',
    selectionMode: 'single',
    showCounts: true,
    toolbarButton: {
      sourceId: 'component:inheritance-browser',
      id: 'global:inheritance-browser',
      label: 'Inheritance',
      title: 'Open Inheritance Browser',
      group: 'navigation',
      priority: 19,
    },
    buildTree({ client, config }) {
      return buildInheritanceTree(client, { ...defaults, ...config });
    },
    getDragPayload(node) {
      return {
        version: 1,
        sourceWidget: 'gme-inheritance-browser',
        items: [node.id],
        effects: ['DRAG_CREATE_INSTANCE', 'DRAG_ADD_MEMBER'],
      };
    },
    onNodeClick(node, { visualizer }) {
      if (!visualizer) return;
      if (visualizer.engine.getNode(node.id)) {
        visualizer.engine.setSelection([node.id], []);
      } else if (visualizer.engine.getEdge(node.id)) {
        visualizer.engine.setSelection([], [node.id]);
      }
    },
  };
}

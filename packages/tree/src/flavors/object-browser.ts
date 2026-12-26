import type { DiffMergeStatus, GmeClientLike, GmeNodeLike } from '@webgme-viz/visualizer';
import {
  resolveMetaTypeName,
  resolveNodeDisplayName,
  type TreeFlavor,
  type TreeNode,
  type TreeNodeBadge,
} from '../core.js';

export const OBJECT_BROWSER_FLAVOR_ID = 'object-browser';

export interface ObjectBrowserFlavorConfig {
  /** Root node ID to start the containment tree from (default `''` for WebGME ROOT). */
  readonly rootId?: string;
  /** Hide connection nodes from the tree (default `false`). */
  readonly hideConnections?: boolean;
  /** Blacklist specific node IDs from the tree. */
  readonly hiddenIds?: readonly string[];
  /** Blacklist specific node names (e.g. `['FCO']`) unless `showHiddenInternals` is true. */
  readonly hiddenNames?: readonly string[];
  /** Blacklist specific meta type names. */
  readonly hiddenMetaTypes?: readonly string[];
  /** Omit the ROOT container node itself and lift its children to top-level tree roots (default `false`). */
  readonly hideRoot?: boolean;
  /** Hide library root subtrees (`isLibraryRoot`) unless `showHiddenInternals` is true (default `false`). */
  readonly hideLibraries?: boolean;
  /** Hide nodes whose relid starts with any of these prefixes (e.g. `['-s']`) unless `showHiddenInternals` is true. */
  readonly hiddenRelidPrefixes?: readonly string[];
  /** Raw-debug toggle revealing nodes hidden by `hiddenRelidPrefixes` (default `false`). */
  readonly showHiddenInternals?: boolean;
  /** Maximum traversal depth (default `12`). */
  readonly maxDepth?: number;
  /** Show child count badges next to containers (default `true`). */
  readonly showCounts?: boolean;
  /** Show meta type badges next to nodes (default `true`). */
  readonly showTypeBadges?: boolean;
  /** Optional custom node decorator hook invoked after built-in Layer 1 diff decoration. */
  readonly decorateNode?: (
    gmeNode: GmeNodeLike,
    treeNode: TreeNode<ObjectBrowserNodeMeta>,
  ) => Partial<TreeNode<ObjectBrowserNodeMeta>> | void;
}

export interface ObjectBrowserNodeMeta {
  readonly metaTypeName?: string;
  readonly isConnection: boolean;
  readonly isAbstract: boolean;
  readonly isLibraryRoot: boolean;
  readonly isLibraryElement: boolean;
}

function matchesRelidPrefix(nodeId: string, prefixes: readonly string[]): boolean {
  if (prefixes.length === 0 || !nodeId) return false;
  const idx = nodeId.lastIndexOf('/');
  const relid = idx >= 0 ? nodeId.slice(idx + 1) : nodeId;
  return prefixes.some((p) => p.length > 0 && relid.startsWith(p));
}

/**
 * Builds a WebGME containment hierarchy (`getChildrenIds`) as generic `TreeNode`s.
 */
export function buildObjectBrowserTree(
  client: GmeClientLike,
  config: ObjectBrowserFlavorConfig = {},
): TreeNode<ObjectBrowserNodeMeta>[] {
  const rootId = config.rootId ?? '';
  const maxDepth = config.maxDepth ?? 12;
  const hideConnections = config.hideConnections ?? false;
  const showTypeBadges = config.showTypeBadges ?? true;
  const hiddenIds = new Set(config.hiddenIds ?? []);
  const hiddenMeta = new Set(config.hiddenMetaTypes ?? []);
  const showHiddenInternals = config.showHiddenInternals ?? false;
  const hiddenNames = new Set(showHiddenInternals ? [] : (config.hiddenNames ?? []));
  const hideLibraries = !showHiddenInternals && Boolean(config.hideLibraries);
  const hiddenRelidPrefixes = showHiddenInternals ? [] : (config.hiddenRelidPrefixes ?? []);
  const visited = new Set<string>();

  const shouldHideChild = (cid: string): boolean => {
    if (hiddenIds.has(cid) || matchesRelidPrefix(cid, hiddenRelidPrefixes)) return true;
    const cn = client.getNode(cid);
    if (!cn) return false;
    if (hideLibraries && cn.isLibraryRoot?.()) return true;
    const cname = cn.getAttribute('name');
    if (typeof cname === 'string' && hiddenNames.has(cname)) return true;
    if (hideConnections && cn.isConnection?.()) return true;
    const cMeta = resolveMetaTypeName(cn, client);
    if (cMeta && hiddenMeta.has(cMeta)) return true;
    return false;
  };

  const buildNode = (id: string, depth: number): TreeNode<ObjectBrowserNodeMeta> | null => {
    if (visited.has(id) || hiddenIds.has(id)) return null;
    if (id !== rootId && matchesRelidPrefix(id, hiddenRelidPrefixes)) return null;
    const gmeNode = client.getNode(id);
    if (!gmeNode) return null;

    if (id !== rootId) {
      if (hideLibraries && gmeNode.isLibraryRoot?.()) return null;
      const nodeName = gmeNode.getAttribute('name');
      if (typeof nodeName === 'string' && hiddenNames.has(nodeName)) return null;
    }

    const isConnection = Boolean(gmeNode.isConnection?.());
    if (hideConnections && isConnection) return null;

    const metaTypeName = resolveMetaTypeName(gmeNode, client);
    if (id !== rootId && metaTypeName && hiddenMeta.has(metaTypeName)) return null;

    visited.add(id);
    const rawChildIds = gmeNode.getChildrenIds();
    const childIds = rawChildIds.filter((cid) => !shouldHideChild(cid));
    const children: TreeNode<ObjectBrowserNodeMeta>[] = [];
    if (depth < maxDepth) {
      for (const cid of childIds) {
        const child = buildNode(cid, depth + 1);
        if (child) children.push(child);
      }
      children.sort((a, b) => a.label.localeCompare(b.label));
    }

    const isAbstract = Boolean(gmeNode.isAbstract?.());
    const isLibraryRoot = Boolean(gmeNode.isLibraryRoot?.());
    const isLibraryElement = Boolean(gmeNode.isLibraryElement?.());

    const badges: TreeNodeBadge[] = [];
    if (showTypeBadges && metaTypeName) {
      badges.push({ text: metaTypeName, tone: 'neutral' });
    }
    if (isLibraryRoot) {
      badges.push({ text: 'Lib', tone: 'info', title: 'Library root' });
    }

    let diffStatus: DiffMergeStatus | undefined;
    let descendantConflicts: number | undefined;
    let ghost = false;
    if (client.isDiffMergeActive?.()) {
      diffStatus = gmeNode.getDiffStatus?.();
      if (diffStatus === 'added') badges.push({ text: '+', tone: 'success', title: 'Added' });
      else if (diffStatus === 'modified') badges.push({ text: '~', tone: 'info', title: 'Modified' });
      else if (diffStatus === 'deleted') {
        ghost = true;
        badges.push({ text: '-', tone: 'danger', title: 'Deleted (ghost)' });
      } else if (diffStatus === 'moved') badges.push({ text: 'M', tone: 'accent', title: 'Moved' });
      else if (diffStatus === 'conflicted') {
        const own = gmeNode.getConflicts?.() ?? [];
        const choices = own.map((c) => c.choice ?? c.currentChoice ?? null);
        const decided = own.length > 0 && choices.every(Boolean);
        badges.push(
          decided
            ? { text: '!', tone: 'muted', title: `Conflicted. Decided: keep ${[...new Set(choices)].map((x) => (x === 'none' ? 'neither' : x)).join(', ')}.` }
            : { text: '!', tone: 'danger', title: 'Conflicted' },
        );
      }
      else if (diffStatus === 'soft-warning') badges.push({ text: '!', tone: 'warning', title: 'Soft warning' });

      const summary = gmeNode.getSubtreeDiffSummary?.();
      if (summary && summary.descendantConflicts > 0) {
        descendantConflicts = summary.descendantConflicts;
        const decided = summary.decidedConflicts ?? 0;
        const allDecided = decided >= summary.descendantConflicts;
        const words = [...new Set(summary.decidedChoices ?? [])].map((x) => (x === 'none' ? 'neither' : x)).join(', ');
        badges.push({
          text: `▼${allDecided ? summary.descendantConflicts : summary.descendantConflicts - decided}`,
          tone: allDecided ? 'muted' : 'danger',
          title: allDecided
            ? `${summary.descendantConflicts} descendant conflict(s), all decided: keep ${words}`
            : `${summary.descendantConflicts - decided} descendant conflict(s) to decide${decided > 0 ? ` (${decided} of ${summary.descendantConflicts} decided)` : ''}`,
        });
      }
    }

    const baseNode: TreeNode<ObjectBrowserNodeMeta> = {
      id,
      label: resolveNodeDisplayName(gmeNode, id),
      icon: isConnection ? '↗' : '•',
      parentId: gmeNode.getParentId(),
      childCount: children.length > 0 ? children.length : childIds.length,
      selectable: true,
      draggable: true,
      badges,
      ...(diffStatus ? { diffStatus } : {}),
      ...(descendantConflicts !== undefined ? { descendantConflicts } : {}),
      ...(ghost ? { ghost } : {}),
      searchText: metaTypeName,
      meta: {
        metaTypeName,
        isConnection,
        isAbstract,
        isLibraryRoot,
        isLibraryElement,
      },
      children,
    };

    const custom = config.decorateNode?.(gmeNode, baseNode);
    return custom ? { ...baseNode, ...custom } : baseNode;
  };

  const root = buildNode(rootId, 0);
  if (!root) return [];
  if (config.hideRoot) {
    return root.children;
  }
  return [root];
}

/**
 * Creates the Object Browser / Context Navigator tree flavor.
 *
 * - Traverses WebGME containment (`getChildrenIds`) from `rootId` (default `''`).
 * - Syncs click selection with the active `WebGMEVisualizer` canvas when attached.
 * - Supports dragging nodes onto canvases (`DRAG_ADD_MEMBER`, `DRAG_CREATE_INSTANCE`).
 */
export function createObjectBrowserFlavor(
  defaults: ObjectBrowserFlavorConfig = {},
): TreeFlavor<ObjectBrowserFlavorConfig, ObjectBrowserNodeMeta> {
  return {
    id: OBJECT_BROWSER_FLAVOR_ID,
    title: 'Project Map (Object Browser)',
    emptyMessage: 'No matching objects.',
    searchPlaceholder: 'Filter project tree...',
    defaultExpandedIds: ['', '/m'],
    selectionMode: 'single',
    showCounts: true,
    toolbarButton: {
      sourceId: 'component:object-browser',
      id: 'global:project-map',
      label: 'Project Map',
      title: 'Open Object Browser / Project Map',
      group: 'navigation',
      priority: 18,
    },
    buildTree({ client, config }) {
      return buildObjectBrowserTree(client, { ...defaults, ...config });
    },
    getDragPayload(node) {
      return {
        version: 1,
        sourceWidget: 'gme-object-browser',
        items: [node.id],
        effects: ['DRAG_ADD_MEMBER', 'DRAG_CREATE_INSTANCE'],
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

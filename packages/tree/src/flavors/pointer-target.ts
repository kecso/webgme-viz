import {
  getMetaRuleItems,
  type GmeClientLike,
  type GmeNodeLike,
} from '@webgme-viz/visualizer';
import {
  resolveMetaTypeName,
  resolveNodeDisplayName,
  type TreeFlavor,
  type TreeNode,
  type TreeNodeBadge,
} from '../core.js';

export const POINTER_TARGET_FLAVOR_ID = 'pointer-target';

export interface PointerTargetConfig {
  /** Source node ID(s) whose pointer is being assigned. */
  readonly sourceNodeIds?: readonly string[];
  /** Name of the pointer being assigned (e.g. `'ref'`, `'target'`, `'src'`, `'dst'`). */
  readonly pointerName?: string;
  /** Currently assigned pointer target ID (highlighted in the tree). */
  readonly currentTargetId?: string | null;
  /** Containment root node ID to traverse from (default `''` for WebGME ROOT). */
  readonly rootId?: string;
  /** Hide connection nodes from the tree (default `false`). */
  readonly hideConnections?: boolean;
  /** Blacklist specific node IDs from the tree. */
  readonly hiddenIds?: readonly string[];
  /** Hide nodes whose relid starts with any of these prefixes (e.g. `['-s']`) unless `showHiddenInternals` is true. */
  readonly hiddenRelidPrefixes?: readonly string[];
  /** Raw-debug toggle revealing nodes hidden by `hiddenRelidPrefixes` (default `false`). */
  readonly showHiddenInternals?: boolean;
  /** Maximum containment traversal depth (default `16`). */
  readonly maxDepth?: number;
  /**
   * When `false` (default), prunes branches that contain no valid target nodes while keeping
   * non-selectable ancestor containers leading to valid targets.
   * When `true`, displays all nodes in the containment tree with invalid targets marked non-selectable.
   */
  readonly showInvalidNodes?: boolean;
  /** Optional custom predicate overriding default WebGME meta target validation. */
  readonly isValidTarget?: (
    candidate: GmeNodeLike,
    sourceNodes: readonly GmeNodeLike[],
    pointerName: string,
    client: GmeClientLike,
  ) => boolean;
}

export interface PointerTargetNodeMeta {
  readonly isValidTarget: boolean;
  readonly isCurrentTarget: boolean;
  readonly metaTypeName?: string;
  readonly isConnection: boolean;
}

function matchesMetaType(
  candidate: GmeNodeLike,
  typeId: string,
  client: GmeClientLike,
): boolean {
  if (candidate.getId() === typeId) return true;
  if (candidate.isTypeOf) return Boolean(candidate.isTypeOf(typeId));

  // Fallback for lightweight mocks: walk baseId / metaTypeId chain
  const visited = new Set<string>();
  let cur: GmeNodeLike | null = candidate;
  while (cur && !visited.has(cur.getId())) {
    visited.add(cur.getId());
    if (cur.getId() === typeId || cur.getMetaTypeId?.() === typeId) return true;
    const baseId = cur.getBaseId?.() ?? null;
    if (!baseId) break;
    if (baseId === typeId) return true;
    cur = client.getNode(baseId);
  }
  return false;
}

function wouldCreateBaseCycle(
  sourceId: string,
  candidateId: string,
  client: GmeClientLike,
): boolean {
  if (sourceId === candidateId) return true;
  const visited = new Set<string>();
  let curId: string | null | undefined = candidateId;
  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const cur = client.getNode(curId);
    const nextBase = cur?.getBaseId?.() ?? null;
    if (nextBase === sourceId) return true;
    curId = nextBase;
  }
  return false;
}

function getAllowedTargetTypesForSource(
  source: GmeNodeLike,
  pointerName: string,
): string[] | null {
  const fromDirect = source.getValidPointerTarget?.(pointerName);
  if (fromDirect && fromDirect.length > 0) return fromDirect;

  const fromRule = getMetaRuleItems(source.getJsonMeta?.().pointers?.[pointerName]).map(
    (item) => item.id,
  );
  if (fromRule.length > 0) return fromRule;

  return null;
}

/**
 * Checks whether `candidateId` is a valid target for `pointerName` across all `sourceNodeIds`.
 *
 * Resolution order:
 * 1. For `'base'`: forbids ROOT (`''`) and inheritance cycles (`source === candidate` or `candidate` derives from `source`).
 * 2. Native `webgme-engine` `candidate.isValidTargetOf(sourceId, pointerName)` when available.
 * 3. Meta pointer rules (`source.getValidPointerTarget(pointerName)` or `source.getJsonMeta().pointers[pointerName]`).
 * 4. If no meta pointer rule constrains `pointerName`, allows any non-ROOT node.
 */
export function isValidPointerTargetNode(
  client: GmeClientLike,
  sourceNodeIds: readonly string[],
  pointerName: string,
  candidateId: string,
): boolean {
  const candidate = client.getNode(candidateId);
  if (!candidate) return false;

  if (pointerName === 'base') {
    if (candidateId === '') return false;
    for (const srcId of sourceNodeIds) {
      if (wouldCreateBaseCycle(srcId, candidateId, client)) return false;
    }
  }

  if (sourceNodeIds.length === 0) {
    return candidateId !== '';
  }

  for (const srcId of sourceNodeIds) {
    if (candidate.isValidTargetOf) {
      if (!candidate.isValidTargetOf(srcId, pointerName)) return false;
      continue;
    }

    const srcNode = client.getNode(srcId);
    if (!srcNode) return false;
    const allowedTypes = getAllowedTargetTypesForSource(srcNode, pointerName);
    if (allowedTypes !== null) {
      const ok = allowedTypes.some((typeId) => matchesMetaType(candidate, typeId, client));
      if (!ok) return false;
    } else if (candidateId === '') {
      return false;
    }
  }

  return true;
}

/**
 * Returns true if any `sourceNodeIds` defines an explicit meta constraint for `pointerName`
 * (or if `candidate.isValidTargetOf` is available).
 */
export function hasExplicitPointerRule(
  client: GmeClientLike,
  sourceNodeIds: readonly string[],
  pointerName: string,
  candidateId?: string,
): boolean {
  if (pointerName === 'base') return true;
  if (candidateId !== undefined && client.getNode(candidateId)?.isValidTargetOf) return true;
  for (const srcId of sourceNodeIds) {
    const srcNode = client.getNode(srcId);
    if (srcNode && getAllowedTargetTypesForSource(srcNode, pointerName) !== null) {
      return true;
    }
  }
  return false;
}

/**
 * Builds a containment tree tailored for selecting a valid target node for a WebGME pointer.
 *
 * Ancestor containers leading to valid targets remain visible (marked `selectable: false` if not
 * themselves valid targets) so users can navigate the containment hierarchy cleanly.
 */
function matchesRelidPrefix(nodeId: string, prefixes: readonly string[]): boolean {
  if (prefixes.length === 0 || !nodeId) return false;
  const idx = nodeId.lastIndexOf('/');
  const relid = idx >= 0 ? nodeId.slice(idx + 1) : nodeId;
  return prefixes.some((p) => p.length > 0 && relid.startsWith(p));
}

export function buildPointerTargetTree(
  client: GmeClientLike,
  config: PointerTargetConfig = {},
): TreeNode<PointerTargetNodeMeta>[] {
  const rootId = config.rootId ?? '';
  const maxDepth = config.maxDepth ?? 16;
  const hideConnections = config.hideConnections ?? false;
  const showInvalidNodes = config.showInvalidNodes ?? false;
  const hiddenIds = new Set(config.hiddenIds ?? []);
  const showHiddenInternals = config.showHiddenInternals ?? false;
  const hiddenRelidPrefixes = showHiddenInternals ? [] : (config.hiddenRelidPrefixes ?? []);
  const sourceNodeIds = config.sourceNodeIds ?? [];
  const pointerName = config.pointerName ?? '';
  const currentTargetId = config.currentTargetId ?? null;
  const sourceNodes = sourceNodeIds
    .map((id) => client.getNode(id))
    .filter((n): n is GmeNodeLike => n !== null);
  const visited = new Set<string>();

  const buildNode = (
    id: string,
    depth: number,
  ): { node: TreeNode<PointerTargetNodeMeta>; hasValidInSubtree: boolean } | null => {
    if (visited.has(id) || hiddenIds.has(id)) return null;
    if (id !== rootId && matchesRelidPrefix(id, hiddenRelidPrefixes)) return null;
    const gmeNode = client.getNode(id);
    if (!gmeNode) return null;

    const isConnection = Boolean(gmeNode.isConnection?.());
    if (hideConnections && isConnection) return null;

    visited.add(id);

    const isValid = config.isValidTarget
      ? config.isValidTarget(gmeNode, sourceNodes, pointerName, client)
      : pointerName
        ? isValidPointerTargetNode(client, sourceNodeIds, pointerName, id)
        : id !== '';

    const children: TreeNode<PointerTargetNodeMeta>[] = [];
    let anyChildValid = false;
    if (depth < maxDepth) {
      for (const cid of gmeNode.getChildrenIds()) {
        const res = buildNode(cid, depth + 1);
        if (res) {
          children.push(res.node);
          if (res.hasValidInSubtree) anyChildValid = true;
        }
      }
      children.sort((a, b) => a.label.localeCompare(b.label));
    }

    const hasValidInSubtree = isValid || anyChildValid;
    if (!showInvalidNodes && !hasValidInSubtree) {
      return null;
    }

    const metaTypeName = resolveMetaTypeName(gmeNode, client);
    const isCurrentTarget = currentTargetId !== null && currentTargetId === id;
    const badges: TreeNodeBadge[] = [];
    if (isCurrentTarget) {
      badges.push({ text: 'Current', tone: 'accent', title: 'Currently assigned pointer target' });
    }
    if (metaTypeName) {
      badges.push({ text: metaTypeName, tone: isValid ? 'neutral' : 'muted' });
    }

    return {
      hasValidInSubtree,
      node: {
        id,
        label: resolveNodeDisplayName(gmeNode, id),
        icon: isConnection ? '↗' : isValid ? '◉' : '○',
        parentId: gmeNode.getParentId(),
        childCount: children.length,
        selectable: isValid,
        disabledReason: isValid
          ? undefined
          : pointerName
            ? `Not a valid target for pointer '${pointerName}'`
            : 'Not selectable',
        draggable: false,
        badges,
        searchText: metaTypeName,
        meta: {
          isValidTarget: isValid,
          isCurrentTarget,
          metaTypeName,
          isConnection,
        },
        children,
      },
    };
  };

  const rootRes = buildNode(rootId, 0);
  return rootRes ? [rootRes.node] : [];
}

/**
 * Creates the Pointer Target Selection tree flavor (used by `@webgme-viz/property-editor`
 * or any custom picker modal to select a valid WebGME pointer target).
 */
export function createPointerTargetFlavor(
  defaults: PointerTargetConfig = {},
): TreeFlavor<PointerTargetConfig, PointerTargetNodeMeta> {
  return {
    id: POINTER_TARGET_FLAVOR_ID,
    title: defaults.pointerName ? `Select Target: ${defaults.pointerName}` : 'Select Pointer Target',
    emptyMessage: 'No valid target nodes available.',
    searchPlaceholder: 'Filter valid pointer targets...',
    defaultExpandedIds: [''],
    selectionMode: 'single',
    showCounts: false,
    buildTree({ client, config }) {
      return buildPointerTargetTree(client, { ...defaults, ...config });
    },
  };
}

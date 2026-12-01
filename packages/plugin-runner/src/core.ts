import type { GmeClientLike, GmeNodeLike } from '@webgme-viz/visualizer';

export type PluginRunnerMode = 'panel' | 'popup';
export type PluginRunnerTab = 'run' | 'manage' | 'results';
export type PluginManageTarget = 'concept' | 'instance';
export type PluginManageTargetMode = 'both' | 'concept' | 'instance';
export type PluginTargetPolicy = 'active-node' | 'selection-or-active';
export type PluginExecutionSide = 'auto' | 'browser' | 'server';

export interface PluginConfigField {
  readonly name: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly value?: unknown;
  readonly valueType?: 'string' | 'number' | 'integer' | 'float' | 'boolean' | 'asset' | 'sortable' | string;
  readonly valueItems?: readonly (string | number)[];
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly increment?: number;
  readonly regex?: string;
  readonly regexMessage?: string;
  readonly readOnly?: boolean;
  readonly writeAccessRequired?: boolean;
}

export interface PluginMetadata {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
  readonly disableServerSideExecution?: boolean;
  readonly disableBrowserSideExecution?: boolean;
  readonly writeAccessRequired?: boolean;
  readonly canBeAborted?: boolean;
  readonly configStructure?: readonly PluginConfigField[];
}

export interface PluginMessage {
  readonly severity?: 'info' | 'warning' | 'error' | 'debug' | string;
  readonly message: string;
  readonly activeNode?: { readonly id?: string; readonly name?: string } | null;
  readonly commitHash?: string;
}

export interface PluginCommitRecord {
  readonly commitHash?: string;
  readonly branchName?: string;
  readonly status?: string;
}

export interface PluginResult {
  readonly success: boolean;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly startTime?: string | number | null;
  readonly finishTime?: string | number | null;
  readonly error?: string | null;
  readonly messages: readonly PluginMessage[];
  readonly artifacts: readonly string[];
  readonly commits?: readonly PluginCommitRecord[];
  readonly projectId?: string | null;
}

export interface PluginExecutionRequest {
  readonly pluginId: string;
  readonly activeNodeId: string;
  readonly activeSelection: readonly string[];
  readonly pluginConfig?: Record<string, unknown>;
  readonly executionSide?: 'browser' | 'server';
}

export interface PluginServiceCapabilities {
  readonly runBrowser: boolean;
  readonly runServer: boolean;
  readonly abort: boolean;
}

export interface PluginServiceLike {
  readonly capabilities: PluginServiceCapabilities;
  listAvailablePlugins(): Promise<readonly string[]>;
  getPluginMetadata(pluginId: string): Promise<PluginMetadata>;
  runPlugin(request: PluginExecutionRequest): Promise<PluginResult>;
  abortPlugin?(executionId: string): void;
  blobDownloadUrl?(hash: string): string;
}

/**
 * Integrator configuration for `<gme-plugin-runner>` / `PluginRunnerController`.
 * Controls target resolution, valid-plugin management permissions, concept-vs-instance
 * scope policy, execution side preference, plugin whitelists/blacklists, and toolbar layout.
 */
export interface PluginRunnerConfig {
  /** Target node for valid plugins and execution: `'active-node'` (default) always follows `activeObjectId`; `'selection-or-active'` targets the selected node/edge first with fallback to `activeObjectId`. */
  readonly targetPolicy?: PluginTargetPolicy;
  /** Allow users to add/remove `validPlugins` directly from the toolbar plugin menu (default `true`). */
  readonly allowManageValidPlugins?: boolean;
  /** Which node level users can modify `validPlugins` on: `'both'` (default), `'concept'`, or `'instance'`. */
  readonly manageTargetMode?: PluginManageTargetMode;
  /** Default edit target when `manageTargetMode === 'both'` (default `'concept'` when writable, else `'instance'`). */
  readonly defaultManageTarget?: PluginManageTarget;
  /** Preferred execution side when both browser and server are allowed (default `'auto'`: server first, else browser). */
  readonly defaultExecutionSide?: PluginExecutionSide;
  /** Whitelist of plugin IDs exposed for execution and management. */
  readonly allowedPluginIds?: readonly string[];
  /** Blacklist of plugin IDs hidden from execution and management. */
  readonly hiddenPluginIds?: readonly string[];
  /** Show quick-run buttons directly on the toolbar for each valid plugin (default `false`). */
  readonly showInlineRunButtons?: boolean;
  /** Maximum inline quick-run buttons when `showInlineRunButtons` is `true` (default `3`). */
  readonly maxInlineRunButtons?: number;
  /** Register the toolbar trigger automatically when inside `<gme-app>` (default `true`). */
  readonly toolbarButton?: boolean;
}

export interface PluginTargetInput {
  readonly selectionNodeIds: readonly string[];
  readonly selectionEdgeIds: readonly string[];
  readonly activeObjectId: string | null;
}

export interface PluginTargetInfo {
  readonly targetNodeId: string;
  readonly targetName: string;
  readonly source: 'selection' | 'context';
  readonly activeSelection: readonly string[];
  readonly conceptNodeId: string | null;
  readonly conceptName: string | null;
  readonly isSameAsConcept: boolean;
  readonly instanceReadOnly: boolean;
  readonly conceptReadOnly: boolean;
  readonly conceptReadOnlyReason?: string;
}

export interface PluginValidScopeInfo {
  /** Effective valid plugins on the target node (after inheritance & config filters). */
  readonly effectivePlugins: readonly string[];
  /** Own `validPlugins` defined directly on the target instance (`null` if inheriting). */
  readonly instanceOwnPlugins: readonly string[] | null;
  /** Effective `validPlugins` defined on the target's META concept node. */
  readonly conceptPlugins: readonly string[];
  readonly hasInstanceOverride: boolean;
}

export interface ResolvedManageTarget {
  readonly allowed: boolean;
  readonly scope: PluginManageTarget;
  readonly nodeId: string | null;
  readonly nodeName: string | null;
  readonly writable: boolean;
  readonly reason?: string;
}

/** Parses WebGME's space-separated `validPlugins` registry string into deduplicated plugin IDs. */
export function parseValidPlugins(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of raw.trim().split(/\s+/)) {
    if (token && !seen.has(token)) {
      seen.add(token);
      out.push(token);
    }
  }
  return out;
}

/** Formats plugin IDs back into WebGME's canonical space-separated `validPlugins` registry string. */
export function formatValidPlugins(ids: readonly string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out.join(' ');
}

/** Filters plugin IDs using optional integrator whitelist/blacklist. */
export function filterPluginIdsByConfig(
  ids: readonly string[],
  config: PluginRunnerConfig = {},
): string[] {
  const allowed = config.allowedPluginIds ? new Set(config.allowedPluginIds) : null;
  const hidden = new Set(config.hiddenPluginIds ?? []);
  return ids.filter((id) => {
    if (allowed && !allowed.has(id)) return false;
    if (hidden.has(id)) return false;
    return true;
  });
}

function nodeDisplayName(id: string, node: GmeNodeLike | null): string {
  const name = node?.getAttribute('name');
  if (typeof name === 'string' && name.trim()) return name;
  return id === '' ? 'ROOT' : id;
}

function isNodeLibraryReadOnly(node: GmeNodeLike | null): boolean {
  return Boolean(node?.isLibraryRoot?.() || node?.isLibraryElement?.());
}

/**
 * Resolves the META concept node ID for `nodeId`.
 * - If `nodeId` is already a META node (or ROOT `''`), returns `nodeId`.
 * - Otherwise prefers `node.getMetaTypeId()`, falling back to walking `getBaseId()`.
 */
export function resolveConceptNodeId(nodeId: string, client: GmeClientLike | null): string | null {
  if (!client) return null;
  const node = client.getNode(nodeId);
  if (!node) return null;
  if (nodeId === '' || node.isMetaNode?.()) return nodeId;

  const metaTypeId = node.getMetaTypeId?.();
  if (typeof metaTypeId === 'string') return metaTypeId;

  let cur: GmeNodeLike | null = node;
  let firstBase: string | null = null;
  const visited = new Set<string>([nodeId]);
  while (cur) {
    const baseId = cur.getBaseId?.() ?? null;
    if (!baseId || visited.has(baseId)) break;
    visited.add(baseId);
    if (firstBase === null) firstBase = baseId;
    const baseNode = client.getNode(baseId);
    if (!baseNode) break;
    if (baseNode.isMetaNode?.()) return baseId;
    cur = baseNode;
  }
  return firstBase;
}

/**
 * Resolves the active plugin target node:
 * - `'active-node'` (default): always targets the active context node (`activeObjectId`), passing selection as `activeSelection`.
 * - `'selection-or-active'`: targets the first selected node/edge when present, falling back to `activeObjectId`.
 */
export function resolvePluginTarget(
  input: PluginTargetInput,
  client: GmeClientLike | null,
  config: PluginRunnerConfig = {},
): PluginTargetInfo {
  const policy = config.targetPolicy ?? 'active-node';
  const contextId = input.activeObjectId ?? '';

  let targetNodeId = contextId;
  let source: 'selection' | 'context' = 'context';
  let activeSelection: readonly string[] = [...input.selectionNodeIds, ...input.selectionEdgeIds];

  if (policy === 'selection-or-active') {
    if (input.selectionNodeIds.length > 0) {
      targetNodeId = input.selectionNodeIds[0]!;
      source = 'selection';
      activeSelection = [...input.selectionNodeIds];
    } else if (input.selectionEdgeIds.length > 0) {
      targetNodeId = input.selectionEdgeIds[0]!;
      source = 'selection';
      activeSelection = [...input.selectionEdgeIds];
    } else {
      targetNodeId = contextId;
      source = 'context';
      activeSelection = [];
    }
  }

  const targetNode = client?.getNode(targetNodeId) ?? null;
  const conceptNodeId = resolveConceptNodeId(targetNodeId, client);
  const conceptNode = conceptNodeId !== null ? (client?.getNode(conceptNodeId) ?? null) : null;
  const isSameAsConcept = conceptNodeId !== null && conceptNodeId === targetNodeId;

  const projectReadOnly = Boolean(client?.isProjectReadOnly?.() || client?.isCommitReadOnly?.());
  const instanceReadOnly = projectReadOnly || isNodeLibraryReadOnly(targetNode);
  const conceptIsLib = isNodeLibraryReadOnly(conceptNode);
  const conceptReadOnly = projectReadOnly || conceptIsLib || conceptNodeId === null;
  const conceptReadOnlyReason = projectReadOnly
    ? 'Project or commit is read-only.'
    : conceptIsLib
      ? 'Concept belongs to a read-only library; adjust valid plugins on the instance instead.'
      : conceptNodeId === null
        ? 'No META concept found for this node.'
        : undefined;

  return {
    targetNodeId,
    targetName: nodeDisplayName(targetNodeId, targetNode),
    source,
    activeSelection,
    conceptNodeId,
    conceptName: conceptNodeId !== null ? nodeDisplayName(conceptNodeId, conceptNode) : null,
    isSameAsConcept,
    instanceReadOnly,
    conceptReadOnly,
    conceptReadOnlyReason,
  };
}

/**
 * Inspects effective, instance-own, and concept `validPlugins` for `target`.
 */
export function inspectValidPlugins(
  target: PluginTargetInfo,
  client: GmeClientLike | null,
  availablePluginIds?: readonly string[],
  config: PluginRunnerConfig = {},
): PluginValidScopeInfo {
  const targetNode = client?.getNode(target.targetNodeId) ?? null;
  const conceptNode =
    target.conceptNodeId !== null ? (client?.getNode(target.conceptNodeId) ?? null) : null;

  let rawEffective: string[];
  if (availablePluginIds && availablePluginIds.length > 0 && client?.filterPlugins) {
    rawEffective = client.filterPlugins(availablePluginIds, target.targetNodeId);
  } else {
    rawEffective = parseValidPlugins(targetNode?.getRegistry('validPlugins'));
    if (availablePluginIds && availablePluginIds.length > 0) {
      const availSet = new Set(availablePluginIds);
      rawEffective = rawEffective.filter((id) => availSet.has(id));
    }
  }

  const rawOwn = targetNode?.getOwnRegistry?.('validPlugins');
  const instanceOwnPlugins = typeof rawOwn === 'string' ? parseValidPlugins(rawOwn) : null;
  const conceptPlugins = parseValidPlugins(conceptNode?.getRegistry('validPlugins'));

  return {
    effectivePlugins: filterPluginIdsByConfig(rawEffective, config),
    instanceOwnPlugins:
      instanceOwnPlugins !== null ? filterPluginIdsByConfig(instanceOwnPlugins, config) : null,
    conceptPlugins: filterPluginIdsByConfig(conceptPlugins, config),
    hasInstanceOverride: !target.isSameAsConcept && instanceOwnPlugins !== null,
  };
}

/**
 * Resolves which concrete node (`concept` or `instance`) will be mutated when managing
 * `validPlugins`, honoring `allowManageValidPlugins`, `manageTargetMode`, and read-only rules.
 */
export function resolveManageTargetNode(
  target: PluginTargetInfo,
  preferredScope: PluginManageTarget | null,
  config: PluginRunnerConfig = {},
): ResolvedManageTarget {
  if (config.allowManageValidPlugins === false) {
    return {
      allowed: false,
      scope: 'instance',
      nodeId: null,
      nodeName: null,
      writable: false,
      reason: 'Managing valid plugins is disabled by configuration.',
    };
  }

  const mode: PluginManageTargetMode = config.manageTargetMode ?? 'both';
  let scope: PluginManageTarget;
  if (mode === 'concept') {
    scope = 'concept';
  } else if (mode === 'instance') {
    scope = 'instance';
  } else if (preferredScope) {
    scope = preferredScope;
  } else if (config.defaultManageTarget) {
    scope = config.defaultManageTarget;
  } else {
    scope = !target.conceptReadOnly && target.conceptNodeId !== null ? 'concept' : 'instance';
  }

  if (scope === 'concept') {
    return {
      allowed: true,
      scope: 'concept',
      nodeId: target.conceptNodeId,
      nodeName: target.conceptName,
      writable: !target.conceptReadOnly && target.conceptNodeId !== null,
      reason: target.conceptReadOnly ? target.conceptReadOnlyReason : undefined,
    };
  }

  return {
    allowed: true,
    scope: 'instance',
    nodeId: target.targetNodeId,
    nodeName: target.targetName,
    writable: !target.instanceReadOnly,
    reason: target.instanceReadOnly ? 'Target node is read-only.' : undefined,
  };
}

/** Writes `validPlugins` onto `nodeId` inside an atomic WebGME client transaction. */
export function setNodeValidPlugins(
  client: GmeClientLike,
  nodeId: string,
  pluginIds: readonly string[],
  msg?: string,
): string[] {
  const formatted = formatValidPlugins(pluginIds);
  const normalized = parseValidPlugins(formatted);
  const commitMsg = msg ?? `Update validPlugins on ${nodeId || 'ROOT'}`;
  client.startTransaction?.(commitMsg);
  try {
    client.setRegistry?.(nodeId, 'validPlugins', formatted, commitMsg);
  } finally {
    client.completeTransaction?.(commitMsg);
  }
  return normalized;
}

/** Adds `pluginId` to `nodeId`'s `validPlugins` registry (preserving inherited entries when creating an instance override). */
export function addValidPlugin(
  client: GmeClientLike,
  nodeId: string,
  pluginId: string,
): string[] {
  const node = client.getNode(nodeId);
  const current = parseValidPlugins(node?.getRegistry('validPlugins'));
  if (current.includes(pluginId)) return current;
  return setNodeValidPlugins(client, nodeId, [...current, pluginId], `Add valid plugin ${pluginId}`);
}

/** Removes `pluginId` from `nodeId`'s `validPlugins` registry. */
export function removeValidPlugin(
  client: GmeClientLike,
  nodeId: string,
  pluginId: string,
): string[] {
  const node = client.getNode(nodeId);
  const current = parseValidPlugins(node?.getRegistry('validPlugins'));
  const next = current.filter((id) => id !== pluginId);
  return setNodeValidPlugins(client, nodeId, next, `Remove valid plugin ${pluginId}`);
}

/** Clears an instance's own `validPlugins` registry override so it inherits from its concept again. */
export function resetInstanceValidPlugins(client: GmeClientLike, nodeId: string): void {
  const commitMsg = `Reset validPlugins override on ${nodeId || 'ROOT'}`;
  client.startTransaction?.(commitMsg);
  try {
    client.delRegistry?.(nodeId, 'validPlugins', commitMsg);
  } finally {
    client.completeTransaction?.(commitMsg);
  }
}

/** Builds the default `pluginConfig` map from `metadata.configStructure`. */
export function buildDefaultPluginConfig(metadata: PluginMetadata): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of metadata.configStructure ?? []) {
    if (Array.isArray(field.value)) {
      out[field.name] = [...field.value];
    } else if (field.value !== undefined) {
      out[field.name] = field.value;
    } else if (field.valueType === 'boolean') {
      out[field.name] = false;
    } else if (field.valueType === 'number' || field.valueType === 'integer' || field.valueType === 'float') {
      out[field.name] = 0;
    } else {
      out[field.name] = '';
    }
  }
  return out;
}

/** Validates user-supplied `pluginConfig` against `metadata.configStructure`. Returns map of fieldName -> error message. */
export function validatePluginConfig(
  metadata: PluginMetadata,
  values: Record<string, unknown>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of metadata.configStructure ?? []) {
    if (field.readOnly) continue;
    const val = values[field.name];
    if (field.valueType === 'number' || field.valueType === 'integer' || field.valueType === 'float') {
      const num = typeof val === 'number' ? val : Number(val);
      if (!Number.isFinite(num)) {
        errors[field.name] = 'Must be a valid number.';
        continue;
      }
      if (field.valueType === 'integer' && !Number.isInteger(num)) {
        errors[field.name] = 'Must be an integer.';
        continue;
      }
      if (field.minValue !== undefined && num < field.minValue) {
        errors[field.name] = `Must be >= ${field.minValue}.`;
        continue;
      }
      if (field.maxValue !== undefined && num > field.maxValue) {
        errors[field.name] = `Must be <= ${field.maxValue}.`;
        continue;
      }
    }
    if (field.regex && typeof val === 'string') {
      try {
        const re = new RegExp(field.regex);
        if (!re.test(val)) {
          errors[field.name] = field.regexMessage ?? `Does not match pattern ${field.regex}.`;
        }
      } catch {
        // Ignore malformed server regex
      }
    }
  }
  return errors;
}

/** Picks `'browser'` or `'server'` respecting plugin metadata restrictions, preference, and service capabilities. */
export function resolveExecutionSide(
  metadata: PluginMetadata,
  preferred: PluginExecutionSide,
  capabilities: PluginServiceCapabilities,
): 'browser' | 'server' | null {
  const canServer = capabilities.runServer && !metadata.disableServerSideExecution;
  const canBrowser = capabilities.runBrowser && !metadata.disableBrowserSideExecution;

  if (preferred === 'browser') return canBrowser ? 'browser' : canServer ? 'server' : null;
  if (preferred === 'server') return canServer ? 'server' : canBrowser ? 'browser' : null;
  // 'auto': prefer server execution (classic WebGME default for heavy/persistent plugins), else browser
  if (canServer) return 'server';
  if (canBrowser) return 'browser';
  return null;
}

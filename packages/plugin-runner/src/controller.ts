import type {
  GmeClientLike,
  GmeWorkspaceStore,
  ToolbarButtonItemLike,
} from '@webgme-viz/visualizer';
import {
  addValidPlugin,
  filterPluginIdsByConfig,
  inspectValidPlugins,
  removeValidPlugin,
  resetInstanceValidPlugins,
  resolveExecutionSide,
  resolveManageTargetNode,
  resolvePluginTarget,
  validatePluginConfig,
  type PluginExecutionSide,
  type PluginManageTarget,
  type PluginMetadata,
  type PluginResult,
  type PluginRunnerConfig,
  type PluginRunnerTab,
  type PluginServiceLike,
  type PluginTargetInfo,
  type PluginTargetInput,
  type PluginValidScopeInfo,
  type ResolvedManageTarget,
} from './core.js';

export interface PluginRunnerState {
  readonly target: PluginTargetInfo;
  readonly validInfo: PluginValidScopeInfo;
  readonly manageTarget: ResolvedManageTarget;
  readonly availablePlugins: readonly string[];
  readonly metadataById: Readonly<Record<string, PluginMetadata>>;
  readonly selectedPluginId: string | null;
  readonly activeTab: PluginRunnerTab;
  readonly runningPluginId: string | null;
  readonly results: readonly PluginResult[];
  readonly loadingCatalog: boolean;
  readonly errorMessage: string | null;
}

export type PluginRunnerListener = (state: PluginRunnerState) => void;

const MAX_RESULTS = 20;

/**
 * Headless reactive controller for `@webgme-viz/plugin-runner`.
 *
 * - Targets the active node by default (`targetPolicy: 'active-node'`), or the selected node
 *   with fallback to the active node when configured (`targetPolicy: 'selection-or-active'`).
 * - Exposes valid plugins for the active target, metadata loading, config validation, execution, and results.
 * - Bundles management of `validPlugins` on either the META concept or the instance (configurable via `PluginRunnerConfig`).
 */
export class PluginRunnerController {
  private client: GmeClientLike | null = null;
  private service: PluginServiceLike | null = null;
  private workspace: GmeWorkspaceStore | null = null;
  private config: PluginRunnerConfig = {};
  private targetInput: PluginTargetInput = {
    selectionNodeIds: [],
    selectionEdgeIds: [],
    activeObjectId: '',
  };
  private preferredManageTarget: PluginManageTarget | null = null;
  private availablePlugins: string[] = [];
  private metadataById: Record<string, PluginMetadata> = {};
  private selectedPluginId: string | null = null;
  private activeTab: PluginRunnerTab = 'run';
  private runningPluginId: string | null = null;
  private results: PluginResult[] = [];
  private loadingCatalog = false;
  private errorMessage: string | null = null;
  private readonly listeners = new Set<PluginRunnerListener>();

  getState(): PluginRunnerState {
    const target = resolvePluginTarget(this.targetInput, this.client, this.config);
    const filteredAvailable = filterPluginIdsByConfig(this.availablePlugins, this.config);
    const validInfo = inspectValidPlugins(
      target,
      this.client,
      filteredAvailable.length > 0 ? filteredAvailable : undefined,
      this.config,
    );
    const manageTarget = resolveManageTargetNode(target, this.preferredManageTarget, this.config);

    return {
      target,
      validInfo,
      manageTarget,
      availablePlugins: filteredAvailable,
      metadataById: this.metadataById,
      selectedPluginId: this.selectedPluginId,
      activeTab: this.activeTab,
      runningPluginId: this.runningPluginId,
      results: this.results,
      loadingCatalog: this.loadingCatalog,
      errorMessage: this.errorMessage,
    };
  }

  subscribe(listener: PluginRunnerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setConfig(config: PluginRunnerConfig): void {
    this.config = { ...config };
    if (this.activeTab === 'manage' && this.config.allowManageValidPlugins === false) {
      this.activeTab = 'run';
    }
    this.emit();
  }

  getConfig(): PluginRunnerConfig {
    return this.config;
  }

  setWorkspace(workspace: GmeWorkspaceStore | null): void {
    this.workspace = workspace;
  }

  setClient(client: GmeClientLike | null): void {
    this.client = client;
    this.emit();
  }

  setService(service: PluginServiceLike | null): void {
    this.service = service;
    this.availablePlugins = [];
    this.metadataById = {};
    this.errorMessage = null;
    this.emit();
  }

  getService(): PluginServiceLike | null {
    return this.service;
  }

  setTargetInput(input: PluginTargetInput): void {
    this.targetInput = {
      selectionNodeIds: [...input.selectionNodeIds],
      selectionEdgeIds: [...input.selectionEdgeIds],
      activeObjectId: input.activeObjectId,
    };
    this.emit();
  }

  setActiveTab(tab: PluginRunnerTab): void {
    if (tab === 'manage' && this.config.allowManageValidPlugins === false) return;
    this.activeTab = tab;
    this.emit();
  }

  setManageTarget(scope: PluginManageTarget): void {
    this.preferredManageTarget = scope;
    this.emit();
  }

  selectPlugin(pluginId: string | null): void {
    this.selectedPluginId = pluginId;
    this.errorMessage = null;
    this.emit();
  }

  refresh(): void {
    this.emit();
  }

  async refreshAvailablePlugins(): Promise<readonly string[]> {
    if (!this.service) return [];
    this.loadingCatalog = true;
    this.emit();
    try {
      const list = await this.service.listAvailablePlugins();
      this.availablePlugins = [...list];
      this.errorMessage = null;
      return filterPluginIdsByConfig(this.availablePlugins, this.config);
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
      return [];
    } finally {
      this.loadingCatalog = false;
      this.emit();
    }
  }

  async loadMetadata(pluginId: string): Promise<PluginMetadata> {
    if (this.metadataById[pluginId]) return this.metadataById[pluginId]!;
    if (!this.service) {
      const fallback: PluginMetadata = { id: pluginId, name: pluginId };
      this.metadataById = { ...this.metadataById, [pluginId]: fallback };
      return fallback;
    }
    const meta = await this.service.getPluginMetadata(pluginId);
    this.metadataById = { ...this.metadataById, [pluginId]: meta };
    this.emit();
    return meta;
  }

  /** Adds or removes `pluginId` on the currently resolved manage target (concept or instance). */
  toggleValidPlugin(pluginId: string, enabled?: boolean): boolean {
    if (!this.client) return false;
    const st = this.getState();
    if (!st.manageTarget.allowed || !st.manageTarget.writable || st.manageTarget.nodeId === null) {
      this.errorMessage = st.manageTarget.reason ?? 'Cannot modify valid plugins on this target.';
      this.emit();
      return false;
    }
    const currentList =
      st.manageTarget.scope === 'concept'
        ? st.validInfo.conceptPlugins
        : st.validInfo.instanceOwnPlugins ?? st.validInfo.effectivePlugins;
    const isCurrentlyPresent = currentList.includes(pluginId);
    const shouldEnable = enabled !== undefined ? enabled : !isCurrentlyPresent;

    if (shouldEnable) {
      addValidPlugin(this.client, st.manageTarget.nodeId, pluginId);
    } else {
      removeValidPlugin(this.client, st.manageTarget.nodeId, pluginId);
    }
    this.errorMessage = null;
    this.emit();
    return true;
  }

  /** Resets an instance's own `validPlugins` override back to inheriting from its concept. */
  resetInstanceOverride(): boolean {
    if (!this.client) return false;
    const st = this.getState();
    if (!st.manageTarget.allowed || st.target.isSameAsConcept || st.target.instanceReadOnly) {
      return false;
    }
    resetInstanceValidPlugins(this.client, st.target.targetNodeId);
    this.errorMessage = null;
    this.emit();
    return true;
  }

  async runPlugin(
    pluginId: string,
    pluginConfig?: Record<string, unknown>,
    preferredSide?: PluginExecutionSide,
  ): Promise<PluginResult | null> {
    if (!this.service) {
      this.errorMessage = 'No plugin service is configured.';
      this.emit();
      return null;
    }
    const st = this.getState();
    const metadata = await this.loadMetadata(pluginId);

    const projectReadOnly = Boolean(
      this.client?.isProjectReadOnly?.() || this.client?.isCommitReadOnly?.(),
    );
    if (metadata.writeAccessRequired && projectReadOnly) {
      this.errorMessage = `Plugin '${metadata.name}' requires write access.`;
      this.emit();
      return null;
    }

    if (pluginConfig) {
      const errs = validatePluginConfig(metadata, pluginConfig);
      const firstErr = Object.entries(errs)[0];
      if (firstErr) {
        this.errorMessage = `${firstErr[0]}: ${firstErr[1]}`;
        this.emit();
        return null;
      }
    }

    const side = resolveExecutionSide(
      metadata,
      preferredSide ?? this.config.defaultExecutionSide ?? 'auto',
      this.service.capabilities,
    );
    if (!side) {
      this.errorMessage = `Plugin '${metadata.name}' cannot run in this environment.`;
      this.emit();
      return null;
    }

    this.runningPluginId = pluginId;
    this.errorMessage = null;
    this.emit();

    try {
      const result = await this.service.runPlugin({
        pluginId,
        activeNodeId: st.target.targetNodeId,
        activeSelection: st.target.activeSelection,
        pluginConfig,
        executionSide: side,
      });
      this.results = [result, ...this.results].slice(0, MAX_RESULTS);
      this.activeTab = 'results';
      this.workspace?.pushNotification({
        message: result.success
          ? `Plugin '${result.pluginName}' succeeded.`
          : `Plugin '${result.pluginName}' failed${result.error ? `: ${result.error}` : '.'}`,
        severity: result.success ? 'success' : 'error',
        source: 'plugin',
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.errorMessage = message;
      this.workspace?.pushNotification({
        message: `Plugin '${metadata.name}' failed: ${message}`,
        severity: 'error',
        source: 'plugin',
      });
      return null;
    } finally {
      this.runningPluginId = null;
      this.emit();
    }
  }

  clearResults(): void {
    this.results = [];
    this.emit();
  }

  /**
   * Builds the toolbar button(s) for the current selection/context node:
   * - Always exposes the primary `'plugin-runner:open'` button (`Plugins` + valid count badge + target tooltip)
   *   which bundles running valid plugins AND managing valid plugins for the active target.
   * - Optionally adds inline quick-run buttons when `config.showInlineRunButtons` is enabled.
   */
  buildToolbarItems(onOpen: (tab?: PluginRunnerTab, pluginId?: string) => void): ToolbarButtonItemLike[] {
    const st = this.getState();
    const count = st.validInfo.effectivePlugins.length;
    const scopeHint = st.target.source === 'selection' ? 'selected' : 'context';
    const items: ToolbarButtonItemLike[] = [
      {
        id: 'plugin-runner:open',
        kind: 'button',
        label: st.runningPluginId ? `Running ${st.runningPluginId}...` : 'Plugins',
        badgeText: count > 0 ? String(count) : undefined,
        group: 'plugins',
        active: Boolean(st.runningPluginId),
        title: `Plugins for ${st.target.targetName} (${scopeHint}) — run or manage valid plugins`,
        onClick: () => {
          const defaultTab: PluginRunnerTab =
            count === 0 && this.config.allowManageValidPlugins !== false ? 'manage' : 'run';
          onOpen(defaultTab);
        },
      },
    ];

    if (this.config.showInlineRunButtons && count > 0) {
      const max = this.config.maxInlineRunButtons ?? 3;
      for (const pluginId of st.validInfo.effectivePlugins.slice(0, max)) {
        const meta = st.metadataById[pluginId];
        items.push({
          id: `plugin-runner:run:${pluginId}`,
          kind: 'button',
          label: meta?.name ?? pluginId,
          group: 'plugins',
          disabled: Boolean(st.runningPluginId),
          title: `Configure & run ${meta?.name ?? pluginId} on ${st.target.targetName}`,
          onClick: () => onOpen('run', pluginId),
        });
      }
    }

    return items;
  }

  private emit(): void {
    const st = this.getState();
    for (const l of this.listeners) l(st);
  }
}

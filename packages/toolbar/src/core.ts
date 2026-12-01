import type { WebGMEVisualizer } from '@webgme-viz/visualizer';

export type ToolbarMode = 'inplace' | 'popup';

export type ToolbarItemKind = 'button' | 'dropdown' | 'switch' | 'badge' | 'search';

export type ToolbarBadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface ToolbarOption {
  readonly value: string;
  readonly label: string;
}

interface ToolbarItemBase {
  readonly id: string;
  readonly kind: ToolbarItemKind;
  readonly label?: string;
  readonly title?: string;
  readonly group?: string;
  readonly disabled?: boolean;
  /** Optional contributor source ID (populated automatically by ToolbarRegistry) */
  readonly sourceId?: string;
}

export interface ToolbarButtonItem extends ToolbarItemBase {
  readonly kind: 'button';
  readonly label: string;
  readonly active?: boolean;
  readonly badgeText?: string;
  readonly variant?: 'default' | 'primary' | 'danger';
  readonly onClick: () => void | Promise<void>;
}

export interface ToolbarDropdownItem extends ToolbarItemBase {
  readonly kind: 'dropdown';
  readonly value: string;
  readonly options: readonly ToolbarOption[];
  readonly onChange: (value: string) => void | Promise<void>;
}

export interface ToolbarSwitchItem extends ToolbarItemBase {
  readonly kind: 'switch';
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void | Promise<void>;
}

export interface ToolbarBadgeItem extends ToolbarItemBase {
  readonly kind: 'badge';
  readonly text: string;
  readonly tone?: ToolbarBadgeTone;
}

export interface ToolbarSearchItem extends ToolbarItemBase {
  readonly kind: 'search';
  readonly value?: string;
  readonly placeholder?: string;
  readonly onInput: (value: string) => void;
}

export type ToolbarItemDescriptor =
  | ToolbarButtonItem
  | ToolbarDropdownItem
  | ToolbarSwitchItem
  | ToolbarBadgeItem
  | ToolbarSearchItem;

/**
 * Integrator-level toolbar configuration. Components freely contribute functions
 * when active; the integrator decides which functions/sources/kinds to expose.
 */
export interface ToolbarConfig {
  /** Whitelist of item IDs to include */
  readonly allowedIds?: readonly string[];
  /** Blacklist of item IDs to hide */
  readonly hiddenIds?: readonly string[];
  /** Whitelist of contributor source IDs */
  readonly allowedSources?: readonly string[];
  /** Blacklist of contributor source IDs */
  readonly hiddenSources?: readonly string[];
  /** Blacklist specific item kinds (e.g. `['badge']`) */
  readonly hiddenKinds?: readonly ToolbarItemKind[];
  /** Optional explicit ordering of item IDs (unlisted items follow in source priority order) */
  readonly order?: readonly string[];
}

interface RegisteredSource {
  readonly sourceId: string;
  priority: number;
  active: boolean;
  items: ToolbarItemDescriptor[];
}

export interface RegisterSourceOptions {
  /** Whether the contributor is initially active (default `true`) */
  readonly active?: boolean;
  /** Lower priority appears first on the toolbar (default `100`) */
  readonly priority?: number;
}

/**
 * Central Toolbar Registry with a global API:
 * - Any active component (e.g. ModelEditor, MetaEditor, ObjectBrowser) dedicates
 *   buttons, dropdowns, switches, badges, or search inputs to the toolbar.
 * - Hidden non-visual "global function houses" (e.g. Search, Plugin Executor,
 *   Export) register permanently active global items.
 * - Integrators configure visibility and ordering centrally via `configure(...)`
 *   (or per-`<gme-toolbar>` override), without components restricting themselves.
 */
export class ToolbarRegistry {
  private readonly sources = new Map<string, RegisteredSource>();
  private readonly listeners = new Set<() => void>();
  private config: ToolbarConfig = {};

  registerSource(
    sourceId: string,
    items: readonly ToolbarItemDescriptor[],
    options: RegisterSourceOptions = {},
  ): () => void {
    this.sources.set(sourceId, {
      sourceId,
      priority: options.priority ?? 100,
      active: options.active ?? true,
      items: items.map((item) => ({ ...item, sourceId })),
    });
    this.emit();
    return () => this.unregisterSource(sourceId);
  }

  updateSource(sourceId: string, items: readonly ToolbarItemDescriptor[]): void {
    const existing = this.sources.get(sourceId);
    if (!existing) {
      this.registerSource(sourceId, items);
      return;
    }
    existing.items = items.map((item) => ({ ...item, sourceId }));
    this.emit();
  }

  setSourceActive(sourceId: string, active: boolean): void {
    const existing = this.sources.get(sourceId);
    if (!existing || existing.active === active) return;
    existing.active = active;
    this.emit();
  }

  isSourceActive(sourceId: string): boolean {
    return this.sources.get(sourceId)?.active ?? false;
  }

  unregisterSource(sourceId: string): void {
    if (this.sources.delete(sourceId)) {
      this.emit();
    }
  }

  configure(config: ToolbarConfig): void {
    this.config = { ...config };
    this.emit();
  }

  getConfig(): ToolbarConfig {
    return { ...this.config };
  }

  /**
   * Resolves all visible items from active contributors, filtered by registry
   * config AND optional per-toolbar instance config override.
   */
  getVisibleItems(instanceConfig?: ToolbarConfig): ToolbarItemDescriptor[] {
    const orderedSources = Array.from(this.sources.values())
      .filter((s) => s.active)
      .sort((a, b) => a.priority - b.priority || a.sourceId.localeCompare(b.sourceId));

    const applyFilter = (items: ToolbarItemDescriptor[], cfg: ToolbarConfig): ToolbarItemDescriptor[] => {
      const allowedIds = cfg.allowedIds ? new Set(cfg.allowedIds) : null;
      const hiddenIds = new Set(cfg.hiddenIds ?? []);
      const allowedSources = cfg.allowedSources ? new Set(cfg.allowedSources) : null;
      const hiddenSources = new Set(cfg.hiddenSources ?? []);
      const hiddenKinds = new Set(cfg.hiddenKinds ?? []);

      let filtered = items.filter((item) => {
        if (allowedIds && !allowedIds.has(item.id)) return false;
        if (hiddenIds.has(item.id)) return false;
        if (allowedSources && (!item.sourceId || !allowedSources.has(item.sourceId))) return false;
        if (item.sourceId && hiddenSources.has(item.sourceId)) return false;
        if (hiddenKinds.has(item.kind)) return false;
        return true;
      });

      if (cfg.order && cfg.order.length > 0) {
        const rank = new Map(cfg.order.map((id, idx) => [id, idx]));
        filtered = [...filtered].sort((a, b) => {
          const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
          const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
          return ra - rb;
        });
      }
      return filtered;
    };

    const rawItems: ToolbarItemDescriptor[] = [];
    for (const src of orderedSources) {
      rawItems.push(...src.items);
    }

    const afterGlobal = applyFilter(rawItems, this.config);
    return instanceConfig ? applyFilter(afterGlobal, instanceConfig) : afterGlobal;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  clear(): void {
    this.sources.clear();
    this.config = {};
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

let globalToolbarRegistry: ToolbarRegistry | null = null;

/** Returns the shared global `ToolbarRegistry` singleton used by `<gme-toolbar>` by default. */
export function getGlobalToolbarRegistry(): ToolbarRegistry {
  if (!globalToolbarRegistry) {
    globalToolbarRegistry = new ToolbarRegistry();
  }
  return globalToolbarRegistry;
}

/**
 * Registers a hidden non-visual global function house (e.g. Search, Plugin Executor,
 * Export, Project Map toggle) into a `ToolbarRegistry`.
 */
export function createGlobalFunctionHouse(
  registry: ToolbarRegistry,
  sourceId: string,
  items: readonly ToolbarItemDescriptor[],
  options: RegisterSourceOptions = {},
): {
  update: (nextItems: readonly ToolbarItemDescriptor[]) => void;
  setActive: (active: boolean) => void;
  dispose: () => void;
} {
  const dispose = registry.registerSource(sourceId, items, {
    active: options.active ?? true,
    priority: options.priority ?? 50,
  });
  return {
    update: (nextItems) => registry.updateSource(sourceId, nextItems),
    setActive: (active) => registry.setSourceActive(sourceId, active),
    dispose,
  };
}

/**
 * Bridges a `WebGMEVisualizer`'s active flavor `'toolbar'` actions into a central
 * `ToolbarRegistry`, refreshing automatically on scene/selection updates.
 */
export function bindVisualizerToToolbar(
  visualizer: WebGMEVisualizer,
  registry: ToolbarRegistry = getGlobalToolbarRegistry(),
  sourceId = 'visualizer:active-flavor',
  options: RegisterSourceOptions = { priority: 20 },
): { refresh: () => void; dispose: () => void } {
  const buildItems = (): ToolbarItemDescriptor[] => {
    const ctx = visualizer.getContext();
    const client = visualizer.getClient();
    return visualizer.getActions('toolbar').map((act): ToolbarItemDescriptor => {
      if (act.toolbarOptions) {
        return {
          id: act.id,
          kind: 'dropdown',
          label: visualizer.resolveActionLabel(act),
          group: act.group ?? 'flavor',
          disabled: !visualizer.isActionEnabled(act),
          value: act.toolbarValue?.(ctx, client) ?? '',
          options: [...act.toolbarOptions(ctx, client)],
          onChange: async (value: string) => {
            await visualizer.invokeAction(act.id, { payload: value });
            refresh();
          },
        };
      }
      return {
        id: act.id,
        kind: 'button',
        label: visualizer.resolveActionLabel(act),
        group: act.group ?? 'flavor',
        active: Boolean(act.isActive?.(ctx)),
        disabled: !visualizer.isActionEnabled(act),
        onClick: async () => {
          await visualizer.invokeAction(act.id);
          refresh();
        },
      };
    });
  };

  const refresh = () => {
    registry.updateSource(sourceId, buildItems());
  };

  const unregister = registry.registerSource(sourceId, buildItems(), options);
  const unsubScene = visualizer.engine.on('sceneChange', refresh);
  const unsubSel = visualizer.engine.on('selectionChange', refresh);

  return {
    refresh,
    dispose: () => {
      unsubScene();
      unsubSel();
      unregister();
    },
  };
}

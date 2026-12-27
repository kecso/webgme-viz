import type { ToolbarDisplayMode, WebGMEVisualizer } from '@webgme-viz/visualizer';

export type { ToolbarDisplayMode };

export type ToolbarMode = 'inplace' | 'popup';

export type ToolbarPlacement = 'toolbar' | 'footer';

export type ToolbarSurfacePlacement = ToolbarPlacement | 'all';

export type ToolbarAlignment = 'start' | 'end';

export type ToolbarItemKind = 'button' | 'dropdown' | 'switch' | 'badge' | 'search';

export type ToolbarBadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface ToolbarOption {
  readonly value: string;
  readonly label: string;
}

/**
 * Configurable brand / logo shown at the start of an inline `<gme-toolbar>`.
 * Consumers replace the default WebGME logo by passing `brand` in `ToolbarConfig`
 * (or setting `brand: false` to hide it).
 */
export interface ToolbarBrandConfig {
  /** Image URL (e.g. `"/brand-logo.svg"`) rendered as an `<img>` inside the brand slot. */
  readonly logoUrl?: string;
  /** Inline SVG markup rendered inside the brand slot when `logoUrl` is not set. */
  readonly logoSvg?: string;
  /** Tooltip and accessible label for the brand mark. */
  readonly title?: string;
  /** Optional short text label rendered alongside the logo mark. */
  readonly text?: string;
  /** Optional navigation link when clicking the logo. */
  readonly href?: string;
  /** Optional click handler when clicking the logo (used if `href` is not set). */
  readonly onClick?: () => void;
  /** Target logo height in CSS pixels (default `22`). */
  readonly height?: number;
}

export const DEFAULT_WEBGME_BRAND: ToolbarBrandConfig = {
  title: 'WebGME',
  text: 'WebGME',
  height: 22,
  logoSvg:
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<rect x="2.5" y="2.5" width="7" height="7" rx="1.5" fill="#2563eb"/>' +
    '<rect x="14.5" y="2.5" width="7" height="7" rx="1.5" fill="#0ea5e9"/>' +
    '<rect x="8.5" y="14.5" width="7" height="7" rx="1.5" fill="#1d4ed8"/>' +
    '<path d="M9.5 6h5M6 9.5l4.5 5M18 9.5l-4.5 5" fill="none" stroke="#475569" stroke-width="1.8" stroke-linecap="round"/>' +
    '</svg>',
};

interface ToolbarItemBase {
  readonly id: string;
  readonly kind: ToolbarItemKind;
  readonly label?: string;
  /** Optional inline SVG markup (`<svg ...>...</svg>`) or short symbol rendered as an icon. */
  readonly icon?: string;
  /** Controls icon vs. text presentation (`'icon-only'`, `'icon-text'`, `'text'`). */
  readonly displayMode?: ToolbarDisplayMode;
  readonly title?: string;
  readonly group?: string;
  readonly disabled?: boolean;
  /**
   * Target bar surface: `'toolbar'` (top bar) or `'footer'` (bottom status bar).
   * When omitted, `kind: 'badge'` defaults to `'footer'` and all other kinds default to `'toolbar'`.
   */
  readonly placement?: ToolbarPlacement;
  /** Optional alignment within the bar (`'start'` left, `'end'` right). */
  readonly align?: ToolbarAlignment;
  /** Optional contributor source ID (populated automatically by ToolbarRegistry) */
  readonly sourceId?: string;
}

export interface ToolbarButtonItem extends ToolbarItemBase {
  readonly kind: 'button';
  readonly label: string;
  readonly active?: boolean;
  readonly badgeText?: string;
  readonly variant?: 'default' | 'primary' | 'danger' | 'primary-solid' | 'danger-solid';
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

export interface ToolbarBadgeSegment {
  readonly id?: string;
  readonly text: string;
  readonly iconUrl?: string;
  readonly iconSvg?: string;
  /** Optional CSS background color behind the icon chip (e.g. `#1c1c1c` for light/gold-on-dark marks). */
  readonly iconBg?: string;
  readonly href?: string;
  readonly target?: string;
  readonly title?: string;
}

export interface ToolbarBadgeItem extends ToolbarItemBase {
  readonly kind: 'badge';
  readonly text: string;
  readonly tone?: ToolbarBadgeTone;
  readonly segments?: readonly ToolbarBadgeSegment[];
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
 * Resolves the effective surface placement of a toolbar item:
 * explicit `item.placement` > `sourcePlacement` > default (`'footer'` for `'badge'`, `'toolbar'` otherwise).
 */
export function resolveToolbarItemPlacement(
  item: Pick<ToolbarItemDescriptor, 'kind' | 'placement'>,
  sourcePlacement?: ToolbarPlacement,
): ToolbarPlacement {
  if (item.placement) return item.placement;
  if (sourcePlacement) return sourcePlacement;
  return item.kind === 'badge' ? 'footer' : 'toolbar';
}

/**
 * Resolves the effective display mode for a toolbar item:
 * `item.displayMode` > `instanceConfig.displayMode` > `globalConfig.displayMode` > `'text'`.
 * Falls back to `'text'` if `'icon-only'` is requested without an `icon`.
 */
export function resolveToolbarItemDisplayMode(
  item: Pick<ToolbarItemDescriptor, 'icon' | 'displayMode'>,
  globalConfig?: ToolbarConfig,
  instanceConfig?: ToolbarConfig,
): ToolbarDisplayMode {
  const mode = item.displayMode ?? instanceConfig?.displayMode ?? globalConfig?.displayMode ?? 'text';
  if (mode === 'icon-only' && !item.icon) return 'text';
  return mode;
}

/**
 * Resolves the tooltip string for a toolbar item. Ensures `'icon-only'` items
 * expose their `label` as a tooltip when no explicit `title` is supplied.
 */
export function resolveToolbarItemTooltip(
  item: Pick<ToolbarItemDescriptor, 'label' | 'title'>,
  mode: ToolbarDisplayMode,
): string | undefined {
  if (item.title !== undefined) return item.title;
  return mode === 'icon-only' ? item.label : undefined;
}

/**
 * Resolves the effective brand/logo configuration for a toolbar:
 * `instanceConfig.brand` > `globalConfig.brand` > `DEFAULT_WEBGME_BRAND`.
 * Pass `false` or `null` to suppress the brand slot.
 */
export function resolveToolbarBrand(
  globalConfig?: ToolbarConfig,
  instanceConfig?: ToolbarConfig,
): ToolbarBrandConfig | null {
  const raw =
    instanceConfig && 'brand' in instanceConfig
      ? instanceConfig.brand
      : globalConfig?.brand;
  if (raw === false || raw === null) return null;
  if (raw === undefined || raw === true) return DEFAULT_WEBGME_BRAND;
  return {
    title: raw.title ?? DEFAULT_WEBGME_BRAND.title,
    height: raw.height ?? DEFAULT_WEBGME_BRAND.height,
    ...raw,
  };
}

/**
 * Integrator-level toolbar configuration. Components freely contribute functions
 * when active; the integrator decides which functions/sources/kinds/placements to expose.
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
  /** Whitelist of placements to render (e.g. `['toolbar']` or `['footer']`) */
  readonly allowedPlacements?: readonly ToolbarPlacement[];
  /** Blacklist of placements to hide */
  readonly hiddenPlacements?: readonly ToolbarPlacement[];
  /** Optional explicit ordering of item IDs (unlisted items follow in source priority order) */
  readonly order?: readonly string[];
  /** Default icon/text display mode for items that do not override `displayMode`. */
  readonly displayMode?: ToolbarDisplayMode;
  /** Optional brand / logo configuration replacing the default WebGME emblem (or `false` to hide). */
  readonly brand?: ToolbarBrandConfig | boolean | null;
}

interface RegisteredSource {
  readonly sourceId: string;
  priority: number;
  active: boolean;
  placement?: ToolbarPlacement;
  items: ToolbarItemDescriptor[];
}

export interface RegisterSourceOptions {
  /** Whether the contributor is initially active (default `true`) */
  readonly active?: boolean;
  /** Lower priority appears first on the toolbar (default `100`) */
  readonly priority?: number;
  /** Optional default placement for items in this source that do not specify `item.placement` */
  readonly placement?: ToolbarPlacement;
}

/**
 * Central Toolbar Registry with a global API:
 * - Any active component (e.g. ModelEditor, MetaEditor, ObjectBrowser) dedicates
 *   buttons, dropdowns, switches, badges, or search inputs to the toolbar or footer.
 * - Status badges (`kind: 'badge'`) route to `'footer'` (`<gme-footer>`) by default.
 * - Hidden non-visual "global function houses" (e.g. Search, Plugin Executor,
 *   Export, Live Client Status) register permanently active global items.
 * - Integrators configure visibility and ordering centrally via `configure(...)`
 *   (or per-`<gme-toolbar>` / `<gme-footer>` override), without components restricting themselves.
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
    const sourcePlacement = options.placement;
    this.sources.set(sourceId, {
      sourceId,
      priority: options.priority ?? 100,
      active: options.active ?? true,
      placement: sourcePlacement,
      items: items.map((item) => ({
        ...item,
        sourceId,
        placement: resolveToolbarItemPlacement(item, sourcePlacement),
      })),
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
    existing.items = items.map((item) => ({
      ...item,
      sourceId,
      placement: resolveToolbarItemPlacement(item, existing.placement),
    }));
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
   * config AND optional per-toolbar/footer instance config override.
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
      const allowedPlacements = cfg.allowedPlacements ? new Set(cfg.allowedPlacements) : null;
      const hiddenPlacements = new Set(cfg.hiddenPlacements ?? []);

      let filtered = items.filter((item) => {
        if (allowedIds && !allowedIds.has(item.id)) return false;
        if (hiddenIds.has(item.id)) return false;
        if (allowedSources && (!item.sourceId || !allowedSources.has(item.sourceId))) return false;
        if (item.sourceId && hiddenSources.has(item.sourceId)) return false;
        if (hiddenKinds.has(item.kind)) return false;
        const placement = resolveToolbarItemPlacement(item);
        if (allowedPlacements && !allowedPlacements.has(placement)) return false;
        if (hiddenPlacements.has(placement)) return false;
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
    placement: options.placement,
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
  const resolveActiveTargetOpts = (): { nodeId?: string } | undefined => {
    const activeObjectId = visualizer.getContext().activeObjectId;
    if (activeObjectId !== null && activeObjectId !== undefined) {
      return { nodeId: activeObjectId };
    }
    return undefined;
  };

  const resolveActionTargetOpts = (
    toolbarTarget?: 'active-node' | 'selection-or-active',
  ): { nodeId?: string; edgeId?: string } | undefined => {
    if (toolbarTarget === 'selection-or-active') {
      const sel = visualizer.engine.getSelection();
      if (sel.nodeIds[0] !== undefined) return { nodeId: sel.nodeIds[0] };
      if (sel.edgeIds[0] !== undefined) return { edgeId: sel.edgeIds[0] };
    }
    return resolveActiveTargetOpts();
  };

  const buildItems = (): ToolbarItemDescriptor[] => {
    const ctx = visualizer.getContext();
    const client = visualizer.getClient();
    const activeTargetOpts = resolveActiveTargetOpts();
    // Which elements are shown on the toolbar always follows the active node
    return visualizer.getActions('toolbar', activeTargetOpts).map((act): ToolbarItemDescriptor => {
      const itemTargetOpts = resolveActionTargetOpts(act.toolbarTarget);
      if (act.toolbarOptions) {
        return {
          id: act.id,
          kind: 'dropdown',
          label: visualizer.resolveActionLabel(act, itemTargetOpts),
          group: act.group ?? 'flavor',
          disabled: !visualizer.isActionEnabled(act, itemTargetOpts),
          value: act.toolbarValue?.(ctx, client) ?? '',
          options: [...act.toolbarOptions(ctx, client)],
          onChange: async (value: string) => {
            await visualizer.invokeAction(act.id, {
              ...resolveActionTargetOpts(act.toolbarTarget),
              payload: value,
            });
            refresh();
          },
        };
      }
      return {
        id: act.id,
        kind: 'button',
        label: visualizer.resolveActionLabel(act, itemTargetOpts),
        group: act.group ?? 'flavor',
        active: Boolean(act.isActive?.(ctx)),
        disabled: !visualizer.isActionEnabled(act, itemTargetOpts),
        onClick: async () => {
          await visualizer.invokeAction(act.id, resolveActionTargetOpts(act.toolbarTarget));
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

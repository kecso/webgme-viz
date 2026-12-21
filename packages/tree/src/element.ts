import { dragSession, writeDragPayload } from '@webgme-viz/diagram-core';
import {
  GME_WORKSPACE_CONTEXT,
  canAutoFocusOnHover,
  requestContext,
  type GmeClientLike,
  type GmeWorkspaceStore,
  type WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import {
  collectAncestorIds,
  collectExpandableIds,
  filterTree,
  filterTreeByDiffStatus,
  flattenTree,
  hasTreeDiffAnnotations,
  type TreeDiffFilterMode,
  type TreeFlavor,
  type TreeMode,
  type TreeNode,
} from './core.js';
import {
  INHERITANCE_BROWSER_FLAVOR_ID,
  OBJECT_BROWSER_FLAVOR_ID,
  POINTER_TARGET_FLAVOR_ID,
  resolveTreeFlavor,
  type BuiltinTreeFlavorId,
} from './flavors/index.js';

/** How long after the last scene change the tree is built again. */
const SCENE_RENDER_DELAY_MS = 120;

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

export interface TreePickResult {
  readonly confirmed: boolean;
  readonly nodeId: string | null;
}

export interface TreePickerOptions<TConfig = Record<string, unknown>> {
  /** Override flavor for this picker session (defaults to `'pointer-target'` or current flavor). */
  readonly flavor?: BuiltinTreeFlavorId | TreeFlavor<TConfig, any>;
  /** Flavor config passed for this picker session. */
  readonly config?: TConfig;
  /** Optional header title override. */
  readonly title?: string;
  /** Initial highlighted / pre-selected target node ID. */
  readonly initialSelectedId?: string | null;
  /** Show a "Clear" button that resolves with `{ confirmed: true, nodeId: null }` (default `true`). */
  readonly allowClear?: boolean;
  /** Confirm button label (default `'Select'`). */
  readonly confirmLabel?: string;
  /** Clear button label (default `'Clear'`). */
  readonly clearLabel?: string;
}

/**
 * Generic flavor-based WebGME Tree component (`<gme-tree>`).
 *
 * Built-in flavors:
 * - `flavor="object-browser"` — Containment / Project Map / Context Navigator
 * - `flavor="inheritance-browser"` — Inheritance hierarchy (`base` → derived types & instances)
 * - `flavor="pointer-target"` — Pointer target selector (used by `<gme-property-editor>`)
 *
 * Also accepts any custom `TreeFlavor` object via the `.flavor` JS property.
 */
export class GmeTreeElement<
  TConfig extends object = Record<string, unknown>,
  TMeta = Record<string, unknown>,
> extends BaseHTMLElement {
  static observedAttributes = ['mode', 'flavor', 'title', 'auto-focus'];

  protected client: GmeClientLike | null = null;
  protected visualizer: WebGMEVisualizer | null = null;
  private unsubs: Array<() => void> = [];
  protected _mode: TreeMode = 'panel';
  protected _flavor: TreeFlavor<TConfig, TMeta>;
  protected _config: TConfig = {} as TConfig;
  private showHiddenInternalsOverride: boolean | null = null;
  private _autoFocusOnHover: boolean | null = null;
  private _titleOverride: string | null = null;
  private expandedIds = new Set<string>();
  private expandedInitialized = false;
  private query = '';
  private diffFilter: TreeDiffFilterMode = 'all';
  private isOpen = false;
  private selectedId: string | null = null;
  private highlightedIds = new Set<string>();
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;

  // Picker modal session state
  private pickerActive = false;
  private pickerAllowClear = true;
  private pickerConfirmLabel = 'Select';
  private pickerClearLabel = 'Clear';
  private pickerTitleOverride: string | null = null;
  private pickerFlavorOverride: TreeFlavor<any, any> | null = null;
  private pickerConfigOverride: Record<string, unknown> | null = null;
  private pickerResolve: ((res: TreePickResult) => void) | null = null;

  private workspace: GmeWorkspaceStore | null = null;
  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubWorkspaceToolbar: (() => void) | null = null;

  private readonly backdropEl: HTMLDivElement;
  private readonly panelEl: HTMLDivElement;

  constructor() {
    super();
    this._mode = this.getDefaultMode();
    this._flavor = resolveTreeFlavor(this.getDefaultFlavor()) as TreeFlavor<TConfig, TMeta>;
    const shadow = this.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          display: block;
          font-family: var(--gme-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
          color: #0f172a;
          font-size: 12px;
          box-sizing: border-box;
        }
        :host([mode="popup"]) {
          position: absolute;
          inset: 0;
          z-index: 46;
          pointer-events: none;
        }
        .tr-backdrop {
          width: 100%;
          height: 100%;
          display: flex;
          flex-direction: column;
        }
        :host([mode="popup"]) .tr-backdrop {
          display: none;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.42);
          padding: 16px;
          box-sizing: border-box;
          pointer-events: auto;
        }
        :host([mode="popup"]) .tr-backdrop.open { display: flex; }
        .tr-panel {
          display: flex;
          flex-direction: column;
          background: #ffffff;
          height: 100%;
          overflow: hidden;
        }
        :host([mode="popup"]) .tr-panel {
          width: min(460px, 100%);
          max-height: 80vh;
          height: auto;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          box-shadow: 0 18px 40px rgba(15, 23, 42, 0.28);
        }
        .tr-header {
          padding: 9px 12px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .tr-title {
          font-size: 12px;
          font-weight: 700;
          color: #0f172a;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .tr-header-actions {
          display: flex;
          align-items: center;
          gap: 4px;
          flex-shrink: 0;
        }
        .tr-icon-btn {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #475569;
          border-radius: 4px;
          min-width: 22px;
          height: 22px;
          padding: 0 5px;
          cursor: pointer;
          font-size: 11px;
          line-height: 1;
        }
        .tr-icon-btn:hover { background: #f1f5f9; color: #0f172a; }
        .tr-icon-btn.active { background: #dbeafe; border-color: #2563eb; color: #1d4ed8; font-weight: 700; }
        .tr-search {
          padding: 8px 10px;
          border-bottom: 1px solid #e2e8f0;
        }
        .tr-search input {
          width: 100%;
          box-sizing: border-box;
          font-size: 12px;
          padding: 5px 8px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
        }
        .tr-tree {
          flex: 1;
          overflow-y: auto;
          padding: 6px 8px 10px;
          min-height: 120px;
          outline: none;
        }
        .tr-row {
          display: flex;
          align-items: center;
          gap: 5px;
          padding: 4px 6px;
          border-radius: 4px;
          cursor: pointer;
          user-select: none;
        }
        .tr-row:hover { background: #f1f5f9; }
        .tr-row.selected { background: #dbeafe; color: #1e40af; font-weight: 600; }
        .tr-row.usage-highlight { background: #fef3c7; outline: 1px solid #f59e0b; outline-offset: -1px; font-weight: 600; }
        .tr-row.usage-highlight.selected { background: #fde68a; }
        .tr-row.active-obj { outline: 1px solid #93c5fd; }
        .tr-row.is-ghost .tr-name { opacity: 0.65; text-decoration: line-through; color: #b91c1c; }
        .tr-row.hl-focus { outline: 2px solid #2563eb; background: #eff6ff; }
        .tr-row.hl-conflicted { outline: 1.5px solid #dc2626; background: #fef2f2; }
        .tr-row.hl-soft-warning { outline: 1.5px solid #d97706; background: #fffbeb; }
        .tr-row.hl-cascade-drop { outline: 1.5px dashed #ea580c; background: #fff7ed; }
        .tr-row.hl-cascade-resolve { outline: 1.5px solid #16a34a; background: #f0fdf4; }
        .tr-row.hl-added { outline: 1.5px solid #16a34a; }
        .tr-row.hl-modified { outline: 1.5px solid #0284c7; }
        .tr-row.hl-moved { outline: 1.5px dashed #0891b2; }
        .tr-row.hl-deleted { outline: 1.5px dashed #dc2626; }
        .tr-row.disabled {
          color: #94a3b8;
          cursor: default;
        }
        .tr-row.disabled:hover { background: transparent; }
        .tr-diff-filters {
          display: flex;
          gap: 4px;
          padding: 6px 10px 0;
        }
        .tr-filter-chip {
          font-size: 10px;
          font-weight: 600;
          padding: 2px 7px;
          border-radius: 999px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #475569;
          cursor: pointer;
        }
        .tr-filter-chip.active {
          background: #1e293b;
          border-color: #1e293b;
          color: #ffffff;
        }
        .tr-twist {
          width: 20px;
          height: 20px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          font-size: 15px;
          line-height: 1;
          border-radius: 3px;
          flex-shrink: 0;
        }
        .tr-twist.is-composite {
          color: #1e293b;
          font-weight: 700;
          cursor: pointer;
        }
        .tr-twist.is-composite:hover {
          background: #e2e8f0;
          color: #0f172a;
        }
        .tr-twist.is-leaf {
          font-size: 11px;
          color: #94a3b8;
          cursor: default;
        }
        .tr-label-wrap {
          flex: 1;
          min-width: 0;
          display: flex;
          align-items: baseline;
          gap: 6px;
          overflow: hidden;
        }
        .tr-name {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .tr-subtitle {
          font-size: 10px;
          color: #94a3b8;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          flex-shrink: 1;
        }
        .tr-badge {
          font-size: 10px;
          padding: 1px 5px;
          border-radius: 3px;
          flex-shrink: 0;
          background: #f1f5f9;
          color: #64748b;
        }
        .tr-badge.tone-info { background: #e0f2fe; color: #0369a1; }
        .tr-badge.tone-accent { background: #dbeafe; color: #1d4ed8; font-weight: 600; }
        .tr-badge.tone-success { background: #dcfce7; color: #15803d; font-weight: 700; }
        .tr-badge.tone-warning { background: #fef3c7; color: #b45309; font-weight: 700; }
        .tr-badge.tone-danger { background: #fee2e2; color: #b91c1c; font-weight: 700; }
        .tr-badge.tone-muted { background: #f8fafc; color: #94a3b8; border: 1px solid #e2e8f0; }
        .tr-count { font-size: 10px; color: #94a3b8; flex-shrink: 0; }
        .tr-empty { padding: 20px 10px; text-align: center; color: #94a3b8; font-size: 12px; }
        .tr-footer {
          padding: 8px 12px;
          border-top: 1px solid #e2e8f0;
          background: #f8fafc;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .tr-footer-right {
          display: flex;
          align-items: center;
          gap: 6px;
          margin-left: auto;
        }
        .tr-btn {
          font-size: 11px;
          font-weight: 600;
          padding: 5px 10px;
          border-radius: 4px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #334155;
          cursor: pointer;
        }
        .tr-btn:hover:not(:disabled) { background: #f1f5f9; }
        .tr-btn.primary {
          border-color: #2563eb;
          background: #2563eb;
          color: #ffffff;
        }
        .tr-btn.primary:hover:not(:disabled) { background: #1d4ed8; }
        .tr-btn.danger {
          border-color: #fca5a5;
          color: #b91c1c;
        }
        .tr-btn.danger:hover:not(:disabled) { background: #fef2f2; }
        .tr-btn:disabled { opacity: 0.45; cursor: not-allowed; }
      </style>
      <div class="tr-backdrop">
        <div class="tr-panel" role="tree" aria-label="WebGME Tree"></div>
      </div>
    `;

    this.backdropEl = shadow.querySelector('.tr-backdrop')!;
    this.panelEl = shadow.querySelector('.tr-panel')!;
    this.backdropEl.addEventListener('click', (ev) => {
      if (this._mode === 'popup' && ev.target === this.backdropEl) {
        this.close();
      }
    });
    this.addEventListener('pointerenter', (ev: PointerEvent) => {
      if ((ev.buttons ?? 0) !== 0 || this._mode !== 'panel') return;
      if (!this.autoFocusOnHover) return;
      if (!canAutoFocusOnHover(this)) return;
      const treeBody = this.panelEl.querySelector<HTMLElement>('.tr-tree');
      treeBody?.focus({ preventScroll: true });
    });
  }

  get autoFocusOnHover(): boolean {
    if (this._autoFocusOnHover !== null) return this._autoFocusOnHover;
    const attr = this.getAttribute('auto-focus');
    if (attr !== null) return attr === 'hover' || attr === 'true' || attr === '';
    return Boolean(this.workspace?.getState().autoFocusOnHover);
  }

  set autoFocusOnHover(value: boolean | null) {
    this._autoFocusOnHover = value === null ? null : Boolean(value);
  }

  protected getDefaultMode(): TreeMode {
    return 'panel';
  }

  protected getDefaultFlavor(): BuiltinTreeFlavorId {
    return OBJECT_BROWSER_FLAVOR_ID;
  }

  protected getFocusComponentName(): string {
    return this.getEffectiveFlavor().id;
  }

  protected emitSelectEvent(node: TreeNode<TMeta>): void {
    this.dispatchEvent(
      new CustomEvent('gme-tree-select', {
        detail: { nodeId: node.id, node, flavor: this.getEffectiveFlavor().id },
        bubbles: true,
        composed: true,
      }),
    );
  }

  protected emitOpenEvent(node: TreeNode<TMeta>): void {
    this.dispatchEvent(
      new CustomEvent('gme-tree-open', {
        detail: { nodeId: node.id, node, flavor: this.getEffectiveFlavor().id },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private getEffectiveFlavor(): TreeFlavor<any, any> {
    return this.pickerFlavorOverride ?? this._flavor;
  }

  private getEffectiveConfig(): Record<string, unknown> {
    const baseCfg = (this.pickerConfigOverride ?? this._config) as Record<string, unknown>;
    if (this.showHiddenInternalsOverride !== null) {
      return { ...baseCfg, showHiddenInternals: this.showHiddenInternalsOverride };
    }
    return baseCfg;
  }

  get showHiddenInternals(): boolean {
    if (this.showHiddenInternalsOverride !== null) return this.showHiddenInternalsOverride;
    const baseCfg = (this.pickerConfigOverride ?? this._config) as Record<string, unknown>;
    return Boolean(baseCfg['showHiddenInternals']);
  }

  private buildCurrentRoots(): TreeNode<TMeta>[] {
    if (!this.client) return [];
    const flavor = this.getEffectiveFlavor();
    const cfg = this.getEffectiveConfig();
    return flavor.buildTree({ client: this.client, config: cfg, visualizer: this.visualizer });
  }

  private matchesHighlight(node: TreeNode<TMeta>): boolean {
    if (this.highlightedIds.has(node.id)) return true;
    const gmeId = (node.meta as Record<string, unknown> | undefined)?.['gmeNodeId'];
    return typeof gmeId === 'string' && this.highlightedIds.has(gmeId);
  }

  /**
   * Highlights one or more tree rows (matching by `node.id` or `node.meta.gmeNodeId`),
   * optionally expanding their ancestor branches and scrolling the first match into view.
   */
  highlightNodeIds(
    nodeIds: readonly string[],
    options?: { expand?: boolean; scrollToFirst?: boolean },
  ): number {
    this.highlightedIds = new Set(nodeIds);
    let matchCount = 0;

    if (this.highlightedIds.size > 0 && this.client) {
      const roots = this.buildCurrentRoots();
      const visit = (nodes: readonly TreeNode<TMeta>[], ancestors: string[]) => {
        for (const n of nodes) {
          if (this.matchesHighlight(n)) {
            matchCount++;
            if (options?.expand !== false) {
              for (const ancId of ancestors) {
                this.expandedIds.add(ancId);
              }
            }
          }
          if (n.children.length > 0) {
            visit(n.children, [...ancestors, n.id]);
          }
        }
      };
      visit(roots, []);
    }

    this.render();

    if (matchCount > 0 && options?.scrollToFirst !== false) {
      const firstMatch = this.shadowRoot?.querySelector('.tr-row.usage-highlight');
      if (firstMatch && typeof (firstMatch as HTMLElement).scrollIntoView === 'function') {
        (firstMatch as HTMLElement).scrollIntoView({ block: 'nearest' });
      }
    }

    return matchCount;
  }

  clearHighlights(): void {
    if (this.highlightedIds.size === 0) return;
    this.highlightedIds.clear();
    this.render();
  }

  set showHiddenInternals(value: boolean) {
    this.showHiddenInternalsOverride = Boolean(value);
    this.render();
  }

  connectedCallback(): void {
    const modeAttr = this.getAttribute('mode');
    if (modeAttr === 'popup' || modeAttr === 'panel') this._mode = modeAttr;
    else this.setAttribute('mode', this._mode);

    const flavorAttr = this.getAttribute('flavor');
    if (flavorAttr) {
      this._flavor = resolveTreeFlavor(flavorAttr) as TreeFlavor<TConfig, TMeta>;
    }

    const titleAttr = this.getAttribute('title');
    if (titleAttr) this._titleOverride = titleAttr;

    if (!this.expandedInitialized) {
      for (const id of this._flavor.defaultExpandedIds ?? ['']) {
        this.expandedIds.add(id);
      }
      this.expandedInitialized = true;
    }

    if (this.getAttribute('auto-wire') !== 'false') {
      this.unsubWorkspaceContext?.();
      this.unsubWorkspaceContext = requestContext(
        this,
        GME_WORKSPACE_CONTEXT,
        (ws) => this.bindWorkspace(ws),
        true,
      );
    }
    this.render();
  }

  disconnectedCallback(): void {
    this.unsubWorkspaceContext?.();
    this.unsubWorkspaceContext = null;
    this.unbindWorkspace();
    this.detachVisualizer();
    if (this.renderTimer !== null) clearTimeout(this.renderTimer);
    this.renderTimer = null;
    this.visibilityObserver?.disconnect();
    this.visibilityObserver = null;
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  private bindWorkspace(ws: GmeWorkspaceStore): void {
    if (this.workspace === ws) return;
    this.unbindWorkspace();
    this.workspace = ws;

    const syncFromWorkspace = () => {
      const active = ws.getActiveEditor();
      if (active?.visualizer) {
        if (this.visualizer !== active.visualizer) {
          this.attachVisualizer(active.visualizer);
        } else if (this._mode === 'panel' || this.isOpen) {
          this.render();
        }
      } else {
        const c = ws.getClient();
        if (c !== this.client) this.setClient(c);
        else if (this._mode === 'panel' || this.isOpen) this.render();
      }
    };

    this.unsubWorkspaceState = ws.subscribe(() => syncFromWorkspace());
    this.registerToolbarButtonIfNeeded(ws);
    syncFromWorkspace();
  }

  private registerToolbarButtonIfNeeded(ws: GmeWorkspaceStore): void {
    this.unsubWorkspaceToolbar?.();
    this.unsubWorkspaceToolbar = null;
    const tbReg = ws.getToolbarRegistry();
    const spec = this._flavor.toolbarButton;
    const tbAttr = this.getAttribute('toolbar-button');
    const shouldRegister = tbAttr === 'true' || (tbAttr !== 'false' && this._mode === 'popup' && Boolean(spec));
    if (!tbReg || !spec || !shouldRegister) return;

    const label = this.getAttribute('toolbar-label') ?? spec.label;
    this.unsubWorkspaceToolbar = tbReg.registerSource(
      spec.sourceId,
      [
        {
          id: spec.id,
          kind: 'button',
          label,
          title: spec.title ?? `Open ${label}`,
          group: spec.group ?? 'navigation',
          onClick: () => {
            if (this._mode === 'popup') {
              this.openPopup();
            } else {
              this.dispatchEvent(
                new CustomEvent('gme-panel-focus', {
                  detail: { component: this.getFocusComponentName() },
                  bubbles: true,
                  composed: true,
                }),
              );
            }
          },
        },
      ],
      { priority: spec.priority ?? 18 },
    );
  }

  private unbindWorkspace(): void {
    this.unsubWorkspaceToolbar?.();
    this.unsubWorkspaceToolbar = null;
    this.unsubWorkspaceState?.();
    this.unsubWorkspaceState = null;
    this.workspace = null;
  }

  attributeChangedCallback(name: string, _old: string | null, val: string | null): void {
    if (name === 'mode' && (val === 'panel' || val === 'popup')) {
      this._mode = val;
      if (val === 'panel') {
        this.isOpen = false;
        this.backdropEl.classList.remove('open');
      }
      if (this.workspace) this.registerToolbarButtonIfNeeded(this.workspace);
      this.render();
    } else if (name === 'flavor' && val) {
      this.flavor = val as BuiltinTreeFlavorId;
    } else if (name === 'title') {
      this._titleOverride = val;
      this.render();
    }
  }

  get mode(): TreeMode {
    return this._mode;
  }

  set mode(value: TreeMode) {
    this._mode = value;
    this.setAttribute('mode', value);
    if (this.workspace) this.registerToolbarButtonIfNeeded(this.workspace);
    this.render();
  }

  get flavor(): TreeFlavor<TConfig, TMeta> {
    return this._flavor;
  }

  set flavor(value: BuiltinTreeFlavorId | TreeFlavor<TConfig, TMeta> | string) {
    this._flavor = resolveTreeFlavor(value) as TreeFlavor<TConfig, TMeta>;
    this.expandedIds.clear();
    for (const id of this._flavor.defaultExpandedIds ?? ['']) {
      this.expandedIds.add(id);
    }
    this.expandedInitialized = true;
    if (this.workspace) this.registerToolbarButtonIfNeeded(this.workspace);
    this.render();
  }

  get config(): TConfig {
    return this._config;
  }

  set config(value: TConfig) {
    this._config = { ...value };
    this.render();
  }

  setClient(client: GmeClientLike | null): void {
    this.client = client;
    this.render();
  }

  attachVisualizer(visualizer: WebGMEVisualizer): void {
    this.detachVisualizer();
    this.visualizer = visualizer;
    this.client = visualizer.getClient();
    this.unsubs.push(
      // A scene arrives in bursts (a tree opened, a diagram redrawn); the tree is built once the burst is over.
      visualizer.engine.on('sceneChange', () => {
        if (this._mode === 'panel' || this.isOpen) this.requestRender(SCENE_RENDER_DELAY_MS);
      }),
      visualizer.engine.on('selectionChange', () => {
        if (this._mode === 'panel' || this.isOpen) this.requestRender(0);
      }),
    );
    this.render();
  }

  private renderTimer: ReturnType<typeof setTimeout> | null = null;
  private renderPending = false;
  private visibilityObserver: IntersectionObserver | null = null;

  /** Renders after `delayMs`, once for any number of requests in between. */
  private requestRender(delayMs: number): void {
    this.renderPending = true;
    if (this.renderTimer !== null) clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      this.render();
    }, delayMs);
  }

  private isOnScreen(): boolean {
    return typeof this.checkVisibility !== 'function' || this.checkVisibility();
  }

  private watchVisibility(): void {
    if (this.visibilityObserver || typeof IntersectionObserver !== 'function') {
      return;
    }
    this.visibilityObserver = new IntersectionObserver((entries) => {
      if (!this.renderPending || !entries.some((e) => e.isIntersecting)) return;
      this.visibilityObserver?.disconnect();
      this.visibilityObserver = null;
      this.render();
    });
    this.visibilityObserver.observe(this);
  }

  detachVisualizer(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.visualizer = null;
  }

  openPopup(): void {
    this.isOpen = true;
    this.backdropEl.classList.add('open');
    this.render();
    this.attachEscHandler();
  }

  /**
   * Opens the tree in popup picker mode (e.g. for selecting a pointer target) and resolves
   * when the user confirms a node, clears the value, or cancels/closes the dialog.
   */
  openPicker(options: TreePickerOptions<any> = {}): Promise<TreePickResult> {
    if (this.pickerResolve) {
      this.pickerResolve({ confirmed: false, nodeId: null });
      this.pickerResolve = null;
    }

    this.pickerActive = true;
    this.pickerAllowClear = options.allowClear ?? true;
    this.pickerConfirmLabel = options.confirmLabel ?? 'Select';
    this.pickerClearLabel = options.clearLabel ?? 'Clear';
    this.pickerTitleOverride = options.title ?? null;
    this.pickerFlavorOverride = options.flavor
      ? resolveTreeFlavor(options.flavor)
      : this._flavor.id === POINTER_TARGET_FLAVOR_ID
        ? this._flavor
        : resolveTreeFlavor(POINTER_TARGET_FLAVOR_ID);
    this.pickerConfigOverride = (options.config as Record<string, unknown> | undefined) ?? null;
    this.selectedId = options.initialSelectedId ?? null;
    this.query = '';

    // Auto-expand root and path to initialSelectedId (or expand all valid branches if small)
    if (this.client) {
      const roots = this.pickerFlavorOverride.buildTree({
        client: this.client,
        config: this.pickerConfigOverride ?? this._config,
        visualizer: this.visualizer,
      });
      this.expandedIds.clear();
      for (const r of roots) this.expandedIds.add(r.id);
      if (this.selectedId) {
        for (const anc of collectAncestorIds(roots, this.selectedId)) {
          this.expandedIds.add(anc);
        }
      } else {
        const allExp = collectExpandableIds(roots);
        if (allExp.length <= 24) {
          for (const id of allExp) this.expandedIds.add(id);
        }
      }
    }

    if (this._mode !== 'popup') {
      this.mode = 'popup';
    }
    this.openPopup();

    return new Promise<TreePickResult>((resolve) => {
      this.pickerResolve = resolve;
    });
  }

  private resolvePicker(result: TreePickResult): void {
    const resolve = this.pickerResolve;
    this.pickerResolve = null;
    this.pickerActive = false;
    this.pickerFlavorOverride = null;
    this.pickerConfigOverride = null;
    this.pickerTitleOverride = null;
    this.isOpen = false;
    this.backdropEl.classList.remove('open');
    this.detachEscHandler();
    if (result.confirmed) {
      this.dispatchEvent(
        new CustomEvent('gme-tree-pick', {
          detail: { nodeId: result.nodeId },
          bubbles: true,
          composed: true,
        }),
      );
    }
    resolve?.(result);
  }

  close(): void {
    if (!this.isOpen) return;
    if (this.pickerActive) {
      this.resolvePicker({ confirmed: false, nodeId: null });
      return;
    }
    this.isOpen = false;
    this.backdropEl.classList.remove('open');
    this.detachEscHandler();
    this.dispatchEvent(
      new CustomEvent('gme-tree-close', {
        detail: { flavor: this.getEffectiveFlavor().id },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private attachEscHandler(): void {
    this.detachEscHandler();
    this.keydownHandler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.isOpen) {
        ev.preventDefault();
        this.close();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);
  }

  private detachEscHandler(): void {
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  render(): void {
    // Not on screen (another tab is in front): built when it comes into view, as building it can take a good
    // part of a second.
    if (!this.isOnScreen()) {
      this.renderPending = true;
      this.watchVisibility();
      return;
    }
    this.renderPending = false;
    const prevSearchFocused = this.shadowRoot?.activeElement?.tagName === 'INPUT';
    const flavor = this.getEffectiveFlavor();
    this.panelEl.setAttribute('aria-label', this.pickerTitleOverride ?? this._titleOverride ?? flavor.title);
    this.panelEl.replaceChildren();

    // Header
    const header = document.createElement('div');
    header.className = 'tr-header';

    const title = document.createElement('span');
    title.className = 'tr-title';
    title.textContent = this.pickerTitleOverride ?? this._titleOverride ?? flavor.title;
    header.appendChild(title);

    const actions = document.createElement('div');
    actions.className = 'tr-header-actions';

    const expandAllBtn = document.createElement('button');
    expandAllBtn.type = 'button';
    expandAllBtn.className = 'tr-icon-btn';
    expandAllBtn.textContent = '+';
    expandAllBtn.title = 'Expand all';
    expandAllBtn.addEventListener('click', () => {
      if (!this.client) return;
      const roots = flavor.buildTree({
        client: this.client,
        config: this.getEffectiveConfig(),
        visualizer: this.visualizer,
      });
      for (const id of collectExpandableIds(roots)) this.expandedIds.add(id);
      this.renderTree(treeEl);
    });

    const collapseAllBtn = document.createElement('button');
    collapseAllBtn.type = 'button';
    collapseAllBtn.className = 'tr-icon-btn';
    collapseAllBtn.textContent = '−';
    collapseAllBtn.title = 'Collapse all';
    collapseAllBtn.addEventListener('click', () => {
      this.expandedIds.clear();
      this.renderTree(treeEl);
    });
    actions.append(expandAllBtn, collapseAllBtn);

    const effCfg = this.getEffectiveConfig();
    const hiddenRelidPrefixes = (effCfg['hiddenRelidPrefixes'] as readonly string[] | undefined) ?? [];
    if (hiddenRelidPrefixes.length > 0) {
      const showingInternals = Boolean(effCfg['showHiddenInternals']);
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = showingInternals ? 'tr-icon-btn active' : 'tr-icon-btn';
      toggleBtn.dataset['action'] = 'toggle-internals';
      toggleBtn.setAttribute('aria-pressed', String(showingInternals));
      toggleBtn.textContent = 'Raw';
      toggleBtn.title = showingInternals
        ? 'Hide internal nodes matching hiddenRelidPrefixes'
        : 'Show internal nodes (debug)';
      toggleBtn.addEventListener('click', () => {
        this.showHiddenInternalsOverride = !showingInternals;
        this.render();
      });
      actions.appendChild(toggleBtn);
    }

    if (this._mode === 'popup') {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'tr-icon-btn';
      closeBtn.textContent = '×';
      closeBtn.title = 'Close (Esc)';
      closeBtn.addEventListener('click', () => this.close());
      actions.appendChild(closeBtn);
    }

    header.appendChild(actions);
    this.panelEl.appendChild(header);

    // Search bar
    const searchWrap = document.createElement('div');
    searchWrap.className = 'tr-search';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.placeholder = flavor.searchPlaceholder ?? 'Filter tree...';
    inp.value = this.query;
    inp.addEventListener('input', () => {
      this.query = inp.value;
      this.renderTree(treeEl);
    });
    searchWrap.appendChild(inp);
    this.panelEl.appendChild(searchWrap);

    // Tree body
    const treeEl = document.createElement('div');
    treeEl.className = 'tr-tree';
    treeEl.tabIndex = -1;
    this.panelEl.appendChild(treeEl);

    // Optional picker footer
    let confirmBtn: HTMLButtonElement | null = null;
    if (this.pickerActive) {
      const footer = document.createElement('div');
      footer.className = 'tr-footer';

      if (this.pickerAllowClear) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'tr-btn danger';
        clearBtn.textContent = this.pickerClearLabel;
        clearBtn.addEventListener('click', () => {
          this.resolvePicker({ confirmed: true, nodeId: null });
        });
        footer.appendChild(clearBtn);
      }

      const right = document.createElement('div');
      right.className = 'tr-footer-right';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'tr-btn';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => this.close());

      confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'tr-btn primary';
      confirmBtn.textContent = this.pickerConfirmLabel;
      confirmBtn.disabled = this.selectedId === null;
      confirmBtn.addEventListener('click', () => {
        if (this.selectedId !== null) {
          this.resolvePicker({ confirmed: true, nodeId: this.selectedId });
        }
      });

      right.append(cancelBtn, confirmBtn);
      footer.appendChild(right);
      this.panelEl.appendChild(footer);
    }

    this.renderTree(treeEl, confirmBtn);

    if (prevSearchFocused || (this._mode === 'popup' && this.isOpen)) {
      inp.focus();
    }
  }

  private renderTree(treeEl: HTMLDivElement, confirmBtn: HTMLButtonElement | null = null): void {
    treeEl.replaceChildren();
    if (!this.client) {
      const empty = document.createElement('div');
      empty.className = 'tr-empty';
      empty.textContent = 'No WebGME client attached.';
      treeEl.appendChild(empty);
      return;
    }

    const flavor = this.getEffectiveFlavor();
    const cfg = this.getEffectiveConfig();
    const buildCtx = { client: this.client, config: cfg, visualizer: this.visualizer };
    const fullTree = flavor.buildTree(buildCtx);
    const hasDiff = hasTreeDiffAnnotations(fullTree);

    if (hasDiff && !this.pickerActive) {
      const bar = document.createElement('div');
      bar.className = 'tr-diff-filters';
      const modes: Array<{ id: TreeDiffFilterMode; label: string }> = [
        { id: 'all', label: 'All' },
        { id: 'changed', label: 'Changed' },
        { id: 'conflicts', label: 'Conflicts' },
      ];
      for (const m of modes) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `tr-filter-chip${this.diffFilter === m.id ? ' active' : ''}`;
        chip.textContent = m.label;
        chip.addEventListener('click', () => {
          this.diffFilter = m.id;
          this.renderTree(treeEl, confirmBtn);
        });
        bar.appendChild(chip);
      }
      treeEl.appendChild(bar);
    }

    const diffFiltered = hasDiff ? filterTreeByDiffStatus(fullTree, this.diffFilter) : fullTree;
    const filtered = filterTree(diffFiltered, this.query);
    const forceExpand =
      this.query.trim().length > 0 || (hasDiff && this.diffFilter !== 'all');
    const rows = flattenTree(filtered, this.expandedIds, forceExpand);

    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'tr-empty';
      empty.textContent = flavor.emptyMessage ?? 'No matching nodes.';
      treeEl.appendChild(empty);
      return;
    }

    const sel = !this.pickerActive ? this.visualizer?.engine.getSelection() : undefined;
    const wsState = this.workspace?.getState();
    const selSet = new Set<string>([
      ...(sel?.nodeIds ?? []),
      ...(sel?.edgeIds ?? []),
      ...(wsState?.selectionNodeIds ?? []),
      ...(this.selectedId !== null ? [this.selectedId] : []),
    ]);
    const activeObjId = !this.pickerActive
      ? (this.visualizer?.getContext().activeObjectId ?? wsState?.activeObjectId)
      : undefined;
    const transientHighlights = wsState?.transientHighlights ?? {};
    const protectedMode = Boolean(wsState?.protectedMode);
    const showCounts =
      typeof cfg['showCounts'] === 'boolean' ? Boolean(cfg['showCounts']) : (flavor.showCounts ?? true);

    if (confirmBtn) {
      const pickedRow = rows.find((r) => r.node.id === this.selectedId && r.node.selectable);
      confirmBtn.disabled = !pickedRow;
    }

    for (const row of rows) {
      const el = document.createElement('div');
      el.className = 'tr-row';
      el.setAttribute('role', 'treeitem');
      el.setAttribute('aria-level', String(row.depth + 1));
      if (row.hasChildren) el.setAttribute('aria-expanded', String(row.expanded));
      if (!row.node.selectable) {
        el.classList.add('disabled');
        if (row.node.disabledReason) el.title = row.node.disabledReason;
      }
      if (row.node.selectable && selSet.has(row.node.id)) el.classList.add('selected');
      if (this.matchesHighlight(row.node)) {
        el.classList.add('usage-highlight');
        el.dataset['highlighted'] = 'true';
      }
      if (activeObjId === row.node.id) el.classList.add('active-obj');
      if (row.node.ghost) el.classList.add('is-ghost');
      const hl = transientHighlights[row.node.id];
      if (hl) el.classList.add(`hl-${hl}`);
      el.style.paddingLeft = `${6 + row.depth * 16}px`;

      const canDrag =
        !this.pickerActive &&
        !protectedMode &&
        Boolean(row.node.draggable && flavor.getDragPayload);
      el.draggable = canDrag;

      const twist = document.createElement('span');
      if (row.hasChildren) {
        twist.className = 'tr-twist is-composite';
        twist.textContent = row.expanded ? '▾' : '▸';
        twist.title = row.expanded ? 'Collapse composite node' : 'Expand composite node';
        twist.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (this.expandedIds.has(row.node.id)) this.expandedIds.delete(row.node.id);
          else this.expandedIds.add(row.node.id);
          this.renderTree(treeEl, confirmBtn);
        });
      } else {
        twist.className = 'tr-twist is-leaf';
        twist.textContent = row.node.icon ?? '•';
        twist.title = 'Leaf element';
      }

      const fullLabel = row.node.subtitle
        ? `${row.node.label} ${row.node.subtitle}`
        : row.node.label;
      const rowTitle = row.node.disabledReason
        ? `${fullLabel} — ${row.node.disabledReason}`
        : fullLabel;
      el.title = rowTitle;

      const labelWrap = document.createElement('span');
      labelWrap.className = 'tr-label-wrap';

      const nameEl = document.createElement('span');
      nameEl.className = 'tr-name';
      nameEl.textContent = row.node.label;
      nameEl.title = rowTitle;
      labelWrap.appendChild(nameEl);

      if (row.node.subtitle) {
        const subEl = document.createElement('span');
        subEl.className = 'tr-subtitle';
        subEl.textContent = row.node.subtitle;
        subEl.title = rowTitle;
        labelWrap.appendChild(subEl);
      }

      el.append(twist, labelWrap);

      for (const badge of row.node.badges ?? []) {
        const bEl = document.createElement('span');
        bEl.className = `tr-badge${badge.tone ? ` tone-${badge.tone}` : ''}`;
        bEl.textContent = badge.text;
        if (badge.title) bEl.title = badge.title;
        el.appendChild(bEl);
      }

      if (showCounts && row.node.childCount > 0) {
        const countEl = document.createElement('span');
        countEl.className = 'tr-count';
        countEl.textContent = `(${row.node.childCount})`;
        el.appendChild(countEl);
      }

      el.addEventListener('click', () => {
        if (!row.node.selectable) {
          if (row.hasChildren) {
            if (this.expandedIds.has(row.node.id)) this.expandedIds.delete(row.node.id);
            else this.expandedIds.add(row.node.id);
            this.renderTree(treeEl, confirmBtn);
          }
          return;
        }
        this.selectedId = row.node.id;
        if (!this.pickerActive) {
          flavor.onNodeClick?.(row.node, buildCtx);
        }
        this.emitSelectEvent(row.node);
        this.renderTree(treeEl, confirmBtn);
      });

      el.addEventListener('dblclick', () => {
        if (!row.node.selectable) return;
        if (this.pickerActive) {
          this.resolvePicker({ confirmed: true, nodeId: row.node.id });
          return;
        }
        this.emitOpenEvent(row.node);
        if (this._mode === 'popup') this.close();
      });

      el.addEventListener('contextmenu', (ev) => {
        const customEv = new CustomEvent('gme-tree-contextmenu', {
          detail: {
            node: row.node,
            nodeId: row.node.id,
            clientX: ev.clientX,
            clientY: ev.clientY,
            originalEvent: ev,
          },
          bubbles: true,
          composed: true,
          cancelable: true,
        });
        this.dispatchEvent(customEv);
        if (customEv.defaultPrevented) {
          ev.preventDefault();
        }
      });

      if (canDrag && flavor.getDragPayload) {
        el.addEventListener('dragstart', (ev) => {
          const payload = flavor.getDragPayload!(row.node, buildCtx);
          if (!payload) return;
          dragSession.start(payload);
          if (ev.dataTransfer) writeDragPayload(ev.dataTransfer, payload);
        });
        el.addEventListener('dragend', () => dragSession.end());
      }

      treeEl.appendChild(el);
    }
  }
}

/**
 * Convenience `<gme-inheritance-browser>` element — a pre-configured `<gme-tree>`
 * defaulting to `flavor="inheritance-browser"`.
 */
export class GmeInheritanceBrowserElement extends GmeTreeElement {
  protected override getDefaultMode(): TreeMode {
    return 'popup';
  }

  protected override getDefaultFlavor(): BuiltinTreeFlavorId {
    return INHERITANCE_BROWSER_FLAVOR_ID;
  }
}

export function defineTreeElement(tagName = 'gme-tree'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeTreeElement);
  }
}

export function defineInheritanceBrowserElement(tagName = 'gme-inheritance-browser'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeInheritanceBrowserElement);
  }
}

defineTreeElement();
defineInheritanceBrowserElement();

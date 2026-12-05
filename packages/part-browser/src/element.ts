import { dragSession, writeDragPayload, type Point } from '@webgme-viz/diagram-core';
import { mountSvgVNode, type ShapeResolver } from '@webgme-viz/svg-shapes';
import {
  GME_WORKSPACE_CONTEXT,
  requestContext,
  type PartBrowserConfig,
  type PartBrowserItem,
  type PartBrowserMode,
  type PartBrowserView,
  type GmeClientLike,
  type GmeWorkspaceStore,
  type ScopeContext,
  type WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import {
  PART_BROWSER_ALL_NAMESPACES,
  filterItemsByLibrary,
  groupPartBrowserItemsByCategory,
  isPartBrowserCategoryExpanded,
  listLibraryNamespaces,
  resolvePartBrowserItems,
} from './core.js';
import {
  renderPartPreview,
  resolvePreviewShapeResolver,
  type RenderedPartPreview,
} from './preview.js';
import {
  PartPreviewCache,
  type CachedPartPreview,
  type WarmPartPreviewResult,
} from './preview-cache.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Configurable, context-driven Part Browser (`<gme-part-browser>`), the successor of
 * classic WebGME's PartBrowser.
 *
 * Configurable as EITHER:
 * - `mode="panel"` — an inplace docked palette supporting drag-to-canvas AND click-to-create
 * - `mode="popup"` — a popup context form opened on demand (clicking an item creates it and closes)
 *
 * Automatically inherits `visualizer.getFlavor().partBrowser` config and merges any
 * integrator-supplied `config` overrides (e.g. `allowedIds`, `hiddenIds`, `hideAbstract`).
 */
export class GmePartBrowserElement extends BaseHTMLElement {
  static observedAttributes = ['mode'];

  private client: GmeClientLike | null = null;
  private visualizer: WebGMEVisualizer | null = null;
  private unsubs: Array<() => void> = [];
  private _mode: PartBrowserMode = 'panel';
  private _config: PartBrowserConfig = {};
  private query = '';
  /** Per-category expand/collapse overrides when `config.collapsibleCategories === true` */
  private categoryOpenState = new Map<string, boolean>();
  /** User-chosen library filter; `null` falls back to `config.libraryFilter` */
  private libraryFilter: string | null = null;
  /** User-chosen layout; `null` falls back to `config.view` (default `'list'`) */
  private view: PartBrowserView | null = null;
  private subscribedResolver: ShapeResolver | null = null;
  private unsubShapeLoaded: (() => void) | null = null;
  private shapeRenderQueued = false;
  private readonly ownedCache = new PartPreviewCache();
  private readonly mountedSvgCache = new WeakMap<CachedPartPreview, SVGElement>();
  private lastWarmedClient: GmeClientLike | null = null;
  private lastWarmedSessionKey: string | null = null;
  private warmedResolvers = new WeakSet<ShapeResolver>();
  private clickCreateCount = 0;
  private isOpen = false;
  private pendingWorldPos: Point | undefined;
  private popupResolve: ((item: PartBrowserItem | null) => void) | null = null;
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;

  private readonly backdropEl: HTMLDivElement;
  private readonly panelEl: HTMLDivElement;

  constructor() {
    super();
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
          z-index: 44;
          pointer-events: none;
        }
        .pb-backdrop {
          width: 100%;
          height: 100%;
          display: flex;
          flex-direction: column;
        }
        :host([mode="popup"]) .pb-backdrop {
          display: none;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.4);
          padding: 16px;
          box-sizing: border-box;
          pointer-events: auto;
        }
        :host([mode="popup"]) .pb-backdrop.open { display: flex; }
        .pb-panel {
          display: flex;
          flex-direction: column;
          background: #f8fafc;
          height: 100%;
          overflow: hidden;
        }
        :host([mode="popup"]) .pb-panel {
          width: min(360px, 100%);
          max-height: 75vh;
          height: auto;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          box-shadow: 0 18px 40px rgba(15, 23, 42, 0.25);
        }
        .pb-header {
          padding: 10px 12px;
          background: #f1f5f9;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .pb-title {
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: #475569;
        }
        .pb-close {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #475569;
          border-radius: 4px;
          width: 22px;
          height: 22px;
          cursor: pointer;
          font-size: 13px;
          line-height: 1;
        }
        .pb-search {
          padding: 8px 10px;
          border-bottom: 1px solid #e2e8f0;
          background: #ffffff;
        }
        .pb-search .pb-library {
          width: 100%;
          margin-top: 6px;
          font-size: 11px;
          padding: 3px 6px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          background: #ffffff;
        }
        .pb-search input {
          width: 100%;
          box-sizing: border-box;
          font-size: 12px;
          padding: 5px 8px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          background: #ffffff;
          color: #0f172a;
        }
        .pb-list {
          flex: 1;
          overflow-y: auto;
          padding: 8px 10px;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .pb-cat {
          font-size: 10px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          color: #64748b;
          margin-top: 4px;
        }
        .pb-cat-toggle {
          display: flex;
          align-items: center;
          justify-content: space-between;
          width: 100%;
          background: #f1f5f9;
          border: 1px solid #e2e8f0;
          border-radius: 4px;
          padding: 5px 8px;
          cursor: pointer;
          text-align: left;
          color: #334155;
        }
        .pb-cat-toggle:hover { background: #e2e8f0; color: #0f172a; }
        .pb-cat-left { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
        .pb-cat-chevron { font-size: 10px; width: 10px; text-align: center; color: #475569; }
        .pb-cat-count { font-size: 10px; font-weight: 600; color: #64748b; }
        .pb-item {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 6px 9px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 5px;
          cursor: grab;
          box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
          transition: border-color 0.1s ease, background 0.1s ease;
        }
        .pb-item:hover, .pb-item:focus-visible {
          border-color: #3b82f6;
          background: #eff6ff;
          outline: none;
        }
        :host([mode="popup"]) .pb-item { cursor: pointer; }
        .pb-swatch {
          width: 12px;
          height: 12px;
          border-radius: 3px;
          border: 1.5px solid #334155;
          background: #f8fafc;
          flex-shrink: 0;
        }
        .pb-preview {
          flex: 0 0 auto;
          width: 76px;
          height: 44px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: #f8fafc;
          border-radius: 4px;
          overflow: hidden;
        }
        .pb-preview svg { width: 100%; height: 100%; pointer-events: none; display: block; }
        .pb-item-text { min-width: 0; flex: 1; }
        .pb-item-name { font-weight: 600; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .pb-item-desc { font-size: 10px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .pb-list.pb-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
          align-content: start;
          gap: 8px;
        }
        .pb-grid .pb-cat { grid-column: 1 / -1; }
        .pb-grid .pb-item { flex-direction: column; align-items: stretch; gap: 4px; padding: 6px; }
        .pb-grid .pb-preview { width: 100%; height: 64px; }
        .pb-grid .pb-item-text { text-align: center; }
        .pb-views { display: inline-flex; gap: 2px; margin-left: auto; margin-right: 6px; }
        .pb-view-btn {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #475569;
          border-radius: 4px;
          height: 22px;
          padding: 0 7px;
          cursor: pointer;
          font-size: 11px;
          line-height: 1;
        }
        .pb-view-btn[aria-pressed="true"] { background: #dbeafe; border-color: #3b82f6; color: #1d4ed8; }
        .pb-empty { padding: 18px 8px; text-align: center; color: #94a3b8; font-size: 11px; }
      </style>
      <div class="pb-backdrop">
        <div class="pb-panel" role="region" aria-label="Part Browser"></div>
      </div>
    `;
    this.backdropEl = shadow.querySelector('.pb-backdrop')!;
    this.panelEl = shadow.querySelector('.pb-panel')!;
    this.backdropEl.addEventListener('click', (ev) => {
      if (this._mode === 'popup' && ev.target === this.backdropEl) {
        this.close(null);
      }
    });
  }

  private workspace: GmeWorkspaceStore | null = null;
  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubWorkspaceModal: (() => void) | null = null;

  connectedCallback(): void {
    const attr = this.getAttribute('mode');
    if (attr === 'popup' || attr === 'panel') this._mode = attr;
    else this.setAttribute('mode', this._mode);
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
    this.unsubShapeLoaded?.();
    this.unsubShapeLoaded = null;
    this.subscribedResolver = null;
    this.ownedCache.dispose();
    this.lastWarmedClient = null;
    this.lastWarmedSessionKey = null;
    this.warmedResolvers = new WeakSet();
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  private currentSessionKey(): string | null {
    if (!this.workspace) return null;
    const st = this.workspace.getState();
    return `${st.projectId ?? ''}\0${st.branchName ?? ''}\0${st.commitHash ?? ''}`;
  }

  private resolveActiveCache(config: PartBrowserConfig = this.getEffectiveConfig()): PartPreviewCache {
    return config.previewCache instanceof PartPreviewCache ? config.previewCache : this.ownedCache;
  }

  /** Returns the active `PartPreviewCache` (either `config.previewCache` or this element's own cache). */
  getPreviewCache(): PartPreviewCache {
    return this.resolveActiveCache();
  }

  /**
   * Eagerly renders and caches SVG previews for every loaded META node on the attached client.
   * Called automatically after project/branch load and editor attachment when `cachePreviews !== false`.
   */
  warmPreviews(): WarmPartPreviewResult {
    const config = this.getEffectiveConfig();
    if (!this.client || !this.previewsEnabled() || config.cachePreviews === false) {
      return { total: 0, rendered: 0, hits: 0, failed: 0 };
    }
    const resolver = resolvePreviewShapeResolver(config);
    this.watchShapeResolver(resolver);
    const cache = this.resolveActiveCache(config);
    const sessionKey = this.currentSessionKey();
    const res = cache.warmFromClient(this.client, {
      config,
      context: this.getEffectiveContext(),
      resolver,
      sessionKey,
    });
    this.lastWarmedClient = this.client;
    this.lastWarmedSessionKey = sessionKey;
    this.warmedResolvers.add(resolver);
    return res;
  }

  /** Invalidates a single part preview (or the entire cache when `id` is omitted) and re-renders if visible. */
  invalidatePreviews(id?: string): void {
    this.resolveActiveCache().invalidate(id);
    if (id === undefined) {
      this.warmedResolvers = new WeakSet();
    }
    if (this._mode === 'panel' || this.isOpen) {
      this.render();
    }
  }

  /** Pre-warms the cache once per `(client, sessionKey, resolver)` tuple without repeating work on unrelated updates. */
  private maybeWarmPreviews(): void {
    const config = this.getEffectiveConfig();
    if (!this.client || !this.previewsEnabled() || config.cachePreviews === false) return;
    const sessionKey = this.currentSessionKey();
    const resolver = resolvePreviewShapeResolver(config);
    const sessionChanged =
      this.client !== this.lastWarmedClient || sessionKey !== this.lastWarmedSessionKey;
    if (sessionChanged) {
      this.warmedResolvers = new WeakSet();
    }
    if (sessionChanged || !this.warmedResolvers.has(resolver)) {
      this.warmPreviews();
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
        } else {
          const c = ws.getClient();
          if (c && c !== this.client) this.client = c;
          this.maybeWarmPreviews();
          if (this._mode === 'panel' || this.isOpen) this.render();
        }
      } else {
        const c = ws.getClient();
        if (c !== this.client) {
          this.setClient(c);
        } else {
          this.maybeWarmPreviews();
          if (this._mode === 'panel' || this.isOpen) this.render();
        }
      }
    };

    this.unsubWorkspaceState = ws.subscribe(() => syncFromWorkspace());
    this.unsubWorkspaceModal = ws.registerModalHandler('part-browser', async (_req, meta) => {
      const hostViz = meta.host?.getVisualizer?.() ?? ws.getActiveEditor()?.visualizer ?? null;
      if (hostViz && hostViz !== this.visualizer) {
        this.attachVisualizer(hostViz);
      }
      if (this._mode === 'panel') {
        this.dispatchEvent(
          new CustomEvent('gme-panel-focus', {
            detail: { component: 'part-browser', worldPos: meta.worldPos },
            bubbles: true,
            composed: true,
          }),
        );
        return null;
      }
      const selected = await this.openPopup({ worldPos: meta.worldPos });
      return selected ? { itemId: selected.id, item: selected } : null;
    });

    syncFromWorkspace();
  }

  private unbindWorkspace(): void {
    this.unsubWorkspaceModal?.();
    this.unsubWorkspaceModal = null;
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
      this.render();
    }
  }

  get mode(): PartBrowserMode {
    return this._mode;
  }

  set mode(value: PartBrowserMode) {
    this._mode = value;
    this.setAttribute('mode', value);
    this.render();
  }

  get config(): PartBrowserConfig {
    return this._config;
  }

  set config(value: PartBrowserConfig) {
    this._config = { ...value };
    this.categoryOpenState.clear();
    this.maybeWarmPreviews();
    this.render();
  }

  setClient(client: GmeClientLike | null): void {
    this.client = client;
    if (!client) {
      this.ownedCache.syncSession(null, null);
      this.lastWarmedClient = null;
      this.lastWarmedSessionKey = null;
      this.warmedResolvers = new WeakSet();
    } else {
      this.maybeWarmPreviews();
    }
    this.render();
  }

  attachVisualizer(visualizer: WebGMEVisualizer): void {
    this.detachVisualizer();
    this.visualizer = visualizer;
    this.client = visualizer.getClient();
    this.maybeWarmPreviews();
    this.unsubs.push(
      visualizer.engine.on('sceneChange', () => {
        if (this._mode === 'panel' || this.isOpen) this.render();
      }),
    );
    this.render();
  }

  detachVisualizer(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.visualizer = null;
  }

  openPopup(opts?: { worldPos?: Point }): Promise<PartBrowserItem | null> {
    this.pendingWorldPos = opts?.worldPos;
    this.query = '';
    this.categoryOpenState.clear();
    this.isOpen = true;
    this.backdropEl.classList.add('open');
    this.render();

    if (this.keydownHandler) window.removeEventListener('keydown', this.keydownHandler);
    this.keydownHandler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.isOpen) {
        ev.preventDefault();
        this.close(null);
      }
    };
    window.addEventListener('keydown', this.keydownHandler);

    return new Promise((resolve) => {
      this.popupResolve = resolve;
    });
  }

  close(selected: PartBrowserItem | null = null): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.backdropEl.classList.remove('open');
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    const resolve = this.popupResolve;
    this.popupResolve = null;
    resolve?.(selected);
  }

  private getEffectiveConfig(): PartBrowserConfig {
    const flavorCfg = this.visualizer?.getFlavor().partBrowser;
    if (!flavorCfg) return this._config;
    return { ...flavorCfg, ...this._config };
  }

  private getEffectiveContext(): ScopeContext {
    return this.visualizer?.getContext() ?? { activeObjectId: '', activeTabId: null };
  }

  private triggerCreate(item: PartBrowserItem): void {
    const cfg = this.getEffectiveConfig();
    const ctx = this.getEffectiveContext();
    const pos = this.pendingWorldPos ?? this.nextClickPosition();

    if (cfg.onCreate && this.client) {
      cfg.onCreate(item, ctx, this.client, pos);
    } else if (this.visualizer) {
      const payload = {
        version: 1 as const,
        sourceWidget: 'PartBrowser',
        items: [item.id],
        effects: ['DRAG_CREATE_INSTANCE' as const],
      };
      const target = { kind: 'canvas' as const, worldPos: pos };
      const fb = this.visualizer.evaluateDrop(payload, target);
      if (fb.accepted && fb.actions[0]) {
        void this.visualizer.executeDrop(fb.actions[0], payload, target);
      }
    }

    this.dispatchEvent(
      new CustomEvent('gme-part-select', {
        detail: { item, worldPos: pos },
        bubbles: true,
        composed: true,
      }),
    );

    if (this._mode === 'popup') {
      this.close(item);
    }
  }

  /** Successive clicks in panel mode fan out instead of stacking every part on the same spot. */
  private nextClickPosition(): Point {
    const step = this.clickCreateCount++ % 8;
    return { x: 140 + step * 28, y: 120 + step * 28 };
  }

  private currentView(): PartBrowserView {
    return this.view ?? this.getEffectiveConfig().view ?? 'list';
  }

  private previewsEnabled(): boolean {
    return this.getEffectiveConfig().showPreviews !== false;
  }

  /** Re-renders once when an async shape asset (server SVG) of the active resolver arrives. */
  private watchShapeResolver(resolver: ShapeResolver): void {
    if (this.subscribedResolver === resolver) return;
    this.unsubShapeLoaded?.();
    this.subscribedResolver = resolver;
    this.unsubShapeLoaded = resolver.onShapeLoaded(() => {
      if (this.shapeRenderQueued) return;
      this.shapeRenderQueued = true;
      queueMicrotask(() => {
        this.shapeRenderQueued = false;
        if (this.isConnected && (this._mode === 'panel' || this.isOpen)) this.render();
      });
    });
  }

  private currentLibraryFilter(): string {
    return this.libraryFilter ?? this.getEffectiveConfig().libraryFilter ?? PART_BROWSER_ALL_NAMESPACES;
  }

  render(): void {
    const prevSearchFocused = this.shadowRoot?.activeElement?.tagName === 'INPUT';
    this.panelEl.replaceChildren();

    const header = document.createElement('div');
    header.className = 'pb-header';
    const title = document.createElement('span');
    title.className = 'pb-title';
    title.textContent = 'Parts';
    header.appendChild(title);

    if (this.previewsEnabled()) {
      const views = document.createElement('div');
      views.className = 'pb-views';
      for (const [value, label, hint] of [
        ['list', '☰', 'List'],
        ['grid', '▦', 'Grid'],
      ] as const) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pb-view-btn';
        btn.textContent = label;
        btn.title = `${hint} view`;
        btn.setAttribute('aria-label', `${hint} view`);
        btn.setAttribute('aria-pressed', String(this.currentView() === value));
        btn.addEventListener('click', () => {
          this.view = value;
          this.render();
        });
        views.appendChild(btn);
      }
      header.appendChild(views);
    }

    if (this._mode === 'popup') {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'pb-close';
      closeBtn.textContent = '×';
      closeBtn.title = 'Close (Esc)';
      closeBtn.addEventListener('click', () => this.close(null));
      header.appendChild(closeBtn);
    }
    this.panelEl.appendChild(header);

    const searchWrap = document.createElement('div');
    searchWrap.className = 'pb-search';
    const searchInp = document.createElement('input');
    searchInp.type = 'text';
    searchInp.placeholder = 'Filter parts...';
    searchInp.value = this.query;
    searchInp.addEventListener('input', () => {
      this.query = searchInp.value;
      this.renderList(listEl);
    });
    searchWrap.appendChild(searchInp);
    this.panelEl.appendChild(searchWrap);

    const config = this.getEffectiveConfig();
    const namespaces =
      this.client && config.showLibrarySelector !== false
        ? listLibraryNamespaces(
            this.client,
            resolvePartBrowserItems(this.client, this.getEffectiveContext(), config),
          )
        : [];
    if (namespaces.length > 0) {
      const libSel = document.createElement('select');
      libSel.className = 'pb-library';
      libSel.title = 'Filter by library';
      const options: Array<[string, string]> = [
        [PART_BROWSER_ALL_NAMESPACES, 'All (project + libraries)'],
        ['', 'Project only (exclude libraries)'],
        ...namespaces.map((ns): [string, string] => [ns, `Library: ${ns}`]),
      ];
      for (const [value, label] of options) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        libSel.appendChild(opt);
      }
      libSel.value = this.currentLibraryFilter();
      libSel.addEventListener('change', () => {
        this.libraryFilter = libSel.value;
        this.renderList(listEl);
      });
      searchWrap.appendChild(libSel);
    }

    const listEl = document.createElement('div');
    listEl.className = 'pb-list';
    this.renderList(listEl);
    this.panelEl.appendChild(listEl);

    if (prevSearchFocused || (this._mode === 'popup' && this.isOpen)) {
      searchInp.focus();
    }
  }

  private createSwatch(item: PartBrowserItem): HTMLElement {
    const swatch = document.createElement('span');
    swatch.className = 'pb-swatch';
    if (item.color) swatch.style.background = item.color;
    if (item.borderColor) swatch.style.borderColor = item.borderColor;
    return swatch;
  }

  private mountPreviewSvg(preview: RenderedPartPreview): SVGElement {
    const svgEl = mountSvgVNode(preview.tree, document);
    if (!svgEl.getAttribute('viewBox')) {
      svgEl.setAttribute('viewBox', `0 0 ${preview.size.w} ${preview.size.h}`);
    }
    svgEl.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svgEl.removeAttribute('width');
    svgEl.removeAttribute('height');
    svgEl.setAttribute('aria-hidden', 'true');
    return svgEl;
  }

  /** The part drawn like an instance on the canvas, scaled into the thumbnail box; `null` on failure. */
  private createPreviewElement(
    item: PartBrowserItem,
    config: PartBrowserConfig,
    resolver: ShapeResolver,
  ): HTMLElement | null {
    let svgEl: SVGElement;
    if (config.cachePreviews !== false) {
      const cache = this.resolveActiveCache(config);
      const entry = cache.getOrRender(item, {
        config,
        resolver,
        client: this.client,
      });
      if (!entry.preview) return null;
      let templateEl = this.mountedSvgCache.get(entry);
      if (!templateEl) {
        templateEl = this.mountPreviewSvg(entry.preview);
        this.mountedSvgCache.set(entry, templateEl);
      }
      svgEl = templateEl.cloneNode(true) as SVGElement;
    } else {
      const node = this.client?.getNode(item.id) ?? null;
      const structure = config.resolveStructure?.(item, node, this.client) ?? item.structure ?? null;
      const rendered = renderPartPreview(item, config, resolver, structure);
      if (!rendered) return null;
      svgEl = this.mountPreviewSvg(rendered);
    }
    const box = document.createElement('div');
    box.className = 'pb-preview';
    box.dataset['preview'] = 'svg';
    box.appendChild(svgEl);
    return box;
  }

  private renderList(listEl: HTMLDivElement): void {
    listEl.replaceChildren();
    if (!this.client) {
      const empty = document.createElement('div');
      empty.className = 'pb-empty';
      empty.textContent = 'No WebGME client attached.';
      listEl.appendChild(empty);
      return;
    }

    const items = filterItemsByLibrary(
      resolvePartBrowserItems(this.client, this.getEffectiveContext(), this.getEffectiveConfig()),
      this.currentLibraryFilter(),
    );
    const q = this.query.trim().toLowerCase();
    const visible = q
      ? items.filter(
          (i) =>
            i.name.toLowerCase().includes(q) ||
            i.id.toLowerCase().includes(q) ||
            Boolean(i.description?.toLowerCase().includes(q)),
        )
      : items;

    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pb-empty';
      empty.textContent = 'No parts available in this context.';
      listEl.appendChild(empty);
      return;
    }

    const config = this.getEffectiveConfig();
    const protectedMode = Boolean(
      this.workspace?.getState().protectedMode ||
        this.client.isProjectReadOnly?.() ||
        this.client.isCommitReadOnly?.() ||
        this.client.isDiffMergeActive?.(),
    );
    const previews = this.previewsEnabled();
    const swatches = config.showSwatches !== false;
    const collapsible = Boolean(config.collapsibleCategories);
    const defaultCollapsed = Boolean(config.defaultCollapsedCategories);
    const resolver = previews ? resolvePreviewShapeResolver(config) : null;
    if (resolver) this.watchShapeResolver(resolver);
    listEl.classList.toggle('pb-grid', previews && this.currentView() === 'grid');

    const appendItemRow = (item: PartBrowserItem) => {
      const itemDisabled = item.disabled || protectedMode;
      const row = document.createElement('div');
      row.className = 'pb-item';
      row.dataset['partId'] = item.id;
      row.draggable = this._mode === 'panel' && !itemDisabled;
      row.tabIndex = itemDisabled ? -1 : 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-label', `Create ${item.name}`);
      if (itemDisabled) {
        row.style.opacity = '0.5';
        row.setAttribute('aria-disabled', 'true');
      }
      row.title = [
        item.name,
        item.description,
        protectedMode ? 'Protected mode: edits locked' : item.disabled ? item.disabledReason : undefined,
      ]
        .filter(Boolean)
        .join('\n');

      const preview = previews ? this.createPreviewElement(item, config, resolver!) : null;
      const leading = preview ?? (swatches ? this.createSwatch(item) : null);

      const textWrap = document.createElement('div');
      textWrap.className = 'pb-item-text';
      const nameEl = document.createElement('div');
      nameEl.className = 'pb-item-name';
      nameEl.textContent = item.name;
      textWrap.appendChild(nameEl);
      if (item.description) {
        const descEl = document.createElement('div');
        descEl.className = 'pb-item-desc';
        descEl.textContent = item.description;
        textWrap.appendChild(descEl);
      }
      if (leading) {
        row.append(leading, textWrap);
      } else {
        row.append(textWrap);
      }

      row.addEventListener('keydown', (ev) => {
        if ((ev.key === 'Enter' || ev.key === ' ') && !itemDisabled) {
          ev.preventDefault();
          this.triggerCreate(item);
        }
      });

      row.addEventListener('dragstart', (ev) => {
        if (itemDisabled) {
          ev.preventDefault();
          return;
        }
        const payload = {
          version: 1 as const,
          sourceWidget: 'PartBrowser',
          items: [item.id],
          effects: ['DRAG_CREATE_INSTANCE' as const],
        };
        dragSession.start(payload);
        if (ev.dataTransfer) {
          writeDragPayload(ev.dataTransfer, payload);
        }
      });
      row.addEventListener('dragend', () => dragSession.end());

      row.addEventListener('click', () => {
        if (!itemDisabled) this.triggerCreate(item);
      });

      listEl.appendChild(row);
    };

    if (collapsible) {
      const groups = groupPartBrowserItemsByCategory(visible);
      for (const { category: cat, items: bucket } of groups) {
        const expanded = isPartBrowserCategoryExpanded(cat, q, this.categoryOpenState, config);
        const catBtn = document.createElement('button');
        catBtn.type = 'button';
        catBtn.className = 'pb-cat pb-cat-toggle';
        catBtn.dataset['pbCat'] = cat;
        catBtn.setAttribute('aria-expanded', String(expanded));

        const leftSpan = document.createElement('span');
        leftSpan.className = 'pb-cat-left';
        const chev = document.createElement('span');
        chev.className = 'pb-cat-chevron';
        chev.textContent = expanded ? '▾' : '▸';
        const lbl = document.createElement('span');
        lbl.textContent = cat;
        leftSpan.append(chev, lbl);

        const countSpan = document.createElement('span');
        countSpan.className = 'pb-cat-count';
        countSpan.textContent = String(bucket.length);

        catBtn.append(leftSpan, countSpan);
        catBtn.addEventListener('click', () => {
          this.categoryOpenState.set(cat, !expanded);
          this.renderList(listEl);
        });
        listEl.appendChild(catBtn);

        if (expanded) {
          for (const item of bucket) appendItemRow(item);
        }
      }
      return;
    }

    let lastCat: string | undefined;
    for (const item of visible) {
      if (item.category && item.category !== lastCat) {
        const catEl = document.createElement('div');
        catEl.className = 'pb-cat';
        catEl.textContent = item.category;
        listEl.appendChild(catEl);
        lastCat = item.category;
      }
      appendItemRow(item);
    }
  }
}

export function definePartBrowserElement(tagName = 'gme-part-browser'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmePartBrowserElement);
  }
}

definePartBrowserElement();

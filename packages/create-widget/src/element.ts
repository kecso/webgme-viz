import { dragSession, writeDragPayload, type Point } from '@webgme-viz/diagram-core';
import {
  GME_WORKSPACE_CONTEXT,
  requestContext,
  type CreateWidgetConfig,
  type CreateWidgetItem,
  type CreateWidgetMode,
  type GmeClientLike,
  type GmeWorkspaceStore,
  type ScopeContext,
  type WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import {
  CREATE_WIDGET_ALL_NAMESPACES,
  filterItemsByLibrary,
  listLibraryNamespaces,
  resolveCreatableItems,
} from './core.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Configurable, context-driven Create Widget (`<gme-create-widget>`) replacing
 * classic WebGME's PartBrowser.
 *
 * Configurable as EITHER:
 * - `mode="panel"` — an inplace docked palette supporting drag-to-canvas AND click-to-create
 * - `mode="popup"` — a popup context form opened on demand (clicking an item creates it and closes)
 *
 * Automatically inherits `visualizer.getFlavor().createWidget` config and merges any
 * integrator-supplied `config` overrides (e.g. `allowedIds`, `hiddenIds`, `hideAbstract`).
 */
export class GmeCreateWidgetElement extends BaseHTMLElement {
  static observedAttributes = ['mode'];

  private client: GmeClientLike | null = null;
  private visualizer: WebGMEVisualizer | null = null;
  private unsubs: Array<() => void> = [];
  private _mode: CreateWidgetMode = 'panel';
  private _config: CreateWidgetConfig = {};
  private query = '';
  /** User-chosen library filter; `null` falls back to `config.libraryFilter` */
  private libraryFilter: string | null = null;
  private isOpen = false;
  private pendingWorldPos: Point | undefined;
  private popupResolve: ((item: CreateWidgetItem | null) => void) | null = null;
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
        .cw-backdrop {
          width: 100%;
          height: 100%;
          display: flex;
          flex-direction: column;
        }
        :host([mode="popup"]) .cw-backdrop {
          display: none;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.4);
          padding: 16px;
          box-sizing: border-box;
          pointer-events: auto;
        }
        :host([mode="popup"]) .cw-backdrop.open { display: flex; }
        .cw-panel {
          display: flex;
          flex-direction: column;
          background: #f8fafc;
          height: 100%;
          overflow: hidden;
        }
        :host([mode="popup"]) .cw-panel {
          width: min(360px, 100%);
          max-height: 75vh;
          height: auto;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          box-shadow: 0 18px 40px rgba(15, 23, 42, 0.25);
        }
        .cw-header {
          padding: 10px 12px;
          background: #f1f5f9;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .cw-title {
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: #475569;
        }
        .cw-close {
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
        .cw-search {
          padding: 8px 10px;
          border-bottom: 1px solid #e2e8f0;
          background: #ffffff;
        }
        .cw-search .cw-library {
          width: 100%;
          margin-top: 6px;
          font-size: 11px;
          padding: 3px 6px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          background: #ffffff;
        }
        .cw-search input {
          width: 100%;
          box-sizing: border-box;
          font-size: 12px;
          padding: 5px 8px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          background: #ffffff;
          color: #0f172a;
        }
        .cw-list {
          flex: 1;
          overflow-y: auto;
          padding: 8px 10px;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .cw-cat {
          font-size: 10px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          color: #64748b;
          margin-top: 4px;
        }
        .cw-item {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 7px 9px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 5px;
          cursor: grab;
          box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
          transition: border-color 0.1s ease, background 0.1s ease;
        }
        .cw-item:hover {
          border-color: #3b82f6;
          background: #eff6ff;
        }
        :host([mode="popup"]) .cw-item { cursor: pointer; }
        .cw-swatch {
          width: 12px;
          height: 12px;
          border-radius: 3px;
          border: 1.5px solid #334155;
          background: #f8fafc;
          flex-shrink: 0;
        }
        .cw-item-text { min-width: 0; flex: 1; }
        .cw-item-name { font-weight: 600; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .cw-item-desc { font-size: 10px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .cw-empty { padding: 18px 8px; text-align: center; color: #94a3b8; font-size: 11px; }
      </style>
      <div class="cw-backdrop">
        <div class="cw-panel" role="region" aria-label="Create Widget"></div>
      </div>
    `;
    this.backdropEl = shadow.querySelector('.cw-backdrop')!;
    this.panelEl = shadow.querySelector('.cw-panel')!;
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
      if (active) {
        if (this.visualizer !== active.visualizer) {
          this.attachVisualizer(active.visualizer);
        } else {
          this.render();
        }
      } else {
        const c = ws.getClient();
        if (c !== this.client) this.setClient(c);
      }
    };

    this.unsubWorkspaceState = ws.subscribe(() => syncFromWorkspace());
    this.unsubWorkspaceModal = ws.registerModalHandler('create-widget', async (_req, meta) => {
      const hostViz = meta.host?.getVisualizer?.() ?? ws.getActiveEditor()?.visualizer ?? null;
      if (hostViz && hostViz !== this.visualizer) {
        this.attachVisualizer(hostViz);
      }
      if (this._mode === 'panel') {
        this.dispatchEvent(
          new CustomEvent('gme-panel-focus', {
            detail: { component: 'create-widget', worldPos: meta.worldPos },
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

  get mode(): CreateWidgetMode {
    return this._mode;
  }

  set mode(value: CreateWidgetMode) {
    this._mode = value;
    this.setAttribute('mode', value);
    this.render();
  }

  get config(): CreateWidgetConfig {
    return this._config;
  }

  set config(value: CreateWidgetConfig) {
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

  openPopup(opts?: { worldPos?: Point }): Promise<CreateWidgetItem | null> {
    this.pendingWorldPos = opts?.worldPos;
    this.query = '';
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

  close(selected: CreateWidgetItem | null = null): void {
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

  private getEffectiveConfig(): CreateWidgetConfig {
    const flavorCfg = this.visualizer?.getFlavor().createWidget;
    if (!flavorCfg) return this._config;
    return { ...flavorCfg, ...this._config };
  }

  private getEffectiveContext(): ScopeContext {
    return this.visualizer?.getContext() ?? { activeObjectId: '', activeTabId: null };
  }

  private triggerCreate(item: CreateWidgetItem): void {
    const cfg = this.getEffectiveConfig();
    const ctx = this.getEffectiveContext();
    const pos = this.pendingWorldPos ?? { x: 140, y: 120 };

    if (cfg.onCreate && this.client) {
      cfg.onCreate(item, ctx, this.client, pos);
    } else if (this.visualizer) {
      const payload = {
        version: 1 as const,
        sourceWidgetId: 'gme-create-widget',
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
      new CustomEvent('gme-create-select', {
        detail: { item, worldPos: pos },
        bubbles: true,
        composed: true,
      }),
    );

    if (this._mode === 'popup') {
      this.close(item);
    }
  }

  private currentLibraryFilter(): string {
    return this.libraryFilter ?? this.getEffectiveConfig().libraryFilter ?? CREATE_WIDGET_ALL_NAMESPACES;
  }

  render(): void {
    const prevSearchFocused = this.shadowRoot?.activeElement?.tagName === 'INPUT';
    this.panelEl.replaceChildren();

    const header = document.createElement('div');
    header.className = 'cw-header';
    const title = document.createElement('span');
    title.className = 'cw-title';
    title.textContent = 'Create';
    header.appendChild(title);

    if (this._mode === 'popup') {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'cw-close';
      closeBtn.textContent = '×';
      closeBtn.title = 'Close (Esc)';
      closeBtn.addEventListener('click', () => this.close(null));
      header.appendChild(closeBtn);
    }
    this.panelEl.appendChild(header);

    const searchWrap = document.createElement('div');
    searchWrap.className = 'cw-search';
    const searchInp = document.createElement('input');
    searchInp.type = 'text';
    searchInp.placeholder = 'Filter creatable types...';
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
            resolveCreatableItems(this.client, this.getEffectiveContext(), config),
          )
        : [];
    if (namespaces.length > 0) {
      const libSel = document.createElement('select');
      libSel.className = 'cw-library';
      libSel.title = 'Filter by library';
      const options: Array<[string, string]> = [
        [CREATE_WIDGET_ALL_NAMESPACES, 'All (project + libraries)'],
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
    listEl.className = 'cw-list';
    this.renderList(listEl);
    this.panelEl.appendChild(listEl);

    if (prevSearchFocused || (this._mode === 'popup' && this.isOpen)) {
      searchInp.focus();
    }
  }

  private renderList(listEl: HTMLDivElement): void {
    listEl.replaceChildren();
    if (!this.client) {
      const empty = document.createElement('div');
      empty.className = 'cw-empty';
      empty.textContent = 'No WebGME client attached.';
      listEl.appendChild(empty);
      return;
    }

    const items = filterItemsByLibrary(
      resolveCreatableItems(this.client, this.getEffectiveContext(), this.getEffectiveConfig()),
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
      empty.className = 'cw-empty';
      empty.textContent = 'No creatable types available in this context.';
      listEl.appendChild(empty);
      return;
    }

    let lastCat: string | undefined;
    for (const item of visible) {
      if (item.category && item.category !== lastCat) {
        const catEl = document.createElement('div');
        catEl.className = 'cw-cat';
        catEl.textContent = item.category;
        listEl.appendChild(catEl);
        lastCat = item.category;
      }

      const row = document.createElement('div');
      row.className = 'cw-item';
      row.draggable = this._mode === 'panel' && !item.disabled;
      if (item.disabled) row.style.opacity = '0.5';
      if (item.description) row.title = item.description;

      const swatch = document.createElement('span');
      swatch.className = 'cw-swatch';
      if (item.color) swatch.style.background = item.color;
      if (item.borderColor) swatch.style.borderColor = item.borderColor;

      const textWrap = document.createElement('div');
      textWrap.className = 'cw-item-text';
      const nameEl = document.createElement('div');
      nameEl.className = 'cw-item-name';
      nameEl.textContent = item.name;
      textWrap.appendChild(nameEl);
      if (item.description) {
        const descEl = document.createElement('div');
        descEl.className = 'cw-item-desc';
        descEl.textContent = item.description;
        textWrap.appendChild(descEl);
      }
      row.append(swatch, textWrap);

      row.addEventListener('dragstart', (ev) => {
        const payload = {
          version: 1 as const,
          sourceWidgetId: 'gme-create-widget',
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
        if (!item.disabled) this.triggerCreate(item);
      });

      listEl.appendChild(row);
    }
  }
}

export function defineCreateWidgetElement(tagName = 'gme-create-widget'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeCreateWidgetElement);
  }
}

defineCreateWidgetElement();

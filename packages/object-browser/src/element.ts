import { dragSession, writeDragPayload } from '@webgme-viz/diagram-core';
import {
  GME_WORKSPACE_CONTEXT,
  requestContext,
  type GmeClientLike,
  type GmeWorkspaceStore,
  type WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import {
  buildObjectTree,
  filterObjectTree,
  flattenObjectTree,
  type ObjectBrowserConfig,
  type ObjectBrowserMode,
} from './core.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Configurable Object Browser / Project Map (`<gme-object-browser>`).
 *
 * Supports both `mode="panel"` (inplace layout widget) and `mode="popup"`
 * (opened via a central toolbar button without cluttering canvas context menus).
 */
export class GmeObjectBrowserElement extends BaseHTMLElement {
  static observedAttributes = ['mode'];

  private client: GmeClientLike | null = null;
  private visualizer: WebGMEVisualizer | null = null;
  private unsubs: Array<() => void> = [];
  private _mode: ObjectBrowserMode = 'popup';
  private _config: ObjectBrowserConfig = {};
  private expandedIds = new Set<string>(['', '/m']);
  private query = '';
  private isOpen = false;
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
          z-index: 43;
          pointer-events: none;
        }
        .ob-backdrop {
          width: 100%;
          height: 100%;
          display: flex;
          flex-direction: column;
        }
        :host([mode="popup"]) .ob-backdrop {
          display: none;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.4);
          padding: 16px;
          box-sizing: border-box;
          pointer-events: auto;
        }
        :host([mode="popup"]) .ob-backdrop.open { display: flex; }
        .ob-panel {
          display: flex;
          flex-direction: column;
          background: #ffffff;
          height: 100%;
          overflow: hidden;
        }
        :host([mode="popup"]) .ob-panel {
          width: min(440px, 100%);
          max-height: 78vh;
          height: auto;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          box-shadow: 0 18px 40px rgba(15, 23, 42, 0.25);
        }
        .ob-header {
          padding: 10px 12px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .ob-title {
          font-size: 12px;
          font-weight: 700;
          color: #0f172a;
        }
        .ob-close {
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
        .ob-search {
          padding: 8px 10px;
          border-bottom: 1px solid #e2e8f0;
        }
        .ob-search input {
          width: 100%;
          box-sizing: border-box;
          font-size: 12px;
          padding: 5px 8px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
        }
        .ob-tree {
          flex: 1;
          overflow-y: auto;
          padding: 6px 8px 10px;
        }
        .ob-row {
          display: flex;
          align-items: center;
          gap: 5px;
          padding: 4px 6px;
          border-radius: 4px;
          cursor: pointer;
          user-select: none;
        }
        .ob-row:hover { background: #f1f5f9; }
        .ob-row.selected { background: #dbeafe; color: #1e40af; font-weight: 600; }
        .ob-row.active-obj { outline: 1px solid #93c5fd; }
        .ob-twist {
          width: 14px;
          text-align: center;
          font-size: 10px;
          color: #64748b;
          flex-shrink: 0;
        }
        .ob-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .ob-type {
          font-size: 10px;
          color: #64748b;
          background: #f1f5f9;
          padding: 1px 5px;
          border-radius: 3px;
        }
        .ob-count { font-size: 10px; color: #94a3b8; }
        .ob-empty { padding: 20px 10px; text-align: center; color: #94a3b8; font-size: 12px; }
      </style>
      <div class="ob-backdrop">
        <div class="ob-panel" role="tree" aria-label="Object Browser"></div>
      </div>
    `;
    this.backdropEl = shadow.querySelector('.ob-backdrop')!;
    this.panelEl = shadow.querySelector('.ob-panel')!;
    this.backdropEl.addEventListener('click', (ev) => {
      if (this._mode === 'popup' && ev.target === this.backdropEl) {
        this.close();
      }
    });
  }

  private workspace: GmeWorkspaceStore | null = null;
  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubWorkspaceToolbar: (() => void) | null = null;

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

    const tbReg = ws.getToolbarRegistry();
    if (tbReg && this.getAttribute('toolbar-button') !== 'false') {
      const label = this.getAttribute('toolbar-label') ?? 'Project Map';
      this.unsubWorkspaceToolbar = tbReg.registerSource(
        'component:object-browser',
        [
          {
            id: 'global:project-map',
            kind: 'button',
            label,
            title: 'Open Object Browser / Project Map',
            group: 'navigation',
            onClick: () => {
              if (this._mode === 'popup') {
                this.openPopup();
              } else {
                this.dispatchEvent(
                  new CustomEvent('gme-panel-focus', {
                    detail: { component: 'object-browser' },
                    bubbles: true,
                    composed: true,
                  }),
                );
              }
            },
          },
        ],
        { priority: 18 },
      );
    }

    syncFromWorkspace();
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
      this.render();
    }
  }

  get mode(): ObjectBrowserMode {
    return this._mode;
  }

  set mode(value: ObjectBrowserMode) {
    this._mode = value;
    this.setAttribute('mode', value);
    this.render();
  }

  get config(): ObjectBrowserConfig {
    return this._config;
  }

  set config(value: ObjectBrowserConfig) {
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
      visualizer.engine.on('selectionChange', () => {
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

  openPopup(): void {
    this.isOpen = true;
    this.backdropEl.classList.add('open');
    this.render();
    if (this.keydownHandler) window.removeEventListener('keydown', this.keydownHandler);
    this.keydownHandler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.isOpen) {
        ev.preventDefault();
        this.close();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.backdropEl.classList.remove('open');
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  render(): void {
    const prevSearchFocused = this.shadowRoot?.activeElement?.tagName === 'INPUT';
    this.panelEl.replaceChildren();

    const header = document.createElement('div');
    header.className = 'ob-header';
    const title = document.createElement('span');
    title.className = 'ob-title';
    title.textContent = 'Project Map (Object Browser)';
    header.appendChild(title);

    if (this._mode === 'popup') {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ob-close';
      closeBtn.textContent = '×';
      closeBtn.title = 'Close (Esc)';
      closeBtn.addEventListener('click', () => this.close());
      header.appendChild(closeBtn);
    }
    this.panelEl.appendChild(header);

    const searchWrap = document.createElement('div');
    searchWrap.className = 'ob-search';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.placeholder = 'Filter project tree...';
    inp.value = this.query;
    inp.addEventListener('input', () => {
      this.query = inp.value;
      this.renderTree(treeEl);
    });
    searchWrap.appendChild(inp);
    this.panelEl.appendChild(searchWrap);

    const treeEl = document.createElement('div');
    treeEl.className = 'ob-tree';
    this.renderTree(treeEl);
    this.panelEl.appendChild(treeEl);

    if (prevSearchFocused || (this._mode === 'popup' && this.isOpen)) {
      inp.focus();
    }
  }

  private renderTree(treeEl: HTMLDivElement): void {
    treeEl.replaceChildren();
    if (!this.client) {
      const empty = document.createElement('div');
      empty.className = 'ob-empty';
      empty.textContent = 'No WebGME client attached.';
      treeEl.appendChild(empty);
      return;
    }

    const fullTree = buildObjectTree(this.client, this._config);
    const filtered = filterObjectTree(fullTree, this.query);
    const rows = flattenObjectTree(filtered, this.expandedIds, this.query.trim().length > 0);
    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ob-empty';
      empty.textContent = 'No matching objects.';
      treeEl.appendChild(empty);
      return;
    }

    const sel = this.visualizer?.engine.getSelection();
    const selSet = new Set([...(sel?.nodeIds ?? []), ...(sel?.edgeIds ?? [])]);
    const activeObjId = this.visualizer?.getContext().activeObjectId;
    const showCounts = this._config.showCounts ?? true;

    for (const row of rows) {
      const el = document.createElement('div');
      el.className = 'ob-row';
      if (selSet.has(row.node.id)) el.classList.add('selected');
      if (activeObjId === row.node.id) el.classList.add('active-obj');
      el.style.paddingLeft = `${6 + row.depth * 16}px`;
      el.draggable = true;

      const twist = document.createElement('span');
      twist.className = 'ob-twist';
      if (row.node.children.length > 0) {
        twist.textContent = row.expanded ? '▾' : '▸';
        twist.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (this.expandedIds.has(row.node.id)) this.expandedIds.delete(row.node.id);
          else this.expandedIds.add(row.node.id);
          this.renderTree(treeEl);
        });
      } else {
        twist.textContent = row.node.isConnection ? '↗' : '•';
      }

      const nameEl = document.createElement('span');
      nameEl.className = 'ob-name';
      nameEl.textContent = row.node.name;
      nameEl.title = row.node.id || 'ROOT';
      el.append(twist, nameEl);

      if (row.node.metaTypeName) {
        const typeEl = document.createElement('span');
        typeEl.className = 'ob-type';
        typeEl.textContent = row.node.metaTypeName;
        el.appendChild(typeEl);
      }
      if (showCounts && row.node.childCount > 0) {
        const countEl = document.createElement('span');
        countEl.className = 'ob-count';
        countEl.textContent = `(${row.node.childCount})`;
        el.appendChild(countEl);
      }

      el.addEventListener('click', () => {
        if (this.visualizer) {
          if (this.visualizer.engine.getNode(row.node.id)) {
            this.visualizer.engine.setSelection([row.node.id], []);
          } else if (this.visualizer.engine.getEdge(row.node.id)) {
            this.visualizer.engine.setSelection([], [row.node.id]);
          }
        }
        this.dispatchEvent(
          new CustomEvent('gme-object-select', {
            detail: { nodeId: row.node.id, node: row.node },
            bubbles: true,
            composed: true,
          }),
        );
      });

      el.addEventListener('dblclick', () => {
        this.dispatchEvent(
          new CustomEvent('gme-object-open', {
            detail: { nodeId: row.node.id, node: row.node },
            bubbles: true,
            composed: true,
          }),
        );
        if (this._mode === 'popup') this.close();
      });

      el.addEventListener('dragstart', (ev) => {
        const payload = {
          version: 1 as const,
          sourceWidgetId: 'gme-object-browser',
          items: [row.node.id],
          effects: ['DRAG_ADD_MEMBER' as const, 'DRAG_CREATE_INSTANCE' as const],
        };
        dragSession.start(payload);
        if (ev.dataTransfer) writeDragPayload(ev.dataTransfer, payload);
      });
      el.addEventListener('dragend', () => dragSession.end());

      treeEl.appendChild(el);
    }
  }
}

export function defineObjectBrowserElement(tagName = 'gme-object-browser'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeObjectBrowserElement);
  }
}

defineObjectBrowserElement();

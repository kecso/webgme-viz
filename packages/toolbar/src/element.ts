import {
  GME_TOOLBAR_REGISTRY_CONTEXT,
  requestContext,
} from '@webgme-viz/visualizer';
import {
  getGlobalToolbarRegistry,
  type ToolbarConfig,
  type ToolbarItemDescriptor,
  type ToolbarMode,
  type ToolbarRegistry,
} from './core.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Central Configurable Toolbar Web Component (`<gme-toolbar>`).
 *
 * Connects to a central `ToolbarRegistry` (defaults to `getGlobalToolbarRegistry()`)
 * so any active component or hidden global function house can dedicate buttons,
 * dropdowns, switches, badges, and search inputs — while the integrator controls
 * visibility and ordering centrally via `config` (`ToolbarConfig`).
 *
 * Configurable as EITHER:
 * - `mode="inplace"` — docked bar inside the host layout
 * - `mode="popup"` — floating command bar toggled on demand via `open()` / `toggle()` / `close()`
 */
export class GmeToolbarElement extends BaseHTMLElement {
  static observedAttributes = ['mode'];

  private _registry: ToolbarRegistry = getGlobalToolbarRegistry();
  private _mode: ToolbarMode = 'inplace';
  private _config: ToolbarConfig | undefined;
  private unsubRegistry: (() => void) | null = null;
  private isOpen = false;
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;

  private readonly wrapEl: HTMLDivElement;
  private readonly barEl: HTMLDivElement;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          display: block;
          font-family: var(--gme-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
          font-size: 12px;
          color: #1e293b;
          box-sizing: border-box;
        }
        :host([mode="popup"]) {
          position: fixed;
          inset: 0;
          z-index: 50;
          pointer-events: none;
        }
        .tb-wrap {
          width: 100%;
        }
        :host([mode="popup"]) .tb-wrap {
          display: none;
          align-items: flex-start;
          justify-content: center;
          padding-top: 64px;
          width: 100%;
          height: 100%;
          background: rgba(15, 23, 42, 0.25);
          pointer-events: auto;
        }
        :host([mode="popup"]) .tb-wrap.open { display: flex; }
        .tb-bar {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 6px;
          padding: 6px 12px;
          background: #e2e8f0;
          border-bottom: 1px solid #cbd5e1;
        }
        .tb-bar:empty { display: none; }
        :host([mode="popup"]) .tb-bar {
          max-width: min(860px, 92vw);
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 10px;
          padding: 10px 14px;
          box-shadow: 0 18px 40px rgba(15, 23, 42, 0.24);
        }
        .tb-sep {
          width: 1px;
          height: 18px;
          background: #94a3b8;
          margin: 0 3px;
        }
        .tb-btn {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 11px;
          padding: 4px 9px;
          border-radius: 4px;
          border: 1px solid #94a3b8;
          background: #ffffff;
          color: #1e293b;
          cursor: pointer;
          white-space: nowrap;
        }
        .tb-btn:hover:not(:disabled) { border-color: #2563eb; color: #1d4ed8; }
        .tb-btn.active {
          background: #2563eb;
          border-color: #1d4ed8;
          color: #ffffff;
          font-weight: 600;
        }
        .tb-btn.primary {
          background: #0f172a;
          border-color: #0f172a;
          color: #ffffff;
        }
        .tb-btn.danger {
          border-color: #fca5a5;
          color: #b91c1c;
        }
        .tb-btn.danger:hover:not(:disabled) {
          background: #fef2f2;
          border-color: #dc2626;
          color: #dc2626;
        }
        .tb-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .tb-btn-badge {
          background: rgba(15, 23, 42, 0.14);
          padding: 0 5px;
          border-radius: 999px;
          font-size: 10px;
          font-weight: 700;
        }
        .tb-dropdown-wrap {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          font-size: 11px;
          color: #334155;
          font-weight: 600;
        }
        .tb-dropdown {
          font-size: 11px;
          padding: 3px 6px;
          border-radius: 4px;
          border: 1px solid #94a3b8;
          background: #ffffff;
          color: #0f172a;
          cursor: pointer;
        }
        .tb-switch {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 11px;
          color: #1e293b;
          cursor: pointer;
          padding: 3px 7px;
          border-radius: 4px;
          border: 1px solid #cbd5e1;
          background: #f8fafc;
        }
        .tb-switch input { margin: 0; cursor: pointer; }
        .tb-badge {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          font-size: 10px;
          font-weight: 600;
          padding: 3px 8px;
          border-radius: 999px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        }
        .tb-badge.neutral { background: #cbd5e1; color: #1e293b; }
        .tb-badge.info { background: #dbeafe; color: #1e40af; }
        .tb-badge.success { background: #dcfce7; color: #166534; }
        .tb-badge.warning { background: #fef3c7; color: #92400e; }
        .tb-badge.danger { background: #fee2e2; color: #991b1b; }
        .tb-search {
          font-size: 11px;
          padding: 4px 8px;
          border-radius: 4px;
          border: 1px solid #94a3b8;
          background: #ffffff;
          color: #0f172a;
          width: 135px;
        }
        .tb-popup-close {
          margin-left: auto;
          border: 1px solid #cbd5e1;
          background: #f8fafc;
          color: #475569;
          border-radius: 4px;
          padding: 3px 8px;
          font-size: 11px;
          cursor: pointer;
        }
      </style>
      <div class="tb-wrap">
        <div class="tb-bar" role="toolbar" aria-label="WebGME Toolbar"></div>
      </div>
    `;
    this.wrapEl = shadow.querySelector('.tb-wrap')!;
    this.barEl = shadow.querySelector('.tb-bar')!;
    this.wrapEl.addEventListener('click', (ev) => {
      if (this._mode === 'popup' && ev.target === this.wrapEl) {
        this.close();
      }
    });
  }

  private explicitRegistry = false;
  private unsubContext: (() => void) | null = null;

  connectedCallback(): void {
    const attr = this.getAttribute('mode');
    if (attr === 'inplace' || attr === 'popup') this._mode = attr;
    else this.setAttribute('mode', this._mode);
    if (!this.explicitRegistry && this.getAttribute('auto-wire') !== 'false') {
      this.unsubContext?.();
      this.unsubContext = requestContext(
        this,
        GME_TOOLBAR_REGISTRY_CONTEXT,
        (reg) => {
          if (reg && !this.explicitRegistry) {
            this._registry = reg as ToolbarRegistry;
            this.subscribeRegistry();
            this.render();
          }
        },
        true,
      );
    }
    this.subscribeRegistry();
    this.render();
  }

  disconnectedCallback(): void {
    this.unsubContext?.();
    this.unsubContext = null;
    this.unsubRegistry?.();
    this.unsubRegistry = null;
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  attributeChangedCallback(name: string, _old: string | null, val: string | null): void {
    if (name === 'mode' && (val === 'inplace' || val === 'popup')) {
      this._mode = val;
      if (val === 'inplace') {
        this.isOpen = false;
        this.wrapEl.classList.remove('open');
      }
      this.render();
    }
  }

  get mode(): ToolbarMode {
    return this._mode;
  }

  set mode(value: ToolbarMode) {
    this._mode = value;
    this.setAttribute('mode', value);
    this.render();
  }

  get registry(): ToolbarRegistry {
    return this._registry;
  }

  set registry(reg: ToolbarRegistry) {
    this.explicitRegistry = true;
    this._registry = reg;
    this.subscribeRegistry();
    this.render();
  }

  get config(): ToolbarConfig | undefined {
    return this._config;
  }

  set config(cfg: ToolbarConfig | undefined) {
    this._config = cfg ? { ...cfg } : undefined;
    this.render();
  }

  open(): void {
    this.isOpen = true;
    this.wrapEl.classList.add('open');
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
    this.wrapEl.classList.remove('open');
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  private subscribeRegistry(): void {
    this.unsubRegistry?.();
    this.unsubRegistry = this._registry.subscribe(() => this.render());
  }

  render(): void {
    const activeSearchId =
      this.shadowRoot?.activeElement instanceof HTMLInputElement
        ? this.shadowRoot.activeElement.dataset['tbId']
        : undefined;
    const selStart =
      this.shadowRoot?.activeElement instanceof HTMLInputElement
        ? this.shadowRoot.activeElement.selectionStart
        : null;

    this.barEl.replaceChildren();
    const items = this._registry.getVisibleItems(this._config);
    let prevGroup: string | undefined;

    items.forEach((item, idx) => {
      const grp = item.group ?? item.sourceId;
      if (idx > 0 && grp !== prevGroup) {
        const sep = document.createElement('span');
        sep.className = 'tb-sep';
        this.barEl.appendChild(sep);
      }
      prevGroup = grp;
      this.barEl.appendChild(this.renderItem(item));
    });

    if (this._mode === 'popup') {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'tb-popup-close';
      closeBtn.textContent = 'Close';
      closeBtn.addEventListener('click', () => this.close());
      this.barEl.appendChild(closeBtn);
    }

    if (activeSearchId) {
      const restored = this.barEl.querySelector<HTMLInputElement>(`input[data-tb-id="${activeSearchId}"]`);
      if (restored) {
        restored.focus();
        if (selStart !== null) restored.setSelectionRange(selStart, selStart);
      }
    }
  }

  private renderItem(item: ToolbarItemDescriptor): HTMLElement {
    if (item.kind === 'button') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tb-btn';
      if (item.active) btn.classList.add('active');
      if (item.variant === 'primary') btn.classList.add('primary');
      if (item.variant === 'danger') btn.classList.add('danger');
      btn.disabled = Boolean(item.disabled);
      if (item.title) btn.title = item.title;
      btn.textContent = item.label;
      if (item.badgeText) {
        const b = document.createElement('span');
        b.className = 'tb-btn-badge';
        b.textContent = item.badgeText;
        btn.appendChild(b);
      }
      btn.addEventListener('click', () => {
        void item.onClick();
      });
      return btn;
    }

    if (item.kind === 'dropdown') {
      const wrap = document.createElement('label');
      wrap.className = 'tb-dropdown-wrap';
      if (item.title) wrap.title = item.title;
      if (item.label) wrap.append(document.createTextNode(`${item.label}:`));
      const sel = document.createElement('select');
      sel.className = 'tb-dropdown';
      sel.disabled = Boolean(item.disabled);
      for (const opt of item.options) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        if (opt.value === item.value) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        void item.onChange(sel.value);
      });
      wrap.appendChild(sel);
      return wrap;
    }

    if (item.kind === 'switch') {
      const lbl = document.createElement('label');
      lbl.className = 'tb-switch';
      if (item.title) lbl.title = item.title;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = item.checked;
      cb.disabled = Boolean(item.disabled);
      cb.addEventListener('change', () => {
        void item.onChange(cb.checked);
      });
      lbl.append(cb, document.createTextNode(item.label));
      return lbl;
    }

    if (item.kind === 'badge') {
      const span = document.createElement('span');
      span.className = `tb-badge ${item.tone ?? 'neutral'}`;
      if (item.title) span.title = item.title;
      span.textContent = item.label ? `${item.label}: ${item.text}` : item.text;
      return span;
    }

    // kind === 'search'
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'tb-search';
    inp.dataset['tbId'] = item.id;
    inp.placeholder = item.placeholder ?? 'Search...';
    inp.value = item.value ?? '';
    inp.disabled = Boolean(item.disabled);
    if (item.title) inp.title = item.title;
    inp.addEventListener('input', () => item.onInput(inp.value));
    return inp;
  }
}

export function defineToolbarElement(tagName = 'gme-toolbar'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeToolbarElement);
  }
}

defineToolbarElement();

import {
  GME_TOOLBAR_REGISTRY_CONTEXT,
  GME_WORKSPACE_CONTEXT,
  requestContext,
  type GmeNotification,
  type GmeWorkspaceStore,
} from '@webgme-viz/visualizer';
import {
  getGlobalToolbarRegistry,
  resolveToolbarBrand,
  resolveToolbarItemDisplayMode,
  resolveToolbarItemTooltip,
  type ToolbarBrandConfig,
  type ToolbarConfig,
  type ToolbarItemDescriptor,
  type ToolbarMode,
  type ToolbarRegistry,
  type ToolbarSurfacePlacement,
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
 * Defaults to `placement="toolbar"` (rendering toolbar items while status badges
 * route to `<gme-footer>` by default). Set `placement="all"` on a single-bar page
 * without a footer, or `placement="footer"` to render footer items.
 *
 * Configurable as EITHER:
 * - `mode="inplace"` — docked bar inside the host layout
 * - `mode="popup"` — floating command bar toggled on demand via `open()` / `toggle()` / `close()`
 */
export class GmeToolbarElement extends BaseHTMLElement {
  static observedAttributes = ['mode', 'placement', 'logo-url', 'brand-title', 'brand-text', 'brand'];

  private _registry: ToolbarRegistry = getGlobalToolbarRegistry();
  private _mode: ToolbarMode = 'inplace';
  protected _placement: ToolbarSurfacePlacement = 'toolbar';
  private _config: ToolbarConfig | undefined;
  private unsubRegistry: (() => void) | null = null;
  private isOpen = false;
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;

  protected readonly wrapEl: HTMLDivElement;
  protected readonly barEl: HTMLDivElement;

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
          position: relative;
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
        .tb-spacer {
          flex: 1 1 auto;
          min-width: 8px;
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
        .tb-btn.primary-solid {
          background: #2563eb;
          border-color: #1d4ed8;
          color: #ffffff;
          font-weight: 600;
        }
        .tb-btn.primary-solid:hover:not(:disabled) { background: #1d4ed8; border-color: #1e40af; color: #ffffff; }
        .tb-btn.danger-solid {
          background: #dc2626;
          border-color: #b91c1c;
          color: #ffffff;
          font-weight: 600;
        }
        .tb-btn.danger-solid:hover:not(:disabled) { background: #b91c1c; border-color: #991b1b; color: #ffffff; }
        .tb-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .tb-btn.icon-only {
          padding: 4px 6px;
          min-width: 26px;
          justify-content: center;
        }
        .tb-icon {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 14px;
          height: 14px;
          flex-shrink: 0;
          line-height: 1;
        }
        .tb-icon svg {
          width: 14px;
          height: 14px;
          display: block;
          fill: none;
          stroke: currentColor;
          stroke-width: 1.8;
          stroke-linecap: round;
          stroke-linejoin: round;
        }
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
          padding: 3px 22px 3px 6px;
          border-radius: 4px;
          border: 1px solid #94a3b8;
          background: #ffffff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23475569' stroke-width='1.5'/%3E%3C/svg%3E") no-repeat right 7px center;
          appearance: none;
          color: #0f172a;
          cursor: pointer;
          field-sizing: content;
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
        .tb-badge-complex {
          gap: 0;
          padding: 2px 6px;
          font-family: inherit;
          font-weight: 500;
          background: #e2e8f0;
          color: #1e293b;
          border: 1px solid #cbd5e1;
        }
        .tb-badge-seg {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 1px 5px;
          border-radius: 999px;
          color: inherit;
          text-decoration: none;
          white-space: nowrap;
          font-size: 10.5px;
          line-height: 1.2;
        }
        a.tb-badge-seg:hover {
          background: rgba(15, 23, 42, 0.08);
          color: #0f172a;
        }
        .tb-badge-seg-icon {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 16px;
          height: 16px;
          border-radius: 4px;
          flex-shrink: 0;
          overflow: hidden;
        }
        .tb-badge-seg-icon img,
        .tb-badge-seg-icon svg {
          width: 100%;
          height: 100%;
          object-fit: contain;
          display: block;
        }
        .tb-badge-seg-sep {
          display: inline-block;
          width: 1px;
          height: 12px;
          background: rgba(15, 23, 42, 0.2);
          margin: 0 2px;
          flex-shrink: 0;
        }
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
        .tb-brand {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 2px 6px;
          border-radius: 5px;
          background: rgba(255, 255, 255, 0.72);
          border: 1px solid rgba(148, 163, 184, 0.45);
          color: #0f172a;
          text-decoration: none;
          font: inherit;
          font-weight: 700;
          font-size: 12px;
          line-height: 1;
          flex-shrink: 0;
        }
        button.tb-brand { cursor: pointer; }
        button.tb-brand:hover, a.tb-brand:hover { border-color: #007680; }
        .tb-brand img, .tb-brand svg {
          display: block;
          width: auto;
          flex-shrink: 0;
        }
        .tb-brand-text {
          letter-spacing: 0.02em;
          color: #0f172a;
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

    const placementAttr = this.getAttribute('placement');
    if (placementAttr === 'toolbar' || placementAttr === 'footer' || placementAttr === 'all') {
      this._placement = placementAttr;
    } else {
      this.setAttribute('placement', this._placement);
    }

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
    } else if (name === 'placement' && (val === 'toolbar' || val === 'footer' || val === 'all')) {
      this._placement = val;
      this.render();
    } else if (name === 'logo-url' || name === 'brand-title' || name === 'brand-text' || name === 'brand') {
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

  get placement(): ToolbarSurfacePlacement {
    return this._placement;
  }

  set placement(value: ToolbarSurfacePlacement) {
    this._placement = value;
    this.setAttribute('placement', value);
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

  protected getEffectiveInstanceConfig(): ToolbarConfig | undefined {
    if (this._placement === 'all') return this._config;
    if (this._config?.allowedPlacements) return this._config;
    return {
      ...this._config,
      allowedPlacements: [this._placement],
    };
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
    const items = this._registry.getVisibleItems(this.getEffectiveInstanceConfig());
    const startItems = items.filter((i) => i.align !== 'end');
    const endItems = items.filter((i) => i.align === 'end');

    const brandAttr = this.getAttribute('brand');
    const logoUrlAttr = this.getAttribute('logo-url');
    const brandTitleAttr = this.getAttribute('brand-title');
    const brandTextAttr = this.getAttribute('brand-text');
    let brandCfg: ToolbarBrandConfig | null = resolveToolbarBrand(this._registry.getConfig(), this._config);
    if (brandAttr === 'false' || brandAttr === 'none') {
      brandCfg = null;
    } else if (logoUrlAttr || brandTitleAttr || brandTextAttr) {
      brandCfg = {
        ...(logoUrlAttr ? { logoUrl: logoUrlAttr } : { logoSvg: brandCfg?.logoSvg }),
        title: brandTitleAttr ?? brandCfg?.title ?? 'WebGME',
        ...(brandTextAttr ? { text: brandTextAttr } : {}),
        height: brandCfg?.height ?? 22,
        ...(brandCfg?.href ? { href: brandCfg.href } : {}),
        ...(brandCfg?.onClick ? { onClick: brandCfg.onClick } : {}),
      };
    }

    const explicitBrand =
      Boolean(logoUrlAttr || brandTitleAttr || brandTextAttr) ||
      Boolean(this._config && 'brand' in this._config && this._config.brand) ||
      Boolean(this._registry.getConfig()?.brand);

    if (
      brandCfg &&
      this._placement !== 'footer' &&
      this._mode === 'inplace' &&
      (items.length > 0 || explicitBrand)
    ) {
      const brandEl = brandCfg.href
        ? document.createElement('a')
        : brandCfg.onClick
          ? document.createElement('button')
          : document.createElement('span');
      brandEl.className = 'tb-brand';
      if (brandEl instanceof HTMLAnchorElement && brandCfg.href) {
        brandEl.href = brandCfg.href;
      } else if (brandEl instanceof HTMLButtonElement && brandCfg.onClick) {
        brandEl.type = 'button';
        const handler = brandCfg.onClick;
        brandEl.addEventListener('click', () => handler());
      }
      if (brandCfg.title) {
        brandEl.title = brandCfg.title;
        brandEl.setAttribute('aria-label', brandCfg.title);
      }
      const h = brandCfg.height ?? 22;
      if (brandCfg.logoUrl) {
        const img = document.createElement('img');
        img.src = brandCfg.logoUrl;
        img.alt = brandCfg.title ?? '';
        img.style.height = `${h}px`;
        brandEl.appendChild(img);
      } else if (brandCfg.logoSvg) {
        const holder = document.createElement('span');
        holder.innerHTML = brandCfg.logoSvg;
        const svgEl = holder.querySelector('svg');
        if (svgEl) {
          svgEl.style.height = `${h}px`;
          brandEl.appendChild(svgEl);
        }
      }
      if (brandCfg.text) {
        const txt = document.createElement('span');
        txt.className = 'tb-brand-text';
        txt.textContent = brandCfg.text;
        brandEl.appendChild(txt);
      }
      this.barEl.appendChild(brandEl);
      if (startItems.length > 0) {
        const sep = document.createElement('span');
        sep.className = 'tb-sep';
        this.barEl.appendChild(sep);
      }
    }

    const appendGroup = (list: ToolbarItemDescriptor[]) => {
      let prevGroup: string | undefined;
      list.forEach((item, idx) => {
        const grp = item.group ?? item.sourceId;
        if (idx > 0 && grp !== prevGroup) {
          const sep = document.createElement('span');
          sep.className = 'tb-sep';
          this.barEl.appendChild(sep);
        }
        prevGroup = grp;
        this.barEl.appendChild(this.renderItem(item));
      });
    };

    appendGroup(startItems);
    if (endItems.length > 0) {
      if (startItems.length > 0) {
        const spacer = document.createElement('span');
        spacer.className = 'tb-spacer';
        this.barEl.appendChild(spacer);
      }
      appendGroup(endItems);
    }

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

  protected renderItem(item: ToolbarItemDescriptor): HTMLElement {
    const mode = resolveToolbarItemDisplayMode(item, this._registry.getConfig(), this._config);
    const tooltip = resolveToolbarItemTooltip(item, mode);

    if (item.kind === 'button') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tb-btn';
      btn.dataset['tbId'] = item.id;
      if (item.active) btn.classList.add('active');
      if (item.variant === 'primary') btn.classList.add('primary');
      if (item.variant === 'danger') btn.classList.add('danger');
      if (item.variant === 'primary-solid' || item.variant === 'danger-solid') btn.classList.add(item.variant);
      btn.disabled = Boolean(item.disabled);
      btn.setAttribute('aria-label', item.label);
      if (tooltip) btn.title = tooltip;
      if (item.icon && mode === 'icon-only') {
        btn.classList.add('icon-only');
        btn.appendChild(createIconSpan(item.icon));
      } else if (item.icon && mode === 'icon-text') {
        btn.appendChild(createIconSpan(item.icon));
        const lbl = document.createElement('span');
        lbl.className = 'tb-btn-label';
        lbl.textContent = item.label;
        btn.appendChild(lbl);
      } else {
        btn.textContent = item.label;
      }
      if (item.badgeText) {
        const b = document.createElement('span');
        b.className = 'tb-btn-badge';
        b.textContent = item.badgeText;
        btn.appendChild(b);
      }
      btn.addEventListener('click', () => {
        this.onItemAction(item);
        void item.onClick();
      });
      return btn;
    }

    if (item.kind === 'dropdown') {
      const wrap = document.createElement('label');
      wrap.className = 'tb-dropdown-wrap';
      wrap.dataset['tbId'] = item.id;
      if (tooltip) wrap.title = tooltip;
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
      lbl.dataset['tbId'] = item.id;
      if (tooltip) lbl.title = tooltip;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = item.checked;
      cb.disabled = Boolean(item.disabled);
      cb.setAttribute('aria-label', item.label);
      if (item.icon && mode === 'icon-only') {
        lbl.classList.add('icon-only');
        lbl.append(cb, createIconSpan(item.icon));
      } else if (item.icon && mode === 'icon-text') {
        lbl.append(cb, createIconSpan(item.icon), document.createTextNode(item.label));
      } else {
        lbl.append(cb, document.createTextNode(item.label));
      }
      cb.addEventListener('change', () => {
        void item.onChange(cb.checked);
      });
      return lbl;
    }

    if (item.kind === 'badge') {
      const span = document.createElement('span');
      span.className = `tb-badge ${item.tone ?? 'neutral'}`;
      span.dataset['tbId'] = item.id;
      if (tooltip) span.title = tooltip;
      if (item.segments && item.segments.length > 0) {
        span.classList.add('tb-badge-complex');
        item.segments.forEach((seg, idx) => {
          if (idx > 0) {
            const sep = document.createElement('span');
            sep.className = 'tb-badge-seg-sep';
            sep.setAttribute('aria-hidden', 'true');
            span.appendChild(sep);
          }
          const segEl = seg.href ? document.createElement('a') : document.createElement('span');
          segEl.className = seg.href ? 'tb-badge-seg tb-badge-seg-link' : 'tb-badge-seg';
          if (seg.id) segEl.dataset['segId'] = seg.id;
          if (segEl instanceof HTMLAnchorElement && seg.href) {
            segEl.href = seg.href;
            if (seg.target) {
              segEl.target = seg.target;
              if (seg.target === '_blank') segEl.rel = 'noopener noreferrer';
            }
          }
          if (seg.title) {
            segEl.title = seg.title;
            segEl.setAttribute('aria-label', seg.title);
          }
          if (seg.iconUrl || seg.iconSvg) {
            const iconWrap = document.createElement('span');
            iconWrap.className = 'tb-badge-seg-icon';
            iconWrap.setAttribute('aria-hidden', 'true');
            if (seg.iconBg) {
              iconWrap.style.background = seg.iconBg;
              iconWrap.style.padding = '2px';
              iconWrap.style.boxSizing = 'border-box';
            }
            if (seg.iconUrl) {
              const img = document.createElement('img');
              img.src = seg.iconUrl;
              img.alt = '';
              iconWrap.appendChild(img);
            } else if (seg.iconSvg) {
              const iconSpan = createIconSpan(seg.iconSvg);
              const svg = iconSpan.querySelector('svg');
              if (svg) iconWrap.appendChild(svg);
            }
            segEl.appendChild(iconWrap);
          }
          const txt = document.createElement('span');
          txt.textContent = seg.text;
          segEl.appendChild(txt);
          span.appendChild(segEl);
        });
        return span;
      }
      if (item.icon) span.appendChild(createIconSpan(item.icon));
      span.appendChild(document.createTextNode(item.label ? `${item.label}: ${item.text}` : item.text));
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
    if (tooltip) inp.title = tooltip;
    inp.addEventListener('input', () => item.onInput(inp.value));
    return inp;
  }

  /** Subclass hook fired when a toolbar/footer button is clicked. */
  protected onItemAction(_item: ToolbarItemDescriptor): void {}
}

function createIconSpan(icon: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = 'tb-icon';
  span.setAttribute('aria-hidden', 'true');
  const trimmed = icon.trim();
  const safeSvg =
    /^<svg[\s>]/i.test(trimmed) &&
    /<\/svg>$/i.test(trimmed) &&
    !/<script/i.test(trimmed) &&
    !/\son[a-z]+\s*=/i.test(trimmed);
  if (safeSvg) span.innerHTML = trimmed;
  else span.textContent = trimmed;
  return span;
}

export function defineToolbarElement(tagName = 'gme-toolbar'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeToolbarElement);
  }
}

defineToolbarElement();

/** Toolbar item ID that toggles the footer's built-in notification drawer when clicked. */
export const FOOTER_NOTIFICATIONS_ITEM_ID = 'gme:status-notifications';

/**
 * Footer / Status Bar Web Component (`<gme-footer>`), built directly as an
 * extension of `<gme-toolbar>` (`GmeToolbarElement`) sharing the same
 * `ToolbarRegistry` (`GME_TOOLBAR_REGISTRY_CONTEXT`).
 *
 * - Renders items whose effective placement is `'footer'` (all `kind: 'badge'`
 *   items route here by default, plus any buttons/controls with `placement: 'footer'`).
 * - Placed as an independent DOM element in a bottom layout track separate from `<gme-toolbar>`.
 * - Includes an optional fly-up notification drawer bound to `<gme-app>`'s
 *   `GmeWorkspaceStore` when the user clicks the notifications indicator.
 */
export class GmeFooterElement extends GmeToolbarElement {
  private workspace: GmeWorkspaceStore | null = null;
  private unsubWsContext: (() => void) | null = null;
  private unsubWsState: (() => void) | null = null;
  private notificationsOpen = false;
  private readonly drawerEl: HTMLDivElement;

  constructor() {
    super();
    this._placement = 'footer';
    this.barEl.setAttribute('role', 'contentinfo');
    this.barEl.setAttribute('aria-label', 'WebGME Footer');

    const extraStyle = document.createElement('style');
    extraStyle.textContent = `
      .tb-bar {
        padding: 4px 12px;
        gap: 6px;
        background: #f1f5f9;
        border-bottom: none;
        border-top: 1px solid #cbd5e1;
        min-height: 26px;
        font-size: 11px;
      }
      .tb-sep {
        height: 14px;
        background: #cbd5e1;
      }
      .tb-btn {
        padding: 2px 7px;
        font-size: 10.5px;
      }
      .ft-drawer {
        display: none;
        position: absolute;
        right: 12px;
        bottom: calc(100% + 6px);
        width: min(380px, 92vw);
        max-height: 280px;
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        box-shadow: 0 12px 30px rgba(15, 23, 42, 0.22);
        z-index: 60;
        flex-direction: column;
        overflow: hidden;
      }
      .ft-drawer.open { display: flex; }
      .ft-drawer-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 7px 10px;
        background: #f8fafc;
        border-bottom: 1px solid #e2e8f0;
        font-size: 11px;
        font-weight: 700;
        color: #334155;
      }
      .ft-drawer-actions {
        display: inline-flex;
        gap: 6px;
      }
      .ft-drawer-actions button {
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #475569;
        border-radius: 4px;
        padding: 2px 6px;
        font-size: 10px;
        cursor: pointer;
      }
      .ft-drawer-list {
        overflow-y: auto;
        padding: 6px 8px;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .ft-note {
        display: flex;
        align-items: flex-start;
        gap: 7px;
        padding: 6px 8px;
        border-radius: 5px;
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        font-size: 11px;
      }
      .ft-note-dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        margin-top: 4px;
        flex-shrink: 0;
        background: #64748b;
      }
      .ft-note.info .ft-note-dot { background: #2563eb; }
      .ft-note.success .ft-note-dot { background: #16a34a; }
      .ft-note.warning .ft-note-dot { background: #d97706; }
      .ft-note.error .ft-note-dot { background: #dc2626; }
      .ft-note-body { flex: 1; min-width: 0; }
      .ft-note-msg { color: #0f172a; word-break: break-word; }
      .ft-note-meta { font-size: 10px; color: #64748b; margin-top: 2px; }
      .ft-note-dismiss {
        border: none;
        background: transparent;
        color: #94a3b8;
        cursor: pointer;
        font-size: 13px;
        line-height: 1;
        padding: 0 2px;
      }
      .ft-note-dismiss:hover { color: #334155; }
      .ft-empty {
        padding: 14px 8px;
        text-align: center;
        color: #94a3b8;
        font-size: 11px;
      }
    `;
    this.shadowRoot?.appendChild(extraStyle);

    this.drawerEl = document.createElement('div');
    this.drawerEl.className = 'ft-drawer';
    this.drawerEl.setAttribute('role', 'dialog');
    this.drawerEl.setAttribute('aria-label', 'Notifications');
    this.wrapEl.appendChild(this.drawerEl);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.getAttribute('auto-wire') !== 'false') {
      this.unsubWsContext?.();
      this.unsubWsContext = requestContext(
        this,
        GME_WORKSPACE_CONTEXT,
        (ws) => this.bindWorkspace(ws),
        true,
      );
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubWsContext?.();
    this.unsubWsContext = null;
    this.unsubWsState?.();
    this.unsubWsState = null;
    this.workspace = null;
  }

  setWorkspace(ws: GmeWorkspaceStore | null): void {
    this.bindWorkspace(ws);
  }

  openNotifications(): void {
    this.notificationsOpen = true;
    this.workspace?.markNotificationsRead();
    this.renderNotifications();
  }

  closeNotifications(): void {
    this.notificationsOpen = false;
    this.drawerEl.classList.remove('open');
  }

  toggleNotifications(): void {
    if (this.notificationsOpen) this.closeNotifications();
    else this.openNotifications();
  }

  protected override onItemAction(item: ToolbarItemDescriptor): void {
    if (item.id === FOOTER_NOTIFICATIONS_ITEM_ID) {
      this.toggleNotifications();
    }
  }

  private bindWorkspace(ws: GmeWorkspaceStore | null): void {
    if (this.workspace === ws) return;
    this.unsubWsState?.();
    this.unsubWsState = null;
    this.workspace = ws;
    if (ws) {
      this.unsubWsState = ws.subscribe(() => {
        if (this.notificationsOpen) this.renderNotifications();
      });
    }
    if (this.notificationsOpen) this.renderNotifications();
  }

  private renderNotifications(): void {
    this.drawerEl.classList.toggle('open', this.notificationsOpen);
    if (!this.notificationsOpen) return;
    this.drawerEl.replaceChildren();

    const notes: readonly GmeNotification[] = this.workspace?.getState().notifications ?? [];

    const head = document.createElement('div');
    head.className = 'ft-drawer-head';
    const title = document.createElement('span');
    title.textContent = `Notifications (${notes.length})`;
    const actions = document.createElement('div');
    actions.className = 'ft-drawer-actions';
    if (notes.length > 0 && this.workspace) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.textContent = 'Clear';
      clearBtn.addEventListener('click', () => this.workspace?.clearNotifications());
      actions.appendChild(clearBtn);
    }
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close notifications';
    closeBtn.addEventListener('click', () => this.closeNotifications());
    actions.appendChild(closeBtn);
    head.append(title, actions);
    this.drawerEl.appendChild(head);

    const list = document.createElement('div');
    list.className = 'ft-drawer-list';
    if (notes.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ft-empty';
      empty.textContent = 'No notifications.';
      list.appendChild(empty);
    } else {
      for (const note of [...notes].reverse()) {
        const row = document.createElement('div');
        row.className = `ft-note ${note.severity}`;
        const dot = document.createElement('span');
        dot.className = 'ft-note-dot';
        const body = document.createElement('div');
        body.className = 'ft-note-body';
        const msg = document.createElement('div');
        msg.className = 'ft-note-msg';
        msg.textContent = note.message;
        const meta = document.createElement('div');
        meta.className = 'ft-note-meta';
        const time = new Date(note.timestamp).toLocaleTimeString();
        meta.textContent = note.source ? `${note.source} · ${time}` : time;
        body.append(msg, meta);
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'ft-note-dismiss';
        dismiss.textContent = '×';
        dismiss.title = 'Dismiss';
        dismiss.addEventListener('click', () => this.workspace?.dismissNotification(note.id));
        row.append(dot, body, dismiss);
        list.appendChild(row);
      }
    }
    this.drawerEl.appendChild(list);
  }
}

export function defineFooterElement(tagName = 'gme-footer'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeFooterElement);
  }
}

defineFooterElement();

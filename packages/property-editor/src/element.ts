import {
  defineTreeElement,
  POINTER_TARGET_FLAVOR_ID,
  type GmeTreeElement,
  type PointerTargetConfig,
} from '@webgme-viz/tree';
import {
  GME_WORKSPACE_CONTEXT,
  requestContext,
  type GmeClientLike,
  type GmeWorkspaceStore,
  type PropertyEditorConfig,
  type PropertyEditorMode,
  type PropertyGroup,
  type ToolbarRegistryLike,
  type WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import {
  ALL_PROPERTY_GROUPS,
  applyPropertyChange,
  inspectNodeProperties,
  resetPropertyValue,
  resolveEffectivePropertyGroups,
  type PropertyDiffMeta,
  type PropertyItem,
  type PropertySetEntry,
} from './core.js';

type PropertyTabId = PropertyGroup | 'sets';

const GROUP_LABELS: Record<PropertyGroup, string> = {
  attributes: 'Attributes',
  pointers: 'Pointers',
  meta: 'Meta',
  preferences: 'Preferences',
};

function formatDiffVal(v: unknown): string {
  if (v === undefined) return 'unset';
  if (v === null) return 'null';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export const PE_ICON_PROPERTIES =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/><circle cx="6" cy="4" r="1.4" fill="#ffffff"/><circle cx="10.5" cy="8" r="1.4" fill="#ffffff"/><circle cx="5.5" cy="12" r="1.4" fill="#ffffff"/></svg>';

export interface PropertyEditorToolbarButtonOptions {
  readonly id?: string;
  readonly sourceId?: string;
  readonly label?: string;
  readonly icon?: string;
  readonly title?: string;
  readonly group?: string;
  readonly align?: 'start' | 'end';
  readonly priority?: number;
  readonly onClick?: () => void | Promise<void>;
}

export interface AttachPropertyEditorOptions {
  /** Automatically mirror visualizer selection changes (default `true` for panel mode, `false` for popup mode) */
  followSelection?: boolean;
  /** Fall back to `visualizer.getContext().activeObjectId` when selection is empty (default `true`) */
  fallbackToActiveObject?: boolean;
}

/**
 * Reusable Shadow DOM WebGME Property Editor component (`<gme-property-editor>`).
 *
 * Configurable as EITHER:
 * - `mode="panel"` — a docked layout widget synced to canvas selection or explicit `nodeIds`
 * - `mode="popup"` — a popup context form opened on demand over the canvas via `openForNodes(ids)`
 *
 * Configurable via `config` (`PropertyEditorConfig`, also inherited automatically from the
 * active `VisualizationFlavor.propertyEditor`) to hide entire tabs, preference subgroups,
 * or specific keys, or force keys read-only.
 */
const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

export class GmePropertyEditorElement extends BaseHTMLElement {
  static observedAttributes = ['mode', 'groups'];

  private client: GmeClientLike | null = null;
  private visualizer: WebGMEVisualizer | null = null;
  private unsubs: Array<() => void> = [];
  private _mode: PropertyEditorMode = 'panel';
  private _groups: PropertyGroup[] | null = null;
  private _config: PropertyEditorConfig = {};
  private popupConfigOverride: PropertyEditorConfig | null = null;
  private showHiddenInternalsOverride: boolean | null = null;
  private activeGroup: PropertyTabId = 'attributes';
  private nodeIds: string[] = [];
  private followSelection = true;
  private fallbackToActiveObject = true;
  private isOpen = false;
  private pointerPickerOpen = false;
  private popupResolve: (() => void) | null = null;
  private inlineErrors = new Map<string, string>();
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;
  private toolbarRegistry: ToolbarRegistryLike | null = null;
  private toolbarButtonOptions: PropertyEditorToolbarButtonOptions = {};
  private unsubToolbar: (() => void) | null = null;

  private readonly containerEl: HTMLDivElement;
  private readonly panelEl: HTMLDivElement;
  private readonly topSlotWrap: HTMLDivElement;
  private readonly pointerPickerEl: GmeTreeElement<PointerTargetConfig, any>;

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
          z-index: 45;
          pointer-events: none;
        }
        .pe-backdrop {
          width: 100%;
          height: 100%;
          display: flex;
          flex-direction: column;
        }
        :host([mode="popup"]) .pe-backdrop {
          display: none;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.42);
          padding: 16px;
          box-sizing: border-box;
          pointer-events: auto;
        }
        :host([mode="popup"]) .pe-backdrop.open {
          display: flex;
        }
        .pe-panel {
          display: flex;
          flex-direction: column;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          overflow: hidden;
          height: 100%;
          min-height: 0;
        }
        :host([mode="panel"]) .pe-panel {
          border: 0;
          border-radius: 0;
        }
        :host([mode="popup"]) .pe-panel {
          width: min(520px, 100%);
          max-height: 86vh;
          height: auto;
          box-shadow: 0 20px 44px rgba(15, 23, 42, 0.28);
        }
        .pe-header {
          padding: 10px 12px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 8px;
        }
        .pe-top-slot {
          flex-shrink: 0;
        }
        .pe-title-wrap { min-width: 0; flex: 1; }
        .pe-title {
          font-size: 13px;
          font-weight: 700;
          color: #0f172a;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .pe-meta-row {
          margin-top: 3px;
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          font-size: 10px;
          color: #64748b;
        }
        .pe-pill {
          background: #e2e8f0;
          color: #334155;
          padding: 1px 6px;
          border-radius: 999px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        }
        .pe-pill.ro { background: #fef3c7; color: #92400e; font-family: inherit; font-weight: 600; }
        .pe-close-btn {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #475569;
          border-radius: 4px;
          width: 24px;
          height: 24px;
          line-height: 1;
          font-size: 14px;
          cursor: pointer;
          flex-shrink: 0;
        }
        .pe-close-btn:hover { background: #f1f5f9; color: #0f172a; }
        .pe-header-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
        .pe-debug-btn {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #475569;
          border-radius: 4px;
          height: 22px;
          padding: 0 6px;
          font-size: 10px;
          font-weight: 600;
          cursor: pointer;
        }
        .pe-debug-btn:hover { background: #f1f5f9; color: #0f172a; }
        .pe-debug-btn.active { background: #dbeafe; border-color: #2563eb; color: #1d4ed8; }
        .pe-tabs {
          display: flex;
          border-bottom: 1px solid #e2e8f0;
          background: #f8fafc;
          padding: 0 6px;
          gap: 2px;
        }
        .pe-tab {
          flex: 1;
          border: 0;
          border-bottom: 2px solid transparent;
          background: transparent;
          padding: 7px 6px;
          font-size: 11px;
          font-weight: 600;
          color: #64748b;
          cursor: pointer;
          white-space: nowrap;
        }
        .pe-tab:hover { color: #0f172a; }
        .pe-tab.active {
          color: #1d4ed8;
          border-bottom-color: #2563eb;
          background: #ffffff;
        }
        .pe-body {
          flex: 1;
          overflow-y: auto;
          padding: 8px 12px 12px;
          min-height: 140px;
        }
        .pe-empty {
          padding: 24px 12px;
          text-align: center;
          color: #94a3b8;
          font-size: 12px;
        }
        .pe-subgroup {
          font-size: 10px;
          font-weight: 700;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: #64748b;
          margin: 10px 0 4px;
          padding-bottom: 2px;
          border-bottom: 1px solid #f1f5f9;
        }
        .pe-subgroup:first-child { margin-top: 2px; }
        .pe-row {
          display: grid;
          grid-template-columns: minmax(96px, 38%) 1fr auto;
          align-items: start;
          gap: 6px;
          padding: 4px 0;
          border-bottom: 1px solid #f8fafc;
        }
        .pe-key {
          font-size: 11px;
          padding-top: 4px;
          word-break: break-word;
          color: #0f172a;
          font-weight: 600;
        }
        .pe-key.inherited {
          font-weight: 400;
          font-style: italic;
          color: #64748b;
        }
        .pe-lang-badge {
          display: inline-block;
          margin-left: 4px;
          font-size: 9px;
          font-style: normal;
          font-weight: 600;
          padding: 0 4px;
          border-radius: 3px;
          background: #dbeafe;
          color: #1d4ed8;
          vertical-align: middle;
        }
        .pe-control-wrap {
          display: flex;
          flex-direction: column;
          gap: 2px;
          min-width: 0;
        }
        .pe-control-wrap input[type="text"],
        .pe-control-wrap input[type="password"],
        .pe-control-wrap input[type="number"],
        .pe-control-wrap select,
        .pe-control-wrap textarea {
          width: 100%;
          box-sizing: border-box;
          font-family: inherit;
          font-size: 11px;
          padding: 4px 6px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          background: #ffffff;
          color: #0f172a;
        }
        .pe-control-wrap textarea {
          min-height: 58px;
          resize: vertical;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        }
        .pe-control-wrap input:disabled,
        .pe-control-wrap select:disabled,
        .pe-control-wrap textarea:disabled {
          background: #f8fafc;
          color: #64748b;
        }
        .pe-control-wrap .mixed {
          border-color: #f89406;
          color: #b45309;
        }
        .pe-control-wrap input.mixed::placeholder,
        .pe-control-wrap textarea.mixed::placeholder {
          color: #f89406;
          font-style: italic;
        }
        .pe-color-row {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .pe-color-row input[type="color"] {
          width: 26px;
          height: 24px;
          padding: 1px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          background: #ffffff;
          cursor: pointer;
          flex-shrink: 0;
        }
        .pe-ptr-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          padding: 4px 6px;
          border: 1px solid #e2e8f0;
          border-radius: 4px;
          background: #f8fafc;
          font-size: 11px;
        }
        .pe-ptr-target {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          color: #334155;
          flex: 1;
          min-width: 0;
        }
        .pe-ptr-actions {
          display: flex;
          align-items: center;
          gap: 4px;
          flex-shrink: 0;
        }
        .pe-ptr-pick {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #1d4ed8;
          border-radius: 4px;
          height: 22px;
          padding: 0 6px;
          font-size: 10px;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
        }
        .pe-ptr-pick:hover {
          background: #eff6ff;
          border-color: #93c5fd;
        }
        .pe-ptr-picker {
          position: fixed;
          inset: 0;
          z-index: 90;
        }
        .pe-ptr-clear,
        .pe-reset-btn {
          border: 1px solid #e2e8f0;
          background: #ffffff;
          color: #64748b;
          border-radius: 4px;
          width: 22px;
          height: 22px;
          line-height: 1;
          font-size: 12px;
          cursor: pointer;
          padding: 0;
          flex-shrink: 0;
        }
        .pe-reset-btn:hover,
        .pe-ptr-clear:hover {
          background: #fef2f2;
          border-color: #fca5a5;
          color: #b91c1c;
        }
        .pe-reset-placeholder { width: 22px; height: 22px; }
        .pe-error { font-size: 10px; color: #dc2626; }
        .pe-row.has-diff { border-left: 3px solid #0284c7; padding-left: 6px; }
        .pe-row.has-conflict { border-left: 3px solid #dc2626; padding-left: 6px; background: #fef2f2; }
        .pe-diff-chips {
          display: flex;
          flex-wrap: wrap;
          gap: 4px;
          margin-top: 4px;
        }
        .pe-diff-chip {
          font-size: 10px;
          padding: 1px 5px;
          border-radius: 3px;
          background: #f1f5f9;
          color: #334155;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        }
        .pe-diff-chip.mine { background: #dcfce7; color: #166534; }
        .pe-diff-chip.theirs { background: #e0f2fe; color: #075985; }
        .pe-diff-chip.conflict { background: #fee2e2; color: #991b1b; font-weight: 700; font-family: inherit; }
        .pe-diff3 { display: flex; flex-direction: column; gap: 3px; margin-top: 5px; }
        .pe-d3 { display: flex; align-items: baseline; gap: 8px; min-width: 0; padding: 2px 6px; border-radius: 4px; border: 1px solid #cbd5e1; background: #f8fafc; }
        .pe-d3-h { flex: 0 0 74px; font-size: 9px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .pe-d3-v { flex: 1 1 auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #0f172a; overflow-wrap: anywhere; }
        .pe-d3.base .pe-d3-v { color: #64748b; text-decoration: line-through; text-decoration-color: #94a3b8; }
        .pe-d3.mine { border-color: #2563eb; background: #eff6ff; }
        .pe-d3.mine .pe-d3-h { color: #1d4ed8; }
        .pe-d3.theirs { border-color: #dc2626; background: #fef2f2; }
        .pe-d3.theirs .pe-d3-h { color: #b91c1c; }
        .pe-d3-note { font-size: 10px; color: #475569; }
        .pe-d3-note.conflict { color: #991b1b; font-weight: 700; }
        .pe-set-card {
          border: 1px solid #e2e8f0;
          border-radius: 6px;
          padding: 8px 10px;
          margin-bottom: 8px;
          background: #f8fafc;
        }
        .pe-set-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          font-weight: 700;
          margin-bottom: 5px;
        }
        .pe-set-members {
          display: flex;
          flex-wrap: wrap;
          gap: 4px;
        }
        .pe-set-member {
          font-size: 11px;
          padding: 2px 6px;
          border-radius: 4px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          color: #0f172a;
        }
        .pe-footer {
          padding: 8px 12px;
          border-top: 1px solid #e2e8f0;
          background: #f8fafc;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 8px;
          font-size: 11px;
          color: #64748b;
        }
        .pe-footer button {
          font-size: 12px;
          padding: 5px 12px;
          border-radius: 5px;
          border: 1px solid #2563eb;
          background: #2563eb;
          color: #ffffff;
          cursor: pointer;
        }
      </style>
      <div class="pe-backdrop">
        <div class="pe-panel" role="region" aria-label="Property Editor"></div>
      </div>
      <gme-tree class="pe-ptr-picker" mode="popup" flavor="pointer-target" auto-wire="false"></gme-tree>
    `;

    defineTreeElement();
    this.containerEl = shadow.querySelector('.pe-backdrop')!;
    this.panelEl = shadow.querySelector('.pe-panel')!;
    this.topSlotWrap = document.createElement('div');
    this.topSlotWrap.className = 'pe-top-slot';
    const topSlot = document.createElement('slot');
    topSlot.name = 'top';
    this.topSlotWrap.appendChild(topSlot);
    this.pointerPickerEl = shadow.querySelector('.pe-ptr-picker') as GmeTreeElement<
      PointerTargetConfig,
      any
    >;

    this.containerEl.addEventListener('click', (ev) => {
      if (this._mode === 'popup' && ev.target === this.containerEl) {
        this.close();
      }
    });
  }

  private workspace: GmeWorkspaceStore | null = null;
  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubWorkspaceModal: (() => void) | null = null;

  connectedCallback(): void {
    const modeAttr = this.getAttribute('mode');
    if (modeAttr === 'popup' || modeAttr === 'panel') {
      this._mode = modeAttr;
    } else {
      this.setAttribute('mode', this._mode);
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
    this.syncToolbarSource();
  }

  disconnectedCallback(): void {
    this.unsubToolbar?.();
    this.unsubToolbar = null;
    this.unsubWorkspaceContext?.();
    this.unsubWorkspaceContext = null;
    this.unbindWorkspace();
    this.detachVisualizer();
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  /**
   * Registers this component's Properties action in a central `ToolbarRegistry`
   * only while attached to an active `WebGMEVisualizer` or `GmeClientLike`
   * (omitting it on welcome/empty views). Returns a cleanup disposer.
   */
  bindToolbarRegistry(
    registry: ToolbarRegistryLike | null,
    options: PropertyEditorToolbarButtonOptions = {},
  ): () => void {
    this.unsubToolbar?.();
    this.unsubToolbar = null;
    this.toolbarRegistry = registry;
    this.toolbarButtonOptions = options;
    this.syncToolbarSource();
    return () => {
      if (this.toolbarRegistry === registry) {
        this.unsubToolbar?.();
        this.unsubToolbar = null;
        this.toolbarRegistry = null;
        this.toolbarButtonOptions = {};
      }
    };
  }

  private syncToolbarSource(): void {
    const reg = this.toolbarRegistry;
    const active = Boolean(reg && (this.visualizer || this.client));
    if (!active) {
      this.unsubToolbar?.();
      this.unsubToolbar = null;
      return;
    }
    const opts = this.toolbarButtonOptions;
    const sourceId = opts.sourceId ?? 'component:property-editor';
    this.unsubToolbar?.();
    this.unsubToolbar = reg!.registerSource(
      sourceId,
      [
        {
          id: opts.id ?? 'component:property-editor',
          kind: 'button',
          label: opts.label ?? 'Properties',
          icon: opts.icon ?? PE_ICON_PROPERTIES,
          title: opts.title ?? 'Properties (inspect & edit selected element)',
          group: opts.group ?? 'inspector',
          align: opts.align ?? 'end',
          active: this._mode === 'popup' ? this.isOpen : false,
          onClick: () => {
            if (opts.onClick) {
              return opts.onClick();
            }
            if (this._mode === 'popup') {
              const sel = this.visualizer?.engine.getSelection();
              const ids =
                this.nodeIds.length > 0
                  ? this.nodeIds
                  : sel && (sel.nodeIds.length > 0 || sel.edgeIds.length > 0)
                    ? [...sel.nodeIds, ...sel.edgeIds]
                    : this.visualizer?.getContext().activeObjectId !== null &&
                        this.visualizer?.getContext().activeObjectId !== undefined
                      ? [this.visualizer.getContext().activeObjectId!]
                      : [];
              if (ids.length > 0) {
                return this.openForNodes(ids);
              }
            } else {
              this.dispatchEvent(
                new CustomEvent('gme-panel-focus', {
                  detail: { component: 'property-editor', nodeIds: this.nodeIds },
                  bubbles: true,
                  composed: true,
                }),
              );
            }
          },
        },
      ],
      { priority: opts.priority ?? 40 },
    );
  }

  private bindWorkspace(ws: GmeWorkspaceStore): void {
    if (this.workspace === ws) return;
    this.unbindWorkspace();
    this.workspace = ws;

    const syncFromWorkspace = () => {
      const active = ws.getActiveEditor();
      if (active?.visualizer) {
        if (this.visualizer !== active.visualizer) {
          this.attachVisualizer(active.visualizer, {
            followSelection: this._mode === 'panel',
            fallbackToActiveObject: this._mode === 'panel',
          });
        } else if (this._mode === 'panel') {
          this.render();
        }
      } else {
        if (this.visualizer) {
          this.detachVisualizer();
        }
        const c = ws.getClient();
        if (c !== this.client) this.setClient(c);
        if (this._mode === 'panel') {
          const wsState = ws.getState();
          const ids =
            wsState.selectionNodeIds.length > 0
              ? [...wsState.selectionNodeIds]
              : wsState.activeObjectId !== null
                ? [wsState.activeObjectId]
                : [];
          this.setNodeIds(ids);
        }
      }
    };

    this.unsubWorkspaceState = ws.subscribe(() => syncFromWorkspace());
    this.unsubWorkspaceModal = ws.registerModalHandler('property-editor', async (req, meta) => {
      const rawIds = req.initialData?.['nodeIds'];
      const nodeIds = Array.isArray(rawIds)
        ? rawIds.map(String)
        : [req.nodeId ?? req.edgeId].filter((x): x is string => Boolean(x));
      const groups = Array.isArray(req.initialData?.['groups'])
        ? (req.initialData['groups'] as PropertyGroup[])
        : undefined;
      const hostViz = meta.host?.getVisualizer?.() ?? ws.getActiveEditor()?.visualizer ?? null;

      if (this._mode === 'panel') {
        if (hostViz && hostViz !== this.visualizer) {
          this.attachVisualizer(hostViz, { followSelection: true, fallbackToActiveObject: true });
        }
        this.setNodeIds(nodeIds);
        this.dispatchEvent(
          new CustomEvent('gme-panel-focus', {
            detail: { component: 'property-editor', nodeIds },
            bubbles: true,
            composed: true,
          }),
        );
        return null;
      }

      if (hostViz) {
        this.attachVisualizer(hostViz, { followSelection: false, fallbackToActiveObject: false });
      }
      await this.openForNodes(nodeIds, { groups });
      return null;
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

  attributeChangedCallback(name: string, _oldVal: string | null, newVal: string | null): void {
    if (name === 'mode' && (newVal === 'panel' || newVal === 'popup')) {
      this._mode = newVal;
      if (newVal === 'panel') {
        this.isOpen = false;
        this.containerEl.classList.remove('open');
      }
      if (this.workspace && this.visualizer) {
        this.attachVisualizer(this.visualizer, {
          followSelection: newVal === 'panel',
          fallbackToActiveObject: newVal === 'panel',
        });
      }
      this.render();
    } else if (name === 'groups' && newVal) {
      const parsed = newVal
        .split(',')
        .map((s) => s.trim())
        .filter((s): s is PropertyGroup => (ALL_PROPERTY_GROUPS as readonly string[]).includes(s));
      if (parsed.length > 0) {
        this.groups = parsed;
      }
    }
  }

  get mode(): PropertyEditorMode {
    return this._mode;
  }

  set mode(value: PropertyEditorMode) {
    this._mode = value;
    this.setAttribute('mode', value);
    if (this.workspace && this.visualizer) {
      this.attachVisualizer(this.visualizer, {
        followSelection: value === 'panel',
        fallbackToActiveObject: value === 'panel',
      });
    }
    this.render();
  }

  get config(): PropertyEditorConfig {
    return this._config;
  }

  set config(value: PropertyEditorConfig) {
    this._config = { ...value };
    this.render();
  }

  get showHiddenInternals(): boolean {
    return Boolean(this.getEffectiveConfig().showHiddenInternals);
  }

  set showHiddenInternals(value: boolean) {
    this.showHiddenInternalsOverride = Boolean(value);
    this.render();
  }

  private getEffectiveConfig(): PropertyEditorConfig {
    const flavorCfg = this.visualizer?.getFlavor().propertyEditor ?? {};
    const merged: PropertyEditorConfig = {
      ...flavorCfg,
      ...this._config,
      ...(this.popupConfigOverride ?? {}),
      hiddenGroups: [
        ...(flavorCfg.hiddenGroups ?? []),
        ...(this._config.hiddenGroups ?? []),
        ...(this.popupConfigOverride?.hiddenGroups ?? []),
      ],
      hiddenSubGroups: [
        ...(flavorCfg.hiddenSubGroups ?? []),
        ...(this._config.hiddenSubGroups ?? []),
        ...(this.popupConfigOverride?.hiddenSubGroups ?? []),
      ],
      hiddenKeys: [
        ...(flavorCfg.hiddenKeys ?? []),
        ...(this._config.hiddenKeys ?? []),
        ...(this.popupConfigOverride?.hiddenKeys ?? []),
      ],
      internalKeys: [
        ...(flavorCfg.internalKeys ?? []),
        ...(this._config.internalKeys ?? []),
        ...(this.popupConfigOverride?.internalKeys ?? []),
      ],
      readOnlyKeys: [
        ...(flavorCfg.readOnlyKeys ?? []),
        ...(this._config.readOnlyKeys ?? []),
        ...(this.popupConfigOverride?.readOnlyKeys ?? []),
      ],
      readOnlyPointers: [
        ...(flavorCfg.readOnlyPointers ?? []),
        ...(this._config.readOnlyPointers ?? []),
        ...(this.popupConfigOverride?.readOnlyPointers ?? []),
      ],
      hiddenPointerPrefixes: [
        ...(flavorCfg.hiddenPointerPrefixes ?? []),
        ...(this._config.hiddenPointerPrefixes ?? []),
        ...(this.popupConfigOverride?.hiddenPointerPrefixes ?? []),
      ],
      visiblePointers: [
        ...(flavorCfg.visiblePointers ?? []),
        ...(this._config.visiblePointers ?? []),
        ...(this.popupConfigOverride?.visiblePointers ?? []),
      ],
      pointerLabels: {
        ...(flavorCfg.pointerLabels ?? {}),
        ...(this._config.pointerLabels ?? {}),
        ...(this.popupConfigOverride?.pointerLabels ?? {}),
      },
      formatPointerLabel:
        this.popupConfigOverride?.formatPointerLabel ??
        this._config.formatPointerLabel ??
        flavorCfg.formatPointerLabel,
      formatPointerTarget:
        this.popupConfigOverride?.formatPointerTarget ??
        this._config.formatPointerTarget ??
        flavorCfg.formatPointerTarget,
      hidePointerTargetPath:
        this.popupConfigOverride?.hidePointerTargetPath ??
        this._config.hidePointerTargetPath ??
        flavorCfg.hidePointerTargetPath,
      hiddenSetPrefixes: [
        ...(flavorCfg.hiddenSetPrefixes ?? []),
        ...(this._config.hiddenSetPrefixes ?? []),
        ...(this.popupConfigOverride?.hiddenSetPrefixes ?? []),
      ],
      showHiddenInternals:
        this.showHiddenInternalsOverride ??
        this.popupConfigOverride?.showHiddenInternals ??
        this._config.showHiddenInternals ??
        flavorCfg.showHiddenInternals ??
        false,
      pointerPicker: {
        ...(flavorCfg.pointerPicker ?? {}),
        ...(this._config.pointerPicker ?? {}),
        ...(this.popupConfigOverride?.pointerPicker ?? {}),
      },
    };
    if (this._groups && !this.popupConfigOverride?.groups) {
      return { ...merged, groups: this._groups };
    }
    return merged;
  }

  get groups(): readonly PropertyGroup[] {
    return resolveEffectivePropertyGroups(this.getEffectiveConfig());
  }

  set groups(value: readonly PropertyGroup[]) {
    this._groups = value.length > 0 ? [...value] : null;
    const eff = this.groups;
    if (eff.length > 0 && (this.activeGroup === 'sets' || !eff.includes(this.activeGroup))) {
      this.activeGroup = eff[0]!;
    }
    this.render();
  }

  setClient(client: GmeClientLike | null): void {
    this.client = client;
    this.render();
    this.syncToolbarSource();
  }

  setNodeIds(nodeIds: readonly string[]): void {
    this.nodeIds = [...nodeIds];
    this.inlineErrors.clear();
    this.render();
  }

  attachVisualizer(
    visualizer: WebGMEVisualizer,
    options: AttachPropertyEditorOptions = {},
  ): void {
    this.detachVisualizer();
    this.visualizer = visualizer;
    this.client = visualizer.getClient();
    this.followSelection = options.followSelection ?? this._mode === 'panel';
    this.fallbackToActiveObject = options.fallbackToActiveObject ?? true;

    const syncFromSelection = () => {
      if (!this.visualizer || !this.followSelection) return;
      const sel = this.visualizer.engine.getSelection();
      const ids = [...sel.nodeIds, ...sel.edgeIds];
      if (ids.length > 0) {
        this.setNodeIds(ids);
      } else if (this.fallbackToActiveObject) {
        const activeId = this.visualizer.getContext().activeObjectId;
        this.setNodeIds(activeId !== null && activeId !== undefined ? [activeId] : []);
      } else {
        this.setNodeIds([]);
      }
    };

    this.unsubs.push(
      visualizer.engine.on('selectionChange', () => syncFromSelection()),
      visualizer.engine.on('sceneChange', () => {
        if (this._mode === 'panel' || this.isOpen) {
          if (this.followSelection && this.nodeIds.length === 0) {
            syncFromSelection();
          } else {
            this.render();
          }
        }
      }),
    );

    if (this.followSelection) {
      syncFromSelection();
    }
    this.syncToolbarSource();
  }

  detachVisualizer(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.visualizer = null;
    this.syncToolbarSource();
  }

  /**
   * Opens the Property Editor in `popup` mode for the given node IDs and resolves
   * when the user closes the popup.
   */
  openForNodes(
    nodeIds: readonly string[],
    opts?: {
      groups?: readonly PropertyGroup[];
      config?: PropertyEditorConfig;
      initialGroup?: PropertyGroup;
    },
  ): Promise<void> {
    this.popupConfigOverride = opts?.config ?? (opts?.groups ? { groups: opts.groups } : null);
    const effGroups = resolveEffectivePropertyGroups(this.getEffectiveConfig());
    if (opts?.initialGroup && effGroups.includes(opts.initialGroup)) {
      this.activeGroup = opts.initialGroup;
    } else if (
      effGroups.length > 0 &&
      (this.activeGroup === 'sets' || !effGroups.includes(this.activeGroup))
    ) {
      this.activeGroup = effGroups[0]!;
    }
    this.nodeIds = [...nodeIds];
    this.inlineErrors.clear();
    this.isOpen = true;
    this.containerEl.classList.add('open');
    this.render();
    this.syncToolbarSource();

    if (this.keydownHandler) window.removeEventListener('keydown', this.keydownHandler);
    this.keydownHandler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.isOpen && !this.pointerPickerOpen) {
        ev.preventDefault();
        this.close();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);

    return new Promise((resolve) => {
      this.popupResolve = resolve;
    });
  }

  close(): void {
    if (!this.isOpen) return;
    this.pointerPickerEl.close();
    this.pointerPickerOpen = false;
    if (this.shadowRoot?.activeElement instanceof HTMLElement) {
      this.shadowRoot.activeElement.blur();
    }
    this.isOpen = false;
    this.popupConfigOverride = null;
    this.containerEl.classList.remove('open');
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    const resolve = this.popupResolve;
    this.popupResolve = null;
    this.syncToolbarSource();
    resolve?.();
  }

  render(): void {
    this.panelEl.replaceChildren();
    if (!this.client) {
      const empty = document.createElement('div');
      empty.className = 'pe-empty';
      empty.textContent = 'No WebGME client attached.';
      this.panelEl.appendChild(empty);
      return;
    }

    const effectiveCfg = this.getEffectiveConfig();
    const visibleGroups = resolveEffectivePropertyGroups(effectiveCfg);
    const protectedMode = Boolean(this.workspace?.getState().protectedMode);
    const inspection = inspectNodeProperties(this.client, this.nodeIds, {
      ...effectiveCfg,
      protectedMode,
    });
    const hasSetsTab = Boolean(inspection.sets && inspection.sets.length > 0);
    const visibleTabs: PropertyTabId[] = hasSetsTab ? [...visibleGroups, 'sets'] : [...visibleGroups];
    if (visibleTabs.length > 0 && !visibleTabs.includes(this.activeGroup)) {
      this.activeGroup = visibleTabs[0]!;
    }

    // Header
    const header = document.createElement('div');
    header.className = 'pe-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'pe-title-wrap';
    const title = document.createElement('div');
    title.className = 'pe-title';

    if (inspection.nodeIds.length === 0) {
      title.textContent = 'Property Editor';
    } else if (inspection.summary) {
      title.textContent = inspection.summary.name;
    } else {
      title.textContent = `${inspection.nodeIds.length} items selected`;
    }
    titleWrap.appendChild(title);

    if (inspection.summary) {
      const metaRow = document.createElement('div');
      metaRow.className = 'pe-meta-row';
      const idPill = document.createElement('span');
      idPill.className = 'pe-pill';
      idPill.title = 'Node ID / Path';
      idPill.textContent = inspection.summary.id || 'ROOT';
      metaRow.appendChild(idPill);

      if (inspection.summary.metaTypeName || inspection.summary.metaTypeId) {
        const typePill = document.createElement('span');
        typePill.className = 'pe-pill';
        typePill.title = `Meta type: ${inspection.summary.metaTypeId ?? ''}`;
        typePill.textContent = `«${inspection.summary.metaTypeName ?? inspection.summary.metaTypeId}»`;
        metaRow.appendChild(typePill);
      }
      if (inspection.readOnly) {
        const roPill = document.createElement('span');
        roPill.className = 'pe-pill ro';
        roPill.textContent = protectedMode ? 'Protected' : 'Read-only';
        metaRow.appendChild(roPill);
      }
      if (inspection.summary.diffStatus && inspection.summary.diffStatus !== 'unchanged') {
        const stPill = document.createElement('span');
        stPill.className = 'pe-pill';
        stPill.textContent = inspection.summary.diffStatus;
        metaRow.appendChild(stPill);
      }
      titleWrap.appendChild(metaRow);
    }
    header.appendChild(titleWrap);

    const hasPrefixFilter =
      (effectiveCfg.hiddenPointerPrefixes?.length ?? 0) > 0 ||
      (effectiveCfg.hiddenSetPrefixes?.length ?? 0) > 0;
    if (hasPrefixFilter || this._mode === 'popup') {
      const headerActions = document.createElement('div');
      headerActions.className = 'pe-header-actions';
      if (hasPrefixFilter) {
        const showingInternals = Boolean(effectiveCfg.showHiddenInternals);
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = showingInternals ? 'pe-debug-btn active' : 'pe-debug-btn';
        toggleBtn.dataset['action'] = 'toggle-internals';
        toggleBtn.setAttribute('aria-pressed', String(showingInternals));
        toggleBtn.textContent = 'Raw';
        toggleBtn.title = showingInternals
          ? 'Hide internal pointers/sets matching prefix filters'
          : 'Show internal pointers/sets (debug)';
        toggleBtn.addEventListener('click', () => {
          this.showHiddenInternalsOverride = !showingInternals;
          this.render();
        });
        headerActions.appendChild(toggleBtn);
      }
      if (this._mode === 'popup') {
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'pe-close-btn';
        closeBtn.title = 'Close (Esc)';
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', () => this.close());
        headerActions.appendChild(closeBtn);
      }
      header.appendChild(headerActions);
    }
    this.panelEl.appendChild(header);
    this.panelEl.appendChild(this.topSlotWrap);

    // Group Tabs (+ Sets & Mixins when present)
    if (visibleTabs.length > 1) {
      const tabs = document.createElement('div');
      tabs.className = 'pe-tabs';
      for (const tab of visibleTabs) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = tab === this.activeGroup ? 'pe-tab active' : 'pe-tab';
        if (tab === 'sets') {
          const count = inspection.sets?.length ?? 0;
          btn.textContent = count > 0 ? `Sets (${count})` : 'Sets';
        } else {
          const count = inspection.groups[tab].length;
          btn.textContent = count > 0 ? `${GROUP_LABELS[tab]} (${count})` : GROUP_LABELS[tab];
        }
        btn.addEventListener('click', () => {
          this.activeGroup = tab;
          this.render();
        });
        tabs.appendChild(btn);
      }
      this.panelEl.appendChild(tabs);
    }

    // Body
    const body = document.createElement('div');
    body.className = 'pe-body';

    if (inspection.nodeIds.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pe-empty';
      empty.textContent = 'Select a node or connection to inspect its properties.';
      body.appendChild(empty);
    } else if (visibleTabs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pe-empty';
      empty.textContent = 'All property groups are hidden by configuration.';
      body.appendChild(empty);
    } else if (this.activeGroup === 'sets') {
      for (const s of inspection.sets ?? []) {
        body.appendChild(this.renderSetCard(s));
      }
    } else {
      const items = inspection.groups[this.activeGroup] ?? [];
      if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'pe-empty';
        empty.textContent = `No ${GROUP_LABELS[this.activeGroup].toLowerCase()} for this selection.`;
        body.appendChild(empty);
      } else {
        let lastSubGroup: string | undefined;
        for (const item of items) {
          if (item.subGroup && item.subGroup !== lastSubGroup) {
            const sg = document.createElement('div');
            sg.className = 'pe-subgroup';
            sg.textContent = item.subGroup;
            body.appendChild(sg);
            lastSubGroup = item.subGroup;
          }
          body.appendChild(this.renderRow(item, inspection.nodeIds, effectiveCfg));
        }
      }
    }
    this.panelEl.appendChild(body);

    if (this._mode === 'popup') {
      const footer = document.createElement('div');
      footer.className = 'pe-footer';
      footer.style.justifyContent = 'flex-end';
      const updateBtn = document.createElement('button');
      updateBtn.type = 'button';
      updateBtn.textContent = 'Update';
      updateBtn.addEventListener('click', () => this.close());
      footer.appendChild(updateBtn);
      this.panelEl.appendChild(footer);
    }
  }

  private async openPointerPicker(
    item: PropertyItem,
    nodeIds: readonly string[],
    effectiveCfg: PropertyEditorConfig,
  ): Promise<void> {
    if (!this.client || item.readOnly) return;
    const pickerCfg = effectiveCfg.pointerPicker ?? {};
    this.pointerPickerEl.setClient(this.client);
    const currentTargetId = item.isCommon && typeof item.value === 'string' ? item.value : null;
    this.pointerPickerOpen = true;
    let result: { confirmed: boolean; nodeId: string | null };
    try {
      result = await this.pointerPickerEl.openPicker({
        flavor: POINTER_TARGET_FLAVOR_ID,
        title: `Select target for '${item.label ?? item.name}'`,
        initialSelectedId: currentTargetId,
        allowClear: true,
        confirmLabel: 'Set Pointer',
        clearLabel: 'Clear Pointer',
        config: {
          sourceNodeIds: nodeIds,
          pointerName: item.name,
          currentTargetId,
          rootId: pickerCfg.rootId,
          hideConnections: pickerCfg.hideConnections,
          maxDepth: pickerCfg.maxDepth,
          showInvalidNodes: pickerCfg.showInvalidNodes,
          hiddenRelidPrefixes: pickerCfg.hiddenRelidPrefixes,
          showHiddenInternals: pickerCfg.showHiddenInternals ?? effectiveCfg.showHiddenInternals,
        },
      });
    } finally {
      this.pointerPickerOpen = false;
    }
    if (result.confirmed) {
      this.commitChange(item, nodeIds, result.nodeId);
    }
  }

  private commitChange(item: PropertyItem, nodeIds: readonly string[], rawValue: unknown): void {
    if (!this.client) return;
    const res = applyPropertyChange(this.client, nodeIds, item, rawValue);
    if (!res.ok) {
      this.inlineErrors.set(item.key, res.error ?? 'Invalid value');
      this.render();
      return;
    }
    this.inlineErrors.delete(item.key);
    this.dispatchEvent(
      new CustomEvent('gme-property-change', {
        detail: { nodeIds, item, value: rawValue },
        bubbles: true,
        composed: true,
      }),
    );
    this.render();
  }

  /**
   * The three states of a property in a merge, one under the other: what it was (base), what mine made of it, what theirs made
   * of it. Only what a side changed is a row of its own (a change by one side shows base and that side); where both
   * changed it, all three are there, the two sides in the colours of the merge notation (mine blue, theirs red), and a
   * conflict says so. Where both made the same change, one note says that.
   */
  private renderDiffChips(diff: PropertyDiffMeta): HTMLDivElement {
    const chips = document.createElement('div');
    chips.className = 'pe-diff3';
    const bothSet = diff.mine !== undefined && diff.theirs !== undefined;
    const cell = (cls: string, head: string, value: unknown, who?: string): HTMLDivElement => {
      const c = document.createElement('div');
      c.className = `pe-d3 ${cls}`;
      const h = document.createElement('span');
      h.className = 'pe-d3-h';
      h.textContent = who ? `${head} (${who})` : head;
      h.title = h.textContent;
      const v = document.createElement('span');
      v.className = 'pe-d3-v';
      v.textContent = formatDiffVal(value);
      c.append(h, v);
      return c;
    };
    if (diff.before !== undefined) chips.appendChild(cell('base', 'Base', diff.before));
    if (diff.mine !== undefined) chips.appendChild(cell('mine', 'Mine', diff.mine, diff.authors?.['mine']));
    else if (diff.after !== undefined && diff.theirs === undefined) chips.appendChild(cell('mine', 'Target', diff.after));
    if (diff.theirs !== undefined) chips.appendChild(cell('theirs', 'Theirs', diff.theirs, diff.authors?.['theirs']));
    if (bothSet && JSON.stringify(diff.mine) === JSON.stringify(diff.theirs)) {
      const same = document.createElement('div');
      same.className = 'pe-d3-note';
      same.textContent = 'Both sides made the same change';
      chips.appendChild(same);
    }
    if (diff.conflictId) {
      const c = document.createElement('div');
      c.className = 'pe-d3-note conflict';
      c.textContent = diff.vizHint ? `Conflict (${diff.vizHint})` : 'Conflict';
      chips.appendChild(c);
    }
    return chips;
  }

  private renderSetCard(entry: PropertySetEntry): HTMLDivElement {
    const card = document.createElement('div');
    card.className = 'pe-set-card';
    const head = document.createElement('div');
    head.className = 'pe-set-head';
    const title = document.createElement('span');
    title.textContent = entry.isMixin ? `${entry.name} (Mixins)` : entry.name;
    head.appendChild(title);
    if (entry.diff) {
      const badge = document.createElement('span');
      badge.className = `pe-diff-chip${entry.diff.conflictId ? ' conflict' : ''}`;
      badge.textContent = entry.diff.status;
      head.appendChild(badge);
    }
    card.appendChild(head);

    const members = document.createElement('div');
    members.className = 'pe-set-members';
    if (entry.members.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'pe-diff-chip';
      empty.textContent = '(empty)';
      members.appendChild(empty);
    } else {
      for (const m of entry.members) {
        const pill = document.createElement('span');
        pill.className = 'pe-set-member';
        pill.textContent = m.name;
        pill.title = m.id;
        members.appendChild(pill);
      }
    }
    card.appendChild(members);
    if (entry.diff) {
      card.appendChild(this.renderDiffChips(entry.diff));
    }
    return card;
  }

  private renderRow(
    item: PropertyItem,
    nodeIds: readonly string[],
    effectiveCfg: PropertyEditorConfig,
  ): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'pe-row';
    if (item.diff) {
      row.classList.add(item.diff.conflictId ? 'has-conflict' : 'has-diff');
    }

    const keyEl = document.createElement('div');
    keyEl.className = item.isInherited ? 'pe-key inherited' : 'pe-key';
    if (item.desc) keyEl.title = item.desc;
    keyEl.textContent = item.label ?? item.name;
    if (item.multiline && item.multilineType) {
      const badge = document.createElement('span');
      badge.className = 'pe-lang-badge';
      badge.textContent = item.multilineType;
      keyEl.appendChild(badge);
    }

    const ctrlWrap = document.createElement('div');
    ctrlWrap.className = 'pe-control-wrap';

    const mixed = !item.isCommon;

    if (item.valueType === 'boolean') {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(item.value);
      cb.indeterminate = mixed;
      cb.disabled = item.readOnly;
      cb.addEventListener('change', () => this.commitChange(item, nodeIds, cb.checked));
      ctrlWrap.appendChild(cb);
    } else if (item.valueType === 'enum' && item.enumValues && item.enumValues.length > 0) {
      const sel = document.createElement('select');
      sel.disabled = item.readOnly;
      if (mixed) sel.className = 'mixed';
      const blankOpt = document.createElement('option');
      blankOpt.value = '';
      blankOpt.textContent = mixed ? '<multiple values>' : '(unset)';
      sel.appendChild(blankOpt);
      for (const ev of item.enumValues) {
        const opt = document.createElement('option');
        opt.value = String(ev);
        opt.textContent = String(ev);
        if (!mixed && String(item.value ?? '') === String(ev)) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => this.commitChange(item, nodeIds, sel.value));
      ctrlWrap.appendChild(sel);
    } else if (item.valueType === 'color') {
      const colorRow = document.createElement('div');
      colorRow.className = 'pe-color-row';
      const swatch = document.createElement('input');
      swatch.type = 'color';
      swatch.disabled = item.readOnly;
      const curStr = !mixed && typeof item.value === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.value)
        ? item.value
        : '#ffffff';
      swatch.value = curStr;

      const textInp = document.createElement('input');
      textInp.type = 'text';
      textInp.disabled = item.readOnly;
      textInp.placeholder = mixed ? '<multiple values>' : '#rrggbb';
      if (mixed) textInp.className = 'mixed';
      textInp.value = !mixed && item.value !== undefined && item.value !== null ? String(item.value) : '';

      swatch.addEventListener('change', () => {
        textInp.value = swatch.value;
        this.commitChange(item, nodeIds, swatch.value);
      });
      textInp.addEventListener('change', () => this.commitChange(item, nodeIds, textInp.value.trim()));
      colorRow.append(swatch, textInp);
      ctrlWrap.appendChild(colorRow);
    } else if (item.valueType === 'pointer') {
      const ptrRow = document.createElement('div');
      ptrRow.className = 'pe-ptr-row';
      const label = document.createElement('span');
      label.className = 'pe-ptr-target';
      const hidePath = Boolean(effectiveCfg.hidePointerTargetPath) && !effectiveCfg.showHiddenInternals;
      if (mixed) {
        label.textContent = '<multiple targets>';
        label.style.color = '#f89406';
      } else if (typeof item.value === 'string' && item.value) {
        label.textContent = item.targetName
          ? hidePath
            ? item.targetName
            : `${item.targetName} (${item.value})`
          : item.value;
        label.title = hidePath ? (item.targetName ?? item.value) : item.value;
      } else {
        label.textContent = '(null)';
        label.style.color = '#94a3b8';
      }
      ptrRow.appendChild(label);

      const pickerEnabled = effectiveCfg.pointerPicker?.enabled !== false;
      const dispName = item.label ?? item.name;
      if (!item.readOnly && (pickerEnabled || Boolean(item.value))) {
        const ptrActions = document.createElement('div');
        ptrActions.className = 'pe-ptr-actions';
        if (pickerEnabled) {
          const pickBtn = document.createElement('button');
          pickBtn.type = 'button';
          pickBtn.className = 'pe-ptr-pick';
          pickBtn.title = `Select target node for pointer '${dispName}'`;
          pickBtn.textContent = 'Select...';
          pickBtn.addEventListener('click', () => {
            void this.openPointerPicker(item, nodeIds, effectiveCfg);
          });
          ptrActions.appendChild(pickBtn);
        }
        if (item.value) {
          const clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.className = 'pe-ptr-clear';
          clearBtn.title = `Clear pointer '${dispName}'`;
          clearBtn.textContent = '×';
          clearBtn.addEventListener('click', () => this.commitChange(item, nodeIds, null));
          ptrActions.appendChild(clearBtn);
        }
        ptrRow.appendChild(ptrActions);
      }
      ctrlWrap.appendChild(ptrRow);
    } else if (item.multiline) {
      const ta = document.createElement('textarea');
      ta.disabled = item.readOnly;
      if (mixed) ta.className = 'mixed';
      ta.placeholder = mixed ? '<multiple values>' : '';
      ta.value = !mixed && item.value !== undefined && item.value !== null ? String(item.value) : '';
      ta.addEventListener('change', () => this.commitChange(item, nodeIds, ta.value));
      ctrlWrap.appendChild(ta);
    } else {
      const inp = document.createElement('input');
      inp.type =
        item.isPassword
          ? 'password'
          : item.valueType === 'integer' || item.valueType === 'float'
            ? 'number'
            : 'text';
      inp.disabled = item.readOnly;
      if (mixed) inp.className = 'mixed';
      inp.placeholder = mixed ? '<multiple values>' : '';
      if (item.min !== undefined) inp.min = String(item.min);
      if (item.max !== undefined) inp.max = String(item.max);
      if (item.valueType === 'float') inp.step = 'any';
      inp.value = !mixed && item.value !== undefined && item.value !== null ? String(item.value) : '';
      inp.addEventListener('change', () => this.commitChange(item, nodeIds, inp.value));
      ctrlWrap.appendChild(inp);
    }

    const err = this.inlineErrors.get(item.key);
    if (err) {
      const errEl = document.createElement('div');
      errEl.className = 'pe-error';
      errEl.textContent = err;
      ctrlWrap.appendChild(errEl);
    }

    if (item.diff) {
      ctrlWrap.appendChild(this.renderDiffChips(item.diff));
    }

    let resetEl: HTMLElement;
    if (!item.readOnly && !item.isInherited && item.name !== 'name' && item.valueType !== 'pointer') {
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'pe-reset-btn';
      resetBtn.title = `Reset '${item.name}' to inherited value`;
      resetBtn.textContent = '↺';
      resetBtn.addEventListener('click', () => {
        if (!this.client) return;
        resetPropertyValue(this.client, nodeIds, item);
        this.inlineErrors.delete(item.key);
        this.render();
      });
      resetEl = resetBtn;
    } else {
      resetEl = document.createElement('div');
      resetEl.className = 'pe-reset-placeholder';
    }

    row.append(keyEl, ctrlWrap, resetEl);
    return row;
  }
}

export function definePropertyEditorElement(tagName = 'gme-property-editor'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmePropertyEditorElement);
  }
}

definePropertyEditorElement();

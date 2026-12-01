import {
  GME_TOOLBAR_REGISTRY_CONTEXT,
  GME_WORKSPACE_CONTEXT,
  requestContext,
  type GmeClientLike,
  type GmeWorkspaceStore,
  type ToolbarRegistryLike,
  type WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import { PluginRunnerController, type PluginRunnerState } from './controller.js';
import {
  buildDefaultPluginConfig,
  resolveExecutionSide,
  type PluginConfigField,
  type PluginExecutionSide,
  type PluginMetadata,
  type PluginRunnerConfig,
  type PluginRunnerMode,
  type PluginRunnerTab,
  type PluginServiceLike,
} from './core.js';
import { createClientPluginService } from './service.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Configurable WebGME Plugin Runner & Valid-Plugins Manager (`<gme-plugin-runner>`).
 *
 * - Targets the active node by default (`targetPolicy: 'active-node'`), or the selected node
 *   falling back to the active node when configured (`targetPolicy: 'selection-or-active'`).
 * - Bundles executing valid plugins AND managing `validPlugins` (add/remove on the META concept
 *   or the instance, governed by `PluginRunnerConfig`) inside one toolbar-triggered component.
 * - Auto-wires to `<gme-app>` via W3C Context Protocol (`GME_WORKSPACE_CONTEXT` &
 *   `GME_TOOLBAR_REGISTRY_CONTEXT`).
 */
export class GmePluginRunnerElement extends BaseHTMLElement {
  static observedAttributes = ['mode'];

  public readonly controller = new PluginRunnerController();

  private _mode: PluginRunnerMode = 'popup';
  private isOpen = false;
  private explicitService = false;
  private workspace: GmeWorkspaceStore | null = null;
  private visualizer: WebGMEVisualizer | null = null;
  private toolbarRegistry: ToolbarRegistryLike | null = null;
  private unsubWsContext: (() => void) | null = null;
  private unsubTbContext: (() => void) | null = null;
  private unsubWsState: (() => void) | null = null;
  private unsubViz: Array<() => void> = [];
  private unsubToolbarSource: (() => void) | null = null;
  private unsubController: (() => void) | null = null;
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;
  private boundClient: GmeClientLike | null = null;

  private draftConfigPluginId: string | null = null;
  private draftConfig: Record<string, unknown> = {};
  private draftSide: PluginExecutionSide | null = null;
  private manageQuery = '';
  private customPluginInput = '';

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
          position: fixed;
          inset: 0;
          z-index: 48;
          pointer-events: none;
        }
        .pr-backdrop {
          width: 100%;
          height: 100%;
          display: flex;
          flex-direction: column;
        }
        :host([mode="popup"]) .pr-backdrop {
          display: none;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.42);
          padding: 16px;
          box-sizing: border-box;
          pointer-events: auto;
        }
        :host([mode="popup"]) .pr-backdrop.open { display: flex; }
        .pr-panel {
          display: flex;
          flex-direction: column;
          background: #ffffff;
          height: 100%;
          overflow: hidden;
        }
        :host([mode="popup"]) .pr-panel {
          width: min(560px, 95vw);
          max-height: 82vh;
          height: auto;
          border: 1px solid #cbd5e1;
          border-radius: 10px;
          box-shadow: 0 20px 44px rgba(15, 23, 42, 0.28);
        }
        .pr-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 10px 14px;
          background: #f1f5f9;
          border-bottom: 1px solid #e2e8f0;
        }
        .pr-head-main { min-width: 0; }
        .pr-title {
          font-size: 12px;
          font-weight: 700;
          color: #0f172a;
        }
        .pr-target {
          font-size: 11px;
          color: #475569;
          margin-top: 2px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .pr-close {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #475569;
          border-radius: 4px;
          width: 24px;
          height: 24px;
          cursor: pointer;
          font-size: 14px;
          line-height: 1;
        }
        .pr-tabs {
          display: flex;
          gap: 4px;
          padding: 8px 14px 0;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
        }
        .pr-tab {
          border: 1px solid transparent;
          border-bottom: none;
          background: transparent;
          color: #475569;
          padding: 6px 12px;
          font-size: 11.5px;
          font-weight: 600;
          border-radius: 6px 6px 0 0;
          cursor: pointer;
        }
        .pr-tab.active {
          background: #ffffff;
          color: #1d4ed8;
          border-color: #e2e8f0;
          margin-bottom: -1px;
          padding-bottom: 7px;
        }
        .pr-body {
          flex: 1;
          overflow-y: auto;
          padding: 12px 14px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .pr-err {
          padding: 7px 10px;
          border-radius: 6px;
          background: #fef2f2;
          border: 1px solid #fecaca;
          color: #991b1b;
          font-size: 11px;
        }
        .pr-info {
          padding: 7px 10px;
          border-radius: 6px;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          color: #475569;
          font-size: 11px;
        }
        .pr-list {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .pr-card {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 8px 10px;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          background: #ffffff;
          cursor: pointer;
        }
        .pr-card:hover { border-color: #3b82f6; background: #f8fafc; }
        .pr-card.selected { border-color: #2563eb; background: #eff6ff; }
        .pr-card-text { min-width: 0; flex: 1; }
        .pr-card-name { font-weight: 600; color: #0f172a; }
        .pr-card-desc { font-size: 11px; color: #64748b; margin-top: 2px; }
        .pr-pill {
          display: inline-block;
          padding: 2px 7px;
          border-radius: 999px;
          font-size: 10px;
          font-weight: 600;
          background: #e2e8f0;
          color: #334155;
          white-space: nowrap;
        }
        .pr-pill.success { background: #dcfce7; color: #166534; }
        .pr-pill.error { background: #fee2e2; color: #991b1b; }
        .pr-pill.info { background: #dbeafe; color: #1e40af; }
        .pr-pill.warning { background: #fef3c7; color: #92400e; }
        .pr-form {
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          padding: 10px 12px;
          background: #f8fafc;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .pr-field {
          display: flex;
          flex-direction: column;
          gap: 3px;
        }
        .pr-field label {
          font-size: 11px;
          font-weight: 600;
          color: #334155;
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .pr-field-desc { font-size: 10px; color: #64748b; }
        .pr-input, .pr-select {
          width: 100%;
          box-sizing: border-box;
          font-size: 12px;
          padding: 5px 8px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          background: #ffffff;
          color: #0f172a;
        }
        .pr-row {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .pr-btn {
          border: 1px solid #94a3b8;
          background: #ffffff;
          color: #1e293b;
          border-radius: 5px;
          padding: 5px 10px;
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .pr-btn:hover:not(:disabled) { border-color: #2563eb; color: #1d4ed8; }
        .pr-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .pr-btn.primary {
          background: #2563eb;
          border-color: #1d4ed8;
          color: #ffffff;
        }
        .pr-btn.primary:hover:not(:disabled) { background: #1d4ed8; color: #ffffff; }
        .pr-seg {
          display: inline-flex;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          overflow: hidden;
        }
        .pr-seg button {
          border: none;
          background: #ffffff;
          color: #475569;
          padding: 4px 10px;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
        }
        .pr-seg button.active {
          background: #2563eb;
          color: #ffffff;
        }
        .pr-check-row {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 6px 8px;
          border: 1px solid #e2e8f0;
          border-radius: 5px;
          background: #ffffff;
        }
        .pr-check-row label { flex: 1; display: flex; align-items: center; gap: 8px; cursor: pointer; }
        .pr-msg-list {
          display: flex;
          flex-direction: column;
          gap: 4px;
          margin-top: 6px;
        }
        .pr-msg {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 5px 8px;
          border-radius: 4px;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          font-size: 11px;
        }
        .pr-link {
          border: none;
          background: transparent;
          color: #2563eb;
          text-decoration: underline;
          cursor: pointer;
          font-size: 11px;
          padding: 0;
        }
        .pr-empty {
          padding: 18px 8px;
          text-align: center;
          color: #64748b;
          font-size: 11.5px;
        }
      </style>
      <div class="pr-backdrop">
        <div class="pr-panel" role="dialog" aria-label="Plugin Runner"></div>
      </div>
    `;
    this.backdropEl = shadow.querySelector('.pr-backdrop')!;
    this.panelEl = shadow.querySelector('.pr-panel')!;
    this.backdropEl.addEventListener('click', (ev) => {
      if (this._mode === 'popup' && ev.target === this.backdropEl) {
        this.close();
      }
    });
  }

  connectedCallback(): void {
    const modeAttr = this.getAttribute('mode');
    if (modeAttr === 'panel' || modeAttr === 'popup') this._mode = modeAttr;
    else this.setAttribute('mode', this._mode);

    this.unsubController?.();
    this.unsubController = this.controller.subscribe(() => {
      this.syncToolbar();
      if (this._mode === 'panel' || this.isOpen) this.render();
    });

    if (this.getAttribute('auto-wire') !== 'false') {
      this.unsubWsContext?.();
      this.unsubWsContext = requestContext(
        this,
        GME_WORKSPACE_CONTEXT,
        (ws) => this.bindWorkspace(ws),
        true,
      );
      this.unsubTbContext?.();
      this.unsubTbContext = requestContext(
        this,
        GME_TOOLBAR_REGISTRY_CONTEXT,
        (reg) => this.bindToolbarRegistry(reg),
        true,
      );
    }

    this.syncToolbar();
    this.render();
  }

  disconnectedCallback(): void {
    this.unsubWsContext?.();
    this.unsubWsContext = null;
    this.unsubTbContext?.();
    this.unsubTbContext = null;
    this.unsubWsState?.();
    this.unsubWsState = null;
    this.detachVisualizer();
    this.unsubToolbarSource?.();
    this.unsubToolbarSource = null;
    this.unsubController?.();
    this.unsubController = null;
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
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

  get mode(): PluginRunnerMode {
    return this._mode;
  }

  set mode(value: PluginRunnerMode) {
    this._mode = value;
    this.setAttribute('mode', value);
    this.render();
  }

  get config(): PluginRunnerConfig {
    return this.controller.getConfig();
  }

  set config(value: PluginRunnerConfig) {
    this.controller.setConfig(value);
    this.syncToolbar();
    this.render();
  }

  get service(): PluginServiceLike | null {
    return this.controller.getService();
  }

  set service(value: PluginServiceLike | null) {
    this.explicitService = value !== null;
    this.controller.setService(value);
    if (value) {
      void this.controller.refreshAvailablePlugins();
    }
  }

  setClient(client: GmeClientLike | null): void {
    this.boundClient = client;
    this.controller.setClient(client);
    if (!this.explicitService) {
      const svc = client ? createClientPluginService(client) : null;
      this.controller.setService(svc);
      if (svc) void this.controller.refreshAvailablePlugins();
    }
  }

  attachVisualizer(visualizer: WebGMEVisualizer): void {
    this.detachVisualizer();
    this.visualizer = visualizer;
    this.setClient(visualizer.getClient());
    const syncViz = () => {
      const sel = visualizer.engine.getSelection();
      this.controller.setTargetInput({
        selectionNodeIds: sel.nodeIds,
        selectionEdgeIds: sel.edgeIds,
        activeObjectId: visualizer.getContext().activeObjectId,
      });
    };
    this.unsubViz = [
      visualizer.engine.on('selectionChange', syncViz),
      visualizer.engine.on('sceneChange', syncViz),
    ];
    syncViz();
  }

  detachVisualizer(): void {
    for (const u of this.unsubViz) u();
    this.unsubViz = [];
    this.visualizer = null;
  }

  bindToolbarRegistry(registry: ToolbarRegistryLike | null): void {
    if (this.toolbarRegistry === registry) return;
    this.unsubToolbarSource?.();
    this.unsubToolbarSource = null;
    this.toolbarRegistry = registry;
    this.syncToolbar();
  }

  open(tab?: PluginRunnerTab, pluginId?: string): void {
    if (tab) this.controller.setActiveTab(tab);
    if (pluginId) {
      this.controller.selectPlugin(pluginId);
      void this.controller.loadMetadata(pluginId);
    }
    this.isOpen = true;
    this.backdropEl.classList.add('open');
    void this.controller.refreshAvailablePlugins();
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

  private bindWorkspace(ws: GmeWorkspaceStore | null): void {
    if (this.workspace === ws) return;
    this.unsubWsState?.();
    this.unsubWsState = null;
    this.workspace = ws;
    this.controller.setWorkspace(ws);
    if (!ws) return;

    const sync = () => {
      const st = ws.getState();
      const client = ws.getClient();
      if (client !== this.boundClient) {
        this.setClient(client);
      }
      this.controller.setTargetInput({
        selectionNodeIds: st.selectionNodeIds,
        selectionEdgeIds: st.selectionEdgeIds,
        activeObjectId: st.activeObjectId,
      });
    };

    this.unsubWsState = ws.subscribe(sync);
    sync();
  }

  private syncToolbar(): void {
    this.unsubToolbarSource?.();
    this.unsubToolbarSource = null;
    if (!this.toolbarRegistry) return;
    if (this.getAttribute('toolbar-button') === 'false' || this.controller.getConfig().toolbarButton === false) {
      return;
    }
    const items = this.controller.buildToolbarItems((tab, pluginId) => {
      if (this._mode === 'panel') {
        if (tab) this.controller.setActiveTab(tab);
        if (pluginId) {
          this.controller.selectPlugin(pluginId);
          void this.controller.loadMetadata(pluginId);
        }
        this.dispatchEvent(
          new CustomEvent('gme-panel-focus', {
            detail: { component: 'plugin-runner', tab, pluginId },
            bubbles: true,
            composed: true,
          }),
        );
      } else {
        this.open(tab, pluginId);
      }
    });
    this.unsubToolbarSource = this.toolbarRegistry.registerSource('plugin-runner', items, {
      priority: 40,
      active: true,
    });
  }

  private ensureDraftConfig(meta: PluginMetadata): void {
    if (this.draftConfigPluginId !== meta.id) {
      this.draftConfigPluginId = meta.id;
      this.draftConfig = buildDefaultPluginConfig(meta);
      this.draftSide = null;
    }
  }

  render(): void {
    const st = this.controller.getState();
    this.panelEl.replaceChildren();

    // Header
    const head = document.createElement('div');
    head.className = 'pr-head';
    const headMain = document.createElement('div');
    headMain.className = 'pr-head-main';
    const title = document.createElement('div');
    title.className = 'pr-title';
    title.textContent = 'Plugins';
    const targetLine = document.createElement('div');
    targetLine.className = 'pr-target';
    const srcLabel = st.target.source === 'selection' ? 'Selected' : 'Context';
    const conceptPart =
      !st.target.isSameAsConcept && st.target.conceptName
        ? ` · Concept: ${st.target.conceptName}`
        : '';
    targetLine.textContent = `${srcLabel}: ${st.target.targetName}${conceptPart}`;
    headMain.append(title, targetLine);
    head.appendChild(headMain);

    if (this._mode === 'popup') {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'pr-close';
      closeBtn.textContent = '×';
      closeBtn.title = 'Close (Esc)';
      closeBtn.addEventListener('click', () => this.close());
      head.appendChild(closeBtn);
    }
    this.panelEl.appendChild(head);

    // Tabs
    const tabs = document.createElement('div');
    tabs.className = 'pr-tabs';
    const tabDefs: Array<[PluginRunnerTab, string]> = [
      ['run', `Run (${st.validInfo.effectivePlugins.length})`],
      ...(st.manageTarget.allowed ? ([['manage', 'Manage Valid Plugins']] as Array<[PluginRunnerTab, string]>) : []),
      ['results', `Results (${st.results.length})`],
    ];
    for (const [id, label] of tabDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `pr-tab${st.activeTab === id ? ' active' : ''}`;
      btn.textContent = label;
      btn.addEventListener('click', () => this.controller.setActiveTab(id));
      tabs.appendChild(btn);
    }
    this.panelEl.appendChild(tabs);

    // Body
    const body = document.createElement('div');
    body.className = 'pr-body';
    if (st.errorMessage) {
      const err = document.createElement('div');
      err.className = 'pr-err';
      err.textContent = st.errorMessage;
      body.appendChild(err);
    }

    if (st.activeTab === 'run') {
      this.renderRunTab(body, st);
    } else if (st.activeTab === 'manage') {
      this.renderManageTab(body, st);
    } else {
      this.renderResultsTab(body, st);
    }

    this.panelEl.appendChild(body);
  }

  private renderRunTab(body: HTMLDivElement, st: PluginRunnerState): void {
    const valid = st.validInfo.effectivePlugins;
    if (valid.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pr-empty';
      empty.textContent = `No valid plugins registered for ${st.target.targetName}.`;
      body.appendChild(empty);
      if (st.manageTarget.allowed) {
        const row = document.createElement('div');
        row.style.textAlign = 'center';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pr-btn primary';
        btn.textContent = 'Manage Valid Plugins →';
        btn.addEventListener('click', () => this.controller.setActiveTab('manage'));
        row.appendChild(btn);
        body.appendChild(row);
      }
      return;
    }

    const list = document.createElement('div');
    list.className = 'pr-list';
    for (const pluginId of valid) {
      const meta = st.metadataById[pluginId];
      const isSelected = st.selectedPluginId === pluginId;
      const card = document.createElement('div');
      card.className = `pr-card${isSelected ? ' selected' : ''}`;
      card.dataset['pluginId'] = pluginId;
      const txt = document.createElement('div');
      txt.className = 'pr-card-text';
      const name = document.createElement('div');
      name.className = 'pr-card-name';
      name.textContent = meta?.name ?? pluginId;
      txt.appendChild(name);
      if (meta?.description) {
        const desc = document.createElement('div');
        desc.className = 'pr-card-desc';
        desc.textContent = meta.description;
        txt.appendChild(desc);
      }
      const pill = document.createElement('span');
      pill.className = 'pr-pill';
      pill.textContent = st.validInfo.hasInstanceOverride ? 'instance' : 'concept';
      card.append(txt, pill);
      card.addEventListener('click', () => {
        this.controller.selectPlugin(pluginId);
        void this.controller.loadMetadata(pluginId);
      });
      list.appendChild(card);
    }
    body.appendChild(list);

    const activeId = st.selectedPluginId && valid.includes(st.selectedPluginId) ? st.selectedPluginId : valid[0]!;
    const meta = st.metadataById[activeId];
    if (!meta) {
      void this.controller.loadMetadata(activeId);
      return;
    }

    this.ensureDraftConfig(meta);
    const form = document.createElement('div');
    form.className = 'pr-form';
    const formHead = document.createElement('div');
    formHead.className = 'pr-row';
    const strong = document.createElement('strong');
    strong.textContent = `Configure & Run: ${meta.name}`;
    formHead.appendChild(strong);
    if (meta.version) {
      const ver = document.createElement('span');
      ver.className = 'pr-pill';
      ver.textContent = `v${meta.version}`;
      formHead.appendChild(ver);
    }
    form.appendChild(formHead);

    for (const field of meta.configStructure ?? []) {
      form.appendChild(this.renderConfigField(field));
    }

    const svc = this.controller.getService();
    const caps = svc?.capabilities ?? { runBrowser: false, runServer: false, abort: false };
    const canServer = caps.runServer && !meta.disableServerSideExecution;
    const canBrowser = caps.runBrowser && !meta.disableBrowserSideExecution;
    const defaultSide = resolveExecutionSide(
      meta,
      this.draftSide ?? this.controller.getConfig().defaultExecutionSide ?? 'auto',
      caps,
    );

    const footerRow = document.createElement('div');
    footerRow.className = 'pr-row';
    if (canServer && canBrowser) {
      const sideSel = document.createElement('select');
      sideSel.className = 'pr-select';
      sideSel.style.width = 'auto';
      for (const [val, label] of [
        ['server', 'Run on Server'],
        ['browser', 'Run in Browser'],
      ] as const) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = label;
        opt.selected = defaultSide === val;
        sideSel.appendChild(opt);
      }
      sideSel.addEventListener('change', () => {
        this.draftSide = sideSel.value as PluginExecutionSide;
      });
      footerRow.appendChild(sideSel);
    }

    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'pr-btn primary';
    runBtn.disabled = Boolean(st.runningPluginId) || !defaultSide;
    runBtn.textContent = st.runningPluginId === activeId ? 'Running...' : `Run ${meta.name}`;
    runBtn.addEventListener('click', () => {
      void this.controller.runPlugin(activeId, { ...this.draftConfig }, this.draftSide ?? undefined);
    });
    footerRow.appendChild(runBtn);
    form.appendChild(footerRow);
    body.appendChild(form);
  }

  private renderConfigField(field: PluginConfigField): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'pr-field';
    const val = this.draftConfig[field.name];

    if (field.valueType === 'boolean') {
      const lbl = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(val);
      cb.disabled = Boolean(field.readOnly);
      cb.addEventListener('change', () => {
        this.draftConfig[field.name] = cb.checked;
      });
      lbl.append(cb, document.createTextNode(field.displayName ?? field.name));
      wrap.appendChild(lbl);
    } else if (field.valueItems && field.valueItems.length > 0 && field.valueType !== 'sortable') {
      const lbl = document.createElement('label');
      lbl.textContent = field.displayName ?? field.name;
      const sel = document.createElement('select');
      sel.className = 'pr-select';
      sel.disabled = Boolean(field.readOnly);
      for (const optVal of field.valueItems) {
        const opt = document.createElement('option');
        opt.value = String(optVal);
        opt.textContent = String(optVal);
        opt.selected = String(val) === String(optVal);
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        this.draftConfig[field.name] = sel.value;
      });
      wrap.append(lbl, sel);
    } else {
      const lbl = document.createElement('label');
      lbl.textContent = field.displayName ?? field.name;
      const inp = document.createElement('input');
      inp.className = 'pr-input';
      const isNum =
        field.valueType === 'number' || field.valueType === 'integer' || field.valueType === 'float';
      inp.type = isNum ? 'number' : 'text';
      if (isNum) {
        if (field.minValue !== undefined) inp.min = String(field.minValue);
        if (field.maxValue !== undefined) inp.max = String(field.maxValue);
        if (field.increment !== undefined) inp.step = String(field.increment);
      }
      inp.disabled = Boolean(field.readOnly);
      inp.value = Array.isArray(val) ? val.join(', ') : String(val ?? '');
      inp.addEventListener('input', () => {
        if (isNum) {
          this.draftConfig[field.name] = Number(inp.value);
        } else if (field.valueType === 'sortable') {
          this.draftConfig[field.name] = inp.value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        } else {
          this.draftConfig[field.name] = inp.value;
        }
      });
      wrap.append(lbl, inp);
    }

    if (field.description) {
      const desc = document.createElement('div');
      desc.className = 'pr-field-desc';
      desc.textContent = field.description;
      wrap.appendChild(desc);
    }
    return wrap;
  }

  private renderManageTab(body: HTMLDivElement, st: PluginRunnerState): void {
    const cfg = this.controller.getConfig();
    const mode = cfg.manageTargetMode ?? 'both';

    // Scope selector: Concept vs Instance
    const scopeBar = document.createElement('div');
    scopeBar.className = 'pr-row';
    if (mode === 'both' && !st.target.isSameAsConcept && st.target.conceptNodeId !== null) {
      const seg = document.createElement('div');
      seg.className = 'pr-seg';
      for (const [scope, label] of [
        ['concept', `Concept: ${st.target.conceptName ?? 'META'}`],
        ['instance', `Instance: ${st.target.targetName}`],
      ] as const) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = st.manageTarget.scope === scope ? 'active' : '';
        b.textContent = label;
        b.addEventListener('click', () => this.controller.setManageTarget(scope));
        seg.appendChild(b);
      }
      scopeBar.appendChild(seg);
    } else {
      const pill = document.createElement('span');
      pill.className = 'pr-pill info';
      pill.textContent =
        st.manageTarget.scope === 'concept'
          ? `Editing Concept: ${st.manageTarget.nodeName ?? 'META'}`
          : `Editing Instance: ${st.manageTarget.nodeName ?? st.target.targetName}`;
      scopeBar.appendChild(pill);
    }

    if (st.manageTarget.scope === 'instance' && st.validInfo.hasInstanceOverride && !st.target.instanceReadOnly) {
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'pr-btn';
      resetBtn.textContent = 'Reset to inherited';
      resetBtn.addEventListener('click', () => this.controller.resetInstanceOverride());
      scopeBar.appendChild(resetBtn);
    }
    body.appendChild(scopeBar);

    if (!st.manageTarget.writable && st.manageTarget.reason) {
      const info = document.createElement('div');
      info.className = 'pr-info';
      info.textContent = st.manageTarget.reason;
      body.appendChild(info);
    }

    // Filter + manual add row
    const filterInp = document.createElement('input');
    filterInp.type = 'text';
    filterInp.className = 'pr-input';
    filterInp.placeholder = 'Filter available plugins...';
    filterInp.value = this.manageQuery;
    filterInp.addEventListener('input', () => {
      this.manageQuery = filterInp.value;
      this.render();
    });
    body.appendChild(filterInp);

    const activeIds = new Set(
      st.manageTarget.scope === 'concept'
        ? st.validInfo.conceptPlugins
        : st.validInfo.instanceOwnPlugins ?? st.validInfo.effectivePlugins,
    );
    const catalog = Array.from(
      new Set([...st.availablePlugins, ...st.validInfo.effectivePlugins, ...st.validInfo.conceptPlugins]),
    ).sort((a, b) => a.localeCompare(b));
    const q = this.manageQuery.trim().toLowerCase();
    const visible = q ? catalog.filter((id) => id.toLowerCase().includes(q)) : catalog;

    const list = document.createElement('div');
    list.className = 'pr-list';
    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pr-empty';
      empty.textContent = st.loadingCatalog ? 'Loading plugin catalog...' : 'No plugins match filter.';
      list.appendChild(empty);
    } else {
      for (const pluginId of visible) {
        const row = document.createElement('div');
        row.className = 'pr-check-row';
        const lbl = document.createElement('label');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = activeIds.has(pluginId);
        cb.disabled = !st.manageTarget.writable;
        cb.addEventListener('change', () => {
          this.controller.toggleValidPlugin(pluginId, cb.checked);
        });
        const name = document.createElement('span');
        name.textContent = st.metadataById[pluginId]?.name ?? pluginId;
        lbl.append(cb, name);
        row.appendChild(lbl);

        if (st.manageTarget.scope === 'instance') {
          const badge = document.createElement('span');
          badge.className = 'pr-pill';
          badge.textContent = st.validInfo.hasInstanceOverride ? 'own' : 'inherited';
          row.appendChild(badge);
        }
        list.appendChild(row);
      }
    }
    body.appendChild(list);

    if (st.manageTarget.writable) {
      const addRow = document.createElement('div');
      addRow.className = 'pr-row';
      const customInp = document.createElement('input');
      customInp.type = 'text';
      customInp.className = 'pr-input';
      customInp.style.flex = '1';
      customInp.placeholder = 'Add plugin ID manually...';
      customInp.value = this.customPluginInput;
      customInp.addEventListener('input', () => {
        this.customPluginInput = customInp.value;
      });
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'pr-btn';
      addBtn.textContent = '+ Add';
      addBtn.addEventListener('click', () => {
        const id = this.customPluginInput.trim();
        if (!id) return;
        this.customPluginInput = '';
        this.controller.toggleValidPlugin(id, true);
      });
      addRow.append(customInp, addBtn);
      body.appendChild(addRow);
    }
  }

  private renderResultsTab(body: HTMLDivElement, st: PluginRunnerState): void {
    if (st.results.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pr-empty';
      empty.textContent = 'No plugin executions yet.';
      body.appendChild(empty);
      return;
    }

    const headRow = document.createElement('div');
    headRow.className = 'pr-row';
    headRow.style.justifyContent = 'flex-end';
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'pr-btn';
    clearBtn.textContent = 'Clear Results';
    clearBtn.addEventListener('click', () => this.controller.clearResults());
    headRow.appendChild(clearBtn);
    body.appendChild(headRow);

    const svc = this.controller.getService();
    for (const res of st.results) {
      const card = document.createElement('div');
      card.className = 'pr-form';
      const top = document.createElement('div');
      top.className = 'pr-row';
      const name = document.createElement('strong');
      name.textContent = res.pluginName;
      const status = document.createElement('span');
      status.className = `pr-pill ${res.success ? 'success' : 'error'}`;
      status.textContent = res.success ? 'Success' : 'Failed';
      top.append(name, status);
      card.appendChild(top);

      if (res.error) {
        const err = document.createElement('div');
        err.className = 'pr-err';
        err.textContent = res.error;
        card.appendChild(err);
      }

      if (res.messages.length > 0) {
        const msgs = document.createElement('div');
        msgs.className = 'pr-msg-list';
        for (const msg of res.messages) {
          const row = document.createElement('div');
          row.className = 'pr-msg';
          const text = document.createElement('span');
          text.textContent = msg.message;
          row.appendChild(text);
          const nodeId = msg.activeNode?.id;
          if (typeof nodeId === 'string') {
            const go = document.createElement('button');
            go.type = 'button';
            go.className = 'pr-link';
            go.textContent = `Open ${msg.activeNode?.name ?? nodeId}`;
            go.addEventListener('click', () => {
              this.dispatchEvent(
                new CustomEvent('gme-object-open', {
                  detail: { nodeId },
                  bubbles: true,
                  composed: true,
                }),
              );
            });
            row.appendChild(go);
          }
          msgs.appendChild(row);
        }
        card.appendChild(msgs);
      }

      if (res.artifacts.length > 0) {
        const arts = document.createElement('div');
        arts.className = 'pr-row';
        for (const hash of res.artifacts) {
          const a = document.createElement('a');
          a.className = 'pr-link';
          a.href = svc?.blobDownloadUrl?.(hash) ?? `rest/blob/download/${encodeURIComponent(hash)}`;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = `Download artifact (${hash.slice(0, 8)}…)`;
          arts.appendChild(a);
        }
        card.appendChild(arts);
      }

      body.appendChild(card);
    }
  }
}

export function definePluginRunnerElement(tagName = 'gme-plugin-runner'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmePluginRunnerElement);
  }
}

definePluginRunnerElement();

import { defineDiagramCanvasElement, type GmeDiagramCanvasElement } from '@webgme-viz/diagram-canvas';
import { createMetaEditorFlavor, readMetaSheets } from '@webgme-viz/flavor-meta';
import {
  GME_WORKSPACE_CONTEXT,
  WebGMEVisualizer,
  requestContext,
  type GmeClientLike,
  type GmeWorkspaceStore,
} from '@webgme-viz/visualizer';
import {
  formatLibraryOrigin,
  validateLibraryName,
  isTopLevelLibrary,
  type LibraryManagerConfig,
  type LibraryManagerMode,
  type LibraryServiceLike,
  type LibrarySource,
  type LibrarySummary,
} from './core.js';
import { LibraryManagerController, type LibraryManagerEvent, type LibraryManagerState } from './controller.js';
import { createClientLibraryService, isWebGmeLibraryClient } from './service.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

type SourceKind = LibrarySource['kind'];

const SOURCE_LABELS: Record<SourceKind, string> = {
  file: 'File (.webgmex)',
  url: 'Project URL',
  project: 'Server project',
  seed: 'Seed',
};

interface SourceDraft {
  /** `null` when adding, the library name when updating */
  target: string | null;
  name: string;
  kind: SourceKind;
  blobHash: string;
  url: string;
  projectId: string;
  branchName: string;
  commitHash: string;
  seedName: string;
}

interface Viewer {
  library: string;
  rootId: string;
  visualizer: WebGMEVisualizer;
  canvas: GmeDiagramCanvasElement;
  sheetSelect: HTMLSelectElement;
  title: HTMLElement;
}

/**
 * Configurable WebGME Library Manager (`<gme-library-manager>`).
 *
 * Lists the project's libraries (including nested ones) with their origin and
 * concepts; adds libraries from a `.webgmex` file, an intra-deployment project
 * URL, a project/branch/commit on the server or a seed; updates, refreshes
 * from the origin branch, renames the namespace and removes them. "View
 * metamodel" opens a popup with a read-only MetaEditor canvas scoped to the
 * library root (one library at a time), so library sheets never mix into the
 * project's own MetaEditor.
 */
export class GmeLibraryManagerElement extends BaseHTMLElement {
  static observedAttributes = ['mode'];

  readonly controller = new LibraryManagerController();

  private _mode: LibraryManagerMode = 'popup';
  private _config: LibraryManagerConfig = {};
  private explicitService: LibraryServiceLike | null = null;
  private client: GmeClientLike | null = null;
  private isOpen = false;
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;
  private draft: SourceDraft | null = null;
  private expanded = new Set<string>();
  private confirmState: { title: string; message: string; danger: boolean; resolve(ok: boolean): void } | null = null;
  private promptState: { title: string; label: string; value: string; resolve(v: string | null): void } | null = null;
  private viewer: Viewer | null = null;

  private workspace: GmeWorkspaceStore | null = null;
  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubToolbar: (() => void) | null = null;
  private toolbarLabel = '';

  private readonly backdropEl: HTMLDivElement;
  private readonly panelEl: HTMLDivElement;
  private readonly viewerEl: HTMLDivElement;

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
        :host([mode="popup"]) { position: fixed; inset: 0; z-index: 44; pointer-events: none; }
        * { box-sizing: border-box; }
        .lm-backdrop { width: 100%; height: 100%; display: flex; flex-direction: column; }
        :host([mode="popup"]) .lm-backdrop {
          display: none;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.4);
          padding: 16px;
          pointer-events: auto;
        }
        :host([mode="popup"]) .lm-backdrop.open { display: flex; }
        .lm-panel { position: relative; display: flex; flex-direction: column; background: #ffffff; height: 100%; overflow: hidden; }
        :host([mode="popup"]) .lm-panel {
          width: min(820px, 100%);
          height: min(560px, 84vh);
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          box-shadow: 0 18px 40px rgba(15, 23, 42, 0.25);
        }
        .lm-header { padding: 10px 12px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; display: flex; align-items: center; gap: 8px; }
        .lm-title { font-weight: 700; flex: 1; }
        .lm-icon-btn { border: 1px solid #cbd5e1; background: #ffffff; color: #475569; border-radius: 4px; min-width: 22px; height: 22px; cursor: pointer; padding: 0 5px; }
        .lm-msg { padding: 6px 12px; font-size: 11px; display: flex; gap: 8px; align-items: center; }
        .lm-msg span { flex: 1; }
        .lm-msg.busy { background: #f1f5f9; }
        .lm-msg.error { background: #fef2f2; color: #b91c1c; }
        .lm-msg.notice { background: #eff6ff; color: #1e40af; }
        .lm-bar { display: flex; gap: 6px; align-items: center; padding: 8px 10px; border-bottom: 1px solid #f1f5f9; }
        .lm-bar .grow { flex: 1; color: #64748b; font-size: 11px; }
        .lm-body { flex: 1; overflow: auto; }
        .lm-btn { font: inherit; font-size: 11px; padding: 3px 9px; border-radius: 4px; border: 1px solid #cbd5e1; background: #ffffff; color: #334155; cursor: pointer; white-space: nowrap; }
        .lm-btn:hover:not(:disabled) { background: #f1f5f9; }
        .lm-btn:disabled { opacity: 0.45; cursor: default; }
        .lm-btn.primary { background: #2563eb; border-color: #2563eb; color: #ffffff; }
        .lm-btn.danger { color: #b91c1c; border-color: #fecaca; }
        .lm-btn.active { background: #dbeafe; border-color: #93c5fd; color: #1e40af; }
        .lm-row { display: flex; align-items: center; gap: 10px; padding: 7px 10px; border-bottom: 1px solid #f1f5f9; }
        .lm-row:hover { background: #f8fafc; }
        .lm-name { font-weight: 600; }
        .lm-pill { display: inline-block; font-size: 10px; padding: 1px 6px; border-radius: 9px; background: #ede9fe; color: #5b21b6; margin-left: 4px; }
        .lm-pill.nested { background: #f1f5f9; color: #475569; }
        .lm-muted { color: #64748b; font-size: 11px; }
        .lm-main { flex: 1; min-width: 0; }
        .lm-actions { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
        .lm-info { padding: 6px 12px 10px 36px; background: #fafafa; border-bottom: 1px solid #f1f5f9; font-size: 11px; }
        .lm-info dl { display: grid; grid-template-columns: 110px 1fr; gap: 3px 10px; margin: 0 0 6px; }
        .lm-info dt { color: #64748b; }
        .lm-info dd { margin: 0; word-break: break-all; }
        .lm-concepts { display: flex; flex-wrap: wrap; gap: 4px; }
        .lm-concept { font-family: ui-monospace, Menlo, monospace; font-size: 10px; background: #f5f3ff; color: #4c1d95; padding: 1px 6px; border-radius: 3px; }
        .lm-empty { padding: 24px 12px; text-align: center; color: #94a3b8; }
        .lm-overlay { position: absolute; inset: 0; background: #ffffff; display: flex; flex-direction: column; z-index: 5; }
        .lm-form { padding: 12px 16px; overflow: auto; flex: 1; }
        .lm-form h3 { margin: 0 0 10px; font-size: 13px; }
        .lm-field { display: flex; flex-direction: column; gap: 3px; margin-bottom: 10px; max-width: 520px; }
        .lm-field label { font-size: 11px; font-weight: 600; color: #334155; }
        .lm-field .hint { font-size: 10px; color: #64748b; }
        .lm-field .err { font-size: 10px; color: #dc2626; }
        .lm-seg { display: flex; gap: 4px; flex-wrap: wrap; margin-bottom: 10px; }
        input[type="text"], select { font: inherit; font-size: 12px; padding: 4px 7px; border: 1px solid #cbd5e1; border-radius: 4px; background: #ffffff; }
        .lm-footer { display: flex; gap: 8px; justify-content: flex-end; padding: 10px 16px; border-top: 1px solid #e2e8f0; }
        .lm-dialog-wrap { position: absolute; inset: 0; background: rgba(15, 23, 42, 0.25); display: flex; align-items: center; justify-content: center; z-index: 10; }
        .lm-dialog { background: #ffffff; border: 1px solid #cbd5e1; border-radius: 8px; width: min(380px, 92%); box-shadow: 0 12px 30px rgba(15, 23, 42, 0.25); }
        .lm-dialog p { margin: 0 0 10px; color: #334155; line-height: 1.4; }
        .lm-viewer { position: fixed; inset: 0; z-index: 60; background: rgba(15, 23, 42, 0.45); display: none; align-items: center; justify-content: center; padding: 24px; pointer-events: auto; }
        .lm-viewer.open { display: flex; }
        .lm-viewer-box { width: min(1100px, 100%); height: min(720px, 90vh); background: #ffffff; border-radius: 8px; border: 1px solid #cbd5e1; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 18px 40px rgba(15, 23, 42, 0.3); }
        .lm-viewer-head { display: flex; align-items: center; gap: 10px; padding: 8px 12px; background: #f5f3ff; border-bottom: 1px solid #ddd6fe; }
        .lm-viewer-head .lm-title { color: #4c1d95; }
        .lm-viewer-body { flex: 1; min-height: 0; display: flex; }
        .lm-viewer-body gme-diagram-canvas { flex: 1; min-width: 0; min-height: 0; }
      </style>
      <div class="lm-backdrop">
        <div class="lm-panel" role="dialog" aria-label="Library Manager"></div>
      </div>
      <div class="lm-viewer" role="dialog" aria-label="Library metamodel (read-only)"></div>
    `;
    this.backdropEl = shadow.querySelector('.lm-backdrop')!;
    this.panelEl = shadow.querySelector('.lm-panel')!;
    this.viewerEl = shadow.querySelector('.lm-viewer')!;
    this.backdropEl.addEventListener('click', (ev) => {
      if (this._mode === 'popup' && ev.target === this.backdropEl && !this.confirmState && !this.promptState) this.close();
    });
    this.viewerEl.addEventListener('click', (ev) => {
      if (ev.target === this.viewerEl) this.controller.view(null);
    });
    this.controller.subscribe((s) => this.onStateChange(s));
    this.controller.onEvent((ev) => this.onControllerEvent(ev));
  }

  connectedCallback(): void {
    const attr = this.getAttribute('mode');
    if (attr === 'popup' || attr === 'panel') this._mode = attr;
    else this.setAttribute('mode', this._mode);
    if (this.getAttribute('auto-wire') !== 'false') {
      this.unsubWorkspaceContext?.();
      this.unsubWorkspaceContext = requestContext(this, GME_WORKSPACE_CONTEXT, (ws) => this.bindWorkspace(ws), true);
    }
    this.render();
  }

  disconnectedCallback(): void {
    this.unsubWorkspaceContext?.();
    this.unsubWorkspaceContext = null;
    this.unbindWorkspace();
    this.closeViewer();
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

  get mode(): LibraryManagerMode {
    return this._mode;
  }

  set mode(value: LibraryManagerMode) {
    this._mode = value;
    this.setAttribute('mode', value);
    this.render();
  }

  get config(): LibraryManagerConfig {
    return this._config;
  }

  set config(value: LibraryManagerConfig) {
    this._config = { ...value };
    this.controller.setConfig(this._config);
  }

  get service(): LibraryServiceLike | null {
    return this.controller.getService();
  }

  set service(value: LibraryServiceLike | null) {
    this.explicitService = value;
    this.syncService();
  }

  setService(service: LibraryServiceLike | null): void {
    this.service = service;
  }

  /** Client used for the metamodel viewer and, without an explicit service, for `createClientLibraryService`. */
  setClient(client: GmeClientLike | null): void {
    this.client = client;
    this.syncService();
  }

  getController(): LibraryManagerController {
    return this.controller;
  }

  openPopup(): void {
    this.isOpen = true;
    this.backdropEl.classList.add('open');
    this.controller.refresh();
    this.render();
    if (this.keydownHandler) window.removeEventListener('keydown', this.keydownHandler);
    this.keydownHandler = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (this.viewer) this.controller.view(null);
      else if (this.confirmState) this.finishConfirm(false);
      else if (this.promptState) this.finishPrompt(null);
      else if (this.draft) {
        this.draft = null;
        this.render();
      } else if (this.isOpen) this.close();
      else return;
      ev.preventDefault();
    };
    window.addEventListener('keydown', this.keydownHandler);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.backdropEl.classList.remove('open');
    if (this.keydownHandler && !this.viewer) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  /** Opens the read-only metamodel viewer for a library (one at a time). */
  viewLibrary(name: string): void {
    this.controller.view(name);
  }

  activate(): void {
    if (this._mode === 'popup') {
      this.openPopup();
      return;
    }
    this.dispatchEvent(
      new CustomEvent('gme-panel-focus', { detail: { component: 'library-manager' }, bubbles: true, composed: true }),
    );
  }

  private bindWorkspace(ws: GmeWorkspaceStore): void {
    if (this.workspace === ws) return;
    this.unbindWorkspace();
    this.workspace = ws;
    this.unsubWorkspaceState = ws.subscribe((state) => {
      const c = ws.getClient();
      if (c !== this.client) this.setClient(c);
      this.controller.setReadOnly(state.readOnly);
      this.controller.refresh();
    });
    this.client = ws.getClient();
    this.controller.setReadOnly(ws.getState().readOnly);
    this.syncService();
    this.syncToolbarButton();
  }

  private unbindWorkspace(): void {
    this.unsubToolbar?.();
    this.unsubToolbar = null;
    this.toolbarLabel = '';
    this.unsubWorkspaceState?.();
    this.unsubWorkspaceState = null;
    this.workspace = null;
  }

  private syncService(): void {
    let svc = this.explicitService;
    if (!svc && this.client && isWebGmeLibraryClient(this.client)) {
      const current = this.controller.getService() as (LibraryServiceLike & { __client?: unknown }) | null;
      if (current?.__client === this.client) return;
      const adapted = createClientLibraryService(this.client) as LibraryServiceLike & { __client?: unknown };
      adapted.__client = this.client;
      svc = adapted;
    }
    if (svc === this.controller.getService()) return;
    this.controller.setService(svc);
    this.syncToolbarButton();
    this.render();
  }

  private syncToolbarButton(): void {
    const reg = this.workspace?.getToolbarRegistry();
    if (!reg || this.getAttribute('toolbar-button') === 'false') return;
    const count = this.controller.getState().libraries.length;
    const label = this.getAttribute('toolbar-label') ?? `Libraries (${count})`;
    if (label === this.toolbarLabel && this.unsubToolbar) return;
    this.toolbarLabel = label;
    this.unsubToolbar = reg.registerSource(
      'component:library-manager',
      [
        {
          id: 'global:libraries',
          kind: 'button',
          label,
          title: 'Manage project libraries (add, update, rename, remove, view metamodel)',
          group: 'project',
          onClick: () => this.activate(),
        },
      ],
      { priority: 6 },
    );
  }

  private onStateChange(state: LibraryManagerState): void {
    this.syncToolbarButton();
    this.syncViewer(state);
    if (this._mode === 'panel' || this.isOpen) this.render();
  }

  private onControllerEvent(ev: LibraryManagerEvent): void {
    this.dispatchEvent(new CustomEvent('gme-library-change', { detail: ev, bubbles: true, composed: true }));
  }

  private async confirm(title: string, message: string, danger = false): Promise<boolean> {
    if (this._config.confirm) return this._config.confirm({ title, message, danger });
    return new Promise((resolve) => {
      this.confirmState = { title, message, danger, resolve };
      this.render();
    });
  }

  private finishConfirm(ok: boolean): void {
    const c = this.confirmState;
    this.confirmState = null;
    c?.resolve(ok);
    this.render();
  }

  private prompt(title: string, label: string, value: string): Promise<string | null> {
    return new Promise((resolve) => {
      this.promptState = { title, label, value, resolve };
      this.render();
    });
  }

  private finishPrompt(value: string | null): void {
    const p = this.promptState;
    this.promptState = null;
    p?.resolve(value);
    this.render();
  }

  render(): void {
    if (typeof document === 'undefined') return;
    const state = this.controller.getState();
    const active = this.shadowRoot?.activeElement as HTMLInputElement | null | undefined;
    const focusKey = active?.dataset?.['key'];
    this.panelEl.replaceChildren();

    const header = el('div', 'lm-header');
    header.appendChild(el('span', 'lm-title', `Libraries (${state.libraries.length})`));
    header.appendChild(button('⟳', () => this.controller.refresh(), 'lm-icon-btn'));
    if (this._mode === 'popup') header.appendChild(button('×', () => this.close(), 'lm-icon-btn'));
    this.panelEl.appendChild(header);

    if (state.busy) this.panelEl.appendChild(el('div', 'lm-msg busy', state.busy));
    if (state.error || state.notice) {
      const m = el('div', `lm-msg ${state.error ? 'error' : 'notice'}`);
      m.appendChild(el('span', '', state.error ?? state.notice ?? ''));
      m.appendChild(button('×', () => this.controller.clearMessages(), 'lm-icon-btn'));
      this.panelEl.appendChild(m);
    }

    if (!this.controller.getService()) {
      this.panelEl.appendChild(el('div', 'lm-empty', 'No library service available. Attach a WebGME client or set `service`.'));
      return;
    }

    const bar = el('div', 'lm-bar');
    bar.appendChild(
      el(
        'span',
        'grow',
        this.controller.isReadOnly()
          ? 'Read-only: libraries cannot be changed in this project / commit.'
          : 'Library concepts appear in the part browser and can be placed on your MetaSheets as read-only rule targets.',
      ),
    );
    if (this.controller.can('add')) bar.appendChild(button('+ Add Library', () => this.startDraft(null), 'lm-btn primary'));
    this.panelEl.appendChild(bar);

    const body = el('div', 'lm-body');
    if (state.libraries.length === 0) {
      body.appendChild(el('div', 'lm-empty', 'This project has no libraries yet.'));
    }
    const busy = Boolean(state.busy);
    for (const lib of state.libraries) {
      body.appendChild(this.renderLibraryRow(lib, busy));
      if (this.expanded.has(lib.name)) body.appendChild(this.renderLibraryInfo(lib));
    }
    this.panelEl.appendChild(body);

    if (this.draft) this.panelEl.appendChild(this.renderDraft(state));
    if (this.promptState) this.panelEl.appendChild(this.renderPrompt(this.promptState));
    if (this.confirmState) this.panelEl.appendChild(this.renderConfirm(this.confirmState));

    if (focusKey) this.panelEl.querySelector<HTMLInputElement>(`[data-key="${focusKey}"]`)?.focus();
  }

  private renderLibraryRow(lib: LibrarySummary, busy: boolean): HTMLElement {
    const ctl = this.controller;
    const row = el('div', 'lm-row');
    row.style.paddingLeft = `${10 + lib.depth * 22}px`;
    const main = el('div', 'lm-main');
    const title = el('div');
    title.appendChild(el('span', 'lm-name', lib.depth > 0 ? lib.shortName : lib.name));
    title.appendChild(el('span', `lm-pill${lib.depth > 0 ? ' nested' : ''}`, lib.depth > 0 ? `nested in ${lib.parent}` : 'library'));
    main.appendChild(title);
    main.appendChild(
      el('div', 'lm-muted', `${formatLibraryOrigin(lib.origin)} · ${lib.metaNodeIds.length} concept(s) · ${lib.sheetCount} sheet(s)`),
    );
    row.appendChild(main);

    const acts = el('div', 'lm-actions');
    acts.appendChild(
      button(this.expanded.has(lib.name) ? 'Hide info' : 'Info', () => {
        if (this.expanded.has(lib.name)) this.expanded.delete(lib.name);
        else this.expanded.add(lib.name);
        this.render();
      }, 'lm-btn'),
    );
    if (ctl.can('view', lib.name) && this.client) {
      acts.appendChild(button('View metamodel', () => ctl.view(lib.name), 'lm-btn primary'));
    }
    if (ctl.can('refresh', lib.name)) {
      const r = button('Refresh', () => void ctl.refreshFromOrigin(lib.name), 'lm-btn', busy);
      r.title = `Re-import the latest ${lib.origin?.branchName} of ${lib.origin?.projectId}`;
      acts.appendChild(r);
    }
    if (ctl.can('update', lib.name)) acts.appendChild(button('Update…', () => this.startDraft(lib), 'lm-btn', busy));
    if (ctl.can('rename', lib.name)) {
      acts.appendChild(
        button('Rename…', async () => {
          const next = await this.prompt(`Rename library "${lib.name}"`, 'New namespace', lib.name);
          if (next !== null) await ctl.renameLibrary(lib.name, next);
        }, 'lm-btn', busy),
      );
    }
    if (ctl.can('follow', lib.name)) {
      const f = button('Origin', () => {
        this.dispatchEvent(
          new CustomEvent('gme-library-follow', {
            detail: { name: lib.name, origin: lib.origin },
            bubbles: true,
            composed: true,
          }),
        );
      }, 'lm-btn');
      f.title = 'Open the origin project of this library';
      acts.appendChild(f);
    }
    if (ctl.can('remove', lib.name)) {
      acts.appendChild(
        button('Remove', async () => {
          const ok = await this.confirm(
            'Remove library',
            `Remove library "${lib.name}"? Project concepts that derive from or refer to its concepts lose those bases / rule targets.`,
            true,
          );
          if (ok) await ctl.removeLibrary(lib.name);
        }, 'lm-btn danger', busy),
      );
    }
    row.appendChild(acts);
    return row;
  }

  private renderLibraryInfo(lib: LibrarySummary): HTMLElement {
    const info = el('div', 'lm-info');
    info.style.paddingLeft = `${36 + lib.depth * 22}px`;
    const dl = document.createElement('dl');
    const rows: Array<[string, string]> = [
      ['Namespace', lib.name],
      ['Library root', lib.rootId ?? '(not loaded)'],
      ['Origin project', lib.origin?.projectId ?? '— (imported from file or seed)'],
      ['Origin branch', lib.origin?.branchName ?? '—'],
      ['Origin commit', lib.origin?.commitHash ?? '—'],
      ['Editable', isTopLevelLibrary(lib.name) ? 'No (read-only; update or refresh to change)' : `No (managed by "${lib.parent}")`],
    ];
    for (const [k, v] of rows) dl.append(el('dt', '', k), el('dd', '', v));
    info.appendChild(dl);
    const concepts = el('div', 'lm-concepts');
    for (const id of lib.metaNodeIds) {
      const n = this.client?.getNode(id);
      concepts.appendChild(el('span', 'lm-concept', String(n?.getFullyQualifiedName?.() ?? n?.getAttribute('name') ?? id)));
    }
    if (lib.metaNodeIds.length === 0) concepts.appendChild(el('span', 'lm-muted', 'No meta concepts loaded.'));
    info.appendChild(concepts);
    return info;
  }

  private startDraft(lib: LibrarySummary | null): void {
    const allowed = this.allowedSources();
    const origin = lib?.origin;
    this.draft = {
      target: lib?.name ?? null,
      name: '',
      kind: origin?.projectId && allowed.includes('project') ? 'project' : (allowed[0] ?? 'file'),
      blobHash: '',
      url: '',
      projectId: origin?.projectId ?? '',
      branchName: origin?.branchName ?? 'master',
      commitHash: '',
      seedName: '',
    };
    void this.controller.loadSources();
    this.render();
  }

  private allowedSources(): SourceKind[] {
    const caps = this.controller.getState().capabilities;
    const base: SourceKind[] = ['file', 'url', 'project', 'seed'];
    return base.filter((k) => {
      if (this._config.sources && !this._config.sources.includes(k)) return false;
      if (k === 'seed') return caps.seeds;
      return true;
    });
  }

  private renderDraft(state: LibraryManagerState): HTMLElement {
    const d = this.draft!;
    const overlay = el('div', 'lm-overlay');
    const form = el('div', 'lm-form');
    form.appendChild(el('h3', '', d.target ? `Update library "${d.target}"` : 'Add library'));

    if (!d.target) {
      const f = field('Library name (namespace)');
      const inp = input(d.name, 'e.g. SignalLib');
      inp.dataset['key'] = 'lib-name';
      const err = el('div', 'err');
      const validate = () => {
        err.textContent = d.name
          ? (validateLibraryName(d.name, state.libraries.filter((l) => isTopLevelLibrary(l.name)).map((l) => l.name)) ?? '')
          : '';
      };
      inp.addEventListener('input', () => {
        d.name = inp.value;
        validate();
      });
      validate();
      f.append(inp, err);
      form.appendChild(f);
    }

    const seg = el('div', 'lm-seg');
    for (const kind of this.allowedSources()) {
      seg.appendChild(
        button(SOURCE_LABELS[kind], () => {
          d.kind = kind;
          this.render();
        }, `lm-btn${d.kind === kind ? ' active' : ''}`),
      );
    }
    form.appendChild(field('Source')).appendChild(seg);

    if (d.kind === 'file') {
      const f = field(this._config.uploadPackage ? 'Package file (.webgmex)' : 'Package blob hash');
      if (this._config.uploadPackage) {
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.webgmex';
        const status = el('div', 'hint', d.blobHash ? `Uploaded: ${d.blobHash.slice(0, 12)}…` : 'Choose a .webgmex file.');
        fileInput.addEventListener('change', async () => {
          const file = fileInput.files?.[0];
          if (!file) return;
          status.textContent = 'Uploading…';
          try {
            d.blobHash = await this._config.uploadPackage!(file);
            if (!d.name && !d.target) d.name = file.name.replace(/\.webgmex$/i, '').replace(/[^0-9a-zA-Z_-]/g, '_');
            this.render();
          } catch (err) {
            status.textContent = `Upload failed: ${err instanceof Error ? err.message : String(err)}`;
          }
        });
        f.append(fileInput, status);
      } else {
        const inp = input(d.blobHash, '40-character blob hash of an uploaded .webgmex');
        inp.dataset['key'] = 'lib-blob';
        inp.addEventListener('input', () => (d.blobHash = inp.value.trim()));
        f.appendChild(inp);
      }
      form.appendChild(f);
    } else if (d.kind === 'url') {
      const f = field('Project URL');
      const inp = input(d.url, 'https://webgme.example.org/?project=guest%2BLib&branch=master');
      inp.dataset['key'] = 'lib-url';
      inp.addEventListener('input', () => (d.url = inp.value));
      f.append(inp, el('div', 'hint', 'Open the project in this deployment and copy the full address (project, branch or commit are read from it).'));
      form.appendChild(f);
    } else if (d.kind === 'project') {
      const projects = state.sourceProjects;
      const f = field('Server project');
      const sel = select(
        [{ value: '', label: projects.length ? 'Select a project…' : 'Loading projects…' }, ...projects.map((p) => ({ value: p.id, label: p.id.replace('+', ' / ') }))],
        d.projectId,
      );
      sel.addEventListener('change', () => {
        d.projectId = sel.value;
        const branches = Object.keys(projects.find((p) => p.id === d.projectId)?.branches ?? {});
        d.branchName = branches.includes('master') ? 'master' : (branches[0] ?? '');
        this.render();
      });
      f.appendChild(sel);
      form.appendChild(f);
      const branches = Object.entries(projects.find((p) => p.id === d.projectId)?.branches ?? {});
      const bf = field('Branch (or pin a commit below)');
      const bsel = select(branches.map(([b, h]) => ({ value: b, label: `${b} (${h.replace(/^#/, '').slice(0, 7)})` })), d.branchName);
      bsel.disabled = branches.length === 0 || Boolean(d.commitHash);
      bsel.addEventListener('change', () => (d.branchName = bsel.value));
      bf.appendChild(bsel);
      form.appendChild(bf);
      const cf = field('Commit hash (optional)');
      const cinp = input(d.commitHash, '#… pins the library to a commit instead of following the branch');
      cinp.dataset['key'] = 'lib-commit';
      cinp.addEventListener('input', () => {
        d.commitHash = cinp.value.trim();
        bsel.disabled = branches.length === 0 || Boolean(d.commitHash);
      });
      cf.append(cinp, el('div', 'hint', 'Libraries imported from a branch can later be refreshed from it.'));
      form.appendChild(cf);
    } else {
      const f = field('Seed');
      const sel = select([{ value: '', label: 'Select a seed…' }, ...state.seeds.map((s) => ({ value: s, label: s }))], d.seedName);
      sel.addEventListener('change', () => (d.seedName = sel.value));
      f.appendChild(sel);
      form.appendChild(f);
    }
    overlay.appendChild(form);

    const footer = el('div', 'lm-footer');
    footer.appendChild(button('Cancel', () => {
      this.draft = null;
      this.render();
    }, 'lm-btn'));
    footer.appendChild(button(d.target ? 'Update' : 'Add Library', async () => {
      const source = buildSource(d);
      const ok = d.target
        ? await this.controller.updateLibrary(d.target, source)
        : await this.controller.addLibrary(d.name, source);
      if (ok) {
        this.draft = null;
        this.render();
      }
    }, 'lm-btn primary', Boolean(state.busy)));
    overlay.appendChild(footer);
    return overlay;
  }

  private renderPrompt(p: NonNullable<GmeLibraryManagerElement['promptState']>): HTMLElement {
    const wrap = el('div', 'lm-dialog-wrap');
    const box = el('div', 'lm-dialog');
    const form = el('div', 'lm-form');
    form.appendChild(el('h3', '', p.title));
    const f = field(p.label);
    const inp = input(p.value, '');
    inp.dataset['key'] = 'prompt';
    inp.addEventListener('input', () => (p.value = inp.value));
    inp.addEventListener('keydown', (ev) => {
      if ((ev as KeyboardEvent).key === 'Enter') this.finishPrompt(p.value);
    });
    f.appendChild(inp);
    form.appendChild(f);
    box.appendChild(form);
    const footer = el('div', 'lm-footer');
    footer.append(button('Cancel', () => this.finishPrompt(null), 'lm-btn'), button('OK', () => this.finishPrompt(p.value), 'lm-btn primary'));
    box.appendChild(footer);
    wrap.appendChild(box);
    queueMicrotask(() => {
      if (this.shadowRoot?.activeElement !== inp) inp.focus();
    });
    return wrap;
  }

  private renderConfirm(c: NonNullable<GmeLibraryManagerElement['confirmState']>): HTMLElement {
    const wrap = el('div', 'lm-dialog-wrap');
    const box = el('div', 'lm-dialog');
    const form = el('div', 'lm-form');
    form.append(el('h3', '', c.title), el('p', '', c.message));
    box.appendChild(form);
    const footer = el('div', 'lm-footer');
    footer.append(
      button('Cancel', () => this.finishConfirm(false), 'lm-btn'),
      button(c.danger ? 'Remove' : 'OK', () => this.finishConfirm(true), c.danger ? 'lm-btn danger' : 'lm-btn primary'),
    );
    box.appendChild(footer);
    wrap.appendChild(box);
    return wrap;
  }

  private syncViewer(state: LibraryManagerState): void {
    if (typeof document === 'undefined') return;
    const lib = state.viewing ? this.controller.getLibrary(state.viewing) : null;
    if (!lib || lib.rootId === null || !this.client) {
      this.closeViewer();
      return;
    }
    if (this.viewer && this.viewer.rootId === lib.rootId) {
      if (this.viewer.library !== lib.name) {
        this.viewer.library = lib.name;
        this.viewer.title.textContent = `Metamodel of library "${lib.name}" (read-only)`;
      }
      this.syncViewerSheets();
      return;
    }
    this.closeViewer();
    this.openViewer(lib, this.client);
  }

  private openViewer(lib: LibrarySummary, client: GmeClientLike): void {
    defineDiagramCanvasElement();
    const rootId = lib.rootId!;
    const sheets = readMetaSheets(client.getNode(rootId));
    const box = el('div', 'lm-viewer-box');
    const head = el('div', 'lm-viewer-head');
    const title = el('span', 'lm-title', `Metamodel of library "${lib.name}" (read-only)`);
    const sheetSelect = select(sheets.map((s) => ({ value: s.SetID, label: s.title })), sheets[0]?.SetID);
    sheetSelect.title = 'Library MetaSheet';
    const closeBtn = button('×', () => this.controller.view(null), 'lm-icon-btn');
    closeBtn.title = 'Close (Esc)';
    head.append(title, el('span', 'lm-muted', 'Sheet'), sheetSelect, closeBtn);
    const bodyEl = el('div', 'lm-viewer-body');
    const canvas = document.createElement('gme-diagram-canvas') as GmeDiagramCanvasElement;
    canvas.setAttribute('auto-wire', 'false');
    bodyEl.appendChild(canvas);
    box.append(head, bodyEl);
    this.viewerEl.replaceChildren(box);
    this.viewerEl.classList.add('open');

    const visualizer = new WebGMEVisualizer({
      client,
      flavor: createMetaEditorFlavor(),
      initialContext: { activeObjectId: rootId, activeTabId: sheets[0]?.SetID ?? null, libraryRootId: rootId },
    });
    canvas.attachVisualizer(visualizer);
    visualizer.start();
    sheetSelect.addEventListener('change', () => visualizer.setContext({ activeTabId: sheetSelect.value }));
    this.viewer = { library: lib.name, rootId, visualizer, canvas, sheetSelect, title };
    if (!this.keydownHandler) {
      this.keydownHandler = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape' && this.viewer) {
          ev.preventDefault();
          this.controller.view(null);
        }
      };
      window.addEventListener('keydown', this.keydownHandler);
    }
  }

  private syncViewerSheets(): void {
    const v = this.viewer;
    if (!v || !this.client) return;
    const sheets = readMetaSheets(this.client.getNode(v.rootId));
    const current = v.sheetSelect.value;
    const signature = sheets.map((s) => `${s.SetID}:${s.title}`).join('|');
    if (v.sheetSelect.dataset['sig'] === signature) return;
    v.sheetSelect.replaceChildren(...sheets.map((s) => option(s.SetID, s.title)));
    v.sheetSelect.dataset['sig'] = signature;
    v.sheetSelect.value = sheets.some((s) => s.SetID === current) ? current : (sheets[0]?.SetID ?? '');
  }

  private closeViewer(): void {
    const v = this.viewer;
    if (!v) return;
    this.viewer = null;
    v.visualizer.destroy();
    v.canvas.remove();
    this.viewerEl.replaceChildren();
    this.viewerEl.classList.remove('open');
    if (!this.isOpen && this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }
}

function buildSource(d: SourceDraft): LibrarySource {
  switch (d.kind) {
    case 'file':
      return { kind: 'file', blobHash: d.blobHash };
    case 'url':
      return { kind: 'url', url: d.url };
    case 'seed':
      return { kind: 'seed', seedName: d.seedName };
    default:
      return {
        kind: 'project',
        projectId: d.projectId,
        branchName: d.commitHash ? null : d.branchName || 'master',
        commitHash: d.commitHash || null,
      };
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, onClick: () => unknown, className: string, disabled = false): HTMLButtonElement {
  const b = el('button', className, label);
  b.type = 'button';
  b.disabled = disabled;
  b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    void onClick();
  });
  return b;
}

function input(value: string, placeholder: string): HTMLInputElement {
  const i = el('input');
  i.type = 'text';
  i.value = value;
  i.placeholder = placeholder;
  return i;
}

function option(value: string, label: string): HTMLOptionElement {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = label;
  return o;
}

function select(options: ReadonlyArray<{ value: string; label: string }>, value: string | undefined): HTMLSelectElement {
  const s = document.createElement('select');
  for (const o of options) s.appendChild(option(o.value, o.label));
  if (value !== undefined) s.value = value;
  return s;
}

function field(label: string): HTMLDivElement {
  const f = el('div', 'lm-field');
  f.appendChild(el('label', '', label));
  return f;
}

export function defineLibraryManagerElement(tagName = 'gme-library-manager'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeLibraryManagerElement);
  }
}

defineLibraryManagerElement();

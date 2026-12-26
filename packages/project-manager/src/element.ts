import {
  GME_WORKSPACE_CONTEXT,
  requestContext,
  type GmeClientLike,
  type GmeWorkspaceStore,
} from '@webgme-viz/visualizer';
import {
  buildProjectToolbarItems,
  formatProjectDisplayName,
  formatRelativeTime,
  getCommitRefLabels,
  layoutCommitGraph,
  resolveVisibleTabs,
  shortHash,
  sortProjects,
  filterProjects,
  validateProjectName,
  type CommitSummary,
  type CreateProjectSource,
  type MergeConflictItem,
  type PreOpenPromptRequest,
  type PreOpenPromptResult,
  type ProjectBadge,
  type ProjectBadgeTone,
  type ProjectCreateFlavorContext,
  type ProjectListFilter,
  type ProjectManagerConfig,
  type ProjectManagerMode,
  type ProjectManagerTab,
  type ProjectServiceLike,
  type ProjectSession,
  type ProjectSortKey,
  type ProjectSummary,
  type ProjectSyncState,
  type ProjectSyncStatus,
  type SeedDescriptor,
} from './core.js';
import {
  ProjectManagerController,
  type MergeConflictDelegate,
  type ProjectManagerEvent,
  type ProjectManagerState,
} from './controller.js';
import { createClientProjectService, isWebGmeStorageClient } from './service.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

const TAB_LABELS: Record<ProjectManagerTab, string> = {
  projects: 'Projects',
  branches: 'Branches & Tags',
  history: 'History',
};

const ROW_H = 30;
const LANE_W = 14;
const LANE_COLORS = ['#2563eb', '#16a34a', '#d97706', '#9333ea', '#db2777', '#0891b2', '#dc2626', '#65a30d'];

type CreateSourceKind = CreateProjectSource['kind'];

interface CreateDraft {
  name: string;
  ownerId: string;
  kind: string;
  source: CreateSourceKind;
  seedKey: string;
  duplicateId: string;
  blobHash: string;
  withHistory: boolean;
  customValues: Record<string, unknown>;
}

interface InfoDraft {
  projectId: string;
  name: string;
  ownerId: string;
  kind: string;
  description: string;
}

interface DialogField {
  readonly name: string;
  readonly label: string;
  readonly type: 'text' | 'select';
  readonly value?: string;
  readonly options?: ReadonlyArray<{ value: string; label: string }>;
  readonly placeholder?: string;
}

interface DialogState {
  readonly title: string;
  readonly message?: string;
  readonly fields: readonly DialogField[];
  readonly confirmLabel: string;
  readonly danger?: boolean;
  values: Record<string, string>;
  resolve(values: Record<string, string> | null): void;
}

interface ChoiceDialogState {
  readonly request: PreOpenPromptRequest;
  selectedOptionId: string;
  inputs: Record<string, string>;
  resolve(result: PreOpenPromptResult | null): void;
}

type Overlay = { kind: 'create' } | { kind: 'info' } | null;

function seedKey(seed: SeedDescriptor): string {
  return `${seed.type}:${seed.name}${seed.commitHash ?? ''}`;
}

/**
 * Configurable WebGME Project Manager (`<gme-project-manager>`).
 *
 * Covers the classic Projects / Create-from-seed / Project info / Branches
 * dialogs, the project-history (ProjectRepository) graph and the merge dialog.
 * Supports `mode="popup"` (opened from its toolbar button) and `mode="panel"`
 * (docked). Inside `<gme-app>` it follows the workspace client, keeps the
 * workspace session (project / branch / commit) in sync and contributes a
 * toolbar button showing the open project and branch.
 */
export class GmeProjectManagerElement extends BaseHTMLElement {
  static observedAttributes = ['mode', 'tab'];

  readonly controller = new ProjectManagerController();

  private _mode: ProjectManagerMode = 'popup';
  private _config: ProjectManagerConfig = {};
  private _onMergeConflict: MergeConflictDelegate | null = null;
  private _tab: ProjectManagerTab = 'projects';
  private explicitService: ProjectServiceLike | null = null;
  private client: GmeClientLike | null = null;
  private isOpen = false;
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;
  private loadedOnce = false;

  private query = '';
  private filter: ProjectListFilter = 'all';
  private sortKey: ProjectSortKey = 'rights';
  private overlay: Overlay = null;
  private createDraft: CreateDraft | null = null;
  private infoDraft: InfoDraft | null = null;
  private dialog: DialogState | null = null;
  private choiceDialog: ChoiceDialogState | null = null;

  private workspace: GmeWorkspaceStore | null = null;
  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubToolbar: (() => void) | null = null;
  private toolbarSignature = '';
  /** `project|branch` (or `project|@commit`) last reported, so head moves do not count as "open" */
  private lastOpenTarget = '';
  private readonly unsubController: Array<() => void> = [];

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
          z-index: 45;
          pointer-events: none;
        }
        * { box-sizing: border-box; }
        .pm-backdrop { width: 100%; height: 100%; display: flex; flex-direction: column; }
        :host([mode="popup"]) .pm-backdrop {
          display: none;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.4);
          padding: 16px;
          pointer-events: auto;
        }
        :host([mode="popup"]) .pm-backdrop.open { display: flex; }
        .pm-panel {
          position: relative;
          display: flex;
          flex-direction: column;
          background: #ffffff;
          height: 100%;
          overflow: hidden;
        }
        :host([mode="popup"]) .pm-panel {
          width: min(920px, 100%);
          height: min(640px, 86vh);
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          box-shadow: 0 18px 40px rgba(15, 23, 42, 0.25);
        }
        .pm-header {
          padding: 10px 12px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .pm-title { font-size: 12px; font-weight: 700; }
        .pm-session {
          flex: 1;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          color: #475569;
          font-size: 11px;
        }
        .pm-session b { color: #0f172a; }
        .pm-icon-btn {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #475569;
          border-radius: 4px;
          min-width: 22px;
          height: 22px;
          cursor: pointer;
          font-size: 12px;
          line-height: 1;
          padding: 0 5px;
        }
        .pm-tabs { display: flex; gap: 2px; padding: 6px 10px 0; border-bottom: 1px solid #e2e8f0; }
        .pm-tab {
          border: 1px solid transparent;
          border-bottom: none;
          background: transparent;
          padding: 6px 12px;
          font-size: 12px;
          color: #475569;
          cursor: pointer;
          border-radius: 5px 5px 0 0;
        }
        .pm-tab.active { background: #ffffff; border-color: #e2e8f0; color: #1d4ed8; font-weight: 600; margin-bottom: -1px; }
        .pm-msg { padding: 6px 12px; font-size: 11px; display: flex; gap: 8px; align-items: center; }
        .pm-msg span { flex: 1; }
        .pm-msg.busy { background: #f1f5f9; color: #334155; }
        .pm-msg.error { background: #fef2f2; color: #b91c1c; }
        .pm-msg.notice { background: #eff6ff; color: #1e40af; }
        .pm-bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 8px 10px; border-bottom: 1px solid #f1f5f9; }
        .pm-bar .grow { flex: 1; min-width: 140px; }
        .pm-body { flex: 1; overflow: auto; }
        input[type="text"], select, textarea {
          font: inherit;
          font-size: 12px;
          padding: 4px 7px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          background: #ffffff;
          color: #0f172a;
        }
        textarea { resize: vertical; min-height: 54px; }
        .pm-btn {
          font: inherit;
          font-size: 11px;
          padding: 3px 9px;
          border-radius: 4px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #334155;
          cursor: pointer;
          white-space: nowrap;
        }
        .pm-btn:hover:not(:disabled) { background: #f1f5f9; }
        .pm-btn:disabled { opacity: 0.45; cursor: default; }
        .pm-btn.primary { background: #2563eb; border-color: #2563eb; color: #ffffff; }
        .pm-btn.primary:hover:not(:disabled) { background: #1d4ed8; }
        .pm-btn.danger { color: #b91c1c; border-color: #fecaca; }
        .pm-btn.danger:hover:not(:disabled) { background: #fef2f2; }
        table { width: 100%; border-collapse: collapse; }
        th {
          position: sticky;
          top: 0;
          background: #f8fafc;
          text-align: left;
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          color: #64748b;
          padding: 5px 8px;
          border-bottom: 1px solid #e2e8f0;
          z-index: 1;
        }
        td { padding: 5px 8px; border-bottom: 1px solid #f1f5f9; vertical-align: middle; }
        tr.row { cursor: pointer; }
        tr.row:hover td { background: #f8fafc; }
        tr.row.focused td { background: #eff6ff; }
        tr.row.no-read { opacity: 0.5; cursor: default; }
        .pm-actions { display: flex; gap: 4px; justify-content: flex-end; flex-wrap: wrap; }
        .pm-name { font-weight: 600; }
        .pm-muted { color: #64748b; font-size: 11px; }
        .pm-hash { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #475569; }
        .pm-hash.link { color: #1d4ed8; cursor: pointer; text-decoration: underline dotted; }
        .pm-pill { display: inline-block; font-size: 10px; padding: 1px 6px; border-radius: 9px; margin-right: 3px; white-space: nowrap; }
        .pm-pill.branch { background: #dcfce7; color: #166534; }
        .pm-pill.tag { background: #fef3c7; color: #92400e; }
        .pm-pill.open { background: #2563eb; color: #ffffff; }
        .pm-pill.view { background: #0f172a; color: #ffffff; }
        .pm-pill.rights { background: #f1f5f9; color: #334155; }
        .pm-pill.kind { background: #ede9fe; color: #5b21b6; }
        .pm-pill.pm-badge-neutral { background: #f1f5f9; color: #334155; }
        .pm-pill.pm-badge-info { background: #dbeafe; color: #1e40af; }
        .pm-pill.pm-badge-success { background: #dcfce7; color: #166534; }
        .pm-pill.pm-badge-warning { background: #fef3c7; color: #92400e; }
        .pm-pill.pm-badge-danger { background: #fee2e2; color: #991b1b; }
        .pm-sync-bar {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 6px 12px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          font-size: 11px;
        }
        .pm-sync-bar .pm-sync-summary { flex: 1; color: #334155; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pm-flavor-host { margin: 8px 0 12px; max-width: 520px; }
        .pm-choice-list { display: flex; flex-direction: column; gap: 6px; margin: 10px 0; }
        .pm-choice-card {
          display: flex;
          flex-direction: column;
          gap: 3px;
          text-align: left;
          padding: 8px 10px;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          background: #ffffff;
          cursor: pointer;
          font: inherit;
        }
        .pm-choice-card:hover { background: #f8fafc; }
        .pm-choice-card.selected { border-color: #2563eb; background: #eff6ff; }
        .pm-choice-title { font-size: 12px; font-weight: 600; color: #0f172a; }
        .pm-choice-desc { font-size: 11px; color: #475569; line-height: 1.35; }
        .pm-section { padding: 8px 10px 4px; font-size: 11px; font-weight: 700; color: #334155; display: flex; align-items: center; justify-content: space-between; }
        .pm-empty { padding: 22px 12px; text-align: center; color: #94a3b8; }
        .pm-history { position: relative; }
        .pm-history svg { position: absolute; left: 0; top: 0; pointer-events: none; }
        .pm-commit {
          display: grid;
          grid-template-columns: 72px minmax(80px, auto) 1fr 90px 74px auto;
          align-items: center;
          gap: 8px;
          height: ${ROW_H}px;
          padding-right: 8px;
          border-bottom: 1px solid #f1f5f9;
        }
        .pm-commit:hover { background: #f8fafc; }
        .pm-commit.current { background: #eff6ff; }
        .pm-commit .msg { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pm-commit .pm-actions { flex-wrap: nowrap; }
        .pm-overlay { position: absolute; inset: 0; background: #ffffff; display: flex; flex-direction: column; z-index: 5; }
        .pm-overlay .pm-form { padding: 12px 16px; overflow: auto; flex: 1; }
        .pm-form h3 { margin: 0 0 10px; font-size: 13px; }
        .pm-field { display: flex; flex-direction: column; gap: 3px; margin-bottom: 10px; max-width: 520px; }
        .pm-field label { font-size: 11px; font-weight: 600; color: #334155; }
        .pm-field .hint { font-size: 10px; color: #64748b; }
        .pm-field .err { font-size: 10px; color: #dc2626; }
        .pm-seg { display: flex; gap: 4px; flex-wrap: wrap; margin-bottom: 10px; }
        .pm-seg .pm-btn.active { background: #dbeafe; border-color: #93c5fd; color: #1e40af; }
        .pm-footer { display: flex; gap: 8px; justify-content: flex-end; padding: 10px 16px; border-top: 1px solid #e2e8f0; background: #ffffff; }
        .pm-kv { display: grid; grid-template-columns: 110px 1fr; gap: 4px 10px; font-size: 11px; margin: 6px 0 12px; max-width: 520px; }
        .pm-kv dt { color: #64748b; }
        .pm-kv dd { margin: 0; }
        .pm-dialog-wrap { position: absolute; inset: 0; background: rgba(15, 23, 42, 0.25); display: flex; align-items: center; justify-content: center; z-index: 10; }
        .pm-dialog { background: #ffffff; border: 1px solid #cbd5e1; border-radius: 8px; width: min(380px, 92%); box-shadow: 0 12px 30px rgba(15, 23, 42, 0.25); }
        .pm-dialog .pm-form { padding: 12px 14px; }
        .pm-dialog p { margin: 0 0 10px; color: #334155; line-height: 1.4; }
        .pm-conflict { display: grid; grid-template-columns: 1.2fr 1fr 1fr 1fr; gap: 6px; font-size: 11px; padding: 6px 0; border-bottom: 1px solid #f1f5f9; }
        .pm-conflict.head { font-weight: 700; color: #475569; }
        .pm-choice { border: 1px solid #e2e8f0; border-radius: 4px; padding: 3px 5px; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, Menlo, monospace; }
        .pm-choice.selected { border-color: #16a34a; background: #f0fdf4; }
        .pm-choice.none { cursor: default; color: #cbd5e1; font-family: inherit; }
      </style>
      <div class="pm-backdrop">
        <div class="pm-panel" role="dialog" aria-label="Project Manager"></div>
      </div>
    `;
    this.backdropEl = shadow.querySelector('.pm-backdrop')!;
    this.panelEl = shadow.querySelector('.pm-panel')!;
    this.backdropEl.addEventListener('click', (ev) => {
      if (this._mode === 'popup' && ev.target === this.backdropEl && !this.dialog && !this.choiceDialog) this.close();
    });

    this.unsubController.push(
      this.controller.subscribe(() => this.onStateChange()),
      this.controller.onEvent((ev) => this.onControllerEvent(ev)),
    );
    this.controller.setPromptChoice((req) => this.openChoiceDialog(req));
    this.controller.setOnMergeConflict(async (ctx) => {
      if (this._onMergeConflict) {
        return await this._onMergeConflict(ctx);
      }
      const ev = new CustomEvent('gme-merge-conflict', {
        detail: ctx,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      this.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
  }

  connectedCallback(): void {
    const attr = this.getAttribute('mode');
    if (attr === 'popup' || attr === 'panel') this._mode = attr;
    else this.setAttribute('mode', this._mode);
    const tabAttr = this.getAttribute('tab');
    if (tabAttr === 'projects' || tabAttr === 'branches' || tabAttr === 'history') this._tab = tabAttr;
    if (this.getAttribute('auto-wire') !== 'false') {
      this.unsubWorkspaceContext?.();
      this.unsubWorkspaceContext = requestContext(
        this,
        GME_WORKSPACE_CONTEXT,
        (ws) => this.bindWorkspace(ws),
        true,
      );
    }
    if (this._mode === 'panel') this.ensureLoaded();
    this.render();
  }

  disconnectedCallback(): void {
    this.unsubWorkspaceContext?.();
    this.unsubWorkspaceContext = null;
    this.unbindWorkspace();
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
        this.ensureLoaded();
      }
      this.render();
    } else if (name === 'tab' && (val === 'projects' || val === 'branches' || val === 'history')) {
      this.tab = val;
    }
  }

  get mode(): ProjectManagerMode {
    return this._mode;
  }

  set mode(value: ProjectManagerMode) {
    this._mode = value;
    this.setAttribute('mode', value);
    this.render();
  }

  get tab(): ProjectManagerTab {
    return this._tab;
  }

  set tab(value: ProjectManagerTab) {
    this._tab = value;
    this.overlay = null;
    if (value === 'history' && this.controller.getState().focusedProjectId) {
      const h = this.controller.getState().history;
      if (!h.loading && h.commits.length === 0) void this.controller.loadHistory(h.start);
    }
    this.render();
  }

  get config(): ProjectManagerConfig {
    return this._config;
  }

  set config(value: ProjectManagerConfig) {
    this._config = { ...value };
    this.controller.setConfig(this._config);
    const tabs = resolveVisibleTabs(this._config);
    if (!tabs.includes(this._tab) && tabs[0]) this._tab = tabs[0];
    this.syncToolbarButton();
    this.render();
  }

  /** Explicit project service (overrides the one derived from the workspace / client). */
  get service(): ProjectServiceLike | null {
    return this.controller.getService();
  }

  set service(value: ProjectServiceLike | null) {
    this.explicitService = value;
    this.syncService();
  }

  setService(service: ProjectServiceLike | null): void {
    this.service = service;
  }

  /** Uses a classic WebGME client (via `createClientProjectService`) when no explicit service is set. */
  setClient(client: GmeClientLike | null): void {
    this.client = client;
    this.syncService();
  }

  getController(): ProjectManagerController {
    return this.controller;
  }

  get onMergeConflict(): MergeConflictDelegate | null {
    return this._onMergeConflict;
  }

  set onMergeConflict(value: MergeConflictDelegate | null) {
    this._onMergeConflict = value;
  }

  openPopup(tab?: ProjectManagerTab): void {
    if (tab) this._tab = tab;
    this.isOpen = true;
    this.backdropEl.classList.add('open');
    this.ensureLoaded(true);
    this.render();
    if (this.keydownHandler) window.removeEventListener('keydown', this.keydownHandler);
    this.keydownHandler = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !this.isOpen) return;
      ev.preventDefault();
      if (this.choiceDialog) this.finishChoiceDialog(null);
      else if (this.dialog) this.finishDialog(null);
      else if (this.overlay) {
        this.overlay = null;
        this.render();
      } else this.close();
    };
    window.addEventListener('keydown', this.keydownHandler);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.backdropEl.classList.remove('open');
    if (this.choiceDialog) this.finishChoiceDialog(null);
    if (this.dialog) this.finishDialog(null);
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  /** Re-fetches projects, refs and history. */
  async refresh(): Promise<void> {
    await this.controller.refresh();
  }

  private bindWorkspace(ws: GmeWorkspaceStore): void {
    if (this.workspace === ws) return;
    this.unbindWorkspace();
    this.workspace = ws;
    this.unsubWorkspaceState = ws.subscribe(() => {
      const c = ws.getClient();
      if (c !== this.client) this.setClient(c);
    });
    this.client = ws.getClient();
    this.syncService();
    this.syncToolbarButton();
    this.syncWorkspaceSession();
  }

  /** Adopts the service's already-open session into the workspace (e.g. right after binding). */
  private syncWorkspaceSession(): void {
    const ws = this.workspace;
    const session = this.controller.getState().session;
    if (!ws || !session.projectId) return;
    const cur = ws.getState();
    if (
      cur.projectId !== session.projectId ||
      cur.branchName !== session.branchName ||
      cur.commitHash !== session.commitHash
    ) {
      this.pushSession(session);
    }
  }

  private unbindWorkspace(): void {
    this.unsubToolbar?.();
    this.unsubToolbar = null;
    this.toolbarSignature = '';
    this.unsubWorkspaceState?.();
    this.unsubWorkspaceState = null;
    this.workspace = null;
  }

  private syncService(): void {
    let svc = this.explicitService;
    if (!svc && this.client && isWebGmeStorageClient(this.client)) {
      const current = this.controller.getService() as (ProjectServiceLike & { __client?: unknown }) | null;
      if (current && current.__client === this.client) return;
      const adapted = createClientProjectService(this.client) as ProjectServiceLike & { __client?: unknown };
      adapted.__client = this.client;
      svc = adapted;
    }
    if (svc === this.controller.getService()) return;
    this.loadedOnce = false;
    this.controller.setService(svc);
    const s = this.controller.getState().session;
    this.lastOpenTarget = `${s.projectId}|${s.branchName ?? `@${s.commitHash}`}`;
    if (this._mode === 'panel' || this.isOpen) this.ensureLoaded();
    this.syncWorkspaceSession();
    this.syncToolbarButton();
    this.render();
  }

  private ensureLoaded(force = false): void {
    if (!this.controller.getService()) return;
    if (this.loadedOnce && !force) return;
    this.loadedOnce = true;
    void this.controller.refresh();
  }

  private pushSession(session: ProjectSession): void {
    this.workspace?.setSession({
      projectId: session.projectId,
      branchName: session.branchName,
      commitHash: session.commitHash,
      readOnly: session.readOnly,
    });
  }

  private onStateChange(): void {
    this.syncToolbarButton();
    if (this._mode === 'panel' || this.isOpen) this.render();
  }

  private onControllerEvent(ev: ProjectManagerEvent): void {
    const fire = (type: string, detail: unknown) =>
      this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
    if (ev.type === 'session') {
      const s = ev.session;
      const target = `${s.projectId}|${s.branchName ?? `@${s.commitHash}`}`;
      const targetChanged = target !== this.lastOpenTarget;
      this.lastOpenTarget = target;
      this.pushSession(s);
      fire('gme-project-open', { ...s, source: ev.source });
      if (targetChanged && ev.source === 'user' && this._mode === 'popup' && this._config.closeOnOpen !== false) {
        this.close();
      }
    } else if (ev.type === 'project') {
      fire('gme-project-change', ev);
    } else if (ev.type === 'ref') {
      fire('gme-ref-change', ev);
    } else if (ev.type === 'merge') {
      fire('gme-merge-complete', ev);
    } else if (ev.type === 'merge-conflict-delegated') {
      fire('gme-merge-conflict', ev);
      if (this._mode === 'popup') this.close();
    } else if (ev.type === 'export') {
      fire('gme-project-export', ev);
      if (ev.result.downloadUrl && typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = ev.result.downloadUrl;
        a.download = ev.result.fileName ?? 'project.webgmex';
        a.rel = 'noopener';
        a.click();
      }
    } else if (ev.type === 'sync') {
      fire('gme-project-sync', ev);
    }
  }

  private syncToolbarButton(): void {
    const reg = this.workspace?.getToolbarRegistry();
    if (!reg || this.getAttribute('toolbar-button') === 'false') return;
    const s = this.controller.getState();
    const labelAttr = this.getAttribute('toolbar-label') ?? undefined;
    const quick = this._config.toolbarQuickActions;
    const { items, signature } = buildProjectToolbarItems({
      session: s.session,
      userId: s.userId,
      busy: s.busy,
      canCloseProject: s.capabilities.closeProject,
      hasSyncProvider: Boolean(this._config.syncProvider),
      syncStatus: s.syncStatus,
      toolbarButton: labelAttr !== undefined ? { label: labelAttr } : undefined,
      syncUpButton: quick?.syncUp,
      closeButton: quick?.closeProject,
      showIcons: quick?.showIcons,
      onOpenManager: () => this.activate(),
      onSyncUp: () => void this.controller.runSync('sync-up'),
      onCloseProject: () => void this.controller.closeProject(),
    });
    if (signature === this.toolbarSignature && this.unsubToolbar) return;
    this.toolbarSignature = signature;
    this.unsubToolbar = reg.registerSource('component:project-manager', items, { priority: 5 });
  }

  /** Toolbar button behavior: open the popup, or ask the host to reveal the docked panel. */
  activate(tab?: ProjectManagerTab): void {
    if (this._mode === 'popup') {
      this.openPopup(tab);
      return;
    }
    if (tab) this.tab = tab;
    this.dispatchEvent(
      new CustomEvent('gme-panel-focus', {
        detail: { component: 'project-manager' },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async confirm(title: string, message: string, confirmLabel = 'Confirm', danger = false): Promise<boolean> {
    if (this._config.confirm) return this._config.confirm({ title, message, confirmLabel, danger });
    const res = await this.openDialog({ title, message, fields: [], confirmLabel, danger });
    return res !== null;
  }

  private openDialog(opts: Omit<DialogState, 'values' | 'resolve'>): Promise<Record<string, string> | null> {
    if (this.dialog) this.finishDialog(null);
    return new Promise((resolve) => {
      const values: Record<string, string> = {};
      for (const f of opts.fields) values[f.name] = f.value ?? f.options?.[0]?.value ?? '';
      this.dialog = { ...opts, values, resolve };
      this.render();
    });
  }

  private finishDialog(values: Record<string, string> | null): void {
    const d = this.dialog;
    if (!d) return;
    this.dialog = null;
    d.resolve(values);
    this.render();
  }

  private openChoiceDialog(request: PreOpenPromptRequest): Promise<PreOpenPromptResult | null> {
    if (this.choiceDialog) this.finishChoiceDialog(null);
    if (this._mode === 'popup' && !this.isOpen) this.openPopup();
    return new Promise((resolve) => {
      const inputs: Record<string, string> = {};
      for (const opt of request.options) {
        if (opt.input) inputs[opt.id] = opt.input.defaultValue ?? '';
      }
      this.choiceDialog = {
        request,
        selectedOptionId: request.options[0]?.id ?? '',
        inputs,
        resolve,
      };
      this.render();
    });
  }

  private finishChoiceDialog(result: PreOpenPromptResult | null): void {
    const d = this.choiceDialog;
    if (!d) return;
    this.choiceDialog = null;
    d.resolve(result);
    this.render();
  }

  render(): void {
    if (typeof document === 'undefined') return;
    const root = this.shadowRoot;
    const active = root?.activeElement as (HTMLInputElement | HTMLTextAreaElement | null) | undefined;
    const focusKey = active?.dataset?.['key'];
    const caret = active && 'selectionStart' in active ? active.selectionStart : null;
    const scrollTop = this.panelEl.querySelector('.pm-body')?.scrollTop ?? 0;

    const state = this.controller.getState();
    this.panelEl.replaceChildren();
    this.panelEl.appendChild(this.renderHeader(state));

    const tabs = resolveVisibleTabs(this._config);
    if (!tabs.includes(this._tab) && tabs[0]) this._tab = tabs[0];
    const tabBar = el('div', 'pm-tabs');
    for (const t of tabs) {
      const b = button(TAB_LABELS[t], () => (this.tab = t), `pm-tab${t === this._tab ? ' active' : ''}`);
      tabBar.appendChild(b);
    }
    this.panelEl.appendChild(tabBar);
    this.renderMessages(state);
    this.renderSyncBar(state);

    if (!this.controller.getService()) {
      this.panelEl.appendChild(
        el('div', 'pm-empty', 'No project service available. Attach a WebGME client or set `service`.'),
      );
    } else if (this._tab === 'projects') {
      this.renderProjects(state);
    } else if (this._tab === 'branches') {
      this.renderBranches(state);
    } else {
      this.renderHistory(state);
    }

    if (this.overlay?.kind === 'create') this.panelEl.appendChild(this.renderCreate(state));
    if (this.overlay?.kind === 'info') this.panelEl.appendChild(this.renderInfo(state));
    if (state.merge && state.merge.status !== 'running') this.panelEl.appendChild(this.renderMerge(state));
    if (this.dialog) this.panelEl.appendChild(this.renderDialog(this.dialog));
    if (this.choiceDialog) this.panelEl.appendChild(this.renderChoiceDialog(this.choiceDialog));

    const body = this.panelEl.querySelector('.pm-body');
    if (body) body.scrollTop = scrollTop;
    if (focusKey) {
      const next = this.panelEl.querySelector<HTMLInputElement>(`[data-key="${focusKey}"]`);
      if (next) {
        next.focus();
        if (caret !== null && caret !== undefined && 'setSelectionRange' in next) {
          try {
            next.setSelectionRange(caret, caret);
          } catch {
            // not a text input
          }
        }
      }
    }
  }

  private renderHeader(state: ProjectManagerState): HTMLElement {
    const header = el('div', 'pm-header');
    header.appendChild(el('span', 'pm-title', 'Project Manager'));
    const session = el('span', 'pm-session');
    const s = state.session;
    if (s.projectId) {
      session.append('Open: ');
      session.appendChild(el('b', '', formatProjectDisplayName(s.projectId, state.userId)));
      if (s.branchName) session.append(` · branch ${s.branchName}`);
      if (s.commitHash) session.append(` · ${shortHash(s.commitHash)}`);
      if (s.readOnly) session.append(s.branchName ? ' (read-only)' : ' (read-only commit)');
    } else {
      session.textContent = 'No project open';
    }
    header.appendChild(session);
    if (s.projectId && state.capabilities.closeProject) {
      const closeProjBtn = button('Close project', () => void this.controller.closeProject(), 'pm-btn', Boolean(state.busy));
      closeProjBtn.title = 'Close active project';
      header.appendChild(closeProjBtn);
    }
    const refresh = button('⟳', () => void this.controller.refresh(), 'pm-icon-btn');
    refresh.title = 'Refresh';
    header.appendChild(refresh);
    if (this._mode === 'popup') {
      const closeBtn = button('×', () => this.close(), 'pm-icon-btn');
      closeBtn.title = 'Close (Esc)';
      header.appendChild(closeBtn);
    }
    return header;
  }

  private renderMessages(state: ProjectManagerState): void {
    if (state.busy) this.panelEl.appendChild(el('div', 'pm-msg busy', state.busy));
    if (state.error) {
      const m = el('div', 'pm-msg error');
      m.appendChild(el('span', '', state.error));
      m.appendChild(button('×', () => this.controller.clearMessages(), 'pm-icon-btn'));
      this.panelEl.appendChild(m);
    } else if (state.notice) {
      const m = el('div', 'pm-msg notice');
      m.appendChild(el('span', '', state.notice));
      m.appendChild(button('×', () => this.controller.clearMessages(), 'pm-icon-btn'));
      this.panelEl.appendChild(m);
    }
  }

  private renderSyncBar(state: ProjectManagerState): void {
    if (!state.session.projectId || !state.syncStatus) return;
    const st: ProjectSyncStatus = state.syncStatus;
    const bar = el('div', 'pm-sync-bar');
    const pill = el('span', `pm-pill pm-badge-${syncStateTone(st.state)}`, `sync: ${st.state}`);
    const summary = el('span', 'pm-sync-summary', st.summary);
    if (st.detail) summary.title = st.detail;
    bar.append(pill, summary);
    const busy = Boolean(state.busy);
    if (st.actions && st.actions.length > 0) {
      for (const act of st.actions) {
        const b = button(
          act.label,
          () => void this.controller.runSync(act.id),
          `pm-btn${act.variant === 'primary' ? ' primary' : act.variant === 'danger' ? ' danger' : ''}`,
          busy || Boolean(act.disabled),
        );
        if (act.title) b.title = act.title;
        bar.appendChild(b);
      }
    } else if (this._config.syncProvider) {
      const syncBtn = button(
        'Sync Up',
        () => void this.controller.runSync('sync-up'),
        'pm-btn primary',
        busy || st.canSyncUp === false,
      );
      syncBtn.title = 'Export, commit, and push to remote';
      bar.appendChild(syncBtn);
    }
    this.panelEl.appendChild(bar);
  }

  private renderProjects(state: ProjectManagerState): void {
    const ctl = this.controller;
    const bar = el('div', 'pm-bar');
    const search = input(this.query, 'Search projects (id, kind, description)…', 'grow');
    search.dataset['key'] = 'project-search';
    search.addEventListener('input', () => {
      this.query = search.value;
      this.render();
    });
    const filterSel = select(
      [
        { value: 'all', label: 'All projects' },
        { value: 'writable', label: 'Read & write' },
        { value: 'readOnly', label: 'Read-only' },
        { value: 'owned', label: 'Owned by me' },
      ],
      this.filter,
    );
    filterSel.addEventListener('change', () => {
      this.filter = filterSel.value as ProjectListFilter;
      this.render();
    });
    const sortSel = select(
      [
        { value: 'rights', label: 'Sort: access' },
        { value: 'name', label: 'Sort: name' },
        { value: 'owner', label: 'Sort: owner' },
        { value: 'kind', label: 'Sort: kind' },
        { value: 'modified', label: 'Sort: last modified' },
        { value: 'viewed', label: 'Sort: last viewed' },
        { value: 'created', label: 'Sort: created' },
      ],
      this.sortKey,
    );
    sortSel.addEventListener('change', () => {
      this.sortKey = sortSel.value as ProjectSortKey;
      this.render();
    });
    bar.append(search, filterSel, sortSel);
    if (ctl.can('createProject', null)) {
      bar.appendChild(button('+ New Project', () => this.startCreate(), 'pm-btn primary'));
    }
    this.panelEl.appendChild(bar);

    const body = el('div', 'pm-body');
    const projects = sortProjects(
      filterProjects(state.projects, {
        query: this.query,
        filter: this.filter,
        userId: state.userId,
        hideUnreadable: this._config.hideUnreadable ?? true,
      }),
      this.sortKey,
    );
    if (!state.projectsLoaded) {
      body.appendChild(el('div', 'pm-empty', 'Loading projects…'));
    } else if (projects.length === 0) {
      body.appendChild(el('div', 'pm-empty', state.projects.length ? 'No projects match.' : 'No projects yet.'));
    } else {
      const table = document.createElement('table');
      const head = document.createElement('tr');
      for (const h of ['Project', 'Kind', 'Modified', 'Access', '']) head.appendChild(el('th', '', h));
      table.appendChild(head);
      const busy = Boolean(state.busy);
      for (const p of projects) table.appendChild(this.renderProjectRow(p, state, busy));
      body.appendChild(table);
    }
    this.panelEl.appendChild(body);
  }

  private renderProjectRow(p: ProjectSummary, state: ProjectManagerState, busy: boolean): HTMLElement {
    const ctl = this.controller;
    const tr = document.createElement('tr');
    tr.className = 'row';
    if (!p.rights.read) tr.classList.add('no-read');
    if (state.focusedProjectId === p.id) tr.classList.add('focused');
    const nameTd = el('td');
    nameTd.appendChild(el('span', 'pm-name', p.name));
    if (state.session.projectId === p.id) {
      nameTd.append(' ');
      nameTd.appendChild(el('span', 'pm-pill open', 'open'));
    }
    const badges: readonly ProjectBadge[] = this._config.getProjectBadges?.(p) ?? [];
    for (const badge of badges) {
      nameTd.append(' ');
      const pill = el('span', `pm-pill pm-badge-${badge.tone ?? 'neutral'}`, badge.label);
      if (badge.title) pill.title = badge.title;
      nameTd.appendChild(pill);
    }
    if (p.owner !== state.userId) nameTd.appendChild(el('div', 'pm-muted', `owner: ${p.owner}`));
    if (p.info.description) nameTd.appendChild(el('div', 'pm-muted', p.info.description));
    const kindTd = el('td');
    if (p.info.kind) kindTd.appendChild(el('span', 'pm-pill kind', p.info.kind));
    const modTd = el(
      'td',
      'pm-muted',
      p.info.modifiedAt ? formatRelativeTime(Date.parse(p.info.modifiedAt)) : '',
    );
    const rightsTd = el('td');
    rightsTd.appendChild(
      el('span', 'pm-pill rights', p.rights.write ? (p.rights.delete ? 'owner' : 'read/write') : p.rights.read ? 'read-only' : 'no access'),
    );
    const actTd = el('td');
    const acts = el('div', 'pm-actions');
    const projectIsOpen = state.session.projectId === p.id;
    if (ctl.can('openProject', p.id)) {
      const open = button('Open', () => void ctl.openProject(p.id), 'pm-btn primary', busy || projectIsOpen);
      if (projectIsOpen) open.title = 'This project is already open';
      acts.appendChild(open);
    }
    if (p.rights.read) {
      acts.appendChild(
        button('Branches', () => {
          ctl.focusProject(p.id);
          this.tab = 'branches';
        }, 'pm-btn'),
      );
    }
    acts.appendChild(button('Info', () => this.startInfo(p), 'pm-btn'));
    if (ctl.can('deleteProject', p.id)) {
      acts.appendChild(
        button('Delete', async () => {
          if (await this.confirm('Delete project', `Delete project "${formatProjectDisplayName(p.id, state.userId)}" and all its history? This cannot be undone.`, 'Delete', true)) {
            await ctl.deleteProject(p.id);
          }
        }, 'pm-btn danger', busy),
      );
    }
    actTd.appendChild(acts);
    tr.append(nameTd, kindTd, modTd, rightsTd, actTd);
    tr.addEventListener('click', (ev) => {
      if ((ev.target as HTMLElement).closest('button') || !p.rights.read) return;
      ctl.focusProject(p.id);
    });
    tr.addEventListener('dblclick', (ev) => {
      if ((ev.target as HTMLElement).closest('button')) return;
      if (ctl.can('openProject', p.id) && state.session.projectId !== p.id) void ctl.openProject(p.id);
    });
    return tr;
  }

  private renderFocusedHeader(state: ProjectManagerState): HTMLElement | null {
    const pid = state.focusedProjectId;
    if (!pid) {
      this.panelEl.appendChild(el('div', 'pm-empty', 'Select a project on the Projects tab.'));
      return null;
    }
    const bar = el('div', 'pm-bar');
    const label = el('span', 'grow');
    label.appendChild(el('span', 'pm-name', formatProjectDisplayName(pid, state.userId)));
    if (state.session.projectId === pid) {
      label.append(' ');
      label.appendChild(el('span', 'pm-pill open', 'open'));
    }
    bar.appendChild(label);
    return bar;
  }

  private renderBranches(state: ProjectManagerState): void {
    const ctl = this.controller;
    const bar = this.renderFocusedHeader(state);
    if (!bar) return;
    const pid = state.focusedProjectId!;
    const busy = Boolean(state.busy);
    const isOpenProject = state.session.projectId === pid;
    const openHead = isOpenProject
      ? state.branches.find((b) => b.name === state.session.branchName)?.commitHash
      : undefined;
    if (ctl.can('createBranch')) {
      bar.appendChild(
        button('+ New Branch', async () => {
          const res = await this.openDialog({
            title: 'Create branch',
            fields: [
              { name: 'name', label: 'Branch name', type: 'text', placeholder: 'my_branch' },
              {
                name: 'from',
                label: 'From',
                type: 'select',
                value: openHead ?? state.branches[0]?.commitHash,
                options: state.branches.map((b) => ({ value: b.commitHash, label: `${b.name} (${shortHash(b.commitHash)})` })),
              },
            ],
            confirmLabel: 'Create',
          });
          if (res) await ctl.createBranch(res['name'] ?? '', resolveFrom(state, res['from']));
        }, 'pm-btn', busy || state.branches.length === 0),
      );
    }
    if (ctl.can('exportProject')) {
      bar.appendChild(button('Export…', () => void this.promptExport(state.session.branchName && isOpenProject ? state.session.branchName : 'master', null), 'pm-btn', busy));
    }
    this.panelEl.appendChild(bar);

    const body = el('div', 'pm-body');
    body.appendChild(el('div', 'pm-section', `Branches (${state.branches.length})`));
    if (state.branches.length === 0) {
      body.appendChild(el('div', 'pm-empty', 'No branches.'));
    } else {
      const table = document.createElement('table');
      for (const b of state.branches) {
        const isOpen = isOpenProject && state.session.branchName === b.name;
        const tr = document.createElement('tr');
        tr.className = 'row';
        if (isOpen) tr.classList.add('focused');
        const nameTd = el('td');
        nameTd.appendChild(el('span', 'pm-pill branch', b.name));
        if (isOpen) nameTd.appendChild(el('span', 'pm-pill open', 'open'));
        const hashTd = el('td');
        const viewable = ctl.can('viewCommit') && !(isOpenProject && !state.session.branchName && state.session.commitHash === b.commitHash);
        const hash = el('span', viewable ? 'pm-hash link' : 'pm-hash', shortHash(b.commitHash));
        hash.title = viewable ? `View ${b.commitHash} read-only` : b.commitHash;
        if (viewable) hash.addEventListener('click', () => void ctl.viewCommit(b.commitHash));
        hashTd.appendChild(hash);
        const actTd = el('td');
        const acts = el('div', 'pm-actions');
        if (ctl.can('openBranch')) {
          const open = button('Open', () => void ctl.openBranch(b.name), 'pm-btn primary', busy || isOpen);
          if (isOpen) open.title = 'This branch is already open';
          acts.appendChild(open);
        }
        acts.appendChild(
          button('History', () => {
            this.tab = 'history';
            void ctl.loadHistory(b.name);
          }, 'pm-btn'),
        );
        if (
          ctl.can('mergeBranch') &&
          isOpenProject &&
          state.session.branchName &&
          state.session.branchName !== b.name
        ) {
          const target = state.session.branchName;
          acts.appendChild(
            button('Merge into current', async () => {
              if (await this.confirm('Merge branch', `Merge "${b.name}" into the open branch "${target}"?`, 'Merge')) {
                await ctl.mergeBranch(b.name, target);
              }
            }, 'pm-btn', busy),
          );
        }
        if (ctl.can('renameBranch')) {
          acts.appendChild(
            button('Rename', async () => {
              const res = await this.openDialog({
                title: `Rename branch "${b.name}"`,
                message: 'WebGME has no native rename: a new branch is created at the same commit and the old one is deleted.',
                fields: [{ name: 'name', label: 'New name', type: 'text', value: b.name }],
                confirmLabel: 'Rename',
              });
              if (res && res['name'] && res['name'] !== b.name) await ctl.renameBranch(b.name, res['name']);
            }, 'pm-btn', busy),
          );
        }
        if (ctl.can('deleteBranch')) {
          const del = button('Delete', async () => {
            if (await this.confirm('Delete branch', `Delete branch "${b.name}"? Commits remain reachable from other branches, tags or history.`, 'Delete', true)) {
              await ctl.deleteBranch(b.name);
            }
          }, 'pm-btn danger', busy || isOpen);
          if (isOpen) del.title = 'The open branch cannot be deleted';
          acts.appendChild(del);
        }
        actTd.appendChild(acts);
        tr.append(nameTd, hashTd, actTd);
        table.appendChild(tr);
      }
      body.appendChild(table);
    }

    if (state.capabilities.tags) {
      body.appendChild(el('div', 'pm-section', `Tags (${state.tags.length})`));
      if (state.tags.length === 0) {
        body.appendChild(el('div', 'pm-empty', 'No tags. Create tags from the History tab.'));
      } else {
        const table = document.createElement('table');
        for (const t of state.tags) {
          const viewing = isOpenProject && !state.session.branchName && state.session.commitHash === t.commitHash;
          const tr = document.createElement('tr');
          tr.className = 'row';
          const nameTd = el('td');
          nameTd.appendChild(el('span', 'pm-pill tag', t.name));
          if (viewing) nameTd.appendChild(el('span', 'pm-pill view', 'viewing'));
          const hashTd = el('td', 'pm-hash', shortHash(t.commitHash));
          const actTd = el('td');
          const acts = el('div', 'pm-actions');
          if (ctl.can('viewCommit')) {
            const view = button('View (read-only)', () => void ctl.openTag(t.name), 'pm-btn', busy || viewing);
            if (viewing) view.title = 'This tag is already being viewed';
            acts.appendChild(view);
          }
          if (ctl.can('createBranch')) {
            acts.appendChild(
              button('Branch here', async () => {
                const res = await this.promptName(`Create branch at tag "${t.name}"`, 'Branch name');
                if (res) await ctl.createBranch(res, t.commitHash);
              }, 'pm-btn', busy),
            );
          }
          if (ctl.can('deleteTag')) {
            acts.appendChild(
              button('Delete', async () => {
                if (await this.confirm('Delete tag', `Delete tag "${t.name}"?`, 'Delete', true)) await ctl.deleteTag(t.name);
              }, 'pm-btn danger', busy),
            );
          }
          actTd.appendChild(acts);
          tr.append(nameTd, hashTd, actTd);
          table.appendChild(tr);
        }
        body.appendChild(table);
      }
    }
    this.panelEl.appendChild(body);
  }

  private renderHistory(state: ProjectManagerState): void {
    const ctl = this.controller;
    const bar = this.renderFocusedHeader(state);
    if (!bar) return;
    const h = state.history;
    const busy = Boolean(state.busy);
    const startSel = select(
      [{ value: '', label: 'All branches' }, ...state.branches.map((b) => ({ value: b.name, label: `Branch: ${b.name}` }))],
      h.start ?? '',
    );
    startSel.addEventListener('change', () => void ctl.loadHistory(startSel.value || null));
    bar.appendChild(startSel);
    bar.appendChild(el('span', 'pm-muted', h.loading ? 'Loading…' : `${h.commits.length} commit(s)`));
    this.panelEl.appendChild(bar);

    const body = el('div', 'pm-body');
    if (h.commits.length === 0) {
      body.appendChild(el('div', 'pm-empty', h.loading ? 'Loading history…' : 'No commits.'));
      this.panelEl.appendChild(body);
      return;
    }
    const main = state.branches.find((b) => b.name === 'master') ?? null;
    const layout = layoutCommitGraph(h.commits, { mainBranch: main });
    const graphW = Math.max(1, layout.laneCount) * LANE_W + 10;
    const wrap = el('div', 'pm-history');
    wrap.appendChild(this.renderGraph(layout, graphW));
    const isOpenProject = state.session.projectId === state.focusedProjectId;
    const resetTarget = h.start ?? (isOpenProject ? state.session.branchName : null);

    for (const row of layout.rows) {
      const c = row.commit;
      const refs = getCommitRefLabels(c.id, state.branches, state.tags);
      const isCurrent = isOpenProject && state.session.commitHash === c.id;
      const line = el('div', `pm-commit${isCurrent ? ' current' : ''}`);
      line.style.paddingLeft = `${graphW}px`;
      const viewable = ctl.can('viewCommit') && !(isCurrent && !state.session.branchName);
      const hash = el('span', viewable ? 'pm-hash link' : 'pm-hash', shortHash(c.id));
      hash.title = `${c.id}${viewable ? ' — click to view read-only' : ''}`;
      if (viewable) hash.addEventListener('click', () => void ctl.viewCommit(c.id));
      const labels = el('span');
      for (const b of refs.branches) labels.appendChild(el('span', 'pm-pill branch', b));
      for (const t of refs.tags) labels.appendChild(el('span', 'pm-pill tag', t));
      if (isCurrent) labels.appendChild(el('span', state.session.branchName ? 'pm-pill open' : 'pm-pill view', state.session.branchName ? 'HEAD' : 'viewing'));
      const msg = el('span', 'msg', c.message || '(no message)');
      msg.title = c.message;
      const user = el('span', 'pm-muted msg', c.updaters.join(', '));
      const time = el('span', 'pm-muted', formatRelativeTime(c.time));
      time.title = new Date(c.time).toLocaleString();
      const acts = el('div', 'pm-actions');
      this.appendCommitActions(acts, c, state, resetTarget, busy);
      line.append(hash, labels, msg, user, time, acts);
      wrap.appendChild(line);
    }
    body.appendChild(wrap);
    if (h.hasMore) {
      const more = el('div', 'pm-empty');
      more.appendChild(button(h.loading ? 'Loading…' : 'Load more commits', () => void ctl.loadMoreHistory(), 'pm-btn', h.loading));
      body.appendChild(more);
    }
    this.panelEl.appendChild(body);
  }

  private appendCommitActions(
    acts: HTMLElement,
    c: CommitSummary,
    state: ProjectManagerState,
    resetTarget: string | null,
    busy: boolean,
  ): void {
    const ctl = this.controller;
    if (ctl.can('createBranch')) {
      const b = button('+Branch', async () => {
        const name = await this.promptName(`Create branch at ${shortHash(c.id)}`, 'Branch name');
        if (name) await ctl.createBranch(name, c.id);
      }, 'pm-btn', busy);
      b.title = 'Create new branch from here';
      acts.appendChild(b);
    }
    if (ctl.can('createTag')) {
      const t = button('+Tag', async () => {
        const name = await this.promptName(`Create tag at ${shortHash(c.id)}`, 'Tag name');
        if (name) await ctl.createTag(name, c.id);
      }, 'pm-btn', busy);
      t.title = 'Create a tag here';
      acts.appendChild(t);
    }
    if (ctl.can('resetBranch') && state.branches.length > 0) {
      const atEveryHead = state.branches.every((b) => b.commitHash === c.id);
      const r = button('Reset…', async () => {
        const res = await this.openDialog({
          title: `Reset branch to ${shortHash(c.id)}`,
          message: 'Moves the branch head to this commit. Later commits stay in the history and can be restored from here.',
          fields: [
            {
              name: 'branch',
              label: 'Branch',
              type: 'select',
              value: resetTarget ?? state.branches[0]?.name,
              options: state.branches.map((b) => ({ value: b.name, label: b.name })),
            },
          ],
          confirmLabel: 'Reset branch',
          danger: true,
        });
        if (res?.['branch']) await ctl.resetBranch(res['branch'], c.id);
      }, 'pm-btn', busy || atEveryHead);
      r.title = atEveryHead ? 'Every branch is already at this commit' : 'Reset (revert) a branch head to this commit';
      acts.appendChild(r);
    }
    const start = state.history.start;
    if (ctl.can('squashCommits') && start) {
      const branch = state.branches.find((b) => b.name === start);
      if (branch && branch.commitHash !== c.id) {
        const s = button('Squash', async () => {
          const res = await this.openDialog({
            title: 'Squash commits',
            message: `Squash all commits of "${start}" above ${shortHash(c.id)} (not included) into a single commit?`,
            fields: [{ name: 'message', label: 'Message', type: 'text', placeholder: 'Optional commit message…' }],
            confirmLabel: 'Squash',
            danger: true,
          });
          if (res) await ctl.squashCommits(c.id, start, res['message'] || null);
        }, 'pm-btn', busy);
        s.title = 'Squash branch from this commit';
        acts.appendChild(s);
      } else if (branch) {
        acts.appendChild(actionGap('Squash'));
      }
    }
    const ledger = this._config.mergeLedgerHandler;
    const projectId = state.focusedProjectId;
    if (ledger && projectId) {
      if (c.parents.length > 1) {
        const l = button('Ledger', () => void ledger({ projectId, commit: c }), 'pm-btn', busy);
        l.title = 'What this merge kept and what it dropped';
        acts.appendChild(l);
      } else {
        acts.appendChild(actionGap('Ledger'));
      }
    }
    if (ctl.can('exportProject')) {
      const e = button('Export', () => void this.promptExport(null, c.id), 'pm-btn', busy);
      e.title = 'Export this commit as .webgmex';
      acts.appendChild(e);
    }
  }

  private renderGraph(layout: ReturnType<typeof layoutCommitGraph>, width: number): SVGSVGElement {
    const NS = 'http://www.w3.org/2000/svg';
    const height = layout.rows.length * ROW_H + ROW_H;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    const x = (lane: number) => 8 + lane * LANE_W;
    const y = (index: number) => index * ROW_H + ROW_H / 2;
    const color = (lane: number) => LANE_COLORS[lane % LANE_COLORS.length]!;
    for (const e of layout.edges) {
      const path = document.createElementNS(NS, 'path');
      const x1 = x(e.fromLane);
      const y1 = y(e.fromIndex);
      if (e.toIndex === null) {
        path.setAttribute('d', `M${x1},${y1} L${x1},${height}`);
        path.setAttribute('stroke-dasharray', '3,3');
        path.setAttribute('opacity', '0.4');
      } else {
        const x2 = x(e.toLane);
        const y2 = y(e.toIndex);
        const bend = y1 + ROW_H;
        path.setAttribute(
          'd',
          x1 === x2 ? `M${x1},${y1} L${x2},${y2}` : `M${x1},${y1} C${x1},${bend} ${x2},${y1} ${x2},${bend} L${x2},${y2}`,
        );
      }
      path.setAttribute('stroke', color(e.toIndex === null ? e.fromLane : Math.max(e.fromLane, e.toLane)));
      path.setAttribute('stroke-width', '2');
      path.setAttribute('fill', 'none');
      svg.appendChild(path);
    }
    for (const r of layout.rows) {
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', String(x(r.lane)));
      dot.setAttribute('cy', String(y(r.index)));
      dot.setAttribute('r', r.commit.parents.length > 1 ? '5' : '4');
      dot.setAttribute('fill', r.commit.parents.length > 1 ? '#ffffff' : color(r.lane));
      dot.setAttribute('stroke', color(r.lane));
      dot.setAttribute('stroke-width', '2');
      svg.appendChild(dot);
    }
    return svg;
  }

  private async promptName(title: string, label: string): Promise<string | null> {
    const res = await this.openDialog({ title, fields: [{ name: 'name', label, type: 'text' }], confirmLabel: 'Create' });
    return res?.['name']?.trim() || null;
  }

  private async promptExport(branchName: string | null, commitHash: string | null): Promise<void> {
    const res = await this.openDialog({
      title: 'Export project',
      message: commitHash ? `Export commit ${shortHash(commitHash)} as a .webgmex package.` : `Export branch "${branchName}" as a .webgmex package.`,
      fields: [
        {
          name: 'content',
          label: 'Content',
          type: 'select',
          options: [
            { value: 'project', label: 'Project' },
            { value: 'assets', label: 'Project with assets' },
            { value: 'history', label: 'Project with history and assets' },
          ],
        },
      ],
      confirmLabel: 'Export',
    });
    if (!res) return;
    await this.controller.exportProject({
      branchName: commitHash ? null : branchName,
      commitHash,
      withAssets: res['content'] !== 'project',
      withHistory: res['content'] === 'history',
    });
  }

  private startCreate(): void {
    const state = this.controller.getState();
    const flavor = this._config.createFlavor;
    this.createDraft = {
      name: '',
      ownerId: state.userId ?? state.owners[0] ?? '',
      kind: '',
      source: flavor ? 'custom' : 'blank',
      seedKey: '',
      duplicateId: state.focusedProjectId ?? '',
      blobHash: '',
      withHistory: false,
      customValues: flavor?.initialValues?.() ?? {},
    };
    this.overlay = { kind: 'create' };
    void this.controller.loadCreateOptions();
    this.render();
  }

  private renderCreate(state: ProjectManagerState): HTMLElement {
    const ctl = this.controller;
    const d = this.createDraft!;
    const flavor = this._config.createFlavor;
    if (!flavor && d.source === 'custom') d.source = 'blank';
    const overlay = el('div', 'pm-overlay');
    const form = el('div', 'pm-form');
    form.appendChild(el('h3', '', 'Create new project'));

    const nameField = field('Project name');
    const nameInput = input(d.name, 'MyProject');
    nameInput.dataset['key'] = 'create-name';
    const nameErr = el('div', 'err');
    const owner = d.ownerId || state.userId || '';
    const validate = () => {
      nameErr.textContent = d.name
        ? (validateProjectName(d.name, { ownerId: owner, existingIds: state.projects.map((p) => p.id) }) ?? '')
        : '';
    };
    nameInput.addEventListener('input', () => {
      d.name = nameInput.value;
      validate();
    });
    validate();
    nameField.append(nameInput, nameErr);
    form.appendChild(nameField);

    const owners = state.owners.length > 0 ? state.owners : state.userId ? [state.userId] : [];
    if (owners.length > 1) {
      const ownerField = field('Owner');
      const ownerSel = select(owners.map((o) => ({ value: o, label: o === state.userId ? `${o} (me)` : o })), d.ownerId);
      ownerSel.addEventListener('change', () => {
        d.ownerId = ownerSel.value;
        validate();
      });
      ownerField.appendChild(ownerSel);
      form.appendChild(ownerField);
    }

    const kindField = field('Kind (optional)');
    const kindInput = input(d.kind, 'e.g. ControlSystem');
    kindInput.dataset['key'] = 'create-kind';
    kindInput.addEventListener('input', () => (d.kind = kindInput.value));
    kindField.appendChild(kindInput);
    form.appendChild(kindField);

    const seeds = ctl.getAvailableSeeds();
    const readable = state.projects.filter((p) => p.rights.read);
    const builtinSources: Array<{ kind: CreateSourceKind; label: string; enabled: boolean }> = [
      { kind: 'blank', label: 'Blank', enabled: true },
      { kind: 'seed', label: 'From seed / snapshot', enabled: seeds.length > 0 },
      { kind: 'duplicate', label: 'Duplicate project', enabled: this._config.allowDuplication !== false && readable.length > 0 },
      { kind: 'package', label: 'Import .webgmex', enabled: true },
    ];
    const sources = flavor
      ? (flavor.hideBuiltinSources ? [] : [{ kind: 'custom' as const, label: flavor.label, enabled: true }, ...builtinSources])
      : builtinSources;
    if (sources.length > 0) {
      const seg = el('div', 'pm-seg');
      for (const s of sources) {
        seg.appendChild(
          button(s.label, () => {
            d.source = s.kind;
            this.render();
          }, `pm-btn${d.source === s.kind ? ' active' : ''}`, !s.enabled),
        );
      }
      form.appendChild(field('Source')).appendChild(seg);
    }

    if (d.source === 'custom' && flavor) {
      const host = el('div', 'pm-flavor-host');
      const ctx: ProjectCreateFlavorContext = {
        projectName: d.name,
        ownerId: owner,
        projectKind: d.kind,
        values: d.customValues,
        setValues: (patch) => {
          d.customValues = { ...d.customValues, ...patch };
        },
        setProjectName: (name) => {
          d.name = name;
          nameInput.value = name;
          validate();
        },
        requestRender: () => this.render(),
      };
      flavor.render(host, ctx);
      form.appendChild(host);
    } else if (d.source === 'seed') {
      const f = field('Seed');
      const sel = document.createElement('select');
      const fileSeeds = seeds.filter((s) => s.type === 'file');
      const dbSeeds = seeds.filter((s) => s.type === 'db');
      if (!d.seedKey && seeds[0]) d.seedKey = seedKey(seeds[0]);
      for (const [label, group] of [['Server seeds', fileSeeds], ['Project snapshots', dbSeeds]] as const) {
        if (group.length === 0) continue;
        const og = document.createElement('optgroup');
        og.label = label;
        for (const s of group) {
          const o = document.createElement('option');
          o.value = seedKey(s);
          o.textContent = s.label ?? s.name;
          og.appendChild(o);
        }
        sel.appendChild(og);
      }
      sel.value = d.seedKey;
      sel.addEventListener('change', () => (d.seedKey = sel.value));
      f.appendChild(sel);
      f.appendChild(el('div', 'hint', 'Server seeds come from gmeConfig.seedProjects; snapshots copy a branch head of an existing project.'));
      form.appendChild(f);
    } else if (d.source === 'duplicate') {
      const f = field('Project to duplicate');
      if (!d.duplicateId && readable[0]) d.duplicateId = readable[0].id;
      const sel = select(readable.map((p) => ({ value: p.id, label: formatProjectDisplayName(p.id, state.userId) })), d.duplicateId);
      sel.addEventListener('change', () => (d.duplicateId = sel.value));
      f.appendChild(sel);
      f.appendChild(el('div', 'hint', 'Copies the full history, branches and tags.'));
      form.appendChild(f);
    } else if (d.source === 'package') {
      const f = field(this._config.uploadPackage ? 'Package file (.webgmex)' : 'Package blob hash');
      if (this._config.uploadPackage) {
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.webgmex';
        const status = el('div', 'hint', d.blobHash ? `Uploaded: ${d.blobHash.slice(0, 12)}…` : 'Choose a .webgmex file to upload.');
        fileInput.addEventListener('change', async () => {
          const file = fileInput.files?.[0];
          if (!file) return;
          if (!file.name.toLowerCase().endsWith('.webgmex')) {
            status.textContent = 'Not a .webgmex file.';
            return;
          }
          status.textContent = 'Uploading…';
          try {
            d.blobHash = await this._config.uploadPackage!(file);
            status.textContent = `Uploaded: ${d.blobHash.slice(0, 12)}…`;
            if (!d.name) d.name = file.name.replace(/\.webgmex$/i, '').replace(/[^0-9a-zA-Z_]/g, '_');
            this.render();
          } catch (err) {
            status.textContent = `Upload failed: ${err instanceof Error ? err.message : String(err)}`;
          }
        });
        f.append(fileInput, status);
      } else {
        const hashInput = input(d.blobHash, '40-character blob hash of an uploaded .webgmex');
        hashInput.dataset['key'] = 'create-blob';
        hashInput.addEventListener('input', () => (d.blobHash = hashInput.value.trim()));
        f.appendChild(hashInput);
      }
      const histLabel = document.createElement('label');
      const hist = document.createElement('input');
      hist.type = 'checkbox';
      hist.checked = d.withHistory;
      hist.addEventListener('change', () => (d.withHistory = hist.checked));
      histLabel.append(hist, ' Import with history (if the package contains it)');
      f.appendChild(histLabel);
      form.appendChild(f);
    }
    overlay.appendChild(form);

    const footer = el('div', 'pm-footer');
    footer.appendChild(button('Cancel', () => {
      this.overlay = null;
      this.render();
    }, 'pm-btn'));
    footer.appendChild(button('Create', async () => {
      const source = this.buildCreateSource(d, seeds);
      if (!source) return;
      const id = await ctl.createProject({
        projectName: d.name,
        ownerId: d.ownerId || undefined,
        projectKind: d.kind.trim() || undefined,
        source,
      });
      if (id) {
        this.overlay = null;
        this.render();
      }
    }, 'pm-btn primary', Boolean(state.busy)));
    overlay.appendChild(footer);
    return overlay;
  }

  private buildCreateSource(d: CreateDraft, seeds: readonly SeedDescriptor[]): CreateProjectSource | null {
    if (d.source === 'custom' && this._config.createFlavor) {
      return { kind: 'custom', flavorId: this._config.createFlavor.id, payload: { ...d.customValues } };
    }
    if (d.source === 'seed') {
      const seed = seeds.find((s) => seedKey(s) === d.seedKey);
      return seed ? { kind: 'seed', seed } : null;
    }
    if (d.source === 'duplicate') return d.duplicateId ? { kind: 'duplicate', projectId: d.duplicateId } : null;
    if (d.source === 'package') {
      return d.blobHash ? { kind: 'package', blobHash: d.blobHash, withHistory: d.withHistory } : null;
    }
    return { kind: 'blank' };
  }

  private startInfo(p: ProjectSummary): void {
    this.infoDraft = {
      projectId: p.id,
      name: p.name,
      ownerId: p.owner,
      kind: p.info.kind ?? '',
      description: p.info.description ?? '',
    };
    this.overlay = { kind: 'info' };
    void this.controller.loadCreateOptions();
    this.render();
  }

  private renderInfo(state: ProjectManagerState): HTMLElement {
    const ctl = this.controller;
    const d = this.infoDraft!;
    const p = ctl.getProject(d.projectId);
    const overlay = el('div', 'pm-overlay');
    const form = el('div', 'pm-form');
    if (!p) {
      form.appendChild(el('div', 'pm-empty', 'Project no longer exists.'));
    } else {
      form.appendChild(el('h3', '', `Project info: ${formatProjectDisplayName(p.id, state.userId)}`));
      const canRename = ctl.can('renameProject', p.id);
      const canTransfer = ctl.can('transferProject', p.id);
      const canEdit = ctl.can('editProjectInfo', p.id);

      const nameField = field('Name');
      const nameInput = input(d.name, '');
      nameInput.dataset['key'] = 'info-name';
      nameInput.disabled = !canRename;
      nameInput.addEventListener('input', () => (d.name = nameInput.value));
      nameField.appendChild(nameInput);
      if (!state.capabilities.renameProject) nameField.appendChild(el('div', 'hint', 'Renaming is not supported by this server.'));
      form.appendChild(nameField);

      const ownerField = field('Owner');
      const owners = Array.from(new Set([p.owner, ...state.owners]));
      const ownerSel = select(owners.map((o) => ({ value: o, label: o })), d.ownerId);
      ownerSel.disabled = !canTransfer;
      ownerSel.addEventListener('change', () => (d.ownerId = ownerSel.value));
      ownerField.appendChild(ownerSel);
      form.appendChild(ownerField);

      const kindField = field('Kind');
      const kindInput = input(d.kind, '');
      kindInput.dataset['key'] = 'info-kind';
      kindInput.disabled = !canEdit;
      kindInput.addEventListener('input', () => (d.kind = kindInput.value));
      kindField.appendChild(kindInput);
      form.appendChild(kindField);

      const descField = field('Description');
      const desc = document.createElement('textarea');
      desc.value = d.description;
      desc.dataset['key'] = 'info-desc';
      desc.disabled = !canEdit;
      desc.addEventListener('input', () => (d.description = desc.value));
      descField.appendChild(desc);
      form.appendChild(descField);

      const kv = document.createElement('dl');
      kv.className = 'pm-kv';
      const audit = (who?: string, when?: string) =>
        when ? `${who ?? 'unknown'} · ${new Date(when).toLocaleString()}` : '—';
      const rights = [p.rights.read && 'read', p.rights.write && 'write', p.rights.delete && 'delete'].filter(Boolean).join(', ') || 'none';
      for (const [k, v] of [
        ['Project id', p.id],
        ['Your rights', rights],
        ['Branches', String(Object.keys(p.branches).length)],
        ['Created', audit(p.info.creator, p.info.createdAt)],
        ['Modified', audit(p.info.modifier, p.info.modifiedAt)],
        ['Viewed', audit(p.info.viewer, p.info.viewedAt)],
      ] as const) {
        kv.append(el('dt', '', k), el('dd', '', v));
      }
      form.appendChild(kv);
    }
    overlay.appendChild(form);
    const footer = el('div', 'pm-footer');
    footer.appendChild(button('Cancel', () => {
      this.overlay = null;
      this.render();
    }, 'pm-btn'));
    if (p && ctl.can('exportProject', p.id)) {
      footer.appendChild(button('Export…', () => {
        ctl.focusProject(p.id);
        void this.promptExport(Object.keys(p.branches).includes('master') ? 'master' : (Object.keys(p.branches)[0] ?? null), null);
      }, 'pm-btn'));
    }
    footer.appendChild(button('Save', async () => {
      const newId = await ctl.updateProject(d.projectId, {
        name: d.name,
        ownerId: d.ownerId,
        kind: d.kind,
        description: d.description,
      });
      if (newId) {
        this.overlay = null;
        this.render();
      }
    }, 'pm-btn primary', !p || Boolean(state.busy)));
    overlay.appendChild(footer);
    return overlay;
  }

  private renderMerge(state: ProjectManagerState): HTMLElement {
    const ctl = this.controller;
    const m = state.merge!;
    const overlay = el('div', 'pm-overlay');
    const form = el('div', 'pm-form');
    form.appendChild(el('h3', '', `Merge "${m.mine}" into "${m.theirs}"`));
    if (m.status === 'merged') {
      form.appendChild(
        el('p', '', `Merge succeeded. "${m.theirs}" now points to ${shortHash(m.result?.finalCommitHash)}.`),
      );
    } else if (m.status === 'error') {
      form.appendChild(el('p', '', `Merge failed: ${m.error ?? 'unknown error'}`));
    } else {
      const items = m.result?.conflict?.items ?? [];
      form.appendChild(
        el('p', '', `${items.length} conflict(s). Click a value to choose it (Theirs = current branch, Mine = merging in, Manual = original/other), then Resolve.`),
      );
      if (m.error) form.appendChild(el('div', 'pm-msg error', m.error));
      const head = el('div', 'pm-conflict head');
      head.append(el('span', '', 'Path'), el('span', '', 'Theirs (current)'), el('span', '', 'Mine (merging in)'), el('span', '', 'Manual'));
      form.appendChild(head);
      items.forEach((item: MergeConflictItem, i: number) => {
        const row = el('div', 'pm-conflict');
        row.appendChild(el('span', 'pm-hash', item.originalNodePath ?? item.theirs.path));
        for (const side of ['theirs', 'mine', 'other'] as const) {
          const v = item[side];
          const cell = el('span', `pm-choice${item.selected === side ? ' selected' : ''}${v ? '' : ' none'}`, v ? `${v.path === item.theirs.path ? '' : `${v.path}: `}${JSON.stringify(v.value)}` : '—');
          if (v) {
            cell.title = `${v.path}: ${JSON.stringify(v.value)}`;
            cell.addEventListener('click', () => ctl.setMergeSelection(i, side));
          }
          row.appendChild(cell);
        }
        form.appendChild(row);
      });
    }
    overlay.appendChild(form);
    const footer = el('div', 'pm-footer');
    if (m.status === 'conflict') {
      footer.appendChild(button('Abort', () => ctl.dismissMerge(), 'pm-btn'));
      if (ctl.can('mergeBranch') && state.capabilities.mergeBranch) {
        footer.appendChild(button('Resolve', () => void ctl.resolveMerge(), 'pm-btn primary', Boolean(state.busy)));
      }
    } else {
      footer.appendChild(button('OK', () => ctl.dismissMerge(), 'pm-btn primary'));
    }
    overlay.appendChild(footer);
    return overlay;
  }

  private renderDialog(d: DialogState): HTMLElement {
    const wrap = el('div', 'pm-dialog-wrap');
    const box = el('div', 'pm-dialog');
    const form = el('div', 'pm-form');
    form.appendChild(el('h3', '', d.title));
    if (d.message) form.appendChild(el('p', '', d.message));
    let first: HTMLElement | null = null;
    for (const f of d.fields) {
      const fl = field(f.label);
      let ctrl: HTMLInputElement | HTMLSelectElement;
      if (f.type === 'select') {
        ctrl = select(f.options ?? [], d.values[f.name] ?? '');
      } else {
        ctrl = input(d.values[f.name] ?? '', f.placeholder ?? '');
        ctrl.addEventListener('keydown', (ev) => {
          if ((ev as KeyboardEvent).key === 'Enter') this.finishDialog({ ...d.values });
        });
      }
      ctrl.dataset['key'] = `dialog-${f.name}`;
      const sync = () => (d.values[f.name] = ctrl.value);
      ctrl.addEventListener('input', sync);
      ctrl.addEventListener('change', sync);
      fl.appendChild(ctrl);
      form.appendChild(fl);
      first ??= ctrl;
    }
    box.appendChild(form);
    const footer = el('div', 'pm-footer');
    footer.appendChild(button('Cancel', () => this.finishDialog(null), 'pm-btn'));
    const ok = button(d.confirmLabel, () => this.finishDialog({ ...d.values }), d.danger ? 'pm-btn danger' : 'pm-btn primary');
    footer.appendChild(ok);
    box.appendChild(footer);
    wrap.appendChild(box);
    wrap.addEventListener('click', (ev) => {
      if (ev.target === wrap) this.finishDialog(null);
    });
    queueMicrotask(() => {
      const active = this.shadowRoot?.activeElement as HTMLElement | null;
      if (!active?.dataset?.['key']?.startsWith('dialog-')) (first ?? ok).focus();
    });
    return wrap;
  }

  private renderChoiceDialog(d: ChoiceDialogState): HTMLElement {
    const req = d.request;
    const wrap = el('div', 'pm-dialog-wrap');
    const box = el('div', 'pm-dialog');
    const form = el('div', 'pm-form');
    form.appendChild(el('h3', '', req.title));
    if (req.message) form.appendChild(el('p', '', req.message));

    const list = el('div', 'pm-choice-list');
    for (const opt of req.options) {
      const selected = d.selectedOptionId === opt.id;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `pm-choice-card${selected ? ' selected' : ''}`;
      card.appendChild(el('span', 'pm-choice-title', opt.label));
      if (opt.description) card.appendChild(el('span', 'pm-choice-desc', opt.description));
      card.addEventListener('click', () => {
        d.selectedOptionId = opt.id;
        this.render();
      });
      list.appendChild(card);
    }
    form.appendChild(list);

    const activeOpt = req.options.find((o) => o.id === d.selectedOptionId) ?? req.options[0];
    if (activeOpt?.input) {
      const inpCfg = activeOpt.input;
      const fl = field(inpCfg.label);
      const ctrl = input(d.inputs[activeOpt.id] ?? '', inpCfg.placeholder ?? '');
      ctrl.dataset['key'] = `choice-${activeOpt.id}`;
      ctrl.addEventListener('input', () => {
        d.inputs[activeOpt.id] = ctrl.value;
        this.render();
      });
      fl.appendChild(ctrl);
      form.appendChild(fl);
    }
    box.appendChild(form);

    const missingRequired = Boolean(activeOpt?.input?.required && !d.inputs[activeOpt.id]?.trim());
    const footer = el('div', 'pm-footer');
    footer.appendChild(button(req.cancelLabel ?? 'Cancel', () => this.finishChoiceDialog(null), 'pm-btn'));
    const confirmVariant =
      activeOpt?.variant === 'danger' ? 'pm-btn danger' : activeOpt?.variant === 'primary' ? 'pm-btn primary' : 'pm-btn primary';
    const confirmBtn = button(
      activeOpt?.label ?? 'Continue',
      () =>
        this.finishChoiceDialog({
          optionId: activeOpt?.id ?? d.selectedOptionId,
          ...(activeOpt?.input ? { inputValue: d.inputs[activeOpt.id] ?? '' } : {}),
        }),
      confirmVariant,
      missingRequired,
    );
    footer.appendChild(confirmBtn);
    box.appendChild(footer);
    wrap.appendChild(box);
    wrap.addEventListener('click', (ev) => {
      if (ev.target === wrap) this.finishChoiceDialog(null);
    });
    return wrap;
  }
}

function syncStateTone(state: ProjectSyncState): ProjectBadgeTone {
  switch (state) {
    case 'synced':
      return 'success';
    case 'ahead':
    case 'syncing':
      return 'info';
    case 'behind':
    case 'diverged':
    case 'offline':
      return 'warning';
    case 'error':
      return 'danger';
    default:
      return 'neutral';
  }
}

function resolveFrom(state: ProjectManagerState, value: string | undefined): string {
  return value || state.branches[0]?.commitHash || '';
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** An invisible twin of an action button: keeps the row's other buttons where those of rows that have it are. */
function actionGap(label: string): HTMLButtonElement {
  const gap = button(label, () => undefined, 'pm-btn', true);
  gap.style.visibility = 'hidden';
  gap.tabIndex = -1;
  gap.setAttribute('aria-hidden', 'true');
  return gap;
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

function input(value: string, placeholder: string, className = ''): HTMLInputElement {
  const i = el('input', className);
  i.type = 'text';
  i.value = value;
  i.placeholder = placeholder;
  return i;
}

function select(options: ReadonlyArray<{ value: string; label: string }>, value: string | undefined): HTMLSelectElement {
  const s = document.createElement('select');
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    s.appendChild(opt);
  }
  if (value !== undefined) s.value = value;
  return s;
}

function field(label: string): HTMLDivElement {
  const f = el('div', 'pm-field');
  f.appendChild(el('label', '', label));
  return f;
}

export function defineProjectManagerElement(tagName = 'gme-project-manager'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeProjectManagerElement);
  }
}

defineProjectManagerElement();

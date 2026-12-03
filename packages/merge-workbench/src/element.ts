import {
  GME_CLIENT_CONTEXT,
  GME_WORKSPACE_CONTEXT,
  provideContext,
  requestContext,
  type ConflictInfo,
  type GmeClientLike,
  type GmeWorkspaceStore,
  type MergeChoice,
  type MergePerspective,
} from '@webgme-viz/visualizer';
import { GME_MERGE_WORKBENCH_CONTEXT } from './context.js';
import { MergeWorkbenchController } from './controller.js';
import type {
  ConflictSeverityFilter,
  ConflictSideFilter,
  CounterpartInspectContext,
  MergeWorkbenchState,
} from './types.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

const PERSPECTIVES: readonly { id: MergePerspective; label: string }[] = [
  { id: 'tentative', label: 'Tentative' },
  { id: 'ancestor', label: 'Ancestor' },
  { id: 'mine', label: 'Mine' },
  { id: 'theirs', label: 'Theirs' },
];

const CHOICE_LABELS: Record<MergeChoice, string> = {
  mine: 'Keep Mine',
  theirs: 'Keep Theirs',
  both: 'Keep Both',
  none: 'Keep None',
};

abstract class MergeControllerConsumerElement extends BaseHTMLElement {
  protected _controller: MergeWorkbenchController | null = null;
  protected unsubController: (() => void) | null = null;
  protected unsubContext: (() => void) | null = null;

  get controller(): MergeWorkbenchController | null {
    return this._controller;
  }

  set controller(value: MergeWorkbenchController | null) {
    if (this._controller === value) return;
    this.unsubController?.();
    this.unsubController = null;
    this._controller = value;
    if (value) {
      this.unsubController = value.subscribe((st) => this.onState(st));
      this.onState(value.getState());
    } else {
      this.onState(null);
    }
  }

  connectedCallback(): void {
    this.unsubContext?.();
    this.unsubContext = requestContext(
      this,
      GME_MERGE_WORKBENCH_CONTEXT,
      (ctl) => {
        if (!this._controller) this.controller = ctl;
      },
      true,
    );
    if (this._controller) this.onState(this._controller.getState());
    else this.onState(null);
  }

  disconnectedCallback(): void {
    this.unsubContext?.();
    this.unsubContext = null;
    this.unsubController?.();
    this.unsubController = null;
  }

  protected abstract onState(state: MergeWorkbenchState | null): void;
}

/**
 * Top merge control bar (`<gme-merge-bar>`): mode pill, Protected Mode indicator,
 * perspective switcher (`Tentative | Ancestor | Mine | Theirs`), unresolved count,
 * and Finalize / Close buttons.
 */
export class GmeMergeBarElement extends MergeControllerConsumerElement {
  private readonly barEl: HTMLDivElement;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { display: block; font-family: var(--gme-font-family, system-ui, sans-serif); font-size: 12px; }
        .mb-bar {
          display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
          padding: 7px 10px; background: #0f172a; color: #f8fafc;
        }
        .mb-pill {
          font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 999px;
          background: #1e293b; color: #e2e8f0; border: 1px solid #334155;
        }
        .mb-pill.protected { background: #78350f; color: #fef3c7; border-color: #d97706; }
        .mb-pill.unresolved { background: #7f1d1d; color: #fee2e2; border-color: #dc2626; }
        .mb-pill.clean { background: #14532d; color: #dcfce7; border-color: #16a34a; }
        .mb-perspectives { display: inline-flex; border: 1px solid #334155; border-radius: 5px; overflow: hidden; }
        .mb-persp {
          border: 0; background: #1e293b; color: #cbd5e1; padding: 4px 8px;
          font-size: 11px; font-weight: 600; cursor: pointer;
        }
        .mb-persp.active { background: #2563eb; color: #ffffff; }
        .mb-persp:disabled { opacity: 0.45; cursor: not-allowed; }
        .mb-actions { margin-left: auto; display: flex; gap: 6px; align-items: center; }
        .mb-btn {
          border: 1px solid #475569; background: #1e293b; color: #f8fafc;
          border-radius: 4px; padding: 4px 10px; font-size: 11px; font-weight: 600; cursor: pointer;
        }
        .mb-btn.primary { background: #16a34a; border-color: #16a34a; color: #ffffff; }
        .mb-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .mb-err { color: #fca5a5; font-size: 11px; }
      </style>
      <div class="mb-bar"></div>
    `;
    this.barEl = shadow.querySelector('.mb-bar')!;
  }

  protected override onState(state: MergeWorkbenchState | null): void {
    this.barEl.replaceChildren();
    if (!state || !state.active) {
      const idle = document.createElement('span');
      idle.className = 'mb-pill';
      idle.textContent = 'Merge Workbench: Idle';
      this.barEl.appendChild(idle);
      return;
    }

    const modePill = document.createElement('span');
    modePill.className = 'mb-pill';
    modePill.textContent = state.mode === 'diff' ? '2-Way Diff' : '3-Way Merge';

    const protPill = document.createElement('span');
    protPill.className = 'mb-pill protected';
    protPill.textContent = 'Protected Read-Only';

    const countPill = document.createElement('span');
    countPill.className = `mb-pill ${state.unresolvedCount > 0 ? 'unresolved' : 'clean'}`;
    countPill.textContent =
      state.unresolvedCount > 0 ? `${state.unresolvedCount} Unresolved` : 'All Resolved';

    this.barEl.append(modePill, protPill, countPill);

    const perspGroup = document.createElement('div');
    perspGroup.className = 'mb-perspectives';
    const availablePersp =
      state.mode === 'diff'
        ? PERSPECTIVES.filter((p) => p.id === 'tentative' || p.id === 'ancestor')
        : PERSPECTIVES;
    for (const p of availablePersp) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `mb-persp${state.perspective === p.id ? ' active' : ''}`;
      btn.textContent = p.label;
      btn.disabled = state.busy;
      btn.addEventListener('click', () => {
        void this._controller?.setPerspective(p.id);
      });
      perspGroup.appendChild(btn);
    }
    this.barEl.appendChild(perspGroup);

    if (state.error) {
      const errEl = document.createElement('span');
      errEl.className = 'mb-err';
      errEl.textContent = state.error;
      this.barEl.appendChild(errEl);
    }

    const actions = document.createElement('div');
    actions.className = 'mb-actions';
    if (state.mode === 'merge') {
      const finBtn = document.createElement('button');
      finBtn.type = 'button';
      finBtn.className = 'mb-btn primary';
      finBtn.textContent = 'Finalize Merge';
      finBtn.disabled = state.busy || state.unresolvedCount > 0;
      finBtn.addEventListener('click', () => {
        void this._controller?.finalizeMerge();
      });
      actions.appendChild(finBtn);
    }
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'mb-btn';
    closeBtn.textContent = 'Close';
    closeBtn.disabled = state.busy;
    closeBtn.addEventListener('click', () => {
      void this._controller?.close();
    });
    actions.appendChild(closeBtn);
    this.barEl.appendChild(actions);
  }
}

/**
 * Filterable Conflict Drawer (`<gme-conflict-drawer>`): lists conflicts, supports side/severity
 * filters + text search, focus/reveal, hover cascade preview, resolution controls, and
 * pluggable counterpart inspection.
 */
export class GmeConflictDrawerElement extends MergeControllerConsumerElement {
  private readonly panelEl: HTMLDivElement;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { display: flex; flex-direction: column; height: 100%; font-family: var(--gme-font-family, system-ui, sans-serif); font-size: 12px; color: #0f172a; }
        .cd-panel { display: flex; flex-direction: column; height: 100%; background: #ffffff; }
        .cd-controls { padding: 8px 10px; border-bottom: 1px solid #e2e8f0; background: #f8fafc; display: flex; flex-direction: column; gap: 6px; }
        .cd-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
        .cd-controls input, .cd-controls select {
          font-size: 11px; padding: 4px 6px; border: 1px solid #cbd5e1; border-radius: 4px; background: #ffffff;
        }
        .cd-controls input { flex: 1; min-width: 120px; }
        .cd-list { flex: 1; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; }
        .cd-card {
          border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px;
          background: #ffffff; display: flex; flex-direction: column; gap: 6px; cursor: pointer;
        }
        .cd-card.focused { border-color: #2563eb; box-shadow: 0 0 0 1px #2563eb; background: #eff6ff; }
        .cd-card.resolved { border-color: #86efac; background: #f0fdf4; }
        .cd-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .cd-kind { font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 4px; background: #fee2e2; color: #991b1b; }
        .cd-kind.soft { background: #fef3c7; color: #92400e; }
        .cd-hint { font-size: 10px; padding: 1px 6px; border-radius: 4px; background: #e0f2fe; color: #0369a1; }
        .cd-summary { font-weight: 600; color: #0f172a; line-height: 1.35; }
        .cd-path { font-size: 10px; color: #64748b; font-family: ui-monospace, Menlo, monospace; }
        .cd-edges { font-size: 11px; color: #334155; display: flex; flex-direction: column; gap: 2px; }
        .cd-actions { display: flex; flex-wrap: wrap; gap: 4px; }
        .cd-btn {
          border: 1px solid #cbd5e1; background: #ffffff; color: #0f172a;
          border-radius: 4px; padding: 3px 7px; font-size: 11px; font-weight: 600; cursor: pointer;
        }
        .cd-btn:hover:not(:disabled) { background: #f1f5f9; }
        .cd-btn.chosen { background: #16a34a; border-color: #16a34a; color: #ffffff; }
        .cd-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .cd-cascade {
          margin-top: 2px; padding: 5px 7px; border-radius: 4px; font-size: 11px;
          background: #fff7ed; border: 1px solid #fdba74; color: #9a3412;
        }
        .cd-empty { padding: 20px 10px; text-align: center; color: #94a3b8; }
      </style>
      <div class="cd-panel"></div>
    `;
    this.panelEl = shadow.querySelector('.cd-panel')!;
  }

  protected override onState(state: MergeWorkbenchState | null): void {
    this.panelEl.replaceChildren();
    if (!state || !state.active) {
      const empty = document.createElement('div');
      empty.className = 'cd-empty';
      empty.textContent = 'No active diff or merge session.';
      this.panelEl.appendChild(empty);
      return;
    }

    const controls = document.createElement('div');
    controls.className = 'cd-controls';
    const row = document.createElement('div');
    row.className = 'cd-row';

    const search = document.createElement('input');
    search.type = 'text';
    search.placeholder = 'Filter conflicts...';
    search.value = state.filter.query;
    search.addEventListener('input', () => {
      this._controller?.setFilter({ query: search.value });
    });

    const sevSel = document.createElement('select');
    for (const [val, lbl] of [
      ['all', 'All'],
      ['unresolved', 'Unresolved'],
      ['hard', 'Hard'],
      ['soft', 'Soft'],
    ] as const) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      if (state.filter.severity === val) opt.selected = true;
      sevSel.appendChild(opt);
    }
    sevSel.addEventListener('change', () => {
      this._controller?.setFilter({ severity: sevSel.value as ConflictSeverityFilter });
    });

    const sideSel = document.createElement('select');
    for (const [val, lbl] of [
      ['all', 'Both sides'],
      ['mine', 'Mine'],
      ['theirs', 'Theirs'],
    ] as const) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      if (state.filter.side === val) opt.selected = true;
      sideSel.appendChild(opt);
    }
    sideSel.addEventListener('change', () => {
      this._controller?.setFilter({ side: sideSel.value as ConflictSideFilter });
    });

    row.append(search, sevSel, sideSel);
    controls.appendChild(row);
    this.panelEl.appendChild(controls);

    const list = document.createElement('div');
    list.className = 'cd-list';

    if (state.filteredConflicts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cd-empty';
      empty.textContent =
        state.conflicts.length === 0 ? 'No conflicts detected.' : 'No conflicts match filter.';
      list.appendChild(empty);
      this.panelEl.appendChild(list);
      return;
    }

    for (const c of state.filteredConflicts) {
      list.appendChild(this.renderConflictCard(c, state));
    }
    this.panelEl.appendChild(list);
  }

  private renderConflictCard(c: ConflictInfo, state: MergeWorkbenchState): HTMLDivElement {
    const card = document.createElement('div');
    card.className = 'cd-card';
    card.dataset['conflictId'] = c.conflictId;
    if (state.focusedConflictId === c.conflictId) card.classList.add('focused');
    if (c.resolved) card.classList.add('resolved');
    card.addEventListener('click', () => {
      this._controller?.focusConflict(c.conflictId);
    });

    const head = document.createElement('div');
    head.className = 'cd-head';
    const kind = document.createElement('span');
    kind.className = `cd-kind${c.severity === 'SOFT' ? ' soft' : ''}`;
    kind.textContent = c.kind;
    head.appendChild(kind);
    if (c.vizHint) {
      const hint = document.createElement('span');
      hint.className = 'cd-hint';
      hint.textContent = c.vizHint;
      head.appendChild(hint);
    }
    card.appendChild(head);

    const summary = document.createElement('div');
    summary.className = 'cd-summary';
    summary.textContent = c.summary;
    const pathEl = document.createElement('div');
    pathEl.className = 'cd-path';
    pathEl.textContent = c.primaryPath || 'ROOT';
    card.append(summary, pathEl);

    if (c.pairEdges && c.pairEdges.length > 0) {
      const edgesEl = document.createElement('div');
      edgesEl.className = 'cd-edges';
      for (const pe of c.pairEdges) {
        if (pe.mineSummary) {
          const m = document.createElement('div');
          m.textContent = `Mine${pe.mineAuthor ? ` (${pe.mineAuthor})` : ''}: ${pe.mineSummary}`;
          edgesEl.appendChild(m);
        }
        if (pe.theirsSummary) {
          const t = document.createElement('div');
          t.textContent = `Theirs${pe.theirsAuthor ? ` (${pe.theirsAuthor})` : ''}: ${pe.theirsSummary}`;
          edgesEl.appendChild(t);
        }
      }
      card.appendChild(edgesEl);
    }

    const actions = document.createElement('div');
    actions.className = 'cd-actions';
    for (const choice of c.allowedChoices) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cd-btn${c.currentChoice === choice ? ' chosen' : ''}`;
      btn.textContent = CHOICE_LABELS[choice];
      btn.disabled = state.busy;
      btn.addEventListener('mouseenter', () => {
        this._controller?.previewChoice(c.conflictId, choice);
      });
      btn.addEventListener('mouseleave', () => {
        this._controller?.clearChoicePreview();
      });
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void this._controller?.resolveConflict(c.conflictId, choice);
      });
      actions.appendChild(btn);
    }
    if (c.resolved) {
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'cd-btn';
      undoBtn.textContent = 'Unresolve';
      undoBtn.disabled = state.busy;
      undoBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void this._controller?.unresolveConflict(c.conflictId);
      });
      actions.appendChild(undoBtn);
    }
    if ((c.counterparts?.length ?? 0) > 0) {
      const cpBtn = document.createElement('button');
      cpBtn.type = 'button';
      cpBtn.className = 'cd-btn';
      cpBtn.textContent = `Inspect Counterparts (${c.counterparts!.length})`;
      cpBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const ctx = this._controller?.inspectCounterpart(c.conflictId);
        if (ctx) {
          this.dispatchEvent(
            new CustomEvent<CounterpartInspectContext>('gme-inspect-counterpart', {
              detail: ctx,
              bubbles: true,
              composed: true,
            }),
          );
        }
      });
      actions.appendChild(cpBtn);
    }
    card.appendChild(actions);

    if (state.hoveredCascade && state.hoveredCascade.conflictId === c.conflictId) {
      const cp = state.hoveredCascade.preview;
      const box = document.createElement('div');
      box.className = 'cd-cascade';
      box.textContent = `Cascade preview (${CHOICE_LABELS[state.hoveredCascade.choice]}): ${cp.droppedOpsCount} dropped op(s), ${cp.autoResolvedIds.length} auto-resolved.`;
      card.appendChild(box);
    }

    return card;
  }
}

/**
 * Live `Cost` Loss Ledger (`<gme-cost-ledger>`): shows dropped operations attributed by side/author
 * and merge notes, with clickable node paths jumping via `workspace.revealNode()`.
 */
export class GmeCostLedgerElement extends MergeControllerConsumerElement {
  private workspace: GmeWorkspaceStore | null = null;
  private unsubWsContext: (() => void) | null = null;
  private readonly listEl: HTMLDivElement;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { display: block; font-family: var(--gme-font-family, system-ui, sans-serif); font-size: 11px; color: #0f172a; }
        .cl-panel { padding: 8px 10px; background: #f8fafc; border-top: 1px solid #e2e8f0; display: flex; flex-direction: column; gap: 5px; }
        .cl-title { font-weight: 700; color: #334155; }
        .cl-item { padding: 4px 6px; border: 1px solid #fed7aa; background: #fff7ed; border-radius: 4px; display: flex; justify-content: space-between; gap: 6px; align-items: center; }
        .cl-path { color: #1d4ed8; cursor: pointer; text-decoration: underline dotted; font-family: ui-monospace, Menlo, monospace; }
        .cl-empty { color: #64748b; }
      </style>
      <div class="cl-panel"></div>
    `;
    this.listEl = shadow.querySelector('.cl-panel')!;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubWsContext?.();
    this.unsubWsContext = requestContext(
      this,
      GME_WORKSPACE_CONTEXT,
      (ws) => {
        this.workspace = ws;
      },
      true,
    );
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubWsContext?.();
    this.unsubWsContext = null;
  }

  protected override onState(state: MergeWorkbenchState | null): void {
    this.listEl.replaceChildren();
    const cost = state?.cost;
    const title = document.createElement('div');
    title.className = 'cl-title';
    const dropped = cost?.dropped ?? [];
    title.textContent = `Loss Ledger (${dropped.length} dropped)`;
    this.listEl.appendChild(title);

    if (dropped.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cl-empty';
      empty.textContent = 'No dropped operations.';
      this.listEl.appendChild(empty);
      return;
    }

    for (const d of dropped) {
      const row = document.createElement('div');
      row.className = 'cl-item';
      const txt = document.createElement('span');
      const who = d.author ?? d.user ?? d.side ?? 'unknown';
      txt.textContent = `[${who}] ${d.summary ?? d.label ?? d.reason ?? 'dropped op'}`;
      row.appendChild(txt);
      if (d.path) {
        const link = document.createElement('span');
        link.className = 'cl-path';
        link.textContent = d.path;
        link.addEventListener('click', () => {
          this.workspace?.revealNode(d.path!);
          this.workspace?.setSelection([d.path!]);
        });
        row.appendChild(link);
      }
      this.listEl.appendChild(row);
    }
  }
}

/**
 * Composite Layer 0 Diff/Merge Workbench (`<gme-merge-workbench>`):
 * provides `GME_MERGE_WORKBENCH_CONTEXT`, connects to `GME_WORKSPACE_CONTEXT` /
 * `GME_CLIENT_CONTEXT`, renders `<gme-merge-bar>`, `<gme-conflict-drawer>`,
 * `<gme-cost-ledger>`, and exposes `<slot name="counterpart">` for pluggable counterpart views.
 */
export class GmeMergeWorkbenchElement extends BaseHTMLElement {
  public readonly controller = new MergeWorkbenchController();

  private workspace: GmeWorkspaceStore | null = null;
  private unsubProviders: Array<() => void> = [];
  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubClientContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubController: (() => void) | null = null;
  private lastFinalizedEmitted: unknown = null;

  constructor() {
    super();
    defineMergeBarElement();
    defineConflictDrawerElement();
    defineCostLedgerElement();

    const shadow = this.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { display: flex; flex-direction: column; height: 100%; border: 1px solid #cbd5e1; background: #ffffff; overflow: hidden; }
        .mw-body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
        .mw-drawer { flex: 1; min-height: 0; overflow: hidden; }
      </style>
      <gme-merge-bar></gme-merge-bar>
      <div class="mw-body">
        <gme-conflict-drawer class="mw-drawer"></gme-conflict-drawer>
        <slot name="counterpart"></slot>
        <gme-cost-ledger></gme-cost-ledger>
      </div>
    `;

    const bar = shadow.querySelector('gme-merge-bar') as GmeMergeBarElement;
    const drawer = shadow.querySelector('gme-conflict-drawer') as GmeConflictDrawerElement;
    const ledger = shadow.querySelector('gme-cost-ledger') as GmeCostLedgerElement;
    bar.controller = this.controller;
    drawer.controller = this.controller;
    ledger.controller = this.controller;

    this.controller.setOnInspectCounterpart((ctx) => {
      this.dispatchEvent(
        new CustomEvent<CounterpartInspectContext>('gme-inspect-counterpart', {
          detail: ctx,
          bubbles: true,
          composed: true,
        }),
      );
    });
  }

  getController(): MergeWorkbenchController {
    return this.controller;
  }

  setClient(client: GmeClientLike | null): void {
    this.controller.setClient(client);
  }

  setWorkspace(workspace: GmeWorkspaceStore | null): void {
    this.unsubWorkspaceState?.();
    this.unsubWorkspaceState = null;
    this.workspace = workspace;
    this.controller.setWorkspace(workspace);
    if (workspace) {
      this.controller.setClient(workspace.getClient());
      this.unsubWorkspaceState = workspace.subscribe(() => {
        const cli = workspace.getClient();
        if (cli !== this.controller.getClient()) {
          this.controller.setClient(cli);
        } else {
          this.controller.syncFromClient();
        }
      });
    }
  }

  connectedCallback(): void {
    this.unsubProviders = [
      provideContext(this, GME_MERGE_WORKBENCH_CONTEXT, () => this.controller),
    ];
    this.unsubController = this.controller.subscribe((st) => {
      if (st.lastFinalized && st.lastFinalized !== this.lastFinalizedEmitted) {
        this.lastFinalizedEmitted = st.lastFinalized;
        this.dispatchEvent(
          new CustomEvent('gme-merge-finalized', {
            detail: st.lastFinalized,
            bubbles: true,
            composed: true,
          }),
        );
      }
    });
    this.unsubWorkspaceContext = requestContext(
      this,
      GME_WORKSPACE_CONTEXT,
      (ws) => this.setWorkspace(ws),
      true,
    );
    this.unsubClientContext = requestContext(
      this,
      GME_CLIENT_CONTEXT,
      (cli) => {
        if (!this.workspace) this.controller.setClient(cli);
      },
      true,
    );
  }

  disconnectedCallback(): void {
    for (const u of this.unsubProviders) u();
    this.unsubProviders = [];
    this.unsubWorkspaceContext?.();
    this.unsubWorkspaceContext = null;
    this.unsubClientContext?.();
    this.unsubClientContext = null;
    this.unsubWorkspaceState?.();
    this.unsubWorkspaceState = null;
    this.unsubController?.();
    this.unsubController = null;
  }
}

export function defineMergeBarElement(tagName = 'gme-merge-bar'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeMergeBarElement);
  }
}

export function defineConflictDrawerElement(tagName = 'gme-conflict-drawer'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeConflictDrawerElement);
  }
}

export function defineCostLedgerElement(tagName = 'gme-cost-ledger'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeCostLedgerElement);
  }
}

export function defineMergeWorkbenchElement(tagName = 'gme-merge-workbench'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeMergeWorkbenchElement);
  }
}

defineMergeBarElement();
defineConflictDrawerElement();
defineCostLedgerElement();
defineMergeWorkbenchElement();

import {
  GME_WORKSPACE_CONTEXT,
  requestContext,
  type GmeWorkspaceStore,
} from '@webgme-viz/visualizer';
import {
  CONSOLE_LOG_LEVELS,
  ConsoleStore,
  GME_CONSOLE_CONTEXT,
  type ConsoleLogEntry,
  type ConsoleLogLevel,
  type ConsoleState,
} from './core.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

function formatTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * Reusable Debugger, Logger & Diagnostics Console (`<gme-console>`):
 * - Auto-wires to `GME_CONSOLE_CONTEXT` (or owns an internal `ConsoleStore`) and `GME_WORKSPACE_CONTEXT`
 * - Level & source filters + search box + Pause / Clear / Export JSON
 * - Expandable JSON payload/witness inspector per entry
 * - Clickable `nodePath` links driving `workspace.revealNode` + `setSelection`, plus `gme-console-jump` events
 */
export class GmeConsoleElement extends BaseHTMLElement {
  private ownedStore = new ConsoleStore();
  private _store: ConsoleStore = this.ownedStore;
  private workspace: GmeWorkspaceStore | null = null;
  private expandedIds = new Set<string>();
  private unsubStore: (() => void) | null = null;
  private unsubConsoleCtx: (() => void) | null = null;
  private unsubWorkspaceCtx: (() => void) | null = null;
  private unsubWorkspaceAttach: (() => void) | null = null;

  private readonly panelEl: HTMLDivElement;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { display: flex; flex-direction: column; height: 100%; font-family: var(--gme-font-family, system-ui, sans-serif); font-size: 11px; color: #0f172a; }
        .cn-panel { display: flex; flex-direction: column; height: 100%; background: #ffffff; border: 1px solid #cbd5e1; overflow: hidden; }
        .cn-bar {
          display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
          padding: 6px 8px; background: #f8fafc; border-bottom: 1px solid #e2e8f0;
        }
        .cn-chip {
          border: 1px solid #cbd5e1; background: #ffffff; color: #475569;
          border-radius: 999px; padding: 2px 7px; font-size: 10px; font-weight: 600; cursor: pointer;
        }
        .cn-chip.active { background: #1e293b; border-color: #1e293b; color: #ffffff; }
        .cn-bar input, .cn-bar select {
          font-size: 11px; padding: 3px 6px; border: 1px solid #cbd5e1; border-radius: 4px; background: #ffffff;
        }
        .cn-bar input { flex: 1; min-width: 110px; }
        .cn-btn {
          border: 1px solid #cbd5e1; background: #ffffff; color: #334155;
          border-radius: 4px; padding: 3px 8px; font-size: 10px; font-weight: 600; cursor: pointer;
        }
        .cn-btn.active { background: #fef3c7; border-color: #f59e0b; color: #92400e; }
        .cn-list { flex: 1; overflow-y: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
        .cn-row { padding: 5px 8px; border-bottom: 1px solid #f1f5f9; display: flex; flex-direction: column; gap: 3px; }
        .cn-row-top { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
        .cn-lvl {
          font-size: 9px; font-weight: 700; text-transform: uppercase;
          padding: 1px 5px; border-radius: 3px; flex-shrink: 0;
        }
        .cn-lvl.error { background: #fee2e2; color: #991b1b; }
        .cn-lvl.warn { background: #fef3c7; color: #92400e; }
        .cn-lvl.pass { background: #dcfce7; color: #166534; }
        .cn-lvl.info { background: #e0f2fe; color: #0369a1; }
        .cn-lvl.debug { background: #f1f5f9; color: #475569; }
        .cn-time { color: #94a3b8; font-size: 10px; }
        .cn-src { color: #6366f1; font-weight: 600; }
        .cn-msg { color: #0f172a; flex: 1; min-width: 120px; word-break: break-word; font-family: system-ui, sans-serif; }
        .cn-link { color: #1d4ed8; cursor: pointer; text-decoration: underline dotted; }
        .cn-data {
          margin: 2px 0 0 18px; padding: 6px; border-radius: 4px;
          background: #f8fafc; border: 1px solid #e2e8f0; white-space: pre-wrap; word-break: break-word;
          font-size: 10px; color: #334155;
        }
        .cn-empty { padding: 18px; text-align: center; color: #94a3b8; font-family: system-ui, sans-serif; }
      </style>
      <div class="cn-panel"></div>
    `;
    this.panelEl = shadow.querySelector('.cn-panel')!;
  }

  get store(): ConsoleStore {
    return this._store;
  }

  set store(value: ConsoleStore) {
    if (this._store === value) return;
    this.bindStore(value);
  }

  private bindStore(next: ConsoleStore): void {
    this.unsubStore?.();
    this._store = next;
    this.unsubStore = next.subscribe((st) => this.render(st));
    this.syncWorkspaceAttachment();
    this.render(next.getState());
  }

  private syncWorkspaceAttachment(): void {
    this.unsubWorkspaceAttach?.();
    this.unsubWorkspaceAttach = null;
    if (this.workspace && this.getAttribute('attach-workspace') !== 'false') {
      this.unsubWorkspaceAttach = this._store.attachWorkspace(this.workspace);
    }
  }

  connectedCallback(): void {
    if (!this.unsubStore) {
      this.bindStore(this._store);
    }
    this.unsubConsoleCtx?.();
    this.unsubConsoleCtx = requestContext(
      this,
      GME_CONSOLE_CONTEXT,
      (store) => {
        if (store !== this._store) this.bindStore(store);
      },
      true,
    );
    this.unsubWorkspaceCtx?.();
    this.unsubWorkspaceCtx = requestContext(
      this,
      GME_WORKSPACE_CONTEXT,
      (ws) => {
        this.workspace = ws;
        this.syncWorkspaceAttachment();
      },
      true,
    );
  }

  disconnectedCallback(): void {
    this.unsubConsoleCtx?.();
    this.unsubConsoleCtx = null;
    this.unsubWorkspaceCtx?.();
    this.unsubWorkspaceCtx = null;
    this.unsubWorkspaceAttach?.();
    this.unsubWorkspaceAttach = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }

  private jumpToEntry(entry: ConsoleLogEntry): void {
    if (entry.nodePath && this.workspace) {
      this.workspace.revealNode(entry.nodePath);
      this.workspace.setSelection([entry.nodePath]);
    }
    this.dispatchEvent(
      new CustomEvent('gme-console-jump', {
        detail: { entry },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private render(state: ConsoleState): void {
    this.panelEl.replaceChildren();

    const bar = document.createElement('div');
    bar.className = 'cn-bar';

    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = `cn-chip${state.filter.levels.length === 0 ? ' active' : ''}`;
    allChip.textContent = `All (${state.entries.length})`;
    allChip.addEventListener('click', () => this._store.setFilter({ levels: [] }));
    bar.appendChild(allChip);

    for (const lvl of CONSOLE_LOG_LEVELS) {
      const chip = document.createElement('button');
      chip.type = 'button';
      const active = state.filter.levels.includes(lvl);
      chip.className = `cn-chip${active ? ' active' : ''}`;
      chip.textContent = `${lvl} (${state.counts[lvl]})`;
      chip.addEventListener('click', () => this._store.toggleLevelFilter(lvl as ConsoleLogLevel));
      bar.appendChild(chip);
    }

    const srcSel = document.createElement('select');
    const allSrc = document.createElement('option');
    allSrc.value = '';
    allSrc.textContent = 'All sources';
    srcSel.appendChild(allSrc);
    for (const s of state.sources) {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      if (state.filter.source === s) opt.selected = true;
      srcSel.appendChild(opt);
    }
    srcSel.addEventListener('change', () => this._store.setFilter({ source: srcSel.value }));
    bar.appendChild(srcSel);

    const search = document.createElement('input');
    search.type = 'text';
    search.placeholder = 'Filter logs...';
    search.value = state.filter.query;
    search.addEventListener('input', () => this._store.setFilter({ query: search.value }));
    bar.appendChild(search);

    const pauseBtn = document.createElement('button');
    pauseBtn.type = 'button';
    pauseBtn.className = `cn-btn${state.paused ? ' active' : ''}`;
    pauseBtn.textContent = state.paused ? 'Resume' : 'Pause';
    pauseBtn.addEventListener('click', () => this._store.setPaused(!state.paused));

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'cn-btn';
    clearBtn.textContent = 'Clear';
    clearBtn.addEventListener('click', () => this._store.clear());

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'cn-btn';
    copyBtn.textContent = 'Export JSON';
    copyBtn.addEventListener('click', () => {
      const json = this._store.exportJson();
      this.dispatchEvent(
        new CustomEvent('gme-console-export', {
          detail: { json },
          bubbles: true,
          composed: true,
        }),
      );
    });

    bar.append(pauseBtn, clearBtn, copyBtn);
    this.panelEl.appendChild(bar);

    const list = document.createElement('div');
    list.className = 'cn-list';
    if (state.filteredEntries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cn-empty';
      empty.textContent = state.entries.length === 0 ? 'Console empty.' : 'No matching log entries.';
      list.appendChild(empty);
      this.panelEl.appendChild(list);
      return;
    }

    for (const entry of state.filteredEntries) {
      const row = document.createElement('div');
      row.className = 'cn-row';
      row.dataset['entryId'] = entry.id;

      const top = document.createElement('div');
      top.className = 'cn-row-top';

      const time = document.createElement('span');
      time.className = 'cn-time';
      time.textContent = formatTime(entry.timestamp);

      const lvl = document.createElement('span');
      lvl.className = `cn-lvl ${entry.level}`;
      lvl.textContent = entry.level;

      const src = document.createElement('span');
      src.className = 'cn-src';
      src.textContent = `[${entry.source}]`;

      const msg = document.createElement('span');
      msg.className = 'cn-msg';
      msg.textContent = entry.message;

      top.append(time, lvl, src, msg);

      if (entry.nodePath) {
        const link = document.createElement('span');
        link.className = 'cn-link';
        link.textContent = entry.nodePath;
        link.title = `Jump to ${entry.nodePath}`;
        link.addEventListener('click', () => this.jumpToEntry(entry));
        top.appendChild(link);
      } else if (entry.sourceSpan) {
        const spanLink = document.createElement('span');
        spanLink.className = 'cn-link';
        spanLink.textContent = `${entry.sourceSpan.filePath ?? 'source'}:${entry.sourceSpan.startLine}`;
        spanLink.addEventListener('click', () => this.jumpToEntry(entry));
        top.appendChild(spanLink);
      }

      if (entry.data !== undefined) {
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'cn-btn';
        const isExp = this.expandedIds.has(entry.id);
        toggle.textContent = isExp ? 'Hide JSON' : 'JSON';
        toggle.addEventListener('click', () => {
          if (this.expandedIds.has(entry.id)) this.expandedIds.delete(entry.id);
          else this.expandedIds.add(entry.id);
          this.render(this._store.getState());
        });
        top.appendChild(toggle);
      }

      row.appendChild(top);
      if (entry.data !== undefined && this.expandedIds.has(entry.id)) {
        const pre = document.createElement('pre');
        pre.className = 'cn-data';
        pre.textContent = JSON.stringify(entry.data, null, 2);
        row.appendChild(pre);
      }
      list.appendChild(row);
    }
    this.panelEl.appendChild(list);
  }
}

export function defineConsoleElement(tagName = 'gme-console'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeConsoleElement);
  }
}

defineConsoleElement();

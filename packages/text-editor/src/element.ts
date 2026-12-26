import {
  GME_WORKSPACE_CONTEXT,
  canAutoFocusOnHover,
  requestContext,
  type GmeClientLike,
  type GmeWorkspaceStore,
} from '@webgme-viz/visualizer';
import {
  TextEditorController,
  countDecorationsBySeverity,
  createAttributeTextProvider,
} from './core.js';
import {
  createMonacoTextEditorAdapter,
  type DiagnosticHoverEvent,
  type MonacoAdapterOptions,
  type MonacoContextMenuAction,
  type MonacoLike,
} from './monaco-adapter.js';
import type {
  ITextDocumentProvider,
  TextDecorationItem,
  TextEditorBackendAdapter,
  TextPosition,
} from './types.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * Hybrid dual-syntax WebGME text editor Web Component (`<gme-text-editor>`).
 * Uses Monaco via `useMonaco(monaco)` when supplied, or renders a built-in
 * line-numbered fallback editor with decoration badges and Save/Revert actions.
 */
export class GmeTextEditorElement extends BaseHTMLElement {
  static observedAttributes = ['editor-id', 'attribute', 'language', 'readonly', 'auto-focus'];

  private workspace: GmeWorkspaceStore | null = null;
  private controller: TextEditorController | null = null;
  private provider: ITextDocumentProvider = createAttributeTextProvider();
  private customBackend: TextEditorBackendAdapter | null = null;
  private pendingMonaco: { monaco: MonacoLike; options?: MonacoAdapterOptions } | null = null;
  private _autoFocusOnHover: boolean | null = null;
  private _contextMenuActions: readonly MonacoContextMenuAction[] = [];
  private closeContextMenuDocHandler: ((ev: MouseEvent) => void) | null = null;
  private closeContextMenuKeyHandler: ((ev: KeyboardEvent) => void) | null = null;

  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubWorkspaceEditor: (() => void) | null = null;
  private unsubController: (() => void) | null = null;

  private editorSeq = 1;
  private lastRevealKey = '';
  private readonly shadow: ShadowRoot;
  private headerEl!: HTMLElement;
  private badgesEl!: HTMLElement;
  private errorEl!: HTMLElement;
  private saveBtn!: HTMLButtonElement;
  private revertBtn!: HTMLButtonElement;
  private monacoHostEl!: HTMLElement;
  private overflowHostEl!: HTMLElement;
  private diagTooltipEl!: HTMLElement;
  private contextMenuEl!: HTMLDivElement;
  private fallbackWrapEl!: HTMLElement;
  private gutterEl!: HTMLElement;
  private textareaEl!: HTMLTextAreaElement;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: 'open' });
    this.shadow.innerHTML = `
      <style>
        :host {
          display: flex;
          flex-direction: column;
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          overflow: hidden;
          background: #ffffff;
          color: #0f172a;
          height: 100%;
          min-height: 200px;
          --vscode-editorHoverWidget-background: #ffffff;
          --vscode-editorHoverWidget-foreground: #0f172a;
          --vscode-editorHoverWidget-border: #cbd5e1;
          --vscode-editorHoverWidget-statusBarBackground: #f8fafc;
          --vscode-cornerRadius-large: 6px;
          --vscode-shadow-lg: 0 8px 24px rgba(15, 23, 42, 0.18);
          --vscode-textLink-foreground: #2563eb;
          --vscode-textLink-activeForeground: #1d4ed8;
        }
        .te-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 6px 10px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          font-size: 12px;
        }
        .te-title { font-weight: 600; color: #1e293b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .te-badges { display: flex; gap: 6px; align-items: center; }
        .te-badge {
          padding: 1px 6px;
          border-radius: 10px;
          font-size: 11px;
          background: #e2e8f0;
          color: #334155;
        }
        .te-badge-clickable {
          border: 0;
          font-family: inherit;
          cursor: pointer;
        }
        .te-badge-clickable:hover { filter: brightness(0.95); }
        .te-badge-error, .te-badge-conflicted { background: #fee2e2; color: #991b1b; }
        .te-badge-warning, .te-badge-modified { background: #fef3c7; color: #92400e; }
        .te-badge-added { background: #dcfce7; color: #166534; }
        .te-actions { display: flex; gap: 6px; }
        .te-actions button {
          font-size: 11px;
          padding: 3px 8px;
          border-radius: 4px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          cursor: pointer;
        }
        .te-actions button.primary {
          background: #2563eb;
          border-color: #2563eb;
          color: #ffffff;
        }
        .te-actions button:disabled { opacity: 0.45; cursor: default; }
        .te-error {
          padding: 4px 10px;
          background: #fef2f2;
          border-bottom: 1px solid #fecaca;
          color: #991b1b;
          font-size: 12px;
          white-space: pre-wrap;
          max-height: 5.5em;
          overflow: auto;
        }
        .te-error[hidden] { display: none; }
        .te-body { position: relative; flex: 1; display: flex; min-height: 0; }
        .te-monaco-host { flex: 1; min-height: 0; width: 100%; height: 100%; display: none; overflow: hidden; }
        .te-monaco-overflow {
          position: fixed;
          inset: 0;
          pointer-events: none;
          z-index: 80;
        }
        .te-monaco-overflow .monaco-hover,
        .te-monaco-overflow .monaco-editor-hover {
          pointer-events: auto;
        }
        .te-diag-tooltip {
          position: fixed;
          z-index: 95;
          max-width: min(440px, 85vw);
          background: #ffffff;
          color: #0f172a;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          box-shadow: 0 10px 28px rgba(15, 23, 42, 0.22);
          padding: 7px 10px;
          font-family: var(--gme-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
          font-size: 12px;
          line-height: 1.4;
          pointer-events: none;
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .te-diag-tooltip[hidden] { display: none; }
        .te-context-menu {
          position: fixed;
          z-index: 80;
          min-width: 175px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 7px;
          box-shadow: 0 12px 28px rgba(15, 23, 42, 0.22);
          padding: 4px;
          display: flex;
          flex-direction: column;
          gap: 2px;
          font-family: var(--gme-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
        }
        .te-context-menu[hidden] { display: none; }
        .te-context-item {
          border: none;
          background: transparent;
          color: #0f172a;
          text-align: left;
          padding: 6px 10px;
          border-radius: 4px;
          cursor: pointer;
          font-size: 12px;
          font-family: inherit;
        }
        .te-context-item:hover { background: #eff6ff; color: #1d4ed8; }
        .te-diag-tt-row { display: flex; align-items: flex-start; gap: 6px; }
        .te-diag-tt-sev {
          font-size: 10px;
          font-weight: 700;
          text-transform: uppercase;
          padding: 1px 5px;
          border-radius: 3px;
          flex-shrink: 0;
          margin-top: 1px;
        }
        .te-diag-tt-sev.error, .te-diag-tt-sev.conflicted { background: #fee2e2; color: #991b1b; }
        .te-diag-tt-sev.warning { background: #fef3c7; color: #92400e; }
        .te-diag-tt-sev.info { background: #dbeafe; color: #1e40af; }
        .te-diag-tt-msg { white-space: pre-wrap; word-break: break-word; }
        .gme-text-reveal-line { background: rgba(59, 130, 246, 0.14); }
        .gme-text-dec-conflicted, .gme-text-dec-error { background: rgba(220, 38, 38, 0.10); }
        .gme-text-dec-warning { background: rgba(217, 119, 6, 0.10); }
        .gme-text-dec-added { background: rgba(22, 163, 74, 0.10); }
        .gme-text-dec-modified { background: rgba(2, 132, 199, 0.10); }
        .gme-text-dec-deleted { background: rgba(220, 38, 38, 0.08); text-decoration: line-through; }
        .gme-text-readonly-slice { background: rgba(148, 163, 184, 0.08); }
        .gme-text-glyph-conflicted, .gme-text-glyph-error {
          background: #dc2626;
          border-radius: 50%;
          width: 8px !important;
          height: 8px !important;
          margin-left: 4px;
          margin-top: 6px;
        }
        .gme-text-glyph-warning {
          background: #d97706;
          border-radius: 50%;
          width: 8px !important;
          height: 8px !important;
          margin-left: 4px;
          margin-top: 6px;
        }
        .te-fallback { flex: 1; display: flex; min-height: 0; overflow: hidden; }
        .te-gutter {
          box-sizing: border-box;
          width: 44px;
          padding: 8px 6px 24px 6px;
          background: #f8fafc;
          border-right: 1px solid #e2e8f0;
          color: #64748b;
          font-size: 13px;
          line-height: 20px;
          text-align: right;
          user-select: none;
          overflow: hidden;
        }
        .te-gutter-line { height: 20px; line-height: 20px; }
        .te-gutter-line.ro { opacity: 0.5; }
        .te-gutter-line.err { color: #dc2626; font-weight: 700; }
        .te-gutter-line.reveal { background: #dbeafe; color: #1d4ed8; font-weight: 700; }
        textarea.te-input {
          box-sizing: border-box;
          flex: 1;
          border: 0;
          outline: none;
          resize: none;
          padding: 8px 10px 24px 10px;
          font: inherit;
          font-size: 13px;
          line-height: 20px;
          white-space: pre;
          overflow: auto;
          overflow-wrap: normal;
          background: #ffffff;
          color: #0f172a;
        }
      </style>
      <div class="te-header">
        <span class="te-title">No document loaded</span>
        <div class="te-badges"></div>
        <div class="te-actions">
          <button type="button" class="te-revert" disabled>Revert</button>
          <button type="button" class="te-save primary" disabled>Save</button>
        </div>
      </div>
      <div class="te-error" role="alert" hidden></div>
      <div class="te-body">
        <div class="te-monaco-host"></div>
        <div class="te-monaco-overflow monaco-editor"></div>
        <div class="te-diag-tooltip" hidden></div>
        <div class="te-context-menu" hidden role="menu"></div>
        <div class="te-fallback">
          <div class="te-gutter"></div>
          <textarea class="te-input" spellcheck="false"></textarea>
        </div>
      </div>
    `;

    this.headerEl = this.shadow.querySelector('.te-title')!;
    this.badgesEl = this.shadow.querySelector('.te-badges')!;
    this.errorEl = this.shadow.querySelector('.te-error')!;
    this.revertBtn = this.shadow.querySelector('.te-revert')!;
    this.saveBtn = this.shadow.querySelector('.te-save')!;
    this.monacoHostEl = this.shadow.querySelector('.te-monaco-host')!;
    this.overflowHostEl = this.shadow.querySelector('.te-monaco-overflow')!;
    this.diagTooltipEl = this.shadow.querySelector('.te-diag-tooltip')!;
    this.contextMenuEl = this.shadow.querySelector('.te-context-menu')!;
    this.fallbackWrapEl = this.shadow.querySelector('.te-fallback')!;
    this.gutterEl = this.shadow.querySelector('.te-gutter')!;
    this.textareaEl = this.shadow.querySelector('.te-input')!;

    this.textareaEl.addEventListener('input', () => {
      this.controller?.setDraftText(this.textareaEl.value);
    });
    const emitCursor = () => {
      if (!this.controller) return;
      const offset = this.textareaEl.selectionStart ?? 0;
      const before = this.textareaEl.value.slice(0, offset);
      const lines = before.split('\n');
      const line = lines.length;
      const col = (lines[lines.length - 1]?.length ?? 0) + 1;
      this.controller.handleCursorMove(line, col);
    };
    this.textareaEl.addEventListener('click', emitCursor);
    this.textareaEl.addEventListener('keyup', emitCursor);
    this.textareaEl.addEventListener('scroll', () => {
      this.gutterEl.scrollTop = this.textareaEl.scrollTop;
    });
    this.gutterEl.addEventListener(
      'wheel',
      (ev: WheelEvent) => {
        if (Math.abs(ev.deltaY) > 0) {
          this.textareaEl.scrollTop += ev.deltaY;
          this.gutterEl.scrollTop = this.textareaEl.scrollTop;
          ev.preventDefault();
        }
      },
      { passive: false },
    );
    this.badgesEl.addEventListener('click', (ev: Event) => {
      const target = (ev.target as HTMLElement | null)?.closest('.te-badge-clickable');
      if (!target) return;
      this.dispatchEvent(
        new CustomEvent('gme-text-diagnostics-click', {
          detail: { diagnostics: this.controller?.getState().decorations ?? [] },
          bubbles: true,
          composed: true,
        }),
      );
    });
    this.revertBtn.addEventListener('click', () => this.controller?.revert());
    this.saveBtn.addEventListener('click', () => {
      void this.controller?.commit();
    });
    this.addEventListener('pointerenter', (ev: PointerEvent) => {
      if ((ev.buttons ?? 0) !== 0) return;
      if (!this.autoFocusOnHover) return;
      if (!canAutoFocusOnHover(this)) return;
      this.focusEditor();
    });
    const bodyEl = this.shadow.querySelector('.te-body');
    bodyEl?.addEventListener(
      'contextmenu',
      (ev) => {
        this.openContextMenu(ev as MouseEvent);
      },
      { capture: true },
    );
  }

  get contextMenuActions(): readonly MonacoContextMenuAction[] {
    return this._contextMenuActions;
  }

  set contextMenuActions(actions: readonly MonacoContextMenuAction[]) {
    this._contextMenuActions = Array.isArray(actions) ? [...actions] : [];
  }

  private hideContextMenu(): void {
    this.contextMenuEl.hidden = true;
    this.contextMenuEl.replaceChildren();
    if (typeof window !== 'undefined') {
      if (this.closeContextMenuDocHandler) {
        window.removeEventListener('click', this.closeContextMenuDocHandler, true);
        this.closeContextMenuDocHandler = null;
      }
      if (this.closeContextMenuKeyHandler) {
        window.removeEventListener('keydown', this.closeContextMenuKeyHandler, true);
        this.closeContextMenuKeyHandler = null;
      }
    }
  }

  private openContextMenu(ev: MouseEvent): void {
    if (this._contextMenuActions.length === 0) return;
    ev.preventDefault();
    ev.stopPropagation();

    const pos: TextPosition =
      this.customBackend?.getPositionAtClientPoint?.(ev.clientX, ev.clientY) ??
      this.controller?.getState().cursor ?? { line: 1, col: 1 };

    this.hideContextMenu();
    for (const act of this._contextMenuActions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'te-context-item';
      btn.setAttribute('role', 'menuitem');
      btn.textContent = act.label;
      btn.addEventListener('click', (clickEv) => {
        clickEv.stopPropagation();
        this.hideContextMenu();
        act.run(pos);
      });
      this.contextMenuEl.appendChild(btn);
    }

    this.contextMenuEl.hidden = false;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const left = Math.max(8, Math.min(vw - 200, ev.clientX));
    const top = Math.max(8, Math.min(vh - 100, ev.clientY));
    this.contextMenuEl.style.left = `${left}px`;
    this.contextMenuEl.style.top = `${top}px`;

    if (typeof window !== 'undefined') {
      this.closeContextMenuDocHandler = (docEv: MouseEvent) => {
        if (!docEv.composedPath().includes(this.contextMenuEl)) {
          this.hideContextMenu();
        }
      };
      this.closeContextMenuKeyHandler = (keyEv: KeyboardEvent) => {
        if (keyEv.key === 'Escape') {
          this.hideContextMenu();
        }
      };
      window.addEventListener('click', this.closeContextMenuDocHandler, true);
      window.addEventListener('keydown', this.closeContextMenuKeyHandler, true);
    }
  }

  get autoFocusOnHover(): boolean {
    if (this._autoFocusOnHover !== null) return this._autoFocusOnHover;
    const attr = this.getAttribute('auto-focus');
    if (attr !== null) return attr === 'hover' || attr === 'true' || attr === '';
    return Boolean(this.workspace?.getState().autoFocusOnHover);
  }

  set autoFocusOnHover(value: boolean | null) {
    this._autoFocusOnHover = value === null ? null : Boolean(value);
  }

  focusEditor(): void {
    if (this.customBackend?.focus) {
      this.customBackend.focus();
      return;
    }
    this.textareaEl?.focus({ preventScroll: true });
  }

  getController(): TextEditorController | null {
    return this.controller;
  }

  setProvider(provider: ITextDocumentProvider): void {
    this.provider = provider;
    this.controller?.setProvider(provider);
  }

  setBackend(adapter: TextEditorBackendAdapter): void {
    this.customBackend = adapter;
    this.pendingMonaco = null;
    this.fallbackWrapEl.style.display = 'none';
    this.monacoHostEl.style.display = 'block';
    this.controller?.attachBackend(adapter);
  }

  private ensureMonacoStyles(options?: MonacoAdapterOptions): void {
    if (typeof document === 'undefined') return;
    if (options?.stylesheetUrl) {
      const existing = this.shadow.querySelector('link.te-monaco-link') as HTMLLinkElement | null;
      if (!existing || existing.getAttribute('href') !== options.stylesheetUrl) {
        existing?.remove();
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.className = 'te-monaco-link';
        link.href = options.stylesheetUrl;
        this.shadow.appendChild(link);
      }
    }
    if (options?.cssText) {
      let styleEl = this.shadow.querySelector('style.te-monaco-style') as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.className = 'te-monaco-style';
        this.shadow.appendChild(styleEl);
      }
      if (styleEl.textContent !== options.cssText) {
        styleEl.textContent = options.cssText;
      }
    }
  }

  private renderDiagnosticTooltip(info: DiagnosticHoverEvent | null): void {
    if (!info || info.decorations.length === 0) {
      this.diagTooltipEl.hidden = true;
      this.diagTooltipEl.replaceChildren();
      return;
    }
    const nativeHover = this.shadow.querySelector('.monaco-hover:not(.hidden)') as HTMLElement | null;
    if (nativeHover && nativeHover.textContent?.trim()) {
      const rect = nativeHover.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        this.diagTooltipEl.hidden = true;
        return;
      }
    }

    const seen = new Set<string>();
    const unique: TextDecorationItem[] = [];
    for (const d of info.decorations) {
      const msgText = (d as TextDecorationItem).hoverMessage ?? `${d.severity}: ${d.id}`;
      const key = `${d.severity}|${msgText}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(d);
    }

    this.diagTooltipEl.replaceChildren();
    for (const d of unique.slice(0, 4)) {
      const row = document.createElement('div');
      row.className = 'te-diag-tt-row';
      const sev = document.createElement('span');
      sev.className = `te-diag-tt-sev ${d.severity}`;
      sev.textContent =
        d.severity === 'error' || d.severity === 'conflicted'
          ? 'ERR'
          : d.severity === 'info'
            ? 'INFO'
            : 'WARN';
      const msg = document.createElement('span');
      msg.className = 'te-diag-tt-msg';
      msg.textContent = (d as TextDecorationItem).hoverMessage ?? `${d.severity}: ${d.id}`;
      row.append(sev, msg);
      this.diagTooltipEl.appendChild(row);
    }

    this.diagTooltipEl.hidden = false;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const left = Math.max(8, Math.min(vw - 456, (info.clientX || 24) + 10));
    const preferTop = (info.clientY || 120) - 56;
    const top = preferTop >= 12 ? preferTop : Math.min(vh - 80, (info.clientY || 120) + 18);
    this.diagTooltipEl.style.left = `${left}px`;
    this.diagTooltipEl.style.top = `${top}px`;
  }

  useMonaco(monaco: MonacoLike, options?: MonacoAdapterOptions): void {
    this.pendingMonaco = { monaco, options };
    if (Array.isArray(options?.contextMenuActions)) {
      this._contextMenuActions = [...options.contextMenuActions];
    }
    this.fallbackWrapEl.style.display = 'none';
    this.monacoHostEl.style.display = 'block';
    this.ensureMonacoStyles(options);
    if (this.controller) {
      this.monacoHostEl.replaceChildren();
      this.overflowHostEl.replaceChildren();
      this.renderDiagnosticTooltip(null);
      const adapter = createMonacoTextEditorAdapter(monaco, this.monacoHostEl, {
        overflowWidgetsDomNode: this.overflowHostEl,
        ...options,
      });
      this.customBackend = adapter;
      this.controller.attachBackend(adapter);
    }
  }

  setClient(client: GmeClientLike | null, activeObjectId: string | null = null): void {
    this.teardownController();
    if (!client) {
      this.customBackend = null;
      this.render();
      return;
    }
    this.controller = new TextEditorController({
      client,
      provider: this.provider,
      initialActiveObjectId: activeObjectId ?? this.workspace?.getState().activeObjectId ?? null,
    });
    this.unsubController = this.controller.subscribe(() => this.render());
    if (this.pendingMonaco) {
      this.customBackend = null;
      this.useMonaco(this.pendingMonaco.monaco, this.pendingMonaco.options);
    } else if (this.customBackend) {
      this.controller.attachBackend(this.customBackend);
    }
    if (this.workspace) {
      const edId = this.getAttribute('editor-id') || `text-editor-${this.editorSeq++}`;
      this.unsubWorkspaceEditor = this.workspace.registerEditor(edId, this.controller, {
        activate: false,
      });
    }
    this.controller.start();
    this.render();
  }

  connectedCallback(): void {
    this.syncAttributeProvider();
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
    this.hideContextMenu();
    this.unsubWorkspaceContext?.();
    this.unsubWorkspaceContext = null;
    this.unsubWorkspaceState?.();
    this.unsubWorkspaceState = null;
    this.teardownController();
  }

  attributeChangedCallback(): void {
    this.syncAttributeProvider();
    this.render();
  }

  private syncAttributeProvider(): void {
    const attrName = this.getAttribute('attribute');
    const language = this.getAttribute('language');
    const readOnly = this.hasAttribute('readonly');
    if (attrName || language || readOnly) {
      this.setProvider(
        createAttributeTextProvider({
          attributeName: attrName ?? 'text',
          language: language ?? 'plaintext',
          readOnly,
        }),
      );
    }
  }

  private bindWorkspace(ws: GmeWorkspaceStore): void {
    if (this.workspace === ws) return;
    this.unsubWorkspaceState?.();
    this.workspace = ws;
    let prevClient: GmeClientLike | null = null;
    let prevActiveObjectId: string | null = null;

    const sync = () => {
      const cli = ws.getClient();
      const wsState = ws.getState();
      if (cli !== prevClient) {
        prevClient = cli;
        prevActiveObjectId = wsState.activeObjectId;
        this.setClient(cli, wsState.activeObjectId);
      } else if (wsState.activeObjectId !== prevActiveObjectId && this.controller) {
        prevActiveObjectId = wsState.activeObjectId;
        this.controller.setActiveObject(wsState.activeObjectId);
      }
    };

    this.unsubWorkspaceState = ws.subscribe(sync);
    sync();
  }

  private teardownController(): void {
    this.unsubWorkspaceEditor?.();
    this.unsubWorkspaceEditor = null;
    this.unsubController?.();
    this.unsubController = null;
    this.controller?.destroy();
    this.controller = null;
  }

  private render(): void {
    const state = this.controller?.getState();
    if (!state) {
      this.headerEl.textContent = 'No document loaded';
      this.badgesEl.innerHTML = '';
      this.errorEl.hidden = true;
      this.revertBtn.disabled = true;
      this.saveBtn.disabled = true;
      this.textareaEl.value = '';
      this.textareaEl.readOnly = true;
      this.gutterEl.innerHTML = '<div class="te-gutter-line">1</div>';
      return;
    }

    const title = `${state.filePath ?? state.activeObjectId ?? 'Untitled'} (${state.language})${state.dirty ? ' *' : ''}`;
    this.headerEl.textContent = title;
    const saving = Boolean(state.saving);
    this.revertBtn.disabled = !state.dirty || state.readOnly || saving;
    this.saveBtn.disabled = !state.dirty || state.readOnly || Boolean(state.outdated) || saving;
    this.saveBtn.textContent = saving ? 'Saving…' : 'Save';
    // What a refused save or a failed projection said.
    this.errorEl.textContent = state.errorMessage ?? '';
    this.errorEl.hidden = !state.errorMessage;

    const counts = countDecorationsBySeverity(state.decorations);
    const pills: string[] = [];
    for (const [sev, count] of Object.entries(counts)) {
      if (count > 0) {
        const clickable =
          sev === 'error' || sev === 'warning' || sev === 'conflicted' || sev === 'info';
        if (clickable) {
          pills.push(
            `<button type="button" class="te-badge te-badge-clickable te-badge-${sev}" title="Click to inspect diagnostics">${escapeHtml(sev)}: ${count}</button>`,
          );
        } else {
          pills.push(`<span class="te-badge te-badge-${sev}">${escapeHtml(sev)}: ${count}</span>`);
        }
      }
    }
    if (state.readOnly) {
      pills.push('<span class="te-badge">read-only</span>');
    }
    this.badgesEl.innerHTML = pills.join('');

    if (!this.customBackend) {
      if (this.textareaEl.value !== state.text) {
        this.textareaEl.value = state.text;
      }
      this.textareaEl.readOnly = state.readOnly || saving;
      const lines = state.text.split(/\r?\n/);
      const roLines = new Set<number>();
      for (const r of state.readOnlyRanges) {
        for (let l = r.startLine; l <= r.endLine; l++) roLines.add(l);
      }
      const errLines = new Set(state.decorations.map((d) => d.startLine));
      const revealLine = state.lastReveal?.startLine ?? -1;
      const gutterHtml: string[] = [];
      for (let i = 1; i <= Math.max(1, lines.length); i++) {
        const cls = ['te-gutter-line'];
        if (roLines.has(i)) cls.push('ro');
        if (errLines.has(i)) cls.push('err');
        if (i === revealLine) cls.push('reveal');
        gutterHtml.push(`<div class="${cls.join(' ')}">${i}</div>`);
      }
      this.gutterEl.innerHTML = gutterHtml.join('');

      const revealKey = `${state.activeObjectId ?? ''}:${revealLine}`;
      if (revealLine > 0 && revealKey !== this.lastRevealKey) {
        this.lastRevealKey = revealKey;
        const lineHeightPx = 20;
        const targetTop = Math.max(0, (revealLine - 1) * lineHeightPx);
        const viewH = this.textareaEl.clientHeight;
        if (
          viewH > 0 &&
          (targetTop < this.textareaEl.scrollTop ||
            targetTop + lineHeightPx > this.textareaEl.scrollTop + viewH - 24)
        ) {
          this.textareaEl.scrollTop = Math.max(0, (revealLine - 3) * lineHeightPx);
        }
      } else if (revealLine <= 0) {
        this.lastRevealKey = '';
      }
      this.gutterEl.scrollTop = this.textareaEl.scrollTop;
    }
  }
}

export function defineTextEditorElement(tagName = 'gme-text-editor'): void {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get(tagName)) {
    customElements.define(tagName, GmeTextEditorElement);
  }
}

defineTextEditorElement();

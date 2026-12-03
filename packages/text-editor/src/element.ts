import {
  GME_WORKSPACE_CONTEXT,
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
  type MonacoAdapterOptions,
  type MonacoLike,
} from './monaco-adapter.js';
import type { ITextDocumentProvider, TextEditorBackendAdapter } from './types.js';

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
  static observedAttributes = ['editor-id', 'attribute', 'language', 'readonly'];

  private workspace: GmeWorkspaceStore | null = null;
  private controller: TextEditorController | null = null;
  private provider: ITextDocumentProvider = createAttributeTextProvider();
  private customBackend: TextEditorBackendAdapter | null = null;
  private pendingMonaco: { monaco: MonacoLike; options?: MonacoAdapterOptions } | null = null;

  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubWorkspaceEditor: (() => void) | null = null;
  private unsubController: (() => void) | null = null;

  private editorSeq = 1;
  private readonly shadow: ShadowRoot;
  private headerEl!: HTMLElement;
  private badgesEl!: HTMLElement;
  private saveBtn!: HTMLButtonElement;
  private revertBtn!: HTMLButtonElement;
  private monacoHostEl!: HTMLElement;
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
        .te-body { position: relative; flex: 1; display: flex; min-height: 0; }
        .te-monaco-host { flex: 1; min-height: 0; display: none; }
        .te-fallback { flex: 1; display: flex; min-height: 0; overflow: hidden; }
        .te-gutter {
          width: 44px;
          padding: 8px 6px;
          background: #f8fafc;
          border-right: 1px solid #e2e8f0;
          color: #64748b;
          font-size: 12px;
          line-height: 1.5;
          text-align: right;
          user-select: none;
          overflow: hidden;
        }
        .te-gutter-line.ro { opacity: 0.5; }
        .te-gutter-line.err { color: #dc2626; font-weight: 700; }
        .te-gutter-line.reveal { background: #dbeafe; color: #1d4ed8; font-weight: 700; }
        textarea.te-input {
          flex: 1;
          border: 0;
          outline: none;
          resize: none;
          padding: 8px 10px;
          font: inherit;
          font-size: 13px;
          line-height: 1.5;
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
      <div class="te-body">
        <div class="te-monaco-host"></div>
        <div class="te-fallback">
          <div class="te-gutter"></div>
          <textarea class="te-input" spellcheck="false"></textarea>
        </div>
      </div>
    `;

    this.headerEl = this.shadow.querySelector('.te-title')!;
    this.badgesEl = this.shadow.querySelector('.te-badges')!;
    this.revertBtn = this.shadow.querySelector('.te-revert')!;
    this.saveBtn = this.shadow.querySelector('.te-save')!;
    this.monacoHostEl = this.shadow.querySelector('.te-monaco-host')!;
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
    this.revertBtn.addEventListener('click', () => this.controller?.revert());
    this.saveBtn.addEventListener('click', () => {
      void this.controller?.commit();
    });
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

  useMonaco(monaco: MonacoLike, options?: MonacoAdapterOptions): void {
    this.pendingMonaco = { monaco, options };
    this.fallbackWrapEl.style.display = 'none';
    this.monacoHostEl.style.display = 'block';
    const adapter = createMonacoTextEditorAdapter(monaco, this.monacoHostEl, options);
    this.customBackend = adapter;
    this.controller?.attachBackend(adapter);
  }

  setClient(client: GmeClientLike | null, activeObjectId: string | null = null): void {
    this.teardownController();
    if (!client) {
      this.render();
      return;
    }
    this.controller = new TextEditorController({
      client,
      provider: this.provider,
      initialActiveObjectId: activeObjectId ?? this.workspace?.getState().activeObjectId ?? null,
    });
    this.unsubController = this.controller.subscribe(() => this.render());
    if (this.customBackend) {
      this.controller.attachBackend(this.customBackend);
    } else if (this.pendingMonaco) {
      this.useMonaco(this.pendingMonaco.monaco, this.pendingMonaco.options);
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
    this.unsubWorkspaceContext?.();
    this.unsubWorkspaceContext = requestContext(
      this,
      GME_WORKSPACE_CONTEXT,
      (ws) => this.bindWorkspace(ws),
      true,
    );
    this.render();
  }

  disconnectedCallback(): void {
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
      this.revertBtn.disabled = true;
      this.saveBtn.disabled = true;
      this.textareaEl.value = '';
      this.textareaEl.readOnly = true;
      this.gutterEl.innerHTML = '<div class="te-gutter-line">1</div>';
      return;
    }

    const title = `${state.filePath ?? state.activeObjectId ?? 'Untitled'} (${state.language})${state.dirty ? ' *' : ''}`;
    this.headerEl.textContent = title;
    this.revertBtn.disabled = !state.dirty || state.readOnly;
    this.saveBtn.disabled = !state.dirty || state.readOnly;

    const counts = countDecorationsBySeverity(state.decorations);
    const pills: string[] = [];
    for (const [sev, count] of Object.entries(counts)) {
      if (count > 0) {
        pills.push(`<span class="te-badge te-badge-${sev}">${escapeHtml(sev)}: ${count}</span>`);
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
      this.textareaEl.readOnly = state.readOnly;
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

import {
  GME_WORKSPACE_CONTEXT,
  requestContext,
  type GmeClientLike,
  type GmeWorkspaceStore,
} from '@webgme-viz/visualizer';
import { SequenceEditorController } from './core.js';
import { GenericSequenceScope, type ISequenceScope } from './scope.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Dedicated Sequence Diagram Web Component (`<gme-sequence-editor>`).
 * Renders deterministic lifeline/activation/fragment SVGs, handles click selection
 * and two-click message drafting, and syncs selection/reveal with `GmeWorkspaceStore`.
 */
export class GmeSequenceEditorElement extends BaseHTMLElement {
  static observedAttributes = ['editor-id', 'participants-set'];

  private workspace: GmeWorkspaceStore | null = null;
  private controller: SequenceEditorController | null = null;
  private scope: ISequenceScope = new GenericSequenceScope();
  private draftMode = false;
  private zoom = 1;
  private editorSeq = 1;

  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubWorkspaceEditor: (() => void) | null = null;
  private unsubController: (() => void) | null = null;

  private readonly shadow: ShadowRoot;
  private titleEl!: HTMLElement;
  private draftBtn!: HTMLButtonElement;
  private viewportEl!: HTMLElement;
  private svgHostEl!: HTMLElement;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: 'open' });
    this.shadow.innerHTML = `
      <style>
        :host {
          display: flex;
          flex-direction: column;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          overflow: hidden;
          background: #ffffff;
          height: 100%;
          min-height: 240px;
        }
        .sq-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 6px 10px;
          background: #f8fafc;
          border-bottom: 1px solid #e2e8f0;
          font-family: system-ui, sans-serif;
          font-size: 12px;
        }
        .sq-title { font-weight: 600; color: #1e293b; }
        .sq-tools { display: flex; gap: 6px; }
        .sq-tools button {
          font-size: 11px;
          padding: 3px 8px;
          border-radius: 4px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          cursor: pointer;
        }
        .sq-tools button.active { background: #0d9488; border-color: #0d9488; color: #ffffff; }
        .sq-tools button:disabled { opacity: 0.45; cursor: default; }
        .sq-viewport { flex: 1; overflow: auto; background: #ffffff; position: relative; }
        .sq-host { transform-origin: 0 0; display: inline-block; min-width: 100%; min-height: 100%; }
      </style>
      <div class="sq-bar">
        <span class="sq-title">Sequence Diagram</span>
        <div class="sq-tools">
          <button type="button" class="sq-draft">+ Message</button>
          <button type="button" class="sq-zoom-out">-</button>
          <button type="button" class="sq-zoom-in">+</button>
          <button type="button" class="sq-export">SVG</button>
        </div>
      </div>
      <div class="sq-viewport">
        <div class="sq-host"></div>
      </div>
    `;

    this.titleEl = this.shadow.querySelector('.sq-title')!;
    this.draftBtn = this.shadow.querySelector('.sq-draft')!;
    this.viewportEl = this.shadow.querySelector('.sq-viewport')!;
    this.svgHostEl = this.shadow.querySelector('.sq-host')!;

    this.draftBtn.addEventListener('click', () => {
      this.draftMode = !this.draftMode;
      if (!this.draftMode) this.controller?.cancelMessageDraft();
      this.render();
    });
    this.shadow.querySelector('.sq-zoom-out')!.addEventListener('click', () => {
      this.zoom = Math.max(0.5, Number((this.zoom - 0.1).toFixed(2)));
      this.svgHostEl.style.transform = `scale(${this.zoom})`;
    });
    this.shadow.querySelector('.sq-zoom-in')!.addEventListener('click', () => {
      this.zoom = Math.min(2.0, Number((this.zoom + 0.1).toFixed(2)));
      this.svgHostEl.style.transform = `scale(${this.zoom})`;
    });
    this.shadow.querySelector('.sq-export')!.addEventListener('click', () => {
      if (!this.controller) return;
      this.dispatchEvent(
        new CustomEvent('sequence-export-svg', {
          detail: { svg: this.controller.exportSvg() },
          bubbles: true,
        }),
      );
    });

    this.svgHostEl.addEventListener('click', (ev) => {
      if (!this.controller) return;
      const target = (ev.target as Element | null)?.closest('[data-seq-kind]');
      if (!target) return;
      const kind = target.getAttribute('data-seq-kind');
      const seqId = target.getAttribute('data-seq-id');
      const nodeId = target.getAttribute('data-node-id');
      if (this.draftMode && kind === 'lifeline' && seqId) {
        const currentFrom = this.controller.getState().draftFromLifelineId;
        if (!currentFrom) {
          this.controller.startMessageDraft(seqId);
        } else {
          this.draftMode = false;
          void this.controller.finishMessageDraft(seqId, 'call()', 'sync');
        }
        return;
      }
      if (nodeId) {
        this.controller.setSelection([nodeId]);
      }
    });
  }

  getController(): SequenceEditorController | null {
    return this.controller;
  }

  setScope(scope: ISequenceScope): void {
    this.scope = scope;
    this.controller?.setScope(scope);
  }

  setClient(client: GmeClientLike | null, activeObjectId: string | null = null): void {
    this.teardownController();
    if (!client) {
      this.render();
      return;
    }
    this.controller = new SequenceEditorController({
      client,
      scope: this.scope,
      initialActiveObjectId: activeObjectId ?? this.workspace?.getState().activeObjectId ?? null,
    });
    this.unsubController = this.controller.subscribe(() => this.render());
    if (this.workspace) {
      const edId = this.getAttribute('editor-id') || `sequence-editor-${this.editorSeq++}`;
      this.unsubWorkspaceEditor = this.workspace.registerEditor(edId, this.controller, {
        activate: false,
      });
    }
    this.controller.start();
    this.render();
  }

  connectedCallback(): void {
    const participantsSet = this.getAttribute('participants-set');
    if (participantsSet) {
      this.setScope(new GenericSequenceScope({ participantsSetName: participantsSet }));
    }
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
    const participantsSet = this.getAttribute('participants-set');
    if (participantsSet) {
      this.setScope(new GenericSequenceScope({ participantsSetName: participantsSet }));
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
      this.titleEl.textContent = 'Sequence Diagram';
      this.draftBtn.disabled = true;
      this.svgHostEl.innerHTML = '';
      return;
    }
    this.titleEl.textContent = state.model.title ?? 'Sequence Diagram';
    this.draftBtn.disabled = state.readOnly;
    this.draftBtn.classList.toggle('active', this.draftMode);
    this.svgHostEl.innerHTML = this.controller!.exportSvg();

    if (state.lastReveal && typeof this.viewportEl.scrollTo === 'function') {
      this.viewportEl.scrollTo({
        left: Math.max(0, state.lastReveal.x * this.zoom - 120),
        top: Math.max(0, state.lastReveal.y * this.zoom - 80),
      });
    }
  }
}

export function defineSequenceEditorElement(tagName = 'gme-sequence-editor'): void {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get(tagName)) {
    customElements.define(tagName, GmeSequenceEditorElement);
  }
}

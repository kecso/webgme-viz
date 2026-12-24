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
  private _hideToolbar = false;
  public onRequestAddMessage?: (fromLifelineId: string, toLifelineId: string) => void | Promise<void>;

  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubWorkspaceEditor: (() => void) | null = null;
  private unsubController: (() => void) | null = null;

  private readonly shadow: ShadowRoot;
  private barEl!: HTMLElement;
  private titleEl!: HTMLElement;
  private draftBtn!: HTMLButtonElement;
  private draftBannerEl!: HTMLElement;
  private viewportEl!: HTMLElement;
  private svgHostEl!: HTMLElement;
  private readonly handleWindowKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape' && this.draftMode) {
      this.draftMode = false;
      this.controller?.cancelMessageDraft();
      this.render();
    }
  };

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
        :host([hidden]) {
          display: none !important;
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
        .sq-bar[hidden] {
          display: none !important;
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
        .sq-draft-banner {
          position: sticky;
          top: 8px;
          left: 50%;
          transform: translateX(-50%);
          display: inline-flex;
          align-items: center;
          gap: 8px;
          width: fit-content;
          margin: 8px auto 0;
          padding: 5px 12px;
          border-radius: 999px;
          background: #0f766e;
          color: #ffffff;
          font-family: system-ui, sans-serif;
          font-size: 11.5px;
          font-weight: 600;
          box-shadow: 0 4px 12px rgba(15, 23, 42, 0.18);
          z-index: 4;
          pointer-events: none;
        }
        .sq-draft-banner[hidden] { display: none !important; }
        .sq-host { transform-origin: 0 0; display: inline-block; min-width: 100%; min-height: 100%; }
      </style>
      <div class="sq-bar">
        <span class="sq-title">Sequence Diagram</span>
        <div class="sq-tools">
          <button type="button" class="sq-draft">+ Message</button>
          <button type="button" class="sq-zoom-out">-</button>
          <button type="button" class="sq-zoom-reset">100%</button>
          <button type="button" class="sq-zoom-in">+</button>
          <button type="button" class="sq-export">SVG</button>
        </div>
      </div>
      <div class="sq-viewport">
        <div class="sq-draft-banner" hidden></div>
        <div class="sq-host"></div>
      </div>
    `;

    this.barEl = this.shadow.querySelector('.sq-bar')!;
    this.titleEl = this.shadow.querySelector('.sq-title')!;
    this.draftBtn = this.shadow.querySelector('.sq-draft')!;
    this.draftBannerEl = this.shadow.querySelector('.sq-draft-banner')!;
    this.viewportEl = this.shadow.querySelector('.sq-viewport')!;
    this.svgHostEl = this.shadow.querySelector('.sq-host')!;

    this.draftBtn.addEventListener('click', () => {
      this.draftMode = !this.draftMode;
      if (!this.draftMode) this.controller?.cancelMessageDraft();
      this.render();
    });
    this.shadow.querySelector('.sq-zoom-out')!.addEventListener('click', () => {
      this.setZoom(this.zoom - 0.1);
    });
    this.shadow.querySelector('.sq-zoom-reset')!.addEventListener('click', () => {
      this.resetZoom();
    });
    this.shadow.querySelector('.sq-zoom-in')!.addEventListener('click', () => {
      this.setZoom(this.zoom + 0.1);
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
      // A badge of a merge: the host goes where the diagrams' badge goes; it is not a selection.
      const badge = (ev.target as Element | null)?.closest('[data-gme-action]');
      if (badge) {
        const id = badge.getAttribute('data-node-id');
        const action = badge.getAttribute('data-gme-action');
        if (id && action) this.controller.badgeAction(id, action);
        return;
      }
      const target = (ev.target as Element | null)?.closest('[data-seq-kind]');
      if (!target) {
        this.controller.setSelection([]);
        this.dispatchEvent(
          new CustomEvent('gme-sequence-select', {
            detail: { id: null, nodeIds: [], kind: null, seqId: null },
            bubbles: true,
            composed: true,
          }),
        );
        return;
      }
      const kind = target.getAttribute('data-seq-kind');
      const seqId = target.getAttribute('data-seq-id');
      const nodeId = target.getAttribute('data-node-id');
      const resolvedId = nodeId ?? seqId ?? '';
      if (this.draftMode && kind === 'lifeline' && resolvedId) {
        const currentFrom = this.controller.getState().draftFromLifelineId;
        if (!currentFrom) {
          this.controller.startMessageDraft(resolvedId);
        } else {
          this.draftMode = false;
          if (this.onRequestAddMessage) {
            this.controller.cancelMessageDraft();
            void this.onRequestAddMessage(currentFrom, resolvedId);
          } else {
            void this.controller.finishMessageDraft(resolvedId, 'call()', 'sync');
          }
        }
        return;
      }
      if (resolvedId) {
        this.controller.setSelection([resolvedId]);
        this.dispatchEvent(
          new CustomEvent('gme-sequence-select', {
            detail: { id: resolvedId, nodeIds: [resolvedId], kind, seqId },
            bubbles: true,
            composed: true,
          }),
        );
      }
    });

    this.svgHostEl.addEventListener('dblclick', (ev) => {
      const target = (ev.target as Element | null)?.closest('[data-seq-kind]');
      if (!target) return;
      const kind = target.getAttribute('data-seq-kind');
      const seqId = target.getAttribute('data-seq-id');
      const nodeId = target.getAttribute('data-node-id');
      const resolvedId = nodeId ?? seqId ?? '';
      if (!resolvedId) return;
      this.dispatchEvent(
        new CustomEvent('gme-sequence-dblclick', {
          detail: { id: resolvedId, nodeId: resolvedId, kind, seqId },
          bubbles: true,
          composed: true,
        }),
      );
    });

    this.svgHostEl.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      const target = (ev.target as Element | null)?.closest('[data-seq-kind]');
      const kind = target?.getAttribute('data-seq-kind') ?? null;
      const seqId = target?.getAttribute('data-seq-id') ?? null;
      const nodeId = target?.getAttribute('data-node-id') ?? null;
      const resolvedId = nodeId ?? seqId ?? null;
      this.dispatchEvent(
        new CustomEvent('gme-sequence-contextmenu', {
          detail: {
            id: resolvedId,
            nodeId: resolvedId,
            kind,
            seqId,
            clientX: (ev as MouseEvent).clientX,
            clientY: (ev as MouseEvent).clientY,
          },
          bubbles: true,
          composed: true,
        }),
      );
    });
  }

  get hideToolbar(): boolean {
    return this._hideToolbar;
  }

  set hideToolbar(val: boolean) {
    this._hideToolbar = Boolean(val);
    if (this.barEl) {
      this.barEl.hidden = this._hideToolbar;
    }
  }

  setZoom(nextZoom: number): void {
    this.zoom = Math.max(0.5, Math.min(2.0, Number(nextZoom.toFixed(2))));
    this.svgHostEl.style.transform = `scale(${this.zoom})`;
  }

  resetZoom(): void {
    this.setZoom(1);
  }

  startDraftMode(): void {
    if (this.controller?.getState().readOnly) return;
    this.draftMode = true;
    this.controller?.cancelMessageDraft();
    this.render();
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
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.handleWindowKeyDown);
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
  }

  disconnectedCallback(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.handleWindowKeyDown);
    }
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
    if (this.barEl) {
      this.barEl.hidden = this._hideToolbar;
    }
    const state = this.controller?.getState();
    if (!state) {
      this.titleEl.textContent = 'Sequence Diagram';
      this.draftBtn.disabled = true;
      this.draftBannerEl.hidden = true;
      this.svgHostEl.innerHTML = '';
      return;
    }
    this.titleEl.textContent = state.model.title ?? 'Sequence Diagram';
    this.draftBtn.disabled = state.readOnly;
    this.draftBtn.classList.toggle('active', this.draftMode);
    if (this.draftMode && !state.readOnly) {
      this.draftBannerEl.hidden = false;
      this.draftBannerEl.textContent = state.draftFromLifelineId
        ? 'Draft Message: click Receiver lifeline (Esc to cancel)'
        : 'Draft Message: click Sender lifeline (Esc to cancel)';
    } else {
      this.draftBannerEl.hidden = true;
      this.draftBannerEl.textContent = '';
    }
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

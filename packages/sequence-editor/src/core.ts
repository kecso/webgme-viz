import {
  TerritoryController,
  type GmeClientLike,
  type HighlightChannel,
  type INodeScope,
  type ScopeContext,
  type WorkspaceEditorLike,
  type WorkspaceEditorSelection,
  type DiffTarget,
  annotateDiffNode,
  sideAnnotation,
} from '@webgme-viz/visualizer';
import { computeSequenceLayout } from './layout.js';
import { GenericSequenceScope, type ISequenceScope } from './scope.js';
import { renderSequenceSvg } from './svg.js';
import type {
  SequenceBadge,
  SequenceDiagramModel,
  SequenceDiffMarks,
  SequenceEditorState,
  SequenceIntent,
  SequenceLayoutOptions,
  SequenceMessageKind,
} from './types.js';

export interface SequenceEditorControllerOptions {
  readonly client: GmeClientLike;
  readonly scope?: ISequenceScope;
  readonly initialActiveObjectId?: string | null;
  readonly layoutOptions?: SequenceLayoutOptions;
}

export type SequenceEditorListener = (state: SequenceEditorState) => void;

/**
 * Headless controller for `<gme-sequence-editor>`, implementing `WorkspaceEditorLike`.
 * Owns a `TerritoryController` driven by `ISequenceScope`, maintains deterministic
 * `SequenceLayout`, handles lifeline-to-lifeline message drafting, SVG export, and reveal.
 */
export class SequenceEditorController implements WorkspaceEditorLike {
  public readonly kind = 'sequence-editor';

  private readonly client: GmeClientLike;
  private scope: ISequenceScope;
  private readonly territory: TerritoryController;
  private readonly layoutOptions?: SequenceLayoutOptions;
  private activeObjectId: string | null;
  private protectedMode = false;
  private modelReadOnly = false;
  private transientHighlights: Readonly<Record<string, HighlightChannel>> = {};

  private state: SequenceEditorState;
  private readonly listeners = new Set<SequenceEditorListener>();
  private readonly selectionListeners = new Set<(sel: WorkspaceEditorSelection) => void>();

  constructor(options: SequenceEditorControllerOptions) {
    this.client = options.client;
    this.scope = options.scope ?? new GenericSequenceScope();
    this.layoutOptions = options.layoutOptions;
    this.activeObjectId = options.initialActiveObjectId ?? null;

    const emptyModel: SequenceDiagramModel = { lifelines: [], messages: [] };
    this.state = {
      activeObjectId: this.activeObjectId,
      readOnly: false,
      model: emptyModel,
      layout: computeSequenceLayout(emptyModel, this.layoutOptions),
      selectionNodeIds: [],
      hoveredNodeId: null,
      draftFromLifelineId: null,
      lastReveal: null,
    };

    const territoryAdapter: INodeScope = {
      id: `sequence-editor:${this.scope.id}`,
      resolvePatterns: (ctx: ScopeContext, cli: GmeClientLike) =>
        this.scope.resolvePatterns(ctx, cli),
      project: () => ({ nodes: [], edges: [] }),
      applyIntent: () => {},
    };

    this.territory = new TerritoryController(
      this.client,
      territoryAdapter,
      { activeObjectId: this.activeObjectId, activeTabId: null },
      {
        onBatchReady: (payload) => {
          this.refreshModel(payload.loadedIds);
        },
      },
    );
  }

  getClient(): GmeClientLike {
    return this.client;
  }

  getActiveObjectId(): string | null {
    return this.activeObjectId;
  }

  getState(): SequenceEditorState {
    return this.state;
  }

  getSelection(): WorkspaceEditorSelection {
    return { nodeIds: this.state.selectionNodeIds, edgeIds: [] };
  }

  start(): void {
    this.territory.start();
  }

  destroy(): void {
    this.territory.destroy();
    this.listeners.clear();
    this.selectionListeners.clear();
  }

  setScope(scope: ISequenceScope): void {
    this.scope = scope;
    this.territory.setScope({
      id: `sequence-editor:${scope.id}`,
      resolvePatterns: (ctx: ScopeContext, cli: GmeClientLike) => scope.resolvePatterns(ctx, cli),
      project: () => ({ nodes: [], edges: [] }),
      applyIntent: () => {},
    });
  }

  setActiveObject(nodeId: string | null): void {
    if (this.activeObjectId === nodeId) return;
    this.activeObjectId = nodeId;
    this.state = { ...this.state, activeObjectId: nodeId, draftFromLifelineId: null };
    this.territory.setContext({ activeObjectId: nodeId });
  }

  setSelection(nodeIds: readonly string[]): void {
    const next = [...nodeIds];
    if (
      next.length === this.state.selectionNodeIds.length &&
      next.every((id, idx) => id === this.state.selectionNodeIds[idx])
    ) {
      return;
    }
    this.state = { ...this.state, selectionNodeIds: next };
    this.emitSelection();
    this.emitState();
  }

  onSelectionChange(listener: (sel: WorkspaceEditorSelection) => void): () => void {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  }

  subscribe(listener: SequenceEditorListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  startMessageDraft(fromLifelineId: string): void {
    if (this.state.readOnly) return;
    this.state = { ...this.state, draftFromLifelineId: fromLifelineId };
    this.emitState();
  }

  cancelMessageDraft(): void {
    if (this.state.draftFromLifelineId === null) return;
    this.state = { ...this.state, draftFromLifelineId: null };
    this.emitState();
  }

  async finishMessageDraft(
    toLifelineId: string,
    label: string,
    kind: SequenceMessageKind = 'sync',
  ): Promise<void> {
    const fromId = this.state.draftFromLifelineId;
    if (!fromId || this.state.readOnly) return;
    const msgs = this.state.model.messages;
    const lastOrder = msgs.length > 0 ? msgs[msgs.length - 1]!.order : 0;
    this.state = { ...this.state, draftFromLifelineId: null };
    this.emitState();
    await this.dispatchIntent({
      type: 'addMessage',
      fromLifelineId: fromId,
      toLifelineId,
      label,
      kind,
      afterOrder: lastOrder,
    });
  }

  async dispatchIntent(intent: SequenceIntent): Promise<void> {
    if (this.state.readOnly) return;
    await this.scope.applyIntent(
      intent,
      { activeObjectId: this.activeObjectId, activeTabId: null },
      this.client,
    );
  }

  revealNode(nodeId: string): void {
    const pl = this.state.layout.lifelines.find(
      (l) => l.lifeline.nodeId === nodeId || l.lifeline.id === nodeId,
    );
    const pm = !pl
      ? this.state.layout.messages.find(
          (m) => m.message.nodeId === nodeId || m.message.id === nodeId,
        )
      : undefined;
    const pf = !pl && !pm
      ? this.state.layout.fragments.find(
          (f) => f.fragment.nodeId === nodeId || f.fragment.id === nodeId,
        )
      : undefined;
    const reveal = pl
      ? { nodeId, x: pl.x, y: pl.headerY }
      : pm
        ? { nodeId, x: pm.labelX, y: pm.y }
        : pf
          ? { nodeId, x: pf.x, y: pf.y }
          : null;

    this.state = {
      ...this.state,
      selectionNodeIds: [nodeId],
      lastReveal: reveal,
    };
    this.emitSelection();
    this.emitState();
  }

  setHoveredNode(nodeId: string | null): void {
    if (this.state.hoveredNodeId === nodeId) return;
    this.state = { ...this.state, hoveredNodeId: nodeId };
    this.emitState();
  }

  setProtectedMode(active: boolean): void {
    this.protectedMode = active;
    const readOnly =
      this.protectedMode ||
      this.modelReadOnly ||
      Boolean(this.client.isDiffMergeActive?.());
    this.state = {
      ...this.state,
      readOnly,
      ...(readOnly ? { draftFromLifelineId: null } : {}),
    };
    this.emitState();
  }

  setTransientHighlights(highlights: Readonly<Record<string, HighlightChannel>>): void {
    this.transientHighlights = { ...highlights };
    this.emitState();
  }

  getTransientHighlights(): Readonly<Record<string, HighlightChannel>> {
    return this.transientHighlights;
  }

  reproject(): void {
    this.refreshModel(this.territory.getLoadedIds());
  }

  exportSvg(): string {
    return renderSequenceSvg(this.state.layout, {
      selectedNodeIds: this.state.selectionNodeIds,
      hoveredNodeId: this.state.hoveredNodeId,
      draftFromLifelineId: this.state.draftFromLifelineId,
    });
  }

  /** A badge of a merge was clicked: the host goes where the diagrams' badge would. */
  badgeAction(nodeId: string, action: string): void {
    this.client.diffBadgeAction?.(nodeId, action);
  }

  /** In a merge: the side, ghost look and badges of each lifeline and message (what the diagrams' boxes get). */
  private withDiffMarks(model: SequenceDiagramModel): SequenceDiagramModel {
    const client = this.client;
    if (!client.isDiffMergeActive?.()) return model;
    const marksOf = (nodeId: string | undefined, status: string | undefined): SequenceDiffMarks | undefined => {
      const g = nodeId ? client.getNode(nodeId) : null;
      if (!g || !nodeId) return undefined;
      const target: DiffTarget = { id: nodeId, badges: [], data: {}, ...(status && status !== 'unchanged' ? { status: status as DiffTarget['status'] } : {}) };
      annotateDiffNode(target, g);
      const side = sideAnnotation(g.getDiffAttribution?.());
      const badges = (target.badges ?? []) as readonly SequenceBadge[];
      const sideName = side ? (side.classes[0]!.slice('side-'.length) as 'mine' | 'theirs' | 'both') : undefined;
      if (!sideName && !target.ghost && badges.length === 0) return undefined;
      return {
        ...(sideName ? { side: sideName } : {}),
        ...(target.ghost ? { ghost: true } : {}),
        ...(side?.dropped ? { dropped: true } : {}),
        ...(badges.length > 0 ? { badges } : {}),
      };
    };
    return {
      ...model,
      lifelines: model.lifelines.map((l) => {
        const diff = marksOf(l.nodeId ?? l.id, l.status);
        return diff ? { ...l, diff } : l;
      }),
      messages: model.messages.map((m) => {
        const diff = marksOf(m.nodeId ?? m.id, m.status);
        return diff ? { ...m, diff } : m;
      }),
    };
  }

  private refreshModel(loadedIds: ReadonlySet<string>): void {
    const model = this.withDiffMarks(
      this.scope.project({ activeObjectId: this.activeObjectId, activeTabId: null }, this.client, loadedIds),
    );
    const layout = computeSequenceLayout(model, this.layoutOptions);
    this.modelReadOnly = Boolean(model.readOnly);
    this.state = {
      ...this.state,
      activeObjectId: this.activeObjectId,
      readOnly:
        this.protectedMode ||
        this.modelReadOnly ||
        Boolean(this.client.isDiffMergeActive?.()),
      model,
      layout,
    };
    this.emitState();
  }

  private emitState(): void {
    for (const l of this.listeners) l(this.state);
  }

  private emitSelection(): void {
    const sel: WorkspaceEditorSelection = { nodeIds: this.state.selectionNodeIds, edgeIds: [] };
    for (const l of this.selectionListeners) l(sel);
  }
}

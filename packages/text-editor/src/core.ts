import {
  TerritoryController,
  type DiffMergeStatus,
  type GmeClientLike,
  type HighlightChannel,
  type INodeScope,
  type ScopeContext,
  type TerritoryPatterns,
  type WorkspaceEditorLike,
  type WorkspaceEditorSelection,
} from '@webgme-viz/visualizer';
import type {
  ITextDocumentProvider,
  TextDecorationItem,
  TextDecorationSeverity,
  TextEditorBackendAdapter,
  TextEditorState,
  TextLineRange,
  TextNodeSpan,
  TextPosition,
  TextProjection,
} from './types.js';

function positionInsideSpan(span: TextNodeSpan, line: number, col: number): boolean {
  if (line < span.startLine || line > span.endLine) return false;
  if (line === span.startLine && col < span.startCol) return false;
  if (line === span.endLine && col > span.endCol) return false;
  return true;
}

function spanScore(span: TextNodeSpan): number {
  const lineDelta = span.endLine - span.startLine;
  const colDelta = span.endCol - span.startCol;
  return lineDelta * 10000 + Math.max(0, colDelta);
}

/**
 * Returns the tightest `TextNodeSpan` covering 1-based `(line, col)`, or `null`
 * if no span encloses that position.
 */
export function findNodeAtPosition(
  spans: readonly TextNodeSpan[],
  line: number,
  col: number,
): TextNodeSpan | null {
  let best: TextNodeSpan | null = null;
  let bestScore = Infinity;
  for (const span of spans) {
    if (!positionInsideSpan(span, line, col)) continue;
    const score = spanScore(span);
    if (score < bestScore) {
      best = span;
      bestScore = score;
    }
  }
  return best;
}

/** Finds the first `TextNodeSpan` matching `nodeId`, or `null` when absent. */
export function findSpanForNode(
  spans: readonly TextNodeSpan[],
  nodeId: string | null | undefined,
): TextNodeSpan | null {
  if (!nodeId) return null;
  return spans.find((s) => s.nodeId === nodeId) ?? null;
}

/** Returns true if `line` (1-based) falls inside any read-only slice range. */
export function isPositionInReadOnlyRange(
  ranges: readonly TextLineRange[],
  line: number,
): boolean {
  return ranges.some((r) => line >= r.startLine && line <= r.endLine);
}

/** Aggregates decoration counts keyed by severity. */
export function countDecorationsBySeverity(
  decorations: readonly TextDecorationItem[],
): Record<TextDecorationSeverity, number> {
  const counts: Record<TextDecorationSeverity, number> = {
    error: 0,
    warning: 0,
    info: 0,
    added: 0,
    modified: 0,
    deleted: 0,
    conflicted: 0,
  };
  for (const d of decorations) {
    counts[d.severity] += 1;
  }
  return counts;
}

/** Merges provider-emitted decorations with external diagnostics, deduplicating by `id`. */
export function mergeDecorations(
  projected: readonly TextDecorationItem[],
  external: readonly TextDecorationItem[],
): TextDecorationItem[] {
  const byId = new Map<string, TextDecorationItem>();
  for (const d of projected) byId.set(d.id, d);
  for (const d of external) byId.set(d.id, d);
  return Array.from(byId.values());
}

export interface AttributeTextProviderOptions {
  readonly attributeName?: string;
  readonly language?: string;
  readonly readOnly?: boolean;
}

/**
 * Built-in `ITextDocumentProvider` editing a single string attribute on the active
 * WebGME node cleanly (usable standalone or as fallback before custom DSL providers).
 */
export function createAttributeTextProvider(
  opts: AttributeTextProviderOptions = {},
): ITextDocumentProvider {
  const attributeName = opts.attributeName ?? 'text';
  const language = opts.language ?? 'plaintext';

  return {
    id: `attribute:${attributeName}`,
    resolvePatterns(activeObjectId: string | null): TerritoryPatterns {
      if (activeObjectId === null) return {};
      return { [activeObjectId]: { children: 0 } };
    },
    project(activeObjectId: string | null, client: GmeClientLike) {
      if (activeObjectId === null) {
        return { text: '', language, readOnly: true, spans: [] };
      }
      const node = client.getNode(activeObjectId);
      if (!node) {
        return { text: '', language, readOnly: true, spans: [] };
      }
      const raw = node.getAttribute(attributeName);
      const text = raw === undefined || raw === null ? '' : String(raw);
      const lines = text.split(/\r?\n/);
      const endLine = Math.max(1, lines.length);
      const endCol = Math.max(1, (lines[lines.length - 1]?.length ?? 0) + 1);
      const readOnly = Boolean(
        opts.readOnly || client.isProjectReadOnly?.() || client.isCommitReadOnly?.(),
      );
      return {
        text,
        language,
        filePath: String(node.getAttribute('name') ?? activeObjectId),
        readOnly,
        spans: [
          {
            nodeId: activeObjectId,
            startLine: 1,
            startCol: 1,
            endLine,
            endCol,
            label: String(node.getAttribute('name') ?? activeObjectId),
            kind: 'attribute',
          },
        ],
      };
    },
    applyEdit(nextText: string, activeObjectId: string | null, client: GmeClientLike) {
      if (activeObjectId === null || opts.readOnly) return;
      client.setAttribute?.(activeObjectId, attributeName, nextText);
    },
  };
}

export interface TextEditorControllerOptions {
  readonly client: GmeClientLike;
  readonly provider?: ITextDocumentProvider;
  readonly initialActiveObjectId?: string | null;
}

export type TextEditorListener = (state: TextEditorState) => void;

/**
 * Headless controller for `<gme-text-editor>`, implementing `WorkspaceEditorLike`.
 * Coordinates a `TerritoryController`, CST `sourceSpan` cursor mapping, external
 * diagnostics/decorations, read-only ranges, and optional Monaco/custom backends.
 */
export class TextEditorController implements WorkspaceEditorLike {
  public readonly kind = 'text-editor';

  private readonly client: GmeClientLike;
  private provider: ITextDocumentProvider;
  private readonly territory: TerritoryController;
  private backend: TextEditorBackendAdapter | null = null;
  private backendUnsubs: Array<() => void> = [];
  private syncingBackend = false;

  private activeObjectId: string | null;
  private pendingRevealNodeId: string | null = null;
  /** Counts projections; a late answer of an earlier one is dropped. */
  private projectionRun = 0;
  private projectedReadOnly = false;
  private protectedMode = false;
  private transientHighlights: Readonly<Record<string, HighlightChannel>> = {};
  private projectedDecorations: TextDecorationItem[] = [];
  private externalDiagnostics: TextDecorationItem[] = [];
  private state: TextEditorState = {
    activeObjectId: null,
    text: '',
    savedText: '',
    dirty: false,
    language: 'plaintext',
    readOnly: false,
    spans: [],
    readOnlyRanges: [],
    decorations: [],
    selectionNodeIds: [],
    hoveredNodeId: null,
    cursor: { line: 1, col: 1 },
    lastReveal: null,
  };

  private readonly listeners = new Set<TextEditorListener>();
  private readonly selectionListeners = new Set<(sel: WorkspaceEditorSelection) => void>();

  constructor(options: TextEditorControllerOptions) {
    this.client = options.client;
    this.provider = options.provider ?? createAttributeTextProvider();
    this.activeObjectId = options.initialActiveObjectId ?? null;
    this.state = { ...this.state, activeObjectId: this.activeObjectId };

    const adapterScope: INodeScope = {
      id: `text-editor:${this.provider.id}`,
      resolvePatterns: (ctx: ScopeContext, cli: GmeClientLike) =>
        this.provider.resolvePatterns(ctx.activeObjectId, cli),
      project: () => ({ nodes: [], edges: [] }),
      applyIntent: () => {},
    };

    this.territory = new TerritoryController(
      this.client,
      adapterScope,
      { activeObjectId: this.activeObjectId, activeTabId: null },
      {
        onBatchReady: (payload) => {
          this.refreshProjection(payload.loadedIds);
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

  getState(): TextEditorState {
    return this.state;
  }

  getSelection(): WorkspaceEditorSelection {
    return { nodeIds: this.state.selectionNodeIds, edgeIds: [] };
  }

  start(): void {
    this.territory.start();
  }

  destroy(): void {
    this.projectionRun += 1;
    this.detachBackend();
    this.territory.destroy();
    this.listeners.clear();
    this.selectionListeners.clear();
  }

  setProvider(provider: ITextDocumentProvider): void {
    this.projectionRun += 1;
    this.provider = provider;
    this.state = { ...this.state, dirty: false };
    this.territory.setScope({
      id: `text-editor:${provider.id}`,
      resolvePatterns: (ctx: ScopeContext, cli: GmeClientLike) =>
        this.provider.resolvePatterns(ctx.activeObjectId, cli),
      project: () => ({ nodes: [], edges: [] }),
      applyIntent: () => {},
    });
  }

  setActiveObject(nodeId: string | null): void {
    if (this.activeObjectId === nodeId) return;
    this.projectionRun += 1;
    this.activeObjectId = nodeId;
    this.state = { ...this.state, activeObjectId: nodeId, dirty: false, errorMessage: undefined };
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

  subscribe(listener: TextEditorListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  attachBackend(adapter: TextEditorBackendAdapter): void {
    this.detachBackend();
    this.backend = adapter;
    this.syncBackendFull();
    this.backendUnsubs.push(
      adapter.onDidChangeContent((nextText) => {
        if (this.syncingBackend) return;
        this.setDraftText(nextText);
      }),
      adapter.onDidChangeCursorPosition((pos) => {
        this.handleCursorMove(pos.line, pos.col);
      }),
    );
  }

  detachBackend(): void {
    for (const u of this.backendUnsubs) u();
    this.backendUnsubs = [];
    if (this.backend) {
      this.backend.dispose();
      this.backend = null;
    }
  }

  setDraftText(nextText: string): void {
    if (this.state.readOnly) {
      this.syncBackendValue(this.state.text);
      return;
    }
    if (nextText === this.state.text) return;
    this.state = {
      ...this.state,
      text: nextText,
      dirty: nextText !== this.state.savedText,
      errorMessage: undefined,
    };
    this.syncBackendValue(nextText);
    this.emitState();
  }

  revert(): void {
    if (!this.state.dirty && this.state.text === this.state.savedText) return;
    this.state = {
      ...this.state,
      text: this.state.savedText,
      dirty: false,
      errorMessage: undefined,
    };
    this.syncBackendValue(this.state.savedText);
    this.emitState();
  }

  async commit(): Promise<boolean> {
    if (this.state.readOnly || !this.provider.applyEdit) return false;
    try {
      await this.provider.applyEdit(this.state.text, this.activeObjectId, this.client);
      this.state = {
        ...this.state,
        savedText: this.state.text,
        dirty: false,
        errorMessage: undefined,
      };
      this.emitState();
      return true;
    } catch (err) {
      this.state = {
        ...this.state,
        errorMessage: err instanceof Error ? err.message : String(err),
      };
      this.emitState();
      return false;
    }
  }

  setDiagnostics(items: readonly TextDecorationItem[]): void {
    this.externalDiagnostics = [...items];
    const decorations = this.computeEffectiveDecorations(this.state.spans);
    this.state = { ...this.state, decorations };
    this.backend?.setDecorations(decorations);
    this.emitState();
  }

  setProtectedMode(active: boolean): void {
    this.protectedMode = active;
    const readOnly =
      this.projectedReadOnly ||
      this.protectedMode ||
      Boolean(this.client.isDiffMergeActive?.());
    this.state = { ...this.state, readOnly };
    this.backend?.setReadOnly(readOnly);
    this.emitState();
  }

  setTransientHighlights(highlights: Readonly<Record<string, HighlightChannel>>): void {
    this.transientHighlights = { ...highlights };
    const decorations = this.computeEffectiveDecorations(this.state.spans);
    this.state = { ...this.state, decorations };
    this.backend?.setDecorations(decorations);
    this.emitState();
  }

  reproject(): void {
    this.refreshProjection(this.territory.getLoadedIds());
  }

  handleCursorMove(line: number, col: number): void {
    const match = findNodeAtPosition(this.state.spans, line, col);
    this.state = { ...this.state, cursor: { line, col } };
    if (match) {
      this.setSelection([match.nodeId]);
    } else {
      this.emitState();
    }
  }

  revealNode(nodeId: string): void {
    const span = findSpanForNode(this.state.spans, nodeId);
    if (!span) {
      this.pendingRevealNodeId = nodeId;
      this.setSelection([nodeId]);
      return;
    }
    this.pendingRevealNodeId = null;
    this.state = {
      ...this.state,
      lastReveal: span,
      cursor: { line: span.startLine, col: span.startCol },
      selectionNodeIds: [nodeId],
    };
    this.backend?.revealRange(span);
    this.emitSelection();
    this.emitState();
  }

  revealPosition(line: number, col = 1): void {
    const startLine = Math.max(1, Math.floor(line || 1));
    const startCol = Math.max(1, Math.floor(col || 1));
    if (this.backend?.revealPosition) {
      this.backend.revealPosition(startLine, startCol);
    } else {
      this.backend?.revealRange({
        startLine,
        startCol,
        endLine: startLine,
        endCol: startCol + 1,
      });
    }
    this.state = {
      ...this.state,
      cursor: { line: startLine, col: startCol },
    };
    this.emitState();
  }

  setHoveredNode(nodeId: string | null): void {
    if (this.state.hoveredNodeId === nodeId) return;
    this.state = { ...this.state, hoveredNodeId: nodeId };
    this.emitState();
  }

  private computeEffectiveDecorations(spans: readonly TextNodeSpan[]): TextDecorationItem[] {
    const autoDiff: TextDecorationItem[] = [];
    const diffActive = Boolean(this.client.isDiffMergeActive?.());

    const mapDiffSeverity = (s: DiffMergeStatus): TextDecorationSeverity | null => {
      if (s === 'added') return 'added';
      if (s === 'modified' || s === 'moved') return 'modified';
      if (s === 'deleted') return 'deleted';
      if (s === 'conflicted') return 'conflicted';
      if (s === 'soft-warning') return 'warning';
      return null;
    };

    if (diffActive) {
      for (const span of spans) {
        const gmeNode = this.client.getNode(span.nodeId);
        const st = gmeNode?.getDiffStatus?.();
        const sev = st ? mapDiffSeverity(st) : null;
        if (!sev) continue;
        const conflicts = gmeNode?.getConflicts?.() ?? [];
        autoDiff.push({
          id: `diff:${span.nodeId}`,
          nodeId: span.nodeId,
          startLine: span.startLine,
          startCol: span.startCol,
          endLine: span.endLine,
          endCol: span.endCol,
          severity: sev,
          gutterBadge: sev === 'conflicted' ? '!' : sev === 'added' ? '+' : sev === 'deleted' ? '-' : '~',
          hoverMessage: conflicts[0]?.summary ?? `${span.label ?? span.nodeId}: ${st}`,
          inlineClass: `gme-diff-${st}`,
        });
      }
    }

    const transientDecs: TextDecorationItem[] = [];
    for (const span of spans) {
      const ch = this.transientHighlights[span.nodeId];
      if (!ch) continue;
      const sev: TextDecorationSeverity =
        ch === 'conflicted' || ch === 'cascade-drop'
          ? 'conflicted'
          : ch === 'soft-warning'
            ? 'warning'
            : ch === 'added' || ch === 'cascade-resolve'
              ? 'added'
              : ch === 'deleted'
                ? 'deleted'
                : 'info';
      transientDecs.push({
        id: `hl:${span.nodeId}`,
        nodeId: span.nodeId,
        startLine: span.startLine,
        startCol: span.startCol,
        endLine: span.endLine,
        endCol: span.endCol,
        severity: sev,
        gutterBadge: ch === 'cascade-drop' ? '✕' : ch === 'focus' ? '●' : '◆',
        hoverMessage: `Highlight: ${ch}`,
        inlineClass: `gme-hl-${ch}`,
      });
    }

    return mergeDecorations(
      mergeDecorations(autoDiff, this.projectedDecorations),
      mergeDecorations(transientDecs, this.externalDiagnostics),
    );
  }

  private refreshProjection(loadedIds: ReadonlySet<string>): void {
    this.projectionRun += 1;
    const run = this.projectionRun;
    const proj = this.provider.project(this.activeObjectId, this.client, loadedIds);
    if (typeof (proj as Promise<TextProjection>).then !== 'function') {
      this.applyProjection(proj as TextProjection);
      return;
    }
    (proj as Promise<TextProjection>).then(
      (answer) => {
        if (run === this.projectionRun) this.applyProjection(answer);
      },
      (err: unknown) => {
        if (run !== this.projectionRun) return;
        this.state = {
          ...this.state,
          errorMessage: err instanceof Error ? err.message : String(err),
        };
        this.emitState();
      },
    );
  }

  private applyProjection(proj: TextProjection): void {
    this.projectedReadOnly = Boolean(proj.readOnly);
    this.projectedDecorations = [...(proj.decorations ?? [])];
    const decorations = this.computeEffectiveDecorations(proj.spans);
    const keepDirtyText = this.state.dirty && proj.text === this.state.savedText;
    const text = keepDirtyText ? this.state.text : proj.text;

    this.state = {
      ...this.state,
      activeObjectId: this.activeObjectId,
      text,
      savedText: proj.text,
      dirty: keepDirtyText,
      // An error was about the text shown then: it goes with that text.
      errorMessage: keepDirtyText ? this.state.errorMessage : undefined,
      language: proj.language,
      filePath: proj.filePath,
      readOnly:
        this.projectedReadOnly ||
        this.protectedMode ||
        Boolean(this.client.isDiffMergeActive?.()),
      spans: [...proj.spans],
      readOnlyRanges: [...(proj.readOnlyRanges ?? [])],
      decorations,
    };

    this.syncBackendFull();
    if (this.pendingRevealNodeId) {
      const pendingSpan = findSpanForNode(this.state.spans, this.pendingRevealNodeId);
      if (pendingSpan) {
        const rid = this.pendingRevealNodeId;
        this.pendingRevealNodeId = null;
        this.state = {
          ...this.state,
          lastReveal: pendingSpan,
          cursor: { line: pendingSpan.startLine, col: pendingSpan.startCol },
          selectionNodeIds: [rid],
        };
        this.backend?.revealRange(pendingSpan);
        this.emitSelection();
      }
    }
    this.emitState();
  }

  private syncBackendValue(text: string): void {
    if (!this.backend || this.backend.getValue() === text) return;
    this.syncingBackend = true;
    try {
      this.backend.setValue(text);
    } finally {
      this.syncingBackend = false;
    }
  }

  private syncBackendFull(): void {
    if (!this.backend) return;
    this.syncBackendValue(this.state.text);
    this.backend.setLanguage(this.state.language);
    this.backend.setReadOnly(this.state.readOnly);
    this.backend.setReadOnlyRanges(this.state.readOnlyRanges);
    this.backend.setDecorations(this.state.decorations);
  }

  private emitState(): void {
    for (const l of this.listeners) l(this.state);
  }

  private emitSelection(): void {
    const sel: WorkspaceEditorSelection = { nodeIds: this.state.selectionNodeIds, edgeIds: [] };
    for (const l of this.selectionListeners) l(sel);
  }
}

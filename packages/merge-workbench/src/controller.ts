import type { HighlightChannel } from '@webgme-viz/diagram-core';
import type {
  ConflictInfo,
  GmeClientLike,
  GmeWorkspaceStore,
  MergeChoice,
  MergePerspective,
} from '@webgme-viz/visualizer';
import type {
  CounterpartInspectContext,
  MergeConflictFilter,
  MergeWorkbenchState,
} from './types.js';

export interface MergeWorkbenchControllerOptions {
  readonly client?: GmeClientLike | null;
  readonly workspace?: GmeWorkspaceStore | null;
  readonly onInspectCounterpart?: (ctx: CounterpartInspectContext) => void;
}

export type MergeWorkbenchListener = (state: MergeWorkbenchState) => void;

const DEFAULT_FILTER: MergeConflictFilter = {
  severity: 'all',
  side: 'all',
  query: '',
};

function promisifyClientCall<T>(
  invoke: (cb: (err: unknown, res?: T) => void) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    invoke((err, res) => {
      if (err) reject(err instanceof Error ? err : new Error(String(err)));
      else resolve(res as T);
    });
  });
}

/** Filters conflicts by severity/resolved state, contributing side, and text query. */
export function filterConflicts(
  conflicts: readonly ConflictInfo[],
  filter: MergeConflictFilter,
): ConflictInfo[] {
  const q = filter.query.trim().toLowerCase();
  return conflicts.filter((c) => {
    if (filter.severity === 'unresolved' && c.resolved) return false;
    if (filter.severity === 'hard' && c.severity === 'SOFT') return false;
    if (filter.severity === 'soft' && c.severity !== 'SOFT') return false;
    if (filter.side === 'mine') {
      const hasMine = (c.pairEdges ?? []).some((p) => Boolean(p.mineOpId || p.mineSummary));
      if (!hasMine) return false;
    }
    if (filter.side === 'theirs') {
      const hasTheirs = (c.pairEdges ?? []).some((p) => Boolean(p.theirsOpId || p.theirsSummary));
      if (!hasTheirs) return false;
    }
    if (q) {
      const haystack = [
        c.conflictId,
        c.kind,
        c.vizHint ?? '',
        c.summary,
        c.primaryPath,
        ...(c.counterparts ?? []).map((cp) => cp.path),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

/**
 * Headless Layer 0 controller managing an `AnnotateDiffMergeCore` session on a `GmeClientLike`
 * and coordinating global `protectedMode`, `transientHighlights`, and `requestReproject()`
 * through `GmeWorkspaceStore`.
 */
export class MergeWorkbenchController {
  private client: GmeClientLike | null = null;
  private workspace: GmeWorkspaceStore | null = null;
  private onInspectCounterpart: ((ctx: CounterpartInspectContext) => void) | null = null;
  private readonly listeners = new Set<MergeWorkbenchListener>();

  private state: MergeWorkbenchState = {
    active: false,
    mode: null,
    perspective: 'tentative',
    conflicts: [],
    filteredConflicts: [],
    unresolvedCount: 0,
    cost: null,
    filter: DEFAULT_FILTER,
    focusedConflictId: null,
    hoveredCascade: null,
    busy: false,
    error: null,
    lastFinalized: null,
  };

  constructor(options: MergeWorkbenchControllerOptions = {}) {
    this.client = options.client ?? null;
    this.workspace = options.workspace ?? null;
    this.onInspectCounterpart = options.onInspectCounterpart ?? null;
    if (this.client) this.syncFromClient();
  }

  getState(): MergeWorkbenchState {
    return this.state;
  }

  getClient(): GmeClientLike | null {
    return this.client;
  }

  setClient(client: GmeClientLike | null): void {
    this.client = client;
    this.syncFromClient();
  }

  setWorkspace(workspace: GmeWorkspaceStore | null): void {
    this.workspace = workspace;
  }

  setOnInspectCounterpart(handler: ((ctx: CounterpartInspectContext) => void) | null): void {
    this.onInspectCounterpart = handler;
  }

  subscribe(listener: MergeWorkbenchListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Synchronizes conflicts, cost, mode, and perspective from the attached client. */
  syncFromClient(): void {
    const cli = this.client;
    const active = Boolean(cli?.isDiffMergeActive?.());
    const mode = active ? (cli?.getDiffMergeMode?.() ?? null) : null;
    const perspective = (active ? cli?.getMergePerspective?.() : null) ?? 'tentative';
    const conflicts = active ? (cli?.getAllConflicts?.() ?? []) : [];
    const cost = active ? (cli?.getMergeCost?.() ?? null) : null;
    const filteredConflicts = filterConflicts(conflicts, this.state.filter);
    const unresolvedCount = conflicts.filter((c) => !c.resolved).length;

    this.patch({
      active,
      mode,
      perspective,
      conflicts,
      filteredConflicts,
      unresolvedCount,
      cost,
      ...(active ? {} : { focusedConflictId: null, hoveredCascade: null }),
    });
  }

  async startDiff(
    baseRef: unknown,
    targetRef: unknown,
    opts: Record<string, unknown> = {},
  ): Promise<unknown> {
    const cli = this.client;
    if (!cli?.startDiff) throw new Error('Client does not support startDiff.');
    this.patch({ busy: true, error: null, lastFinalized: null });
    try {
      const res = await promisifyClientCall((cb) => cli.startDiff!(baseRef, targetRef, opts, cb));
      this.workspace?.setProtectedMode(true);
      this.syncFromClient();
      this.workspace?.requestReproject();
      return res;
    } catch (err) {
      this.patch({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      this.patch({ busy: false });
    }
  }

  async startMerge(
    ancestorRef: unknown,
    mineRef: unknown,
    theirsRef: unknown,
    opts: Record<string, unknown> = {},
  ): Promise<unknown> {
    const cli = this.client;
    if (!cli?.startMerge) throw new Error('Client does not support startMerge.');
    this.patch({ busy: true, error: null, lastFinalized: null });
    try {
      const res = await promisifyClientCall((cb) =>
        cli.startMerge!(ancestorRef, mineRef, theirsRef, opts, cb),
      );
      this.workspace?.setProtectedMode(true);
      this.syncFromClient();
      this.workspace?.requestReproject();
      return res;
    } catch (err) {
      this.patch({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      this.patch({ busy: false });
    }
  }

  setFilter(patch: Partial<MergeConflictFilter>): void {
    const filter: MergeConflictFilter = { ...this.state.filter, ...patch };
    const filteredConflicts = filterConflicts(this.state.conflicts, filter);
    this.patch({ filter, filteredConflicts });
  }

  focusConflict(conflictId: string | null): void {
    if (!conflictId) {
      this.patch({ focusedConflictId: null });
      this.workspace?.clearTransientHighlights();
      return;
    }
    const conflict = this.state.conflicts.find((c) => c.conflictId === conflictId);
    if (!conflict) return;

    this.patch({ focusedConflictId: conflictId });
    this.applyFocusHighlights(conflict);
    this.workspace?.revealNode(conflict.primaryPath);
    this.workspace?.setSelection([conflict.primaryPath]);
  }

  previewChoice(conflictId: string, choice: MergeChoice): void {
    const cli = this.client;
    if (!cli?.getConflictCascadePreview) return;
    const preview = cli.getConflictCascadePreview(conflictId, choice);
    this.patch({ hoveredCascade: { conflictId, choice, preview } });

    const conflict = this.state.conflicts.find((c) => c.conflictId === conflictId);
    const highlights: Record<string, HighlightChannel> = {};
    if (conflict) {
      highlights[conflict.primaryPath] = 'cascade-resolve';
    }
    for (const item of preview.droppedSummaries) {
      if (item.path) {
        highlights[item.path] = 'cascade-drop';
      }
    }
    this.workspace?.setTransientHighlights(highlights);
  }

  clearChoicePreview(): void {
    if (!this.state.hoveredCascade) return;
    this.patch({ hoveredCascade: null });
    const focused = this.state.focusedConflictId
      ? this.state.conflicts.find((c) => c.conflictId === this.state.focusedConflictId)
      : undefined;
    if (focused) {
      this.applyFocusHighlights(focused);
    } else {
      this.workspace?.clearTransientHighlights();
    }
  }

  async resolveConflict(conflictId: string, choice: MergeChoice): Promise<unknown> {
    const cli = this.client;
    if (!cli?.resolveConflict) throw new Error('Client does not support resolveConflict.');
    this.patch({ busy: true, error: null, hoveredCascade: null });
    try {
      const res = await promisifyClientCall((cb) => cli.resolveConflict!(conflictId, choice, cb));
      this.syncFromClient();
      const focused = this.state.focusedConflictId
        ? this.state.conflicts.find((c) => c.conflictId === this.state.focusedConflictId)
        : undefined;
      if (focused) this.applyFocusHighlights(focused);
      else this.workspace?.clearTransientHighlights();
      this.workspace?.requestReproject();
      return res;
    } catch (err) {
      this.patch({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      this.patch({ busy: false });
    }
  }

  async unresolveConflict(conflictId: string): Promise<unknown> {
    const cli = this.client;
    if (!cli?.unresolveConflict) throw new Error('Client does not support unresolveConflict.');
    this.patch({ busy: true, error: null, hoveredCascade: null });
    try {
      const res = await promisifyClientCall((cb) => cli.unresolveConflict!(conflictId, cb));
      this.syncFromClient();
      this.workspace?.requestReproject();
      return res;
    } catch (err) {
      this.patch({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      this.patch({ busy: false });
    }
  }

  async setPerspective(perspective: MergePerspective): Promise<unknown> {
    const cli = this.client;
    if (!cli?.setMergePerspective) throw new Error('Client does not support setMergePerspective.');
    this.patch({ busy: true, error: null });
    try {
      const res = await promisifyClientCall((cb) => cli.setMergePerspective!(perspective, cb));
      this.syncFromClient();
      this.workspace?.requestReproject();
      return res;
    } catch (err) {
      this.patch({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      this.patch({ busy: false });
    }
  }

  async finalizeMerge(opts: Record<string, unknown> = {}): Promise<unknown> {
    const cli = this.client;
    if (!cli?.finalizeMerge) throw new Error('Client does not support finalizeMerge.');
    this.patch({ busy: true, error: null });
    try {
      const res = await promisifyClientCall((cb) => cli.finalizeMerge!(opts, cb));
      this.workspace?.clearTransientHighlights();
      this.workspace?.setProtectedMode(false);
      this.patch({ lastFinalized: res, focusedConflictId: null, hoveredCascade: null });
      this.syncFromClient();
      this.workspace?.requestReproject();
      return res;
    } catch (err) {
      this.patch({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      this.patch({ busy: false });
    }
  }

  async close(): Promise<void> {
    const cli = this.client;
    this.patch({ busy: true, error: null });
    try {
      if (cli?.endDiffMerge && cli.isDiffMergeActive?.()) {
        await promisifyClientCall((cb) => cli.endDiffMerge!(cb));
      }
      this.workspace?.clearTransientHighlights();
      this.workspace?.setProtectedMode(false);
      this.patch({ focusedConflictId: null, hoveredCascade: null });
      this.syncFromClient();
      this.workspace?.requestReproject();
    } catch (err) {
      this.patch({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      this.patch({ busy: false });
    }
  }

  inspectCounterpart(conflictId: string): CounterpartInspectContext | null {
    const conflict = this.state.conflicts.find((c) => c.conflictId === conflictId);
    if (!conflict) return null;
    const node = this.client?.getNode(conflict.primaryPath);
    const seen = new Set<string>();
    const counterpartPaths: string[] = [];
    for (const cp of conflict.counterparts ?? []) {
      if (cp.path && cp.path !== conflict.primaryPath && !seen.has(cp.path)) {
        seen.add(cp.path);
        counterpartPaths.push(cp.path);
      }
    }
    for (const p of node?.getConflictingNodeIds?.() ?? []) {
      if (p && p !== conflict.primaryPath && !seen.has(p)) {
        seen.add(p);
        counterpartPaths.push(p);
      }
    }
    const ctx: CounterpartInspectContext = {
      conflict,
      primaryPath: conflict.primaryPath,
      counterpartPaths,
    };
    this.onInspectCounterpart?.(ctx);
    return ctx;
  }

  private applyFocusHighlights(conflict: ConflictInfo): void {
    const highlights: Record<string, HighlightChannel> = {
      [conflict.primaryPath]: 'conflicted',
    };
    for (const cp of conflict.counterparts ?? []) {
      if (cp.path && cp.path !== conflict.primaryPath) {
        highlights[cp.path] = 'focus';
      }
    }
    this.workspace?.setTransientHighlights(highlights);
  }

  private patch(p: Partial<MergeWorkbenchState>): void {
    this.state = { ...this.state, ...p };
    for (const l of this.listeners) l(this.state);
  }
}

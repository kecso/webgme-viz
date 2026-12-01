import {
  TERRITORY_EVENT_COMPLETE,
  TERRITORY_EVENT_INCOMPLETE,
  TERRITORY_EVENT_LOAD,
  TERRITORY_EVENT_UNLOAD,
  TERRITORY_EVENT_UPDATE,
  type GmeClientLike,
  type TerritoryEvent,
  type TerritoryPatterns,
  type TerritoryRule,
  type TerritorySetsRule,
} from './gme-client.js';
import type { INodeScope, IShapePatternContributor, ScopeContext } from './scope.js';

export type TerritoryStatus = 'idle' | 'loading' | 'ready';

export interface TerritoryUpdatePayload {
  status: TerritoryStatus;
  loadedIds: ReadonlySet<string>;
  changedIds: ReadonlySet<string>;
  unloadedIds: ReadonlySet<string>;
  isInitialLoad: boolean;
}

export interface TerritoryControllerOptions {
  maxExpansionDepth?: number;
  shapeContributor?: IShapePatternContributor;
  onStatusChange?: (status: TerritoryStatus) => void;
  onBatchReady: (payload: TerritoryUpdatePayload) => void;
}

function cloneSetsRule(sets?: TerritorySetsRule): TerritorySetsRule | undefined {
  if (typeof sets === 'number') return sets;
  if (sets && typeof sets === 'object') return { ...sets };
  return undefined;
}

function cloneRule(rule: TerritoryRule): TerritoryRule {
  const clonedSets = cloneSetsRule(rule.sets);
  return clonedSets !== undefined ? { ...rule, sets: clonedSets } : { ...rule };
}

function mergeSetsRule(
  a?: TerritorySetsRule,
  b?: TerritorySetsRule,
): TerritorySetsRule | undefined {
  if (a === undefined) return cloneSetsRule(b);
  if (b === undefined) return cloneSetsRule(a);
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.max(a, b);
  }
  if (typeof a === 'number' && typeof b === 'object') {
    return Math.max(a, ...Object.values(b));
  }
  if (typeof a === 'object' && typeof b === 'number') {
    return Math.max(b, ...Object.values(a));
  }
  const merged: Record<string, number> = { ...(a as Record<string, number>) };
  for (const [setName, depth] of Object.entries(b as Record<string, number>)) {
    const prev = merged[setName];
    merged[setName] = prev === undefined ? depth : Math.max(prev, depth);
  }
  return merged;
}

function sortPlainValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortPlainValue);
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = sortPlainValue(obj[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Merges two WebGME territory pattern maps, taking the maximum `children` depth
 * and `sets` depths when both maps reference the same node ID.
 */
export function mergeTerritoryPatterns(
  base: TerritoryPatterns,
  extra?: TerritoryPatterns,
): TerritoryPatterns {
  const merged: TerritoryPatterns = {};
  for (const [id, rule] of Object.entries(base)) {
    merged[id] = cloneRule(rule);
  }
  if (!extra) return merged;
  for (const [id, rule] of Object.entries(extra)) {
    const existing = merged[id];
    if (!existing) {
      merged[id] = cloneRule(rule);
    } else {
      const mergedSets = mergeSetsRule(existing.sets, rule.sets);
      const nextRule: TerritoryRule = {
        ...existing,
        ...rule,
        children: Math.max(existing.children ?? 0, rule.children ?? 0),
      };
      if (mergedSets !== undefined) {
        nextRule.sets = mergedSets;
      } else {
        delete nextRule.sets;
      }
      merged[id] = nextRule;
    }
  }
  return merged;
}

function canonicalizePatterns(patterns: TerritoryPatterns): string {
  return JSON.stringify(sortPlainValue(patterns));
}

/**
 * Visualizer-owned WebGME Territory Lifecycle Manager.
 *
 * Responsibilities:
 * - Registers/unregisters UI listener with `gme-client` (`addUI` / `removeUI`)
 * - Evaluates plugged-in `INodeScope.resolvePatterns()` + optional shape extra patterns
 * - Performs canonical deep-diff and schedules multi-stage `updateTerritory()` via
 *   microtask (never re-entering `gme-client`'s synchronous callback stack)
 * - Guards against expansion cycles (`maxExpansionDepth`)
 * - Holds initial projection until `TERRITORY_EVENT_COMPLETE` and pattern stabilization
 */
export class TerritoryController {
  private territoryId: string | null = null;
  private activePatternsKey = '';
  private activePatterns: TerritoryPatterns = {};
  private loadedIds = new Set<string>();
  private status: TerritoryStatus = 'idle';
  private isInitialLoad = true;
  private expansionDepth = 0;
  private pendingUpdateScheduled = false;
  private destroyed = false;

  private scope: INodeScope;
  private context: ScopeContext;
  private shapeContributor?: IShapePatternContributor;
  private readonly maxExpansionDepth: number;
  private readonly onStatusChange?: (status: TerritoryStatus) => void;
  private readonly onBatchReady: (payload: TerritoryUpdatePayload) => void;

  constructor(
    private readonly client: GmeClientLike,
    scope: INodeScope,
    initialContext: ScopeContext,
    options: TerritoryControllerOptions,
  ) {
    this.scope = scope;
    this.context = { ...initialContext };
    this.shapeContributor = options.shapeContributor;
    this.maxExpansionDepth = options.maxExpansionDepth ?? 6;
    this.onStatusChange = options.onStatusChange;
    this.onBatchReady = options.onBatchReady;
  }

  getStatus(): TerritoryStatus {
    return this.status;
  }

  getLoadedIds(): ReadonlySet<string> {
    return this.loadedIds;
  }

  getActivePatterns(): TerritoryPatterns {
    return this.activePatterns;
  }

  start(): void {
    if (this.destroyed || this.territoryId !== null) return;
    this.territoryId = this.client.addUI(this, (events) => {
      this.handleTerritoryEvents(events);
    });
    this.resetAndApplyPatterns();
  }

  setContext(next: Partial<ScopeContext>): void {
    this.context = { ...this.context, ...next };
    if (this.territoryId !== null) {
      this.resetAndApplyPatterns();
    }
  }

  setScope(scope: INodeScope, shapeContributor?: IShapePatternContributor): void {
    this.scope = scope;
    this.shapeContributor = shapeContributor;
    if (this.territoryId !== null) {
      this.resetAndApplyPatterns();
    }
  }

  refreshPatterns(): void {
    if (this.territoryId === null || this.destroyed) return;
    this.evaluateAndMaybeUpdatePatterns();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.territoryId !== null) {
      this.client.removeUI(this.territoryId);
      this.territoryId = null;
    }
    this.loadedIds.clear();
    this.activePatterns = {};
    this.activePatternsKey = '';
    this.setStatus('idle');
  }

  private setStatus(next: TerritoryStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.onStatusChange?.(next);
  }

  private resetAndApplyPatterns(): void {
    this.isInitialLoad = true;
    this.expansionDepth = 0;
    this.activePatterns = {};
    this.activePatternsKey = '';
    this.loadedIds.clear();

    const patterns = this.computeMergedPatterns();
    const key = canonicalizePatterns(patterns);
    this.activePatterns = patterns;
    this.activePatternsKey = key;

    if (Object.keys(patterns).length === 0) {
      this.setStatus('ready');
      this.onBatchReady({
        status: 'ready',
        loadedIds: new Set(),
        changedIds: new Set(),
        unloadedIds: new Set(),
        isInitialLoad: true,
      });
      this.isInitialLoad = false;
      return;
    }

    this.setStatus('loading');
    if (this.territoryId !== null) {
      this.client.updateTerritory(this.territoryId, patterns);
    }
  }

  private computeMergedPatterns(): TerritoryPatterns {
    const scopePatterns = this.scope.resolvePatterns(this.context, this.client);
    const shapeExtra = this.shapeContributor?.getExtraPatterns(this.loadedIds, this.client);
    return mergeTerritoryPatterns(scopePatterns, shapeExtra);
  }

  private evaluateAndMaybeUpdatePatterns(): boolean {
    if (this.territoryId === null || this.destroyed) return false;
    if (this.expansionDepth >= this.maxExpansionDepth) return false;

    const nextPatterns = this.computeMergedPatterns();
    const nextKey = canonicalizePatterns(nextPatterns);
    if (nextKey === this.activePatternsKey) {
      return false;
    }

    this.activePatterns = nextPatterns;
    this.activePatternsKey = nextKey;
    this.expansionDepth += 1;

    // Schedule updateTerritory on a microtask so we never re-enter gme-client synchronously
    if (!this.pendingUpdateScheduled) {
      this.pendingUpdateScheduled = true;
      queueMicrotask(() => {
        this.pendingUpdateScheduled = false;
        if (this.destroyed || this.territoryId === null) return;
        this.client.updateTerritory(this.territoryId, this.activePatterns);
      });
    }
    return true;
  }

  private handleTerritoryEvents(events: TerritoryEvent[]): void {
    if (this.destroyed || !events || events.length === 0) return;

    const changedIds = new Set<string>();
    const unloadedIds = new Set<string>();
    let sawComplete = false;
    let sawIncomplete = false;

    for (const ev of events) {
      if (ev.etype === TERRITORY_EVENT_COMPLETE) {
        sawComplete = true;
      } else if (ev.etype === TERRITORY_EVENT_INCOMPLETE) {
        sawIncomplete = true;
      } else if (ev.etype === TERRITORY_EVENT_LOAD || ev.etype === TERRITORY_EVENT_UPDATE) {
        if (ev.eid !== null) {
          this.loadedIds.add(ev.eid);
          changedIds.add(ev.eid);
        }
      } else if (ev.etype === TERRITORY_EVENT_UNLOAD) {
        if (ev.eid !== null) {
          this.loadedIds.delete(ev.eid);
          unloadedIds.add(ev.eid);
        }
      }
    }

    // Check if newly loaded nodes trigger Stage-2+ pattern expansion
    const expanded = this.evaluateAndMaybeUpdatePatterns();
    if (expanded) {
      if (this.isInitialLoad) {
        this.setStatus('loading');
        return; // Wait for expanded patterns to finish loading before first render/route
      }
    }

    if (sawIncomplete && this.isInitialLoad) {
      this.setStatus('loading');
      return;
    }

    // Reset expansion depth once patterns have stabilized
    if (!expanded) {
      this.expansionDepth = 0;
    }

    if (this.isInitialLoad && !sawComplete && changedIds.size === 0 && unloadedIds.size === 0) {
      return;
    }

    this.setStatus('ready');
    const wasInitial = this.isInitialLoad;
    if (sawComplete || !sawIncomplete) {
      this.isInitialLoad = false;
    }

    this.onBatchReady({
      status: 'ready',
      loadedIds: new Set(this.loadedIds),
      changedIds,
      unloadedIds,
      isInitialLoad: wasInitial,
    });
  }
}

import {
  DiagramEngine,
  type ActiveDropFeedback,
  type ConnectionDraftState,
  type ConnectionTypeChoice,
  type DiagramEngineOptions,
  type DiagramIntent,
  type DropActionDescriptor,
  type DropTarget,
  type EndpointRef,
  type HighlightChannel,
  type NodeDragMode,
  type Point,
  type SceneBadge,
  type SceneDiffStatus,
  type SceneEdge,
  type SceneNode,
  type Size,
  type WebGmeDragPayload,
} from '@webgme-viz/diagram-core';
import {
  OrthogonalManhattanRouter,
  OrthogonalVisibilityRouter,
  packLayoutSnapshot,
  packRoutingSnapshot,
  unpackRoutingResult,
  type ILayoutEngine,
  type IRouteEngine,
  type LayoutOptions,
} from '@webgme-viz/routing-core';
import type { ConflictInfo, DiffMergeAttribution, GmeClientLike, GmeNodeLike, MergeChoice } from './gme-client.js';
import type {
  FlavorActionDescriptor,
  FlavorActionSurface,
  FlavorActionTarget,
  FlavorModalHandler,
  FlavorModalRequest,
  INodeScope,
  IShapePatternContributor,
  ScopeContext,
  VisualizationFlavor,
} from './scope.js';
import { TerritoryController, type TerritoryStatus } from './territory.js';

/**
 * How a merge shows which side changed an element: a class (`side-mine`, `side-theirs`,
 * `side-both`, `is-dropped`) the canvas colours. The colour is the notation; no badge names the side.
 */
function sideAnnotation(
  attribution: DiffMergeAttribution | null | undefined,
): { classes: string[]; dropped: boolean } | null {
  const sides = (attribution?.sides ?? []).filter((x) => x === 'mine' || x === 'theirs');
  if (sides.length === 0) return null;
  const both = sides.length > 1;
  const side = both ? 'both' : sides[0]!;
  const classes = [`side-${side}`];
  const dropped = Boolean(attribution?.dropped);
  if (dropped) classes.push('is-dropped');
  return { classes, dropped };
}

export interface WebGMEVisualizerOptions {
  client: GmeClientLike;
  flavor: VisualizationFlavor;
  initialContext?: Partial<ScopeContext>;
  /** Settled router (defaults to flavor.defaultRouter or MIT OrthogonalVisibilityRouter) */
  router?: IRouteEngine;
  /** Fast router used during live drag frames (defaults to OrthogonalManhattanRouter) */
  dragPreviewRouter?: IRouteEngine;
  /** Optional pluggable layout engine (defaults to flavor.defaultLayout) */
  layoutEngine?: ILayoutEngine;
  layoutOptions?: LayoutOptions;
  /** Explicit override for on-diagram node drag mode ('live' | 'ghost' | 'disabled') */
  nodeDragMode?: NodeDragMode;
  engineOptions?: DiagramEngineOptions;
  onStatusChange?: (status: TerritoryStatus) => void;
  onRouteMetrics?: (metrics: { routerId: string; epoch: number; durationMs: number; edgeCount: number }) => void;
  onLayoutMetrics?: (metrics: { layoutId: string; epoch: number; durationMs: number; nodeCount: number }) => void;
}

/**
 * Unified WebGME Visualizer orchestrating:
 *  - Visualizer-owned `TerritoryController` (gme-client communication & pattern expansion)
 *  - Pluggable `INodeScope` / `VisualizationFlavor` (ModelEditor, MetaEditor, or custom)
 *  - Headless `DiagramEngine` (scene, selection, highlights, connection drafts, DnD)
 *  - Two-tier pluggable `IRouteEngine` (fast drag preview + full settled visibility/WASM router)
 *  - Pluggable `ILayoutEngine` (built-in Grid/Layered/Tree/Force or Worker/ELK plugins)
 */
export class WebGMEVisualizer {
  public readonly engine: DiagramEngine;
  public readonly territory: TerritoryController;

  private flavor: VisualizationFlavor;
  private context: ScopeContext;
  private router: IRouteEngine;
  private dragPreviewRouter: IRouteEngine;
  private layoutEngine: ILayoutEngine | null;
  private layoutOptions: LayoutOptions | undefined;
  private nodeDragModeOverride: NodeDragMode | null;
  private protectedMode = false;
  private defaultModalHandler: FlavorModalHandler | null = null;
  private routeEpoch = 0;
  private routeAbort: AbortController | null = null;
  private layoutEpoch = 0;
  private layoutAbort: AbortController | null = null;
  private pendingScene: { nodes: SceneNode[]; edges: SceneEdge[] } | null = null;
  private readonly unsubIntent: () => void;
  private readonly onRouteMetrics?: WebGMEVisualizerOptions['onRouteMetrics'];
  private readonly onLayoutMetrics?: WebGMEVisualizerOptions['onLayoutMetrics'];

  constructor(private readonly options: WebGMEVisualizerOptions) {
    this.flavor = options.flavor;
    this.context = {
      activeObjectId: options.initialContext?.activeObjectId ?? null,
      activeTabId: options.initialContext?.activeTabId ?? null,
      libraryRootId: options.initialContext?.libraryRootId ?? null,
      filterState: options.initialContext?.filterState,
    };
    this.router = options.router ?? options.flavor.defaultRouter ?? new OrthogonalVisibilityRouter();
    this.dragPreviewRouter = options.dragPreviewRouter ?? new OrthogonalManhattanRouter();
    this.layoutEngine = options.layoutEngine ?? options.flavor.defaultLayout ?? null;
    this.layoutOptions = options.layoutOptions ?? options.flavor.defaultLayoutOptions;
    this.nodeDragModeOverride = options.nodeDragMode ?? null;
    this.onRouteMetrics = options.onRouteMetrics;
    this.onLayoutMetrics = options.onLayoutMetrics;

    this.engine = new DiagramEngine(options.engineOptions);
    this.territory = new TerritoryController(options.client, this.flavor.scope, this.context, {
      shapeContributor: this.flavor.shapeContributor,
      onStatusChange: options.onStatusChange,
      onBatchReady: (batch) => {
        void this.projectAndRoute(batch.loadedIds);
      },
    });

    this.unsubIntent = this.engine.on('intent', (intent) => {
      void this.handleIntent(intent);
    });
  }

  start(): void {
    this.territory.start();
  }

  getClient(): GmeClientLike {
    return this.options.client;
  }

  getFlavor(): VisualizationFlavor {
    return this.flavor;
  }

  getContext(): ScopeContext {
    return { ...this.context };
  }

  setContext(next: Partial<ScopeContext>): void {
    this.context = { ...this.context, ...next };
    this.territory.setContext(this.context);
  }

  setFlavor(flavor: VisualizationFlavor): void {
    this.flavor = flavor;
    if (!this.options.layoutEngine) {
      this.layoutEngine = flavor.defaultLayout ?? null;
    }
    if (!this.options.layoutOptions) {
      this.layoutOptions = flavor.defaultLayoutOptions;
    }
    this.territory.setScope(flavor.scope, flavor.shapeContributor);
  }

  setScope(scope: INodeScope, shapeContributor?: IShapePatternContributor): void {
    this.flavor = { ...this.flavor, scope, shapeContributor };
    this.territory.setScope(scope, shapeContributor);
  }

  setRouter(router: IRouteEngine): void {
    this.routeAbort?.abort();
    this.router = router;
    void this.rerouteCurrentScene();
  }

  setDragPreviewRouter(router: IRouteEngine): void {
    this.dragPreviewRouter = router;
  }

  setLayoutEngine(engine: ILayoutEngine | null, options?: LayoutOptions): void {
    this.layoutAbort?.abort();
    this.layoutEngine = engine;
    if (options !== undefined) this.layoutOptions = options;
  }

  getLayoutEngine(): ILayoutEngine | null {
    return this.layoutEngine;
  }

  setNodeDragMode(mode: NodeDragMode | null): void {
    this.nodeDragModeOverride = mode;
  }

  setProtectedMode(active: boolean): void {
    this.protectedMode = active;
    const clientReadOnly =
      Boolean(this.options.client.isProjectReadOnly?.()) ||
      Boolean(this.options.client.isCommitReadOnly?.()) ||
      Boolean(this.options.client.isDiffMergeActive?.());
    this.engine.readOnly = this.protectedMode || clientReadOnly;
  }

  setTransientHighlights(highlights: Readonly<Record<string, HighlightChannel>>): void {
    this.engine.setTransientHighlights(highlights);
  }

  reproject(): Promise<void> {
    return this.projectAndRoute(this.territory.getLoadedIds());
  }

  focusNode(nodeId: string, viewportSize: Size = { w: 800, h: 600 }, padding = 64): boolean {
    const node = this.engine.getNode(nodeId);
    if (!node) return false;
    this.engine.focusRect({ x: node.x, y: node.y, w: node.w, h: node.h }, viewportSize, padding);
    return true;
  }

  /**
   * Zooms to the given nodes (those present in the scene) with `margin` world units around them, so
   * what they touch stays in view; never below `minScale`, so a large diagram is not shrunk to nothing.
   * Returns false when none of the nodes is in the scene.
   */
  fitToNodes(
    nodeIds: readonly string[],
    viewportSize: Size = { w: 800, h: 600 },
    padding = 40,
    options?: { margin?: number; minScale?: number; maxScale?: number },
  ): boolean {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const id of nodeIds) {
      const n = this.engine.getNode(id);
      if (!n) continue;
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    }
    if (!Number.isFinite(minX)) return false;
    const margin = options?.margin ?? 120;
    const bounds = { x: minX - margin, y: minY - margin, w: maxX - minX + margin * 2, h: maxY - minY + margin * 2 };
    const vp = this.engine.fitToBounds(bounds, viewportSize, padding);
    const minScale = options?.minScale ?? 0;
    const maxScale = options?.maxScale ?? Infinity;
    const clamped = vp.scale < minScale ? minScale : vp.scale > maxScale ? maxScale : null;
    if (clamped !== null) {
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      this.engine.setViewport({
        scale: clamped,
        tx: viewportSize.w / 2 - cx * clamped,
        ty: viewportSize.h / 2 - cy * clamped,
      });
    }
    return true;
  }

  fitToContent(
    viewportSize: Size = { w: 800, h: 600 },
    padding = 40,
    options?: { respectZoomLock?: boolean },
  ): boolean {
    const nodes = this.engine.getNodes();
    if (nodes.length === 0) return false;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x + n.w > maxX) maxX = n.x + n.w;
      if (n.y + n.h > maxY) maxY = n.y + n.h;
    }
    this.engine.fitToBounds(
      { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
      viewportSize,
      padding,
      options,
    );
    return true;
  }

  getNodeDragMode(): NodeDragMode {
    if (this.nodeDragModeOverride) return this.nodeDragModeOverride;
    const mode = this.flavor.capabilities.nodeDragMode ?? 'live';
    const threshold = this.flavor.capabilities.ghostDragNodeThreshold;
    if (mode === 'live' && threshold !== undefined && this.engine.getNodes().length >= threshold) {
      return 'ghost';
    }
    return mode;
  }

  // ---- Meta-Aware Helper Delegations ----

  startConnectionFrom(
    source: EndpointRef,
    cursorWorld: Point,
    edgeKind?: string,
  ): ConnectionDraftState {
    const scope = this.flavor.scope;
    return this.engine.beginConnectionDraft(source, cursorWorld, {
      edgeKind,
      filterTargets: scope.filterValidConnectionTargets
        ? (src, candidates, kind) =>
            scope.filterValidConnectionTargets!(src, candidates, this.context, this.options.client, kind)
        : undefined,
    });
  }

  startReconnect(edgeId: string, end: 'src' | 'dst', cursorWorld: Point): ConnectionDraftState | null {
    const scope = this.flavor.scope;
    return this.engine.beginReconnectDraft(
      edgeId,
      end,
      cursorWorld,
      scope.filterValidReconnectionTargets
        ? (id, whichEnd, candidates) =>
            scope.filterValidReconnectionTargets!(id, whichEnd, candidates, this.context, this.options.client)
        : undefined,
    );
  }

  getPossibleConnectionTypes(source: EndpointRef, target: EndpointRef): ConnectionTypeChoice[] {
    return (
      this.flavor.scope.getPossibleConnectionTypes?.(
        source,
        target,
        this.context,
        this.options.client,
      ) ?? []
    );
  }

  evaluateDrop(payload: WebGmeDragPayload, target: DropTarget): ActiveDropFeedback {
    const scope = this.flavor.scope;
    return this.engine.evaluateExternalDrop(payload, target, (p, t) =>
      scope.queryDropActions ? scope.queryDropActions(p, t, this.context, this.options.client) : [],
    );
  }

  async executeDrop(
    action: DropActionDescriptor,
    payload: WebGmeDragPayload,
    target: DropTarget,
  ): Promise<void> {
    this.engine.clearExternalDropFeedback();
    await this.flavor.scope.executeDropAction?.(
      action,
      payload,
      target,
      this.context,
      this.options.client,
    );
  }

  search(query: string): string[] {
    const scope = this.flavor.scope;
    return this.engine.search(
      query,
      scope.searchNode ? (node, q) => scope.searchNode!(node, q, this.options.client) : undefined,
    );
  }

  canDragNode(nodeId: string): boolean {
    if (this.engine.readOnly || this.getNodeDragMode() === 'disabled') return false;
    return this.flavor.scope.canDragNode
      ? this.flavor.scope.canDragNode(nodeId, this.context, this.options.client)
      : true;
  }

  canCopyNode(nodeId: string): boolean {
    if (!this.flavor.capabilities.allowDragCopy) return false;
    return this.flavor.scope.canCopyNode
      ? this.flavor.scope.canCopyNode(nodeId, this.context, this.options.client)
      : true;
  }

  // ---- Internal Projection, Layout & Routing ----

  private enrichDiffAnnotations(nodes: SceneNode[], edges: SceneEdge[]): void {
    const client = this.options.client;
    if (!client.isDiffMergeActive?.()) return;

    // Where the conflict is in the list ("2/5") and, in the tooltip, its kind; the explanation is in the list.
    // A conflict that has its choice is quiet and says which side was picked.
    const choiceOf = (c: ConflictInfo): MergeChoice | null => c.choice ?? c.currentChoice ?? null;
    const choiceWords = (choices: readonly MergeChoice[]): string =>
      [...new Set(choices)].map((x) => (x === 'none' ? 'neither' : x)).join(', ');
    const decidedNote = (choices: readonly MergeChoice[]): string => `Decided: keep ${choiceWords(choices)}.`;
    // What the conflict is about, in a line (the explanation is in the list).
    const said = (c: ConflictInfo): string => {
      const t = String(c.summary ?? '').replace(/\s+/g, ' ').trim();
      return t ? `: ${t.length > 90 ? `${t.slice(0, 89)}…` : t}` : '';
    };
    const conflictBadge = (conflicts: readonly ConflictInfo[]): SceneBadge => {
      const placed = conflicts.filter((c) => c.position !== undefined);
      const choices = conflicts.map(choiceOf);
      const decided = conflicts.length > 0 && choices.every(Boolean);
      const note = decided ? `\n${decidedNote(choices as MergeChoice[])}` : '';
      const tone = decided ? ('muted' as const) : ('danger' as const);
      if (placed.length === 0) {
        const kinds = conflicts.map((c) => c.kind).filter(Boolean);
        return { text: '!', tone, title: (kinds.length > 0 ? `Conflict · ${kinds.join(', ')}` : 'Conflicted') + note };
      }
      const at = [...new Set(placed.map((c) => c.position as number))].sort((x, y) => x - y);
      return {
        text: `!${at.join(',')}/${placed[0]!.total ?? '?'}`,
        tone,
        title: placed.map((c) => `Conflict ${c.position}/${c.total ?? '?'} · ${c.kind}${said(c)}`).join('\n') + note,
      };
    };
    // The conflicts of an element: the flavor's (which counts a mirror's) else the client's own.
    const conflictsOf = (node: SceneNode, g: GmeNodeLike): readonly ConflictInfo[] => {
      const own = node.data?.conflicts;
      return Array.isArray(own) && own.length > 0 ? (own as ConflictInfo[]) : (g.getConflicts?.() ?? []);
    };
    const statusBadge = (status: SceneDiffStatus, conflicts: readonly ConflictInfo[]): SceneBadge | null => {
      switch (status) {
        case 'added':
          return { text: '+', tone: 'success', title: 'Added' };
        case 'modified':
          return { text: '~', tone: 'info', title: 'Modified' };
        case 'deleted':
          return { text: '-', tone: 'danger', title: 'Deleted (ghost)' };
        case 'moved':
          return { text: 'M', tone: 'accent', title: 'Moved' };
        case 'conflicted':
          return conflictBadge(conflicts);
        case 'soft-warning':
          return { text: '!', tone: 'warning', title: 'Soft warning' };
        default:
          return null;
      }
    };

    // Conflicts inside this element: loud, and a button that goes to the element each one is on.
    const descendantBadge = (n: number, decided = 0, choices: readonly MergeChoice[] = []): SceneBadge => {
      // Every one has a choice: quiet, and still a button to go and look.
      if (n > 0 && decided >= n) {
        return {
          text: `▼${n}`,
          tone: 'muted',
          action: 'diff:descendants',
          title: `${n} conflict(s) inside, all decided. ${decidedNote(choices)} Click to go to the element.`,
        };
      }
      const left = n - decided;
      return {
        text: `▼${left}`,
        tone: 'alert',
        strong: true,
        action: 'diff:descendants',
        title:
          `${left} conflict(s) inside${decided > 0 ? ` still to decide (${decided} of ${n} decided)` : ''}. ` +
          'Click to go to the element; click again for the next.',
      };
    };
    // The opposing edit(s) of the conflict this element is in: a button that goes there (on this diagram a selection).
    // "Inside" is only said where going into the element opens a diagram that shows it.
    const g_hasDeeper = (g: GmeNodeLike): boolean => g.hasDeeperDiagram?.() !== false;
    const opposingBadge = (g: GmeNodeLike, selfId: string): SceneBadge | null => {
      // Operations when the client counts them (a connection with its ends is one), else the elements that oppose.
      const n = g.getOpposingCount?.() ?? (g.getOpposingEdits?.() ?? []).filter((id) => id !== selfId).length;
      if (n <= 0) return null;
      const decision = g.getOpposingDecision?.();
      if (decision?.decided) {
        return {
          text: `⇄${n}`,
          tone: 'muted',
          action: 'diff:opposing',
          title: `${n} opposing edit(s). ${decidedNote(decision.choices)} Click to go there.`,
        };
      }
      return { text: `⇄${n}`, tone: 'both', strong: true, action: 'diff:opposing', title: `${n} opposing edit(s). Click to go there.` };
    };

    // The conflicts an element holds (its ports, its attributes) that no diagram below it shows: they are on its box, so
    // the box says so, one badge that lists them all. Where going inside opens a diagram, the badge of the conflicts inside does.
    const heldHere = (g: GmeNodeLike): readonly ConflictInfo[] => {
      const summary = g.getSubtreeDiffSummary?.();
      if (!summary || summary.descendantConflicts <= 0 || g_hasDeeper(g)) return [];
      return (g.getHeldConflicts?.() ?? []).filter((c) => c.position !== undefined || c.kind);
    };
    const byConflict = (a: readonly ConflictInfo[], b: readonly ConflictInfo[]): ConflictInfo[] => {
      const out = new Map<string, ConflictInfo>();
      for (const c of [...a, ...b]) if (!out.has(c.conflictId)) out.set(c.conflictId, c);
      return [...out.values()].sort((x, y) => (x.position ?? 0) - (y.position ?? 0));
    };

    for (const node of nodes) {
      const gmeNode = client.getNode(node.id);
      if (!gmeNode) continue;
      // The flavor's status counts a mirror of the element (a usage whose type changed), the client's own does not.
      const status = node.status ?? gmeNode.getDiffStatus?.();
      if (gmeNode.isGhost?.() && node.ghost === undefined) {
        node.ghost = true;
        node.opacity = node.opacity ?? 0.55;
      }
      if (status && status !== 'unchanged') {
        if (!node.status) node.status = status;
        if (node.ghost === undefined && status === 'deleted') {
          node.ghost = true;
          node.opacity = node.opacity ?? 0.55;
        }
        const badges: SceneBadge[] = [...(node.badges ?? [])];
        const own = conflictsOf(node, gmeNode);
        const held = heldHere(gmeNode);
        // One "!" per element, listing every conflict it is in or holds.
        const all = status === 'conflicted' || held.length > 0 ? byConflict(own, held) : own;
        const sb = status === 'conflicted' || held.length === 0 ? statusBadge(status, all) : null;
        const flavorAt = status === 'conflicted' ? badges.findIndex((b) => b.text.startsWith('!') && (b.tone === 'danger' || b.tone === 'muted')) : -1;
        if (flavorAt >= 0) {
          // A flavor that put a conflict badge on the element itself keeps it, with the held conflicts added to it.
          if (held.some((c) => !own.some((o) => o.conflictId === c.conflictId))) badges[flavorAt] = conflictBadge(all);
        } else if (sb && !badges.some((b) => b.text === sb.text && b.tone === sb.tone)) {
          badges.push(sb);
        } else if (!sb && held.length > 0) {
          // Changed in some other way (modified, added...), and holding conflicts: its status badge, and the conflicts.
          const st = statusBadge(status, own);
          if (st && !badges.some((b) => b.text === st.text && b.tone === st.tone)) badges.push(st);
          badges.push(conflictBadge(held as ConflictInfo[]));
        }
        const summary = gmeNode.getSubtreeDiffSummary?.();
        if (summary && summary.descendantConflicts > 0 && g_hasDeeper(gmeNode)) {
          badges.push(descendantBadge(summary.descendantConflicts, summary.decidedConflicts, summary.decidedChoices));
        }
        const opposing = opposingBadge(gmeNode, node.id);
        if (opposing) badges.push(opposing);
        const moveInfo = gmeNode.getMoveInfo?.();
        if (moveInfo && status !== 'moved') {
          badges.push({ text: 'M', tone: 'accent', title: `Moved from ${moveInfo.pathBefore ?? '?'}` });
        }
        const attribution = sideAnnotation(gmeNode.getDiffAttribution?.());
        if (attribution) {
          node.cssClass = [node.cssClass, ...attribution.classes].filter(Boolean).join(' ');
          if (attribution.dropped && node.ghost === undefined) {
            node.ghost = true;
            node.opacity = node.opacity ?? 0.6;
          }
        }
        if (badges.length > 0) node.badges = badges;
      } else {
        const summary = gmeNode.getSubtreeDiffSummary?.();
        const extra: SceneBadge[] = [];
        const held = heldHere(gmeNode);
        if (held.length > 0) extra.push(conflictBadge(held));
        // The same order as on an element with a status: inside, then opposing.
        if (summary && summary.descendantConflicts > 0 && g_hasDeeper(gmeNode)) {
          extra.push(descendantBadge(summary.descendantConflicts, summary.decidedConflicts, summary.decidedChoices));
        }
        const opposing = opposingBadge(gmeNode, node.id);
        if (opposing) extra.push(opposing);
        if (extra.length > 0) node.badges = [...(node.badges ?? []), ...extra];
      }
    }

    for (const edge of edges) {
      const gmeNode = client.getNode(edge.id);
      if (!gmeNode) continue;
      const status = gmeNode.getDiffStatus?.();
      if (gmeNode.isGhost?.() && edge.ghost === undefined) {
        edge.ghost = true;
        edge.opacity = edge.opacity ?? 0.5;
      }
      if (status && status !== 'unchanged') {
        if (!edge.status) edge.status = status;
        if (edge.ghost === undefined && status === 'deleted') {
          edge.ghost = true;
          edge.opacity = edge.opacity ?? 0.5;
        }
        const attribution = sideAnnotation(gmeNode.getDiffAttribution?.());
        if (attribution) {
          edge.cssClass = [edge.cssClass, ...attribution.classes].filter(Boolean).join(' ');
          if (attribution.dropped && edge.ghost === undefined) {
            edge.ghost = true;
            edge.opacity = edge.opacity ?? 0.6;
          }
        }
      }
    }
  }

  private async projectAndRoute(loadedIds: ReadonlySet<string>): Promise<void> {
    const projected = this.flavor.scope.project(this.context, this.options.client, loadedIds);
    const clientReadOnly =
      Boolean(this.options.client.isProjectReadOnly?.()) ||
      Boolean(this.options.client.isCommitReadOnly?.()) ||
      Boolean(this.options.client.isDiffMergeActive?.());
    this.engine.readOnly = Boolean(projected.readOnly) || clientReadOnly || this.protectedMode;

    this.enrichDiffAnnotations(projected.nodes, projected.edges);

    if (projected.tabs) {
      this.engine.setTabs(projected.tabs, projected.activeTabId);
    }

    if (this.flavor.autoLayout && this.layoutEngine && projected.nodes.length > 0) {
      // Hold uncommitted scene so an immediate applyLayout() uses the fresh projection instead of stale engine nodes.
      this.pendingScene = { nodes: projected.nodes, edges: projected.edges };
      await this.runLayoutOnScene(projected.nodes, projected.edges, {
        persist: this.flavor.persistLayout ?? false,
        commitBeforeReturn: true,
      });
    } else {
      this.pendingScene = null;
      this.engine.setScene(projected.nodes, projected.edges);
      await this.rerouteCurrentScene();
    }
  }

  /**
   * Runs the configured `ILayoutEngine` (or an explicitly supplied one) to compute
   * all box positions, updates the scene, optionally persists via `moveNodes`, and
   * applies pre-computed routes or reroutes with the active settled router.
   */
  async applyLayout(
    opts?: LayoutOptions & { engine?: ILayoutEngine; persist?: boolean },
  ): Promise<boolean> {
    if (this.pendingScene) {
      const pending = this.pendingScene;
      return this.runLayoutOnScene(pending.nodes, pending.edges, {
        ...opts,
        commitBeforeReturn: true,
      });
    }
    return this.runLayoutOnScene(this.engine.getNodes(), this.engine.getEdges(), opts);
  }

  private async runLayoutOnScene(
    nodes: SceneNode[],
    edges: SceneEdge[],
    opts?: LayoutOptions & { engine?: ILayoutEngine; persist?: boolean; commitBeforeReturn?: boolean },
  ): Promise<boolean> {
    const engine = opts?.engine ?? this.layoutEngine;
    if (!engine || nodes.length === 0) return false;

    this.layoutAbort?.abort();
    const abort = new AbortController();
    this.layoutAbort = abort;
    const epoch = ++this.layoutEpoch;

    const mergedOptions: LayoutOptions | undefined =
      this.layoutOptions || opts
        ? { ...this.layoutOptions, ...opts }
        : undefined;
    const snapshot = packLayoutSnapshot(epoch, nodes, edges, mergedOptions);

    try {
      const result = await engine.layout(snapshot, abort.signal);
      if (abort.signal.aborted || result.epoch < this.layoutEpoch) return false;

      const moves: Array<{ id: string; x: number; y: number }> = [];
      for (const node of nodes) {
        const pos = result.positions[node.id];
        if (pos) {
          node.x = pos.x;
          node.y = pos.y;
          if (node.data?.isDiagramFrame !== true) {
            moves.push({ id: node.id, x: pos.x, y: pos.y });
          }
        }
        const sz = result.sizes?.[node.id];
        if (sz) {
          node.w = sz.w;
          node.h = sz.h;
        }
        const pMap = result.portPositions?.[node.id];
        if (pMap) {
          for (const port of node.ports) {
            const pUpdate = pMap[port.id];
            if (!pUpdate) continue;
            port.localX = pUpdate.localX;
            port.localY = pUpdate.localY;
            if (pUpdate.angleDeg !== undefined) port.angleDeg = pUpdate.angleDeg;
            if (pUpdate.sideMask !== undefined) port.sideMask = pUpdate.sideMask;
          }
        }
      }

      // Notify canvas listeners of updated positions (or commit initial scene after layout)
      this.pendingScene = null;
      this.engine.setScene(nodes, edges);

      const shouldPersist = opts?.persist ?? this.flavor.persistLayout ?? false;
      if (shouldPersist && !this.engine.readOnly && moves.length > 0) {
        this.engine.dispatchIntent({ type: 'moveNodes', moves });
      }

      this.onLayoutMetrics?.({
        layoutId: engine.id,
        epoch: result.epoch,
        durationMs: result.durationMs ?? 0,
        nodeCount: moves.length,
      });

      if (result.routes && Object.keys(result.routes).length > 0) {
        this.engine.updateEdgeRoutes(new Map(Object.entries(result.routes)));
      } else {
        await this.rerouteCurrentScene();
      }
      return true;
    } catch {
      if (opts?.commitBeforeReturn && !abort.signal.aborted && epoch === this.layoutEpoch) {
        this.pendingScene = null;
        this.engine.setScene(nodes, edges);
        await this.rerouteCurrentScene();
      }
      return false;
    }
  }

  async rerouteCurrentScene(dirtyEdgeIds?: ReadonlySet<string>): Promise<void> {
    await this.rerouteWithEngine(this.router, dirtyEdgeIds);
  }

  /** Fast live-drag preview reroute (uses `dragPreviewRouter`, e.g. OrthogonalManhattanRouter). */
  async rerouteForDrag(dirtyEdgeIds?: ReadonlySet<string>): Promise<void> {
    await this.rerouteWithEngine(this.dragPreviewRouter, dirtyEdgeIds);
  }

  private async rerouteWithEngine(
    engine: IRouteEngine,
    dirtyEdgeIds?: ReadonlySet<string>,
  ): Promise<void> {
    const nodes = this.engine.getNodes();
    const edges = this.engine.getEdges();
    if (edges.length === 0) return;

    this.routeAbort?.abort();
    const abort = new AbortController();
    this.routeAbort = abort;
    const epoch = ++this.routeEpoch;

    const { snapshot, edgeIdByIndex } = packRoutingSnapshot({
      epoch,
      nodes,
      edges,
      dirtyEdgeIds,
    });

    try {
      const result = await engine.route(snapshot, abort.signal);
      if (abort.signal.aborted || result.epoch < this.routeEpoch) return;
      const routes = unpackRoutingResult(result, edgeIdByIndex);
      this.engine.updateEdgeRoutes(routes);
      this.onRouteMetrics?.({
        routerId: engine.id,
        epoch: result.epoch,
        durationMs: result.durationMs ?? 0,
        edgeCount: routes.size,
      });
    } catch {
      // Cancelled / superseded epochs are expected during rapid dragging
    }
  }

  // ---- Declarative Flavor Actions & Modal Hook ----

  /**
   * Registers a fallback modal handler (e.g. `<gme-diagram-canvas>`'s built-in
   * schema form dialog) used whenever the active flavor does not define its own
   * `onModalRequest` override.
   */
  setDefaultModalHandler(handler: FlavorModalHandler | null): void {
    this.defaultModalHandler = handler;
  }

  private resolveActionTarget(opts?: { nodeId?: string; edgeId?: string }): FlavorActionTarget {
    return {
      nodeId: opts?.nodeId,
      edgeId: opts?.edgeId,
      node: opts?.nodeId ? this.engine.getNode(opts.nodeId) : undefined,
      edge: opts?.edgeId ? this.engine.getEdge(opts.edgeId) : undefined,
    };
  }

  private matchesTargetKinds(
    action: FlavorActionDescriptor,
    target: FlavorActionTarget,
  ): boolean {
    if (!action.targetKinds || action.targetKinds.length === 0) return true;
    let kind = target.edge?.kind ?? target.node?.metaType;
    if (kind === undefined && target.nodeId !== undefined) {
      const gmeNode = this.options.client.getNode(target.nodeId);
      const metaId = gmeNode?.getMetaTypeId?.() ?? gmeNode?.getBaseId?.();
      const metaNode = metaId ? this.options.client.getNode(metaId) : null;
      const metaName = metaNode?.getAttribute('name');
      if (typeof metaName === 'string' && metaName) kind = metaName;
    }
    return kind !== undefined && action.targetKinds.includes(kind);
  }

  getActions(
    surface?: FlavorActionSurface,
    targetOpts?: { nodeId?: string; edgeId?: string },
  ): FlavorActionDescriptor[] {
    const all = this.flavor.actions ?? [];
    const target = this.resolveActionTarget(targetOpts);
    return all.filter((a) => {
      if (surface && !a.surfaces.includes(surface)) return false;
      if ((target.nodeId || target.edgeId) && !this.matchesTargetKinds(a, target)) return false;
      if (a.isVisible && !a.isVisible(this.context, this.options.client, target)) return false;
      return true;
    });
  }

  isActionEnabled(
    action: FlavorActionDescriptor,
    targetOpts?: { nodeId?: string; edgeId?: string },
  ): boolean {
    const target = this.resolveActionTarget(targetOpts);
    if ((target.nodeId || target.edgeId) && !this.matchesTargetKinds(action, target)) return false;
    return action.isEnabled ? action.isEnabled(this.context, this.options.client, target) : true;
  }

  resolveActionLabel(
    action: FlavorActionDescriptor,
    targetOpts?: { nodeId?: string; edgeId?: string },
  ): string {
    if (!action.resolveLabel) return action.label;
    return action.resolveLabel(this.context, this.options.client, this.resolveActionTarget(targetOpts));
  }

  async invokeAction(
    actionIdOrSvgTrigger: string,
    opts?: { nodeId?: string; edgeId?: string; payload?: unknown; trigger?: 'action' | 'click' },
  ): Promise<boolean> {
    const actions = this.flavor.actions ?? [];
    const trigger = opts?.trigger ?? 'action';
    const target = this.resolveActionTarget(opts);

    const matched = actions.find((a) => {
      if ((target.nodeId || target.edgeId) && !this.matchesTargetKinds(a, target)) return false;
      if (trigger === 'click') {
        return a.svgClickId === actionIdOrSvgTrigger || a.id === actionIdOrSvgTrigger;
      }
      return (
        a.id === actionIdOrSvgTrigger ||
        a.svgAction === actionIdOrSvgTrigger ||
        (a.svgActionPrefix !== undefined && actionIdOrSvgTrigger.startsWith(a.svgActionPrefix))
      );
    });
    if (!matched) return false;

    if (matched.isVisible && !matched.isVisible(this.context, this.options.client, target)) {
      return false;
    }
    if (matched.isEnabled && !matched.isEnabled(this.context, this.options.client, target)) {
      return false;
    }

    const svgParam =
      matched.svgActionPrefix && actionIdOrSvgTrigger.startsWith(matched.svgActionPrefix)
        ? actionIdOrSvgTrigger.slice(matched.svgActionPrefix.length)
        : undefined;
    const modalHandler = this.flavor.onModalRequest ?? this.defaultModalHandler;

    await matched.run({
      client: this.options.client,
      context: this.getContext(),
      nodeId: target.nodeId,
      edgeId: target.edgeId,
      node: target.node,
      edge: target.edge,
      svgAction: trigger === 'action' ? actionIdOrSvgTrigger : undefined,
      svgParam,
      svgClickId: trigger === 'click' ? actionIdOrSvgTrigger : undefined,
      trigger,
      payload: opts?.payload,
      setContext: (next) => this.setContext(next),
      dispatchIntent: (intent) => this.engine.dispatchIntent(intent),
      hasModalHandler: Boolean(modalHandler),
      requestModal: async (req: FlavorModalRequest) => (modalHandler ? await modalHandler(req) : null),
    });
    return true;
  }

  private async handleIntent(intent: DiagramIntent): Promise<void> {
    if (intent.type === 'selectTab') {
      this.setContext({ activeTabId: intent.tabId });
    }
    if (intent.type === 'nodeAction' && intent.action.startsWith('diff:') && this.options.client.diffBadgeAction) {
      this.options.client.diffBadgeAction(intent.nodeId, intent.action);
      return;
    }
    if (intent.type === 'nodeAction') {
      const handled = await this.invokeAction(intent.action, {
        nodeId: intent.nodeId,
        payload: intent.payload,
        trigger: intent.trigger,
      });
      if (handled) return;
    }
    if (intent.type === 'edgeAction') {
      const handled = await this.invokeAction(intent.action, {
        edgeId: intent.edgeId,
        payload: intent.payload,
        trigger: intent.trigger,
      });
      if (handled) return;
    }
    await this.flavor.scope.applyIntent(intent, this.context, this.options.client);
  }

  destroy(): void {
    this.routeAbort?.abort();
    this.layoutAbort?.abort();
    this.unsubIntent();
    this.territory.destroy();
    this.router.dispose?.();
    this.dragPreviewRouter.dispose?.();
    this.layoutEngine?.dispose?.();
  }
}

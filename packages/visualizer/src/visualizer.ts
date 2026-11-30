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
  type NodeDragMode,
  type Point,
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
import type { GmeClientLike } from './gme-client.js';
import type {
  FlavorActionDescriptor,
  FlavorActionSurface,
  FlavorModalRequest,
  INodeScope,
  IShapePatternContributor,
  ScopeContext,
  VisualizationFlavor,
} from './scope.js';
import { TerritoryController, type TerritoryStatus } from './territory.js';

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
  private routeEpoch = 0;
  private routeAbort: AbortController | null = null;
  private layoutEpoch = 0;
  private layoutAbort: AbortController | null = null;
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
        this.projectAndRoute(batch.loadedIds);
      },
    });

    this.unsubIntent = this.engine.on('intent', (intent) => {
      void this.handleIntent(intent);
    });
  }

  start(): void {
    this.territory.start();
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

  private projectAndRoute(loadedIds: ReadonlySet<string>): void {
    const projected = this.flavor.scope.project(this.context, this.options.client, loadedIds);
    const clientReadOnly =
      Boolean(this.options.client.isProjectReadOnly?.()) ||
      Boolean(this.options.client.isCommitReadOnly?.());
    this.engine.readOnly = Boolean(projected.readOnly) || clientReadOnly;

    if (projected.tabs) {
      this.engine.setTabs(projected.tabs, projected.activeTabId);
    }

    this.engine.setScene(projected.nodes, projected.edges);
    if (this.flavor.autoLayout && this.layoutEngine) {
      void this.applyLayout({ persist: this.flavor.persistLayout ?? false });
    } else {
      void this.rerouteCurrentScene();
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
    const engine = opts?.engine ?? this.layoutEngine;
    const nodes = this.engine.getNodes();
    if (!engine || nodes.length === 0) return false;

    this.layoutAbort?.abort();
    const abort = new AbortController();
    this.layoutAbort = abort;
    const epoch = ++this.layoutEpoch;

    const mergedOptions: LayoutOptions | undefined =
      this.layoutOptions || opts
        ? { ...this.layoutOptions, ...opts }
        : undefined;
    const snapshot = packLayoutSnapshot(epoch, nodes, this.engine.getEdges(), mergedOptions);

    try {
      const result = await engine.layout(snapshot, abort.signal);
      if (abort.signal.aborted || result.epoch < this.layoutEpoch) return false;

      const moves: Array<{ id: string; x: number; y: number }> = [];
      for (const node of nodes) {
        const pos = result.positions[node.id];
        if (pos) {
          node.x = pos.x;
          node.y = pos.y;
          moves.push({ id: node.id, x: pos.x, y: pos.y });
        }
      }

      // Notify canvas listeners of updated positions
      this.engine.setScene(nodes, this.engine.getEdges());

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

  getActions(surface?: FlavorActionSurface): FlavorActionDescriptor[] {
    const all = this.flavor.actions ?? [];
    if (!surface) return [...all];
    return all.filter((a) => a.surfaces.includes(surface));
  }

  async invokeAction(
    actionIdOrSvgAction: string,
    opts?: { nodeId?: string; edgeId?: string; payload?: unknown },
  ): Promise<boolean> {
    const actions = this.flavor.actions ?? [];
    const matched = actions.find(
      (a) =>
        a.id === actionIdOrSvgAction ||
        (a.svgActionPrefix !== undefined && actionIdOrSvgAction.startsWith(a.svgActionPrefix)),
    );
    if (!matched) return false;

    if (
      matched.isEnabled &&
      !matched.isEnabled(this.context, this.options.client, {
        nodeId: opts?.nodeId,
        edgeId: opts?.edgeId,
      })
    ) {
      return false;
    }

    await matched.run({
      client: this.options.client,
      context: this.getContext(),
      nodeId: opts?.nodeId,
      edgeId: opts?.edgeId,
      svgAction: actionIdOrSvgAction,
      payload: opts?.payload,
      setContext: (next) => this.setContext(next),
      requestModal: async (req: FlavorModalRequest) =>
        this.flavor.onModalRequest ? await this.flavor.onModalRequest(req) : null,
    });
    return true;
  }

  private async handleIntent(intent: DiagramIntent): Promise<void> {
    if (intent.type === 'selectTab') {
      this.setContext({ activeTabId: intent.tabId });
    }
    if (intent.type === 'nodeAction') {
      const handled = await this.invokeAction(intent.action, {
        nodeId: intent.nodeId,
        payload: intent.payload,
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
    this.router.dispose();
    this.dragPreviewRouter.dispose();
    this.layoutEngine?.dispose();
  }
}

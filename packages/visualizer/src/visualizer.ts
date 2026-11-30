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
  type Point,
  type WebGmeDragPayload,
} from '@webgme-viz/diagram-core';
import {
  OrthogonalManhattanRouter,
  packRoutingSnapshot,
  unpackRoutingResult,
  type IRouteEngine,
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
  router?: IRouteEngine;
  engineOptions?: DiagramEngineOptions;
  onStatusChange?: (status: TerritoryStatus) => void;
  onRouteMetrics?: (metrics: { routerId: string; epoch: number; durationMs: number; edgeCount: number }) => void;
}

/**
 * Unified WebGME Visualizer orchestrating:
 *  - Visualizer-owned `TerritoryController` (gme-client communication & pattern expansion)
 *  - Pluggable `INodeScope` / `VisualizationFlavor` (ModelEditor, MetaEditor, or custom)
 *  - Headless `DiagramEngine` (scene, selection, highlights, connection drafts, DnD)
 *  - Pluggable `IRouteEngine` (sync micro-routers or Worker/WASM routers with epoch tracking)
 */
export class WebGMEVisualizer {
  public readonly engine: DiagramEngine;
  public readonly territory: TerritoryController;

  private flavor: VisualizationFlavor;
  private context: ScopeContext;
  private router: IRouteEngine;
  private routeEpoch = 0;
  private routeAbort: AbortController | null = null;
  private readonly unsubIntent: () => void;
  private readonly onRouteMetrics?: WebGMEVisualizerOptions['onRouteMetrics'];

  constructor(private readonly options: WebGMEVisualizerOptions) {
    this.flavor = options.flavor;
    this.context = {
      activeObjectId: options.initialContext?.activeObjectId ?? null,
      activeTabId: options.initialContext?.activeTabId ?? null,
      libraryRootId: options.initialContext?.libraryRootId ?? null,
      filterState: options.initialContext?.filterState,
    };
    this.router = options.router ?? new OrthogonalManhattanRouter();
    this.onRouteMetrics = options.onRouteMetrics;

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
    if (this.engine.readOnly) return false;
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

  // ---- Internal Projection & Routing ----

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
    void this.rerouteCurrentScene();
  }

  async rerouteCurrentScene(dirtyEdgeIds?: ReadonlySet<string>): Promise<void> {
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
      const result = await this.router.route(snapshot, abort.signal);
      if (abort.signal.aborted || result.epoch < this.routeEpoch) return;
      const routes = unpackRoutingResult(result, edgeIdByIndex);
      this.engine.updateEdgeRoutes(routes);
      this.onRouteMetrics?.({
        routerId: this.router.id,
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
    this.unsubIntent();
    this.territory.destroy();
    this.router.dispose();
  }
}

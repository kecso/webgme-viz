import type {
  ConnectionTypeChoice,
  DiagramIntent,
  DropActionDescriptor,
  DropTarget,
  EndpointRef,
  SceneEdge,
  SceneNode,
  TabDescriptor,
  WebGmeDragPayload,
} from '@webgme-viz/diagram-core';
import type { GmeClientLike, TerritoryPatterns } from './gme-client.js';

export interface ScopeContext {
  activeObjectId: string | null;
  activeTabId: string | null;
  libraryRootId?: string | null;
  filterState?: Record<string, boolean>;
}

export interface ScopeProjection {
  nodes: SceneNode[];
  edges: SceneEdge[];
  tabs?: TabDescriptor[];
  activeTabId?: string | null;
  readOnly?: boolean;
}

/**
 * Optional hook for dynamic SVG shapes (or decorators) that require extra nodes
 * loaded into the visualizer's territory (e.g., pointer target attributes or
 * deeper descendants), replacing `DecoratorWithPortsBase.getTerritoryQuery()`.
 */
export interface IShapePatternContributor {
  getExtraPatterns(visibleNodeIds: ReadonlySet<string>, client: GmeClientLike): TerritoryPatterns;
}

/**
 * Pluggable Node Scope defining *what* nodes are visualized, *how* they map to
 * scene nodes/edges, *how* mutations apply back to WebGME, and meta-aware
 * interactive helpers (connection target validation, external DnD, search).
 *
 * The visualizer owns the `gme-client` territory lifecycle and invokes these
 * methods cleanly—so custom scopes (ModelEditor, MetaEditor, Crosscut, SetEditor,
 * or domain subgraphs) require zero territory boilerplate.
 */
export interface INodeScope {
  readonly id: string;

  /**
   * Purely computes territory patterns needed given the current context and
   * whatever nodes are currently loaded in `client`.
   *
   * Supports both 1-stage (ModelEditor) and multi-stage reactive expansion
   * (MetaEditor ROOT -> MetaSheet members; Crosscut container -> cross-tree members).
   */
  resolvePatterns(ctx: ScopeContext, client: GmeClientLike): TerritoryPatterns;

  /**
   * Projects loaded territory nodes into normalized SceneNodes and SceneEdges.
   */
  project(
    ctx: ScopeContext,
    client: GmeClientLike,
    loadedIds: ReadonlySet<string>,
  ): ScopeProjection;

  /**
   * Translates canvas interaction intents back into WebGME client mutations.
   */
  applyIntent(
    intent: DiagramIntent,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): Promise<void> | void;

  // ---- Meta-Aware Interactive Helper Hooks ----

  /** Filter valid destination endpoints when starting a new connection from `source`. */
  filterValidConnectionTargets?(
    source: EndpointRef,
    candidates: EndpointRef[],
    ctx: ScopeContext,
    client: GmeClientLike,
    edgeKind?: string,
  ): EndpointRef[];

  /** Filter valid endpoints when dragging an existing connection's src/dst end. */
  filterValidReconnectionTargets?(
    edgeId: string,
    end: 'src' | 'dst',
    candidates: EndpointRef[],
    ctx: ScopeContext,
    client: GmeClientLike,
  ): EndpointRef[];

  /** Return valid connection meta-types between `source` and `target` (for disambiguation). */
  getPossibleConnectionTypes?(
    source: EndpointRef,
    target: EndpointRef,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): ConnectionTypeChoice[];

  /** Evaluate what drop actions are legal when an external widget drags over canvas or a node. */
  queryDropActions?(
    payload: WebGmeDragPayload,
    target: DropTarget,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): DropActionDescriptor[];

  /** Execute a chosen external drop action. */
  executeDropAction?(
    action: DropActionDescriptor,
    payload: WebGmeDragPayload,
    target: DropTarget,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): Promise<void> | void;

  /** Optional guardrails controlling drag/copy per item. */
  canDragNode?(nodeId: string, ctx: ScopeContext, client: GmeClientLike): boolean;
  canCopyNode?(nodeId: string, ctx: ScopeContext, client: GmeClientLike): boolean;
  canCopyEdge?(edgeId: string, ctx: ScopeContext, client: GmeClientLike): boolean;

  /** Optional custom search predicate (e.g. searching MetaCard attribute names). */
  searchNode?(node: SceneNode, normalizedQuery: string, client: GmeClientLike): boolean;
}

export interface FlavorCapabilities {
  allowRotation: boolean;
  connectToConnection: boolean;
  allowDragCopy: boolean;
  editableTabs: boolean;
}

export interface VisualizationFlavor {
  readonly id: string;
  readonly scope: INodeScope;
  readonly capabilities: FlavorCapabilities;
  readonly shapeContributor?: IShapePatternContributor;
}

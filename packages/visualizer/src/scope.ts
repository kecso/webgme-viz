import type {
  ConnectionTypeChoice,
  DiagramIntent,
  DropActionDescriptor,
  DropTarget,
  EndpointRef,
  NodeDragMode,
  SceneEdge,
  SceneNode,
  TabDescriptor,
  WebGmeDragPayload,
} from '@webgme-viz/diagram-core';
import type { ILayoutEngine, IRouteEngine, LayoutOptions } from '@webgme-viz/routing-core';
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
  /** Whether interactive node/port connection drawing is enabled on the diagram canvas (default `true`). */
  allowConnect?: boolean;
  /** Whether dropping an active connection drag on the outer border of the canvas offers an external target picker. */
  allowExternalConnectionDrop?: boolean;
  /** Pill label shown inside the outer border drop zone during a connection drag when `allowExternalConnectionDrop` is enabled. */
  externalConnectionDropLabel?: string;
  connectToConnection: boolean;
  allowDragCopy: boolean;
  editableTabs: boolean;
  /**
   * Controls on-diagram node dragging:
   * - `'live'` (default): moves boxes live with fast 2-tier edge preview
   * - `'ghost'`: drags a dashed placeholder box; reroutes once on drop
   * - `'disabled'`: disables on-diagram dragging (while preserving external drops from outside)
   */
  nodeDragMode?: NodeDragMode;
  /** Optional node count at or above which `'live'` drag automatically falls back to `'ghost'` */
  ghostDragNodeThreshold?: number;
}

export type FlavorActionSurface =
  | 'toolbar'
  | 'node-context'
  | 'edge-context'
  | 'canvas-context'
  | 'svg-trigger';

export interface FlavorModalRequest {
  kind: string;
  title: string;
  description?: string;
  nodeId?: string;
  edgeId?: string;
  initialData?: Record<string, unknown>;
  /** Optional JSON-serializable form schema rendered automatically by `<gme-diagram-canvas>` or host UI */
  form?: import('./action-spec.js').ActionFormSchema;
}

export type FlavorModalHandler = (
  request: FlavorModalRequest,
) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;

export interface FlavorActionTarget {
  nodeId?: string;
  edgeId?: string;
  node?: SceneNode;
  edge?: SceneEdge;
}

export interface FlavorActionContext {
  client: GmeClientLike;
  context: ScopeContext;
  nodeId?: string;
  edgeId?: string;
  /** Resolved scene node when invoked on a node */
  node?: SceneNode;
  /** Resolved scene edge when invoked on an edge */
  edge?: SceneEdge;
  /** Matched SVG action string when triggered via `data-gme-action="..."` */
  svgAction?: string;
  /** Parameter suffix extracted when matched via `svgActionPrefix` (e.g. `'gain'` from `'edit-attribute:gain'`) */
  svgParam?: string;
  /** Matched click id when triggered via `data-gme-click="..."` */
  svgClickId?: string;
  /** Discriminates named action reference vs custom SVG element click */
  trigger?: 'action' | 'click';
  payload?: unknown;
  setContext: (next: Partial<ScopeContext>) => void;
  dispatchIntent?: (intent: DiagramIntent) => void;
  /** True when either the flavor or canvas has a UI modal handler registered */
  hasModalHandler?: boolean;
  requestModal: (request: FlavorModalRequest) => Promise<Record<string, unknown> | null>;
}

/**
 * Declarative UI-triggered action owned by a `VisualizationFlavor`.
 * Host UIs (toolbar, context menus, keyboard shortcuts, and inline SVG
 * `data-gme-action` / `data-gme-click` triggers) discover and invoke these
 * actions uniformly without hardcoding flavor-specific handlers.
 */
export interface FlavorActionDescriptor {
  readonly id: string;
  readonly label: string;
  readonly surfaces: readonly FlavorActionSurface[];
  /** Optional menu/toolbar section group (used for context menu dividers) */
  readonly group?: string;
  /** Optional exact `data-gme-action` value if different from `id` */
  readonly svgAction?: string;
  /** Optional prefix matching `data-gme-action` strings (e.g. `'edit-attribute:'`) */
  readonly svgActionPrefix?: string;
  /** Optional `data-gme-click` target id handled by this action */
  readonly svgClickId?: string;
  /** Optional filter restricting this action to specific edge kinds or node metaTypes */
  readonly targetKinds?: readonly string[];
  /** Optional static JSON-serializable form schema associated with this action */
  readonly form?: import('./action-spec.js').ActionFormSchema;
  readonly icon?: string;
  readonly shortcut?: string;
  /** Optional dynamic label formatter tailored to the clicked node or edge (e.g. 'Make Concrete', 'Set Cardinality [src: 1]...') */
  readonly resolveLabel?: (
    ctx: ScopeContext,
    client: GmeClientLike,
    target?: FlavorActionTarget,
  ) => string;
  readonly isActive?: (ctx: ScopeContext) => boolean;
  readonly isVisible?: (
    ctx: ScopeContext,
    client: GmeClientLike,
    target?: FlavorActionTarget,
  ) => boolean;
  readonly isEnabled?: (
    ctx: ScopeContext,
    client: GmeClientLike,
    target?: FlavorActionTarget,
  ) => boolean;
  /**
   * Controls which node is passed to `resolveLabel`, `isEnabled`, and `run` when
   * this action is rendered on the `'toolbar'` surface:
   * - `'active-node'` (default): always targets the active context node (`ctx.activeObjectId`).
   * - `'selection-or-active'`: targets the selected node/edge when present, falling back to `ctx.activeObjectId`.
   *
   * Note: which actions are visible on the toolbar (`getActions('toolbar')`) always follows the active node.
   */
  readonly toolbarTarget?: 'active-node' | 'selection-or-active';
  /**
   * Turns a `'toolbar'` action into a dropdown selector (e.g. MetaEditor sheet
   * picker). The chosen value is passed to `run` as `payload`.
   */
  readonly toolbarOptions?: (
    ctx: ScopeContext,
    client: GmeClientLike,
  ) => ReadonlyArray<{ readonly value: string; readonly label: string }>;
  /** Currently selected dropdown value (required with `toolbarOptions`) */
  readonly toolbarValue?: (ctx: ScopeContext, client: GmeClientLike) => string;
  run(actionCtx: FlavorActionContext): Promise<void> | void;
}

export interface VisualizationFlavor {
  readonly id: string;
  readonly scope: INodeScope;
  readonly capabilities: FlavorCapabilities;
  readonly shapeContributor?: IShapePatternContributor;
  /** Declarative UI-triggered actions (toolbar, context menus, inline SVG triggers) */
  readonly actions?: readonly FlavorActionDescriptor[];
  /** Decoupled modal/form hook (native <dialog> standalone or Bootstrap in classic WebGME) */
  readonly onModalRequest?: FlavorModalHandler;
  /** Optional default settled router for this flavor */
  readonly defaultRouter?: IRouteEngine;
  /** Optional default pluggable layout engine (computing all box positions) */
  readonly defaultLayout?: ILayoutEngine;
  /** Optional default layout options passed to `defaultLayout` */
  readonly defaultLayoutOptions?: LayoutOptions;
  /** When true, automatically runs `layoutEngine` on each scene projection */
  readonly autoLayout?: boolean;
  /** Whether layout application persists new coordinates via `moveNodes` intent */
  readonly persistLayout?: boolean;
  /** Optional flavor-specific Property Editor configuration (e.g. hiding Meta tab in ModelEditor) */
  readonly propertyEditor?: import('./component-contracts.js').PropertyEditorConfig;
  /** Optional flavor-specific Part Browser configuration */
  readonly partBrowser?: import('./component-contracts.js').PartBrowserConfig;
}

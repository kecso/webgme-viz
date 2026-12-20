export interface Point {
  x: number;
  y: number;
}

export interface Size {
  w: number;
  h: number;
}

export interface Rect extends Point, Size {}

export interface ViewportState {
  tx: number;
  ty: number;
  scale: number;
}

/** Bitmask of allowed router exit directions. */
export const SideMask = {
  NONE: 0,
  N: 1,
  E: 2,
  S: 4,
  W: 8,
  ALL: 15,
} as const;

export type SideMask = number;

export type CardinalSide = 'N' | 'E' | 'S' | 'W';

export interface EndpointRef {
  nodeId: string;
  portId?: string;
  /** Optional side constraint for portless whole-side box attachments (e.g. N->S inheritance) */
  sideMask?: SideMask;
}

export function endpointKey(ref: EndpointRef): string {
  return ref.portId ? `${ref.nodeId}::${ref.portId}` : ref.nodeId;
}

export type EdgeMarkerType =
  | 'none'
  | 'arrow-open'
  | 'arrow-classic'
  | 'diamond-filled'
  | 'diamond-hollow'
  | 'inheritance'
  | 'oval';

export type EdgeLineType = 'orthogonal' | 'straight' | 'bezier';

export interface EdgeStyle {
  color?: string;
  width?: number;
  dashArray?: string;
  lineType?: EdgeLineType;
  startMarker?: EdgeMarkerType;
  endMarker?: EdgeMarkerType;
  cornerRadius?: number;
  jumpCrossings?: boolean;
}

export interface EdgeLabels {
  name?: string;
  srcText?: string;
  dstText?: string;
  placement?: 'src' | 'mid' | 'dst';
  offsetX?: number;
  offsetY?: number;
  editableName?: boolean;
  editableSrcText?: boolean;
  editableDstText?: boolean;
}

export type SceneDiffStatus =
  | 'unchanged'
  | 'added'
  | 'modified'
  | 'deleted'
  | 'moved'
  | 'conflicted'
  | 'soft-warning';

export type SceneBadgeTone =
  | 'mine'
  | 'theirs'
  | 'neutral'
  | 'info'
  | 'accent'
  | 'success'
  | 'warning'
  | 'danger'
  | 'alert'
  | 'both'
  | 'muted';

export interface SceneBadge {
  text: string;
  tone?: SceneBadgeTone;
  title?: string;
  /** A click on the badge runs this node action (e.g. `diff:descendants`); the badge is drawn as a button. */
  action?: string;
  /** Larger, bold letters: a badge that must not be missed. */
  strong?: boolean;
}

export interface ScenePort {
  id: string;
  ownerNodeId: string;
  name: string;
  displayName?: string;
  /** Local position relative to owner node top-left (x, y) */
  localX: number;
  localY: number;
  /** Outward routing angle in degrees (0=E, 90=S, 180=W, 270=N) */
  angleDeg: number;
  sideMask: SideMask;
  kind: 'fixed' | 'dynamic' | 'area';
  slotOrAreaId?: string;
  /** Optional edge-kind filter e.g. ['inheritance:src', 'mixin:src'] */
  acceptEdgeKinds?: string[];
  metaType?: string;
  svgIcon?: string;
  unused?: boolean;
  /** True when compressed dynamic spacing drops below readable label threshold (shown on hover tooltip) */
  hideLabel?: boolean;
  /** Port label anchor placement (`'auto'` uses inward/outward; `'above'` elevates inside frame pins; `'outside'` renders outward above/beside action pins) */
  labelPlacement?: 'auto' | 'above' | 'outside';
  /** Optional SVG <defs> template element ID (e.g. '#pin-tpl') declared via data-gme-port-template */
  templateId?: string;
  /** Optional hover tooltip text */
  tooltip?: string;
  status?: SceneDiffStatus;
  ghost?: boolean;
  /** A click on the port runs this node action (a merge: go to what removed it). */
  action?: string;
  opacity?: number;
  badges?: readonly SceneBadge[];
  cssClass?: string;
  data?: Record<string, unknown>;
}

export type NodeDragMode = 'live' | 'ghost' | 'disabled';

export interface SceneNode {
  id: string;
  name: string;
  displayName: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  metaType?: string;
  isAbstract?: boolean;
  isConnectionType?: boolean;
  isReplaceable?: boolean;
  color?: string;
  borderColor?: string;
  textColor?: string;
  /** Raw SVG string, preset identifier (e.g. 'preset:meta-card'), or undefined for default box */
  svgTemplate?: string;
  /**
   * Optional obstacle boundary polygon in local node coordinates (relative to top-left x, y)
   * for non-box shapes (diamonds, circles, hexagons, concave L-shapes).
   */
  obstaclePolygon?: Point[];
  ports: ScenePort[];
  /** Optional parent container node ID for compound/nested diagrams */
  parentId?: string;
  /** Marks this node as an expanded compound container hosting child nodes */
  isContainer?: boolean;
  /** Reserved top header height (px) inside an expanded container before child content */
  containerHeaderHeight?: number;
  status?: SceneDiffStatus;
  ghost?: boolean;
  opacity?: number;
  badges?: readonly SceneBadge[];
  cssClass?: string;
  /** Arbitrary flavor-specific payload (e.g. MetaCard attributes/aspects/constraints) */
  data?: Record<string, unknown>;
}

export interface SceneEdge {
  id: string;
  kind: string;
  src: EndpointRef;
  dst: EndpointRef;
  style?: EdgeStyle;
  labels?: EdgeLabels;
  waypoints?: Point[];
  /** Computed polyline in world coordinates populated by routing engine */
  routedPoints?: Point[];
  reconnectable?: boolean;
  editable?: boolean;
  status?: SceneDiffStatus;
  ghost?: boolean;
  opacity?: number;
  badges?: readonly SceneBadge[];
  cssClass?: string;
  /** Optional hover tooltip text rendered as an SVG `<title>` on the edge group. */
  tooltip?: string;
  data?: Record<string, unknown>;
}

export interface TabDescriptor {
  id: string;
  title: string;
  order?: number;
  deletable?: boolean;
  renamable?: boolean;
}

export type HighlightChannel =
  | 'focus'
  | 'valid-target'
  | 'invalid-target'
  | 'search-match'
  | 'added'
  | 'modified'
  | 'deleted'
  | 'moved'
  | 'conflicted'
  | 'soft-warning'
  | 'cascade-drop'
  | 'cascade-resolve';

export interface ConnectionTypeChoice {
  id: string;
  label: string;
  metaTypeId?: string;
  edgeKind?: string;
}

export interface ConnectionDraftState {
  mode: 'create' | 'reconnect-src' | 'reconnect-dst';
  edgeId?: string;
  source: EndpointRef;
  edgeKind?: string;
  cursorWorld: Point;
  /** Set of endpointKey(ref) strings validated by meta-rules */
  validTargetKeys: ReadonlySet<string>;
  hoveredTarget: EndpointRef | null;
  isHoveredTargetValid: boolean;
}

export type AlignMode = 'left' | 'right' | 'top' | 'bottom' | 'center-h' | 'center-v';
export type DistributeMode = 'horizontal' | 'vertical';

export type DiagramIntent =
  | { type: 'moveNodes'; moves: Array<{ id: string; x: number; y: number }> }
  | { type: 'rotateNodes'; ids: string[]; deltaDeg: number }
  | { type: 'deleteSelection'; nodeIds: string[]; edgeIds: string[] }
  | { type: 'createEdge'; src: EndpointRef; dst: EndpointRef; edgeKind?: string; connectionTypeId?: string }
  | { type: 'createEdgeToExternal'; src: EndpointRef; worldPos: Point; screenPos?: Point; edgeKind?: string }
  | { type: 'reconnectEdge'; edgeId: string; end: 'src' | 'dst'; newEndpoint: EndpointRef }
  | { type: 'updateWaypoints'; edgeId: string; waypoints: Point[] }
  | { type: 'editNodeLabel'; nodeId: string; newValue: string }
  | { type: 'editEdgeLabel'; edgeId: string; field: 'name' | 'srcText' | 'dstText'; newValue: string }
  | { type: 'openNode'; nodeId: string }
  | { type: 'nodeAction'; nodeId: string; action: string; payload?: unknown; trigger?: 'action' | 'click' }
  | { type: 'edgeAction'; edgeId: string; action: string; payload?: unknown; trigger?: 'action' | 'click' }
  | { type: 'selectTab'; tabId: string }
  | { type: 'addTab'; title?: string }
  | { type: 'renameTab'; tabId: string; title: string }
  | { type: 'deleteTab'; tabId: string }
  | { type: 'reorderTabs'; tabIds: string[] };

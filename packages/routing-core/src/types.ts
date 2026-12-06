import type { Point, SceneEdge, SceneNode } from '@webgme-viz/diagram-core';

export const OBSTACLE_STRIDE = 6; // [nodeIdx, x, y, w, h, padding]
export const PORT_STRIDE = 6;     // [portIdx, ownerNodeIdx, x, y, sideMask, angleDeg]
export const EDGE_STRIDE = 6;     // [edgeIdx, srcPortIdx, dstPortIdx, waypointOffset, waypointCount, flags]
export const RESULT_INDEX_STRIDE = 3; // [edgeIdx, pointOffset, pointCount]

export interface RoutingSnapshot {
  epoch: number;
  /** Packed [nodeIdx, x, y, w, h, padding] per obstacle */
  obstacles: Float32Array;
  /** Packed [portIdx, ownerNodeIdx, x, y, sideMask, angleDeg] per endpoint */
  ports: Float32Array;
  /** Packed [edgeIdx, srcPortIdx, dstPortIdx, waypointOffset, waypointCount, flags] per edge */
  edges: Uint32Array;
  /** Packed [x, y, ...] for user-pinned custom waypoints */
  waypoints: Float32Array;
  /** Optional subset of edge indices needing reroute (empty = route all) */
  dirtyEdges?: Uint32Array;
  /**
   * Optional per-obstacle world-space boundary polygons (indexed by obstacle nodeIdx)
   * for non-box shapes (diamonds, circles, hexagons, concave polygons).
   */
  obstaclePolygons?: ReadonlyArray<readonly Point[] | null>;
  /**
   * Optional per-edge ancestor/container obstacle indices (indexed by edgeIdx)
   * exempted during post-routing cleanup and overlap validation.
   */
  edgeIgnoreObstacles?: ReadonlyArray<readonly number[] | null>;
  /**
   * Optional outer diagram frame rectangle plus minimum interior border
   * clearance (`px`) keeping intermediate wires away from frame borders.
   */
  frameBounds?: { x: number; y: number; w: number; h: number; margin: number };
}

export interface RoutingResult {
  epoch: number;
  /** Packed [edgeIdx, pointOffset, pointCount] */
  edgeIndex: Uint32Array;
  /** Packed [x0, y0, x1, y1, ...] */
  points: Float32Array;
  /** Optional compute time in milliseconds for benchmarking */
  durationMs?: number;
}

export interface RouterCapabilities {
  obstacleAvoidance: boolean;
  orthogonal: boolean;
  incremental: boolean;
  customWaypoints: boolean;
}

/**
 * Pure geometric routing contract.
 * Completely decoupled from DOM, SVG, and WebGME internals so JS micro-routers,
 * Web Workers, and WebAssembly engines (msagl-rust, libavoid-js, custom Rust/Zig)
 * are drop-in interchangeable.
 */
export interface IRouteEngine {
  readonly id: string;
  readonly capabilities: RouterCapabilities;
  init?(config?: Record<string, unknown>): Promise<void>;
  route(snapshot: RoutingSnapshot, signal?: AbortSignal): Promise<RoutingResult>;
  dispose(): void;
}

export interface PackedRoutingScene {
  snapshot: RoutingSnapshot;
  edgeIdByIndex: string[];
}

export interface RoutingSceneInput {
  epoch: number;
  nodes: readonly SceneNode[];
  edges: readonly SceneEdge[];
  obstaclePadding?: number;
  dirtyEdgeIds?: ReadonlySet<string>;
}

export type UnpackedRoutes = Map<string, Point[]>;

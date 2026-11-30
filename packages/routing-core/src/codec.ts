import {
  SideMask,
  endpointKey,
  type EndpointRef,
  type Point,
  type SceneNode,
} from '@webgme-viz/diagram-core';
import {
  EDGE_STRIDE,
  OBSTACLE_STRIDE,
  PORT_STRIDE,
  RESULT_INDEX_STRIDE,
  type PackedRoutingScene,
  type RoutingResult,
  type RoutingSceneInput,
  type RoutingSnapshot,
  type UnpackedRoutes,
} from './types.js';

function resolveEndpointGeometry(
  ref: EndpointRef,
  nodeMap: Map<string, { node: SceneNode; idx: number }>,
  otherCenter: Point,
): { ownerIdx: number; x: number; y: number; sideMask: SideMask; angleDeg: number } | null {
  const entry = nodeMap.get(ref.nodeId);
  if (!entry) return null;
  const { node, idx } = entry;

  if (ref.portId) {
    const port = node.ports.find((p) => p.id === ref.portId);
    if (port) {
      return {
        ownerIdx: idx,
        x: node.x + port.localX,
        y: node.y + port.localY,
        sideMask: port.sideMask,
        angleDeg: port.angleDeg,
      };
    }
  }

  // Node-level connection: pick closest perimeter midpoint toward the opposite node
  const cx = node.x + node.w / 2;
  const cy = node.y + node.h / 2;
  const dx = otherCenter.x - cx;
  const dy = otherCenter.y - cy;

  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx >= 0) {
      return { ownerIdx: idx, x: node.x + node.w, y: cy, sideMask: SideMask.E, angleDeg: 0 };
    }
    return { ownerIdx: idx, x: node.x, y: cy, sideMask: SideMask.W, angleDeg: 180 };
  }
  if (dy >= 0) {
    return { ownerIdx: idx, x: cx, y: node.y + node.h, sideMask: SideMask.S, angleDeg: 90 };
  }
  return { ownerIdx: idx, x: cx, y: node.y, sideMask: SideMask.N, angleDeg: 270 };
}

/**
 * Packs a SceneNode/SceneEdge graph into flat TypedArrays ready for
 * zero-copy Web Worker / WebAssembly transfer.
 */
export function packRoutingSnapshot(input: RoutingSceneInput): PackedRoutingScene {
  const { epoch, nodes, edges, obstaclePadding = 12, dirtyEdgeIds } = input;
  const nodeMap = new Map<string, { node: SceneNode; idx: number }>();

  const obstacles = new Float32Array(nodes.length * OBSTACLE_STRIDE);
  let obstaclePolygons: Array<Point[] | null> | undefined;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    nodeMap.set(n.id, { node: n, idx: i });
    const off = i * OBSTACLE_STRIDE;
    obstacles[off] = i;
    obstacles[off + 1] = n.x;
    obstacles[off + 2] = n.y;
    obstacles[off + 3] = n.w;
    obstacles[off + 4] = n.h;
    obstacles[off + 5] = obstaclePadding;
    if (n.obstaclePolygon && n.obstaclePolygon.length >= 3) {
      if (!obstaclePolygons) obstaclePolygons = new Array<Point[] | null>(nodes.length).fill(null);
      obstaclePolygons[i] = n.obstaclePolygon.map((p) => ({ x: n.x + p.x, y: n.y + p.y }));
    }
  }

  const portRecords: number[] = [];
  const portIndexByKey = new Map<string, number>();
  const edgeRecords: number[] = [];
  const waypointRecords: number[] = [];
  const edgeIdByIndex: string[] = [];
  const dirtyIndices: number[] = [];

  const registerPort = (
    key: string,
    geom: { ownerIdx: number; x: number; y: number; sideMask: SideMask; angleDeg: number },
  ): number => {
    const existing = portIndexByKey.get(key);
    if (existing !== undefined) return existing;
    const pIdx = portRecords.length / PORT_STRIDE;
    portRecords.push(pIdx, geom.ownerIdx, geom.x, geom.y, geom.sideMask, geom.angleDeg);
    portIndexByKey.set(key, pIdx);
    return pIdx;
  };

  for (const edge of edges) {
    const srcNode = nodeMap.get(edge.src.nodeId)?.node;
    const dstNode = nodeMap.get(edge.dst.nodeId)?.node;
    if (!srcNode || !dstNode) continue;

    const srcCenter = { x: srcNode.x + srcNode.w / 2, y: srcNode.y + srcNode.h / 2 };
    const dstCenter = { x: dstNode.x + dstNode.w / 2, y: dstNode.y + dstNode.h / 2 };

    const srcGeom = resolveEndpointGeometry(edge.src, nodeMap, dstCenter);
    const dstGeom = resolveEndpointGeometry(edge.dst, nodeMap, srcCenter);
    if (!srcGeom || !dstGeom) continue;

    // For node-level dynamic perimeter anchors, scope key per edge so opposing edges pick proper sides
    const srcKey = edge.src.portId ? endpointKey(edge.src) : `${edge.id}:src:${edge.src.nodeId}`;
    const dstKey = edge.dst.portId ? endpointKey(edge.dst) : `${edge.id}:dst:${edge.dst.nodeId}`;

    const srcPortIdx = registerPort(srcKey, srcGeom);
    const dstPortIdx = registerPort(dstKey, dstGeom);

    const edgeIdx = edgeIdByIndex.length;
    edgeIdByIndex.push(edge.id);

    const wpOffset = waypointRecords.length / 2;
    const wpList = edge.waypoints ?? [];
    for (const wp of wpList) {
      waypointRecords.push(wp.x, wp.y);
    }

    const flags = edge.style?.lineType === 'bezier' ? 1 : 0;
    edgeRecords.push(edgeIdx, srcPortIdx, dstPortIdx, wpOffset, wpList.length, flags);

    if (dirtyEdgeIds && dirtyEdgeIds.has(edge.id)) {
      dirtyIndices.push(edgeIdx);
    }
  }

  const snapshot: RoutingSnapshot = {
    epoch,
    obstacles,
    ports: new Float32Array(portRecords),
    edges: new Uint32Array(edgeRecords),
    waypoints: new Float32Array(waypointRecords),
    dirtyEdges: dirtyEdgeIds ? new Uint32Array(dirtyIndices) : undefined,
    obstaclePolygons,
  };

  return { snapshot, edgeIdByIndex };
}

export function unpackRoutingResult(
  result: RoutingResult,
  edgeIdByIndex: readonly string[],
): UnpackedRoutes {
  const routes: UnpackedRoutes = new Map();
  const { edgeIndex, points } = result;
  for (let i = 0; i < edgeIndex.length; i += RESULT_INDEX_STRIDE) {
    const edgeIdx = edgeIndex[i]!;
    const pointOffset = edgeIndex[i + 1]!;
    const pointCount = edgeIndex[i + 2]!;
    const edgeId = edgeIdByIndex[edgeIdx];
    if (!edgeId) continue;

    const poly: Point[] = [];
    for (let p = 0; p < pointCount; p++) {
      const base = (pointOffset + p) * 2;
      poly.push({ x: points[base]!, y: points[base + 1]! });
    }
    routes.set(edgeId, poly);
  }
  return routes;
}

export function getSnapshotTransferables(snapshot: RoutingSnapshot): Transferable[] {
  const list: Transferable[] = [
    snapshot.obstacles.buffer,
    snapshot.ports.buffer,
    snapshot.edges.buffer,
    snapshot.waypoints.buffer,
  ];
  if (snapshot.dirtyEdges) list.push(snapshot.dirtyEdges.buffer);
  return list;
}

export function getResultTransferables(result: RoutingResult): Transferable[] {
  return [result.edgeIndex.buffer, result.points.buffer];
}

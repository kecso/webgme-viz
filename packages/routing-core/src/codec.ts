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

function resolveSideFromHintOrTarget(
  node: SceneNode,
  otherCenter: Point,
  hintMask?: SideMask,
): SideMask {
  const cx = node.x + node.w / 2;
  const cy = node.y + node.h / 2;
  const dx = otherCenter.x - cx;
  const dy = otherCenter.y - cy;

  if (hintMask && hintMask !== SideMask.ALL) {
    // Pick best allowed side from bitmask
    const candidates: Array<{ side: SideMask; score: number }> = [];
    if (hintMask & SideMask.N) candidates.push({ side: SideMask.N, score: -dy });
    if (hintMask & SideMask.S) candidates.push({ side: SideMask.S, score: dy });
    if (hintMask & SideMask.E) candidates.push({ side: SideMask.E, score: dx });
    if (hintMask & SideMask.W) candidates.push({ side: SideMask.W, score: -dx });
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score);
      return candidates[0]!.side;
    }
  }

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? SideMask.E : SideMask.W;
  }
  return dy >= 0 ? SideMask.S : SideMask.N;
}

function pointOnSide(
  node: SceneNode,
  side: SideMask,
  fraction = 0.5,
): { x: number; y: number; sideMask: SideMask; angleDeg: number } {
  const t = Math.max(0.08, Math.min(0.92, fraction));
  if (side === SideMask.E) {
    return { x: node.x + node.w, y: node.y + node.h * t, sideMask: SideMask.E, angleDeg: 0 };
  }
  if (side === SideMask.W) {
    return { x: node.x, y: node.y + node.h * t, sideMask: SideMask.W, angleDeg: 180 };
  }
  if (side === SideMask.S) {
    return { x: node.x + node.w * t, y: node.y + node.h, sideMask: SideMask.S, angleDeg: 90 };
  }
  return { x: node.x + node.w * t, y: node.y, sideMask: SideMask.N, angleDeg: 270 };
}

function isPointStrictlyInside(pt: Point, node: SceneNode): boolean {
  return pt.x > node.x && pt.x < node.x + node.w && pt.y > node.y && pt.y < node.y + node.h;
}

function resolveNearestSideInside(
  node: SceneNode,
  insidePt: Point,
  hintMask?: SideMask,
): SideMask {
  const distances: Array<{ side: SideMask; dist: number }> = [
    { side: SideMask.N, dist: insidePt.y - node.y },
    { side: SideMask.S, dist: node.y + node.h - insidePt.y },
    { side: SideMask.W, dist: insidePt.x - node.x },
    { side: SideMask.E, dist: node.x + node.w - insidePt.x },
  ];
  const filtered =
    hintMask && hintMask !== SideMask.ALL
      ? distances.filter((d) => (hintMask & d.side) !== 0)
      : distances;
  const pool = filtered.length > 0 ? filtered : distances;
  pool.sort((a, b) => a.dist - b.dist);
  return pool[0]!.side;
}

function resolveEndpointGeometry(
  ref: EndpointRef,
  nodeMap: Map<string, { node: SceneNode; idx: number }>,
  otherCenter: Point,
): { ownerIdx: number; x: number; y: number; sideMask: SideMask; angleDeg: number; isPortless: boolean } | null {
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
        isPortless: false,
      };
    }
  }

  // Node-level whole-side connection area (flip stub inward when targeting own nested child)
  if (isPointStrictlyInside(otherCenter, node)) {
    const side = resolveNearestSideInside(node, otherCenter, ref.sideMask);
    const frac =
      side === SideMask.N || side === SideMask.S
        ? node.w > 0
          ? (otherCenter.x - node.x) / node.w
          : 0.5
        : node.h > 0
          ? (otherCenter.y - node.y) / node.h
          : 0.5;
    const pt = pointOnSide(node, side, frac);
    return {
      ownerIdx: idx,
      ...pt,
      angleDeg: (pt.angleDeg + 180) % 360,
      isPortless: true,
    };
  }

  const side = resolveSideFromHintOrTarget(node, otherCenter, ref.sideMask);
  const pt = pointOnSide(node, side, 0.5);
  return { ownerIdx: idx, ...pt, isPortless: true };
}

function getNodeParentId(node: SceneNode): string | undefined {
  if (typeof node.parentId === 'string' && node.parentId.length > 0) return node.parentId;
  const raw = node.data?.['parentId'];
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}

function collectAncestorObstacleIndices(
  nodeId: string,
  nodeMap: Map<string, { node: SceneNode; idx: number }>,
  out: Set<number>,
): void {
  const visited = new Set<string>([nodeId]);
  let cur = nodeMap.get(nodeId)?.node;
  while (cur) {
    const pid = getNodeParentId(cur);
    if (!pid || visited.has(pid)) break;
    visited.add(pid);
    const pEntry = nodeMap.get(pid);
    if (!pEntry) break;
    if (pEntry.idx >= 0) out.add(pEntry.idx);
    cur = pEntry.node;
  }
}

/**
 * Packs a SceneNode/SceneEdge graph into flat TypedArrays ready for
 * zero-copy Web Worker / WebAssembly transfer.
 */
export function packRoutingSnapshot(input: RoutingSceneInput): PackedRoutingScene {
  const { epoch, nodes, edges, obstaclePadding = 12, dirtyEdgeIds } = input;
  const nodeMap = new Map<string, { node: SceneNode; idx: number }>();

  const obstacleNums: number[] = [];
  let obstaclePolygons: Array<Point[] | null> | undefined;
  let frameBounds: { x: number; y: number; w: number; h: number; margin: number } | undefined;
  let nextObsIdx = 0;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.data?.['isDiagramFrame'] === true) {
      if (!frameBounds && n.w > 0 && n.h > 0) {
        const rawMargin = n.data?.['frameBorderMargin'];
        frameBounds = {
          x: n.x,
          y: n.y,
          w: n.w,
          h: n.h,
          margin:
            typeof rawMargin === 'number' && Number.isFinite(rawMargin)
              ? Math.max(0, rawMargin)
              : Math.max(14, obstaclePadding),
        };
      }
      nodeMap.set(n.id, { node: n, idx: -1 });
      const rawInset = n.data?.['frameInset'] as { w?: unknown; h?: unknown } | undefined;
      if (
        rawInset &&
        typeof rawInset.w === 'number' &&
        typeof rawInset.h === 'number' &&
        rawInset.w > 0 &&
        rawInset.h > 0
      ) {
        const obsIdx = nextObsIdx++;
        obstacleNums.push(obsIdx, n.x, n.y, rawInset.w, rawInset.h, obstaclePadding);
        if (obstaclePolygons) obstaclePolygons.push(null);
      }
      const rawTrInset = n.data?.['frameTopRightInset'] as { w?: unknown; h?: unknown } | undefined;
      if (
        rawTrInset &&
        typeof rawTrInset.w === 'number' &&
        typeof rawTrInset.h === 'number' &&
        rawTrInset.w > 0 &&
        rawTrInset.h > 0
      ) {
        const obsIdx = nextObsIdx++;
        obstacleNums.push(obsIdx, n.x + n.w - rawTrInset.w, n.y, rawTrInset.w, rawTrInset.h, obstaclePadding);
        if (obstaclePolygons) obstaclePolygons.push(null);
      }
      continue;
    }

    const isContainer = n.isContainer === true || n.data?.['isContainer'] === true;
    if (isContainer) {
      const rawHeaderInset = n.data?.['containerHeaderInset'] as { w?: unknown; h?: unknown } | undefined;
      const rawHeaderH =
        typeof n.containerHeaderHeight === 'number'
          ? n.containerHeaderHeight
          : typeof n.data?.['containerHeaderHeight'] === 'number'
            ? n.data['containerHeaderHeight']
            : 0;
      if (
        rawHeaderInset &&
        typeof rawHeaderInset.w === 'number' &&
        typeof rawHeaderInset.h === 'number' &&
        rawHeaderInset.w > 0 &&
        rawHeaderInset.h > 0
      ) {
        const obsIdx = nextObsIdx++;
        nodeMap.set(n.id, { node: n, idx: obsIdx });
        obstacleNums.push(obsIdx, n.x, n.y, rawHeaderInset.w, rawHeaderInset.h, obstaclePadding);
        if (obstaclePolygons) obstaclePolygons.push(null);
      } else if (rawHeaderH > 0) {
        const obsIdx = nextObsIdx++;
        nodeMap.set(n.id, { node: n, idx: obsIdx });
        obstacleNums.push(obsIdx, n.x, n.y, n.w, rawHeaderH, obstaclePadding);
        if (obstaclePolygons) obstaclePolygons.push(null);
      } else {
        nodeMap.set(n.id, { node: n, idx: -1 });
      }
      continue;
    }

    const obsIdx = nextObsIdx++;
    nodeMap.set(n.id, { node: n, idx: obsIdx });
    obstacleNums.push(obsIdx, n.x, n.y, n.w, n.h, obstaclePadding);
    if (n.obstaclePolygon && n.obstaclePolygon.length >= 3) {
      if (!obstaclePolygons) obstaclePolygons = new Array<Point[] | null>(obsIdx).fill(null);
      obstaclePolygons[obsIdx] = n.obstaclePolygon.map((p) => ({ x: n.x + p.x, y: n.y + p.y }));
    } else if (obstaclePolygons) {
      obstaclePolygons.push(null);
    }
  }
  const obstacles = new Float32Array(obstacleNums);

  // Pre-resolve endpoints and distribute multiple portless connections evenly across each whole box side
  interface ResolvedEdgeEnds {
    edge: (typeof edges)[number];
    srcGeom: NonNullable<ReturnType<typeof resolveEndpointGeometry>>;
    dstGeom: NonNullable<ReturnType<typeof resolveEndpointGeometry>>;
    srcOtherCenter: Point;
    dstOtherCenter: Point;
  }
  const resolvedEdges: ResolvedEdgeEnds[] = [];
  const sideBuckets = new Map<
    string,
    Array<{
      node: SceneNode;
      side: SideMask;
      sortCoord: number;
      tieKey: string;
      geom: NonNullable<ReturnType<typeof resolveEndpointGeometry>>;
    }>
  >();

  for (const edge of edges) {
    const srcEntry = nodeMap.get(edge.src.nodeId);
    const dstEntry = nodeMap.get(edge.dst.nodeId);
    if (!srcEntry || !dstEntry) continue;

    const srcCenter = { x: srcEntry.node.x + srcEntry.node.w / 2, y: srcEntry.node.y + srcEntry.node.h / 2 };
    const dstCenter = { x: dstEntry.node.x + dstEntry.node.w / 2, y: dstEntry.node.y + dstEntry.node.h / 2 };

    const srcGeom = resolveEndpointGeometry(edge.src, nodeMap, dstCenter);
    const dstGeom = resolveEndpointGeometry(edge.dst, nodeMap, srcCenter);
    if (!srcGeom || !dstGeom) continue;

    resolvedEdges.push({ edge, srcGeom, dstGeom, srcOtherCenter: dstCenter, dstOtherCenter: srcCenter });

    if (srcGeom.isPortless) {
      const bKey = `${srcEntry.node.id}|${srcGeom.sideMask}`;
      const isHorizSide = srcGeom.sideMask === SideMask.N || srcGeom.sideMask === SideMask.S;
      const list = sideBuckets.get(bKey) ?? [];
      list.push({
        node: srcEntry.node,
        side: srcGeom.sideMask,
        sortCoord: isHorizSide ? dstCenter.x : dstCenter.y,
        tieKey: `${edge.id}:src`,
        geom: srcGeom,
      });
      sideBuckets.set(bKey, list);
    }
    if (dstGeom.isPortless) {
      const bKey = `${dstEntry.node.id}|${dstGeom.sideMask}`;
      const isHorizSide = dstGeom.sideMask === SideMask.N || dstGeom.sideMask === SideMask.S;
      const list = sideBuckets.get(bKey) ?? [];
      list.push({
        node: dstEntry.node,
        side: dstGeom.sideMask,
        sortCoord: isHorizSide ? srcCenter.x : srcCenter.y,
        tieKey: `${edge.id}:dst`,
        geom: dstGeom,
      });
      sideBuckets.set(bKey, list);
    }
  }

  for (const list of sideBuckets.values()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => a.sortCoord - b.sortCoord || a.tieKey.localeCompare(b.tieKey));
    const count = list.length;
    for (let i = 0; i < count; i++) {
      const item = list[i]!;
      const frac = (i + 1) / (count + 1);
      const pt = pointOnSide(item.node, item.side, frac);
      item.geom.x = pt.x;
      item.geom.y = pt.y;
    }
  }

  const portRecords: number[] = [];
  const portIndexByKey = new Map<string, number>();
  const edgeRecords: number[] = [];
  const waypointRecords: number[] = [];
  const edgeIdByIndex: string[] = [];
  const dirtyIndices: number[] = [];
  let edgeIgnoreObstacles: Array<number[] | null> | undefined;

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

  for (const { edge, srcGeom, dstGeom } of resolvedEdges) {
    // For node-level dynamic perimeter anchors, scope key per edge so opposing edges pick proper sides
    const srcKey = edge.src.portId ? endpointKey(edge.src) : `${edge.id}:src:${edge.src.nodeId}`;
    const dstKey = edge.dst.portId ? endpointKey(edge.dst) : `${edge.id}:dst:${edge.dst.nodeId}`;

    const srcPortIdx = registerPort(srcKey, srcGeom);
    const dstPortIdx = registerPort(dstKey, dstGeom);

    const edgeIdx = edgeIdByIndex.length;
    edgeIdByIndex.push(edge.id);

    const ancestorObs = new Set<number>();
    collectAncestorObstacleIndices(edge.src.nodeId, nodeMap, ancestorObs);
    collectAncestorObstacleIndices(edge.dst.nodeId, nodeMap, ancestorObs);
    if (ancestorObs.size > 0) {
      if (!edgeIgnoreObstacles) edgeIgnoreObstacles = new Array<number[] | null>(edgeIdx).fill(null);
      edgeIgnoreObstacles[edgeIdx] = Array.from(ancestorObs);
    } else if (edgeIgnoreObstacles) {
      edgeIgnoreObstacles.push(null);
    }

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
    ...(edgeIgnoreObstacles ? { edgeIgnoreObstacles } : {}),
    ...(frameBounds ? { frameBounds } : {}),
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

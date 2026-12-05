import {
  SideMask,
  type CardinalSide,
  type Point,
  type Rect,
  type SceneEdge,
  type SceneNode,
  type Size,
} from '@webgme-viz/diagram-core';

export type LayoutDirection = 'LR' | 'TB' | 'RL' | 'BT';
export type LayoutCornerPlacement = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface LayoutPortInput {
  id: string;
  side?: CardinalSide;
  localX?: number;
  localY?: number;
}

export interface LayoutNodeInput {
  id: string;
  w: number;
  h: number;
  x?: number;
  y?: number;
  pinned?: boolean;
  cornerPlacement?: LayoutCornerPlacement;
  isFrame?: boolean;
  framePadding?: number;
  frameInset?: Size;
  frameTopRightInset?: Size;
  parentId?: string;
  isContainer?: boolean;
  containerHeaderHeight?: number;
  containerPadding?: number;
  containerDirection?: LayoutDirection;
  groupId?: string;
  ports?: LayoutPortInput[];
  partition?: number;
  orderIndex?: number;
}

export interface LayoutEdgeInput {
  id: string;
  srcNodeId: string;
  dstNodeId: string;
  srcPortId?: string;
  dstPortId?: string;
  weight?: number;
}

export interface LayoutOptions {
  direction?: LayoutDirection;
  nodeSpacing?: number;
  layerSpacing?: number;
  padding?: number;
  /** Number of columns for GridLayoutEngine (auto-computed if omitted) */
  columns?: number;
  /** Iteration count for iterative layouts (e.g. ForceDirectedLayoutEngine) */
  iterations?: number;
  /** Deterministic PRNG seed for iterative layouts */
  seed?: number;
}

export interface LayoutSnapshot {
  epoch: number;
  nodes: LayoutNodeInput[];
  edges: LayoutEdgeInput[];
  options?: LayoutOptions;
}

export interface LayoutResult {
  epoch: number;
  /** Computed top-left world positions for every laid-out box */
  positions: Record<string, Point>;
  /** Optional computed dimensions (e.g. enclosing diagram frames resized to fit inner content) */
  sizes?: Record<string, Size>;
  /** Optional computed local port coordinates & outward routing angles (e.g. frame boundary ports) */
  portPositions?: Record<
    string,
    Record<string, { localX: number; localY: number; angleDeg?: number; sideMask?: SideMask }>
  >;
  /** Optional pre-computed edge routes (for combined layout+routing engines like ELK/dagre) */
  routes?: Record<string, Point[]>;
  /** Bounding rectangle covering all laid-out nodes */
  bounds?: Rect;
  durationMs?: number;
}

export interface LayoutCapabilities {
  supportsDirections: boolean;
  supportsPinnedNodes: boolean;
  producesRoutes: boolean;
}

/**
 * Pluggable graph layout engine contract, symmetric to `IRouteEngine`.
 * Computes top-left box positions for all nodes (and optionally edge routes),
 * allowing built-in MIT engines or optional external plugins (ELK, dagre, etc.)
 * to be swapped seamlessly on the main thread or in a Web Worker.
 */
export interface ILayoutEngine {
  readonly id: string;
  readonly capabilities: LayoutCapabilities;
  init?(config?: Record<string, unknown>): Promise<void>;
  layout(snapshot: LayoutSnapshot, signal?: AbortSignal): Promise<LayoutResult>;
  dispose(): void;
}

function sideMaskToCardinal(mask: number): CardinalSide | undefined {
  if (mask === SideMask.N) return 'N';
  if (mask === SideMask.E) return 'E';
  if (mask === SideMask.S) return 'S';
  if (mask === SideMask.W) return 'W';
  return undefined;
}

function parseLayoutCornerPlacement(raw: unknown): LayoutCornerPlacement | undefined {
  if (raw === 'top-left' || raw === 'top-right' || raw === 'bottom-left' || raw === 'bottom-right') {
    return raw;
  }
  return undefined;
}

function parseLayoutDirection(raw: unknown): LayoutDirection | undefined {
  if (raw === 'LR' || raw === 'TB' || raw === 'RL' || raw === 'BT') {
    return raw;
  }
  return undefined;
}

export function packLayoutSnapshot(
  epoch: number,
  nodes: readonly SceneNode[],
  edges: readonly SceneEdge[],
  options?: LayoutOptions,
): LayoutSnapshot {
  return {
    epoch,
    nodes: nodes.map((n) => {
      const partition =
        typeof n.data?.layoutPartition === 'number' ? n.data.layoutPartition : undefined;
      const orderIndex =
        typeof n.data?.layoutOrderIndex === 'number' ? n.data.layoutOrderIndex : undefined;
      const pinned = typeof n.data?.layoutPinned === 'boolean' ? n.data.layoutPinned : undefined;
      const cornerPlacement = parseLayoutCornerPlacement(n.data?.layoutCorner);
      const isFrame = n.data?.isDiagramFrame === true ? true : undefined;
      const framePadding =
        typeof n.data?.framePadding === 'number' ? n.data.framePadding : undefined;
      const parentId =
        typeof n.parentId === 'string' && n.parentId.length > 0
          ? n.parentId
          : typeof n.data?.parentId === 'string' && n.data.parentId.length > 0
            ? n.data.parentId
            : undefined;
      const isContainer =
        n.isContainer === true || n.data?.isContainer === true ? true : undefined;
      const containerHeaderHeight =
        typeof n.containerHeaderHeight === 'number'
          ? n.containerHeaderHeight
          : typeof n.data?.containerHeaderHeight === 'number'
            ? n.data.containerHeaderHeight
            : undefined;
      const containerPadding =
        typeof n.data?.containerPadding === 'number' ? n.data.containerPadding : undefined;
      const containerDirection = parseLayoutDirection(n.data?.containerDirection);
      const rawInset = n.data?.frameInset as Partial<Size> | undefined;
      const frameInset: Size | undefined =
        rawInset && typeof rawInset.w === 'number' && typeof rawInset.h === 'number'
          ? { w: rawInset.w, h: rawInset.h }
          : undefined;
      const rawTrInset = n.data?.frameTopRightInset as Partial<Size> | undefined;
      const frameTopRightInset: Size | undefined =
        rawTrInset && typeof rawTrInset.w === 'number' && typeof rawTrInset.h === 'number'
          ? { w: rawTrInset.w, h: rawTrInset.h }
          : undefined;
      const portsList = n.ports ?? [];
      const ports: LayoutPortInput[] | undefined =
        portsList.length > 0
          ? portsList.map((p) => {
              const fs = p.data?.['frameSide'];
              const frameSide: CardinalSide | undefined =
                fs === 'N' || fs === 'E' || fs === 'S' || fs === 'W' ? fs : undefined;
              return {
                id: p.id,
                side: frameSide ?? sideMaskToCardinal(p.sideMask),
                localX: p.localX,
                localY: p.localY,
              };
            })
          : undefined;
      return {
        id: n.id,
        w: n.w,
        h: n.h,
        x: n.x,
        y: n.y,
        ...(pinned !== undefined ? { pinned } : {}),
        ...(cornerPlacement ? { cornerPlacement } : {}),
        ...(isFrame ? { isFrame } : {}),
        ...(framePadding !== undefined ? { framePadding } : {}),
        ...(frameInset ? { frameInset } : {}),
        ...(frameTopRightInset ? { frameTopRightInset } : {}),
        ...(parentId ? { parentId } : {}),
        ...(isContainer ? { isContainer } : {}),
        ...(containerHeaderHeight !== undefined ? { containerHeaderHeight } : {}),
        ...(containerPadding !== undefined ? { containerPadding } : {}),
        ...(containerDirection ? { containerDirection } : {}),
        ...(partition !== undefined ? { partition } : {}),
        ...(orderIndex !== undefined ? { orderIndex } : {}),
        ...(ports ? { ports } : {}),
      };
    }),
    edges: edges.map((e) => ({
      id: e.id,
      srcNodeId: e.src.nodeId,
      dstNodeId: e.dst.nodeId,
      ...(e.src.portId ? { srcPortId: e.src.portId } : {}),
      ...(e.dst.portId ? { dstPortId: e.dst.portId } : {}),
    })),
    options,
  };
}

function computeBounds(
  nodes: readonly LayoutNodeInput[],
  positions: Record<string, Point>,
): Rect | undefined {
  if (nodes.length === 0) return undefined;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const p = positions[n.id];
    if (!p) continue;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x + n.w > maxX) maxX = p.x + n.w;
    if (p.y + n.h > maxY) maxY = p.y + n.h;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function applyPinnedOverrides(
  nodes: readonly LayoutNodeInput[],
  positions: Record<string, Point>,
): void {
  for (const n of nodes) {
    if (n.pinned && n.x !== undefined && n.y !== undefined) {
      positions[n.id] = { x: n.x, y: n.y };
    }
  }
}

/** Deterministic grid layout packing boxes cleanly into rows and columns. */
export class GridLayoutEngine implements ILayoutEngine {
  readonly id = 'grid';
  readonly capabilities: LayoutCapabilities = {
    supportsDirections: false,
    supportsPinnedNodes: true,
    producesRoutes: false,
  };

  async layout(snapshot: LayoutSnapshot): Promise<LayoutResult> {
    const t0 = performance.now();
    const { nodes, options } = snapshot;
    const spacing = options?.nodeSpacing ?? 48;
    const pad = options?.padding ?? 40;
    const positions: Record<string, Point> = {};

    if (nodes.length === 0) {
      return { epoch: snapshot.epoch, positions, durationMs: performance.now() - t0 };
    }

    const cols = options?.columns ?? Math.max(1, Math.ceil(Math.sqrt(nodes.length)));
    const rows = Math.ceil(nodes.length / cols);
    const colWidths = new Array<number>(cols).fill(0);
    const rowHeights = new Array<number>(rows).fill(0);

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      const c = i % cols;
      const r = Math.floor(i / cols);
      if (n.w > colWidths[c]!) colWidths[c] = n.w;
      if (n.h > rowHeights[r]!) rowHeights[r] = n.h;
    }

    const colX: number[] = [];
    let cx = pad;
    for (let c = 0; c < cols; c++) {
      colX.push(cx);
      cx += colWidths[c]! + spacing;
    }

    const rowY: number[] = [];
    let cy = pad;
    for (let r = 0; r < rows; r++) {
      rowY.push(cy);
      cy += rowHeights[r]! + spacing;
    }

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      const c = i % cols;
      const r = Math.floor(i / cols);
      positions[n.id] = {
        x: Math.round(colX[c]! + (colWidths[c]! - n.w) / 2),
        y: Math.round(rowY[r]! + (rowHeights[r]! - n.h) / 2),
      };
    }

    applyPinnedOverrides(nodes, positions);
    return {
      epoch: snapshot.epoch,
      positions,
      bounds: computeBounds(nodes, positions),
      durationMs: performance.now() - t0,
    };
  }

  dispose(): void {
    // Stateless
  }
}

/**
 * Sugiyama-style layered DAG layout (DFS cycle removal, longest-path layering,
 * barycenter crossing minimization, centered band placement). Supports LR, TB, RL, BT.
 */
export class LayeredDagLayoutEngine implements ILayoutEngine {
  readonly id = 'layered';
  readonly capabilities: LayoutCapabilities = {
    supportsDirections: true,
    supportsPinnedNodes: true,
    producesRoutes: false,
  };

  async layout(snapshot: LayoutSnapshot): Promise<LayoutResult> {
    const t0 = performance.now();
    const { nodes, edges, options } = snapshot;
    const dir = options?.direction ?? 'LR';
    const nodeSpacing = options?.nodeSpacing ?? 44;
    const layerSpacing = options?.layerSpacing ?? 96;
    const pad = options?.padding ?? 40;
    const positions: Record<string, Point> = {};

    if (nodes.length === 0) {
      return { epoch: snapshot.epoch, positions, durationMs: performance.now() - t0 };
    }

    const nodeById = new Map<string, LayoutNodeInput>();
    const outAdj = new Map<string, string[]>();
    const inAdj = new Map<string, string[]>();
    for (const n of nodes) {
      nodeById.set(n.id, n);
      outAdj.set(n.id, []);
      inAdj.set(n.id, []);
    }

    // 1. Build acyclic adjacency via DFS back-edge reversal
    const rawOut = new Map<string, string[]>();
    for (const n of nodes) rawOut.set(n.id, []);
    for (const e of edges) {
      if (e.srcNodeId === e.dstNodeId) continue;
      if (!nodeById.has(e.srcNodeId) || !nodeById.has(e.dstNodeId)) continue;
      rawOut.get(e.srcNodeId)!.push(e.dstNodeId);
    }

    const color = new Map<string, number>(); // 0=white, 1=gray, 2=black
    const addDagEdge = (u: string, v: string) => {
      outAdj.get(u)!.push(v);
      inAdj.get(v)!.push(u);
    };
    const dfs = (u: string) => {
      color.set(u, 1);
      for (const v of rawOut.get(u)!) {
        const c = color.get(v) ?? 0;
        if (c === 1) {
          // Back-edge: reverse to break cycle
          addDagEdge(v, u);
        } else {
          addDagEdge(u, v);
          if (c === 0) dfs(v);
        }
      }
      color.set(u, 2);
    };
    for (const n of nodes) {
      if ((color.get(n.id) ?? 0) === 0) dfs(n.id);
    }

    // 2. Longest-path layering (Kahn topological sort)
    const inDeg = new Map<string, number>();
    const rank = new Map<string, number>();
    const queue: string[] = [];
    for (const n of nodes) {
      const deg = inAdj.get(n.id)!.length;
      inDeg.set(n.id, deg);
      rank.set(n.id, 0);
      if (deg === 0) queue.push(n.id);
    }

    let qi = 0;
    while (qi < queue.length) {
      const u = queue[qi++]!;
      const rU = rank.get(u)!;
      for (const v of outAdj.get(u)!) {
        if (rU + 1 > rank.get(v)!) rank.set(v, rU + 1);
        const nextDeg = inDeg.get(v)! - 1;
        inDeg.set(v, nextDeg);
        if (nextDeg === 0) queue.push(v);
      }
    }

    const maxRank = Math.max(0, ...rank.values());
    const layers: string[][] = Array.from({ length: maxRank + 1 }, () => []);
    for (const n of nodes) {
      layers[rank.get(n.id)!]!.push(n.id);
    }

    // 3. Barycenter crossing reduction (2 forward/backward sweeps)
    const orderIdx = new Map<string, number>();
    const refreshIdx = () => {
      for (const layer of layers) {
        layer.forEach((id, idx) => orderIdx.set(id, idx));
      }
    };
    refreshIdx();

    const sortByNeighbors = (layer: string[], adj: Map<string, string[]>) => {
      const scores = new Map<string, number>();
      for (let i = 0; i < layer.length; i++) {
        const id = layer[i]!;
        const nbrs = adj.get(id)!;
        if (nbrs.length === 0) {
          scores.set(id, i);
        } else {
          let sum = 0;
          for (const nb of nbrs) sum += orderIdx.get(nb) ?? 0;
          scores.set(id, sum / nbrs.length);
        }
      }
      layer.sort((a, b) => scores.get(a)! - scores.get(b)!);
    };

    for (let sweep = 0; sweep < 2; sweep++) {
      for (let l = 1; l < layers.length; l++) {
        sortByNeighbors(layers[l]!, inAdj);
        refreshIdx();
      }
      for (let l = layers.length - 2; l >= 0; l--) {
        sortByNeighbors(layers[l]!, outAdj);
        refreshIdx();
      }
    }

    // 4. Coordinate assignment (primary axis along direction, secondary centered)
    const isHoriz = dir === 'LR' || dir === 'RL';
    const reversed = dir === 'RL' || dir === 'BT';
    const orderedLayers = reversed ? [...layers].reverse() : layers;

    const layerPrimarySize = orderedLayers.map((layer) =>
      Math.max(1, ...layer.map((id) => (isHoriz ? nodeById.get(id)!.w : nodeById.get(id)!.h))),
    );
    const layerSecondarySpan = orderedLayers.map((layer) => {
      let span = 0;
      for (let i = 0; i < layer.length; i++) {
        const n = nodeById.get(layer[i]!)!;
        span += isHoriz ? n.h : n.w;
        if (i > 0) span += nodeSpacing;
      }
      return span;
    });
    const maxSecondary = Math.max(0, ...layerSecondarySpan);

    let primaryCursor = pad;
    for (let l = 0; l < orderedLayers.length; l++) {
      const layer = orderedLayers[l]!;
      const bandDepth = layerPrimarySize[l]!;
      let secCursor = pad + (maxSecondary - layerSecondarySpan[l]!) / 2;

      for (const id of layer) {
        const n = nodeById.get(id)!;
        if (isHoriz) {
          positions[id] = {
            x: Math.round(primaryCursor + (bandDepth - n.w) / 2),
            y: Math.round(secCursor),
          };
          secCursor += n.h + nodeSpacing;
        } else {
          positions[id] = {
            x: Math.round(secCursor),
            y: Math.round(primaryCursor + (bandDepth - n.h) / 2),
          };
          secCursor += n.w + nodeSpacing;
        }
      }
      primaryCursor += bandDepth + layerSpacing;
    }

    applyPinnedOverrides(nodes, positions);
    return {
      epoch: snapshot.epoch,
      positions,
      bounds: computeBounds(nodes, positions),
      durationMs: performance.now() - t0,
    };
  }

  dispose(): void {
    // Stateless
  }
}

/** Tidy hierarchical tree / forest layout (supports TB, LR, BT, RL). */
export class TreeLayoutEngine implements ILayoutEngine {
  readonly id = 'tree';
  readonly capabilities: LayoutCapabilities = {
    supportsDirections: true,
    supportsPinnedNodes: true,
    producesRoutes: false,
  };

  async layout(snapshot: LayoutSnapshot): Promise<LayoutResult> {
    const t0 = performance.now();
    const { nodes, edges, options } = snapshot;
    const dir = options?.direction ?? 'TB';
    const nodeSpacing = options?.nodeSpacing ?? 40;
    const layerSpacing = options?.layerSpacing ?? 84;
    const pad = options?.padding ?? 40;
    const positions: Record<string, Point> = {};

    if (nodes.length === 0) {
      return { epoch: snapshot.epoch, positions, durationMs: performance.now() - t0 };
    }

    const nodeById = new Map<string, LayoutNodeInput>();
    const rawChildren = new Map<string, string[]>();
    const inDeg = new Map<string, number>();
    for (const n of nodes) {
      nodeById.set(n.id, n);
      rawChildren.set(n.id, []);
      inDeg.set(n.id, 0);
    }
    for (const e of edges) {
      if (e.srcNodeId === e.dstNodeId) continue;
      if (!nodeById.has(e.srcNodeId) || !nodeById.has(e.dstNodeId)) continue;
      rawChildren.get(e.srcNodeId)!.push(e.dstNodeId);
      inDeg.set(e.dstNodeId, inDeg.get(e.dstNodeId)! + 1);
    }

    // Build spanning forest from in-degree 0 roots (fallback to any unvisited cycle component)
    const visited = new Set<string>();
    const children = new Map<string, string[]>();
    const roots: string[] = [];

    const buildTree = (u: string) => {
      visited.add(u);
      const kids: string[] = [];
      for (const v of rawChildren.get(u)!) {
        if (!visited.has(v)) {
          kids.push(v);
          buildTree(v);
        }
      }
      children.set(u, kids);
    };

    for (const n of nodes) {
      if (inDeg.get(n.id) === 0 && !visited.has(n.id)) {
        roots.push(n.id);
        buildTree(n.id);
      }
    }
    for (const n of nodes) {
      if (!visited.has(n.id)) {
        roots.push(n.id);
        buildTree(n.id);
      }
    }

    const isHoriz = dir === 'LR' || dir === 'RL';
    const reversed = dir === 'RL' || dir === 'BT';

    // Measure subtree breadth & depth
    const breadth = new Map<string, number>();
    const depth = new Map<string, number>();
    const depthMaxThick: number[] = [];

    const measure = (u: string, d: number): number => {
      depth.set(u, d);
      const n = nodeById.get(u)!;
      const thick = isHoriz ? n.w : n.h;
      const ownB = isHoriz ? n.h : n.w;
      depthMaxThick[d] = Math.max(depthMaxThick[d] ?? 0, thick);
      const kids = children.get(u)!;
      if (kids.length === 0) {
        breadth.set(u, ownB);
        return ownB;
      }
      let sum = 0;
      for (let i = 0; i < kids.length; i++) {
        sum += measure(kids[i]!, d + 1);
        if (i > 0) sum += nodeSpacing;
      }
      const total = Math.max(ownB, sum);
      breadth.set(u, total);
      return total;
    };

    for (const r of roots) measure(r, 0);

    const depthOffsets: number[] = [];
    let dCur = pad;
    const totalLevels = depthMaxThick.length;
    for (let l = 0; l < totalLevels; l++) {
      depthOffsets.push(dCur);
      dCur += depthMaxThick[l]! + layerSpacing;
    }
    const maxDepthEnd = dCur - layerSpacing;

    const place = (u: string, secStart: number) => {
      const n = nodeById.get(u)!;
      const d = depth.get(u)!;
      const b = breadth.get(u)!;
      const ownB = isHoriz ? n.h : n.w;
      const ownThick = isHoriz ? n.w : n.h;
      const secPos = secStart + (b - ownB) / 2;
      const primPos = reversed
        ? pad + maxDepthEnd - depthOffsets[d]! - ownThick
        : depthOffsets[d]! + (depthMaxThick[d]! - ownThick) / 2;

      positions[u] = isHoriz
        ? { x: Math.round(primPos), y: Math.round(secPos) }
        : { x: Math.round(secPos), y: Math.round(primPos) };

      const kids = children.get(u)!;
      let kidsTotal = 0;
      for (let i = 0; i < kids.length; i++) {
        kidsTotal += breadth.get(kids[i]!)!;
        if (i > 0) kidsTotal += nodeSpacing;
      }
      let cur = secStart + (b - kidsTotal) / 2;
      for (const k of kids) {
        place(k, cur);
        cur += breadth.get(k)! + nodeSpacing;
      }
    };

    let rootCursor = pad;
    for (const r of roots) {
      place(r, rootCursor);
      rootCursor += breadth.get(r)! + nodeSpacing * 1.5;
    }

    applyPinnedOverrides(nodes, positions);
    return {
      epoch: snapshot.epoch,
      positions,
      bounds: computeBounds(nodes, positions),
      durationMs: performance.now() - t0,
    };
  }

  dispose(): void {
    // Stateless
  }
}

function seededRand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic Fruchterman-Reingold force-directed layout with box-overlap separation. */
export class ForceDirectedLayoutEngine implements ILayoutEngine {
  readonly id = 'force';
  readonly capabilities: LayoutCapabilities = {
    supportsDirections: false,
    supportsPinnedNodes: true,
    producesRoutes: false,
  };

  async layout(snapshot: LayoutSnapshot): Promise<LayoutResult> {
    const t0 = performance.now();
    const { nodes, edges, options } = snapshot;
    const spacing = options?.nodeSpacing ?? 48;
    const pad = options?.padding ?? 40;
    const iterations = options?.iterations ?? 80;
    const rand = seededRand(options?.seed ?? 42);
    const positions: Record<string, Point> = {};

    if (nodes.length === 0) {
      return { epoch: snapshot.epoch, positions, durationMs: performance.now() - t0 };
    }

    const idxById = new Map<string, number>();
    const avgSize =
      nodes.reduce((acc, n) => acc + Math.max(n.w, n.h), 0) / nodes.length;
    const k = Math.max(120, avgSize + spacing * 1.6);

    const cx = new Float64Array(nodes.length);
    const cy = new Float64Array(nodes.length);
    const radius = Math.max(120, k * Math.sqrt(nodes.length) * 0.45);

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      idxById.set(n.id, i);
      if (n.pinned && n.x !== undefined && n.y !== undefined) {
        cx[i] = n.x + n.w / 2;
        cy[i] = n.y + n.h / 2;
      } else {
        const angle = (i / nodes.length) * Math.PI * 2;
        cx[i] = radius * Math.cos(angle) + (rand() - 0.5) * 16;
        cy[i] = radius * Math.sin(angle) + (rand() - 0.5) * 16;
      }
    }

    const edgePairs: Array<[number, number]> = [];
    for (const e of edges) {
      const u = idxById.get(e.srcNodeId);
      const v = idxById.get(e.dstNodeId);
      if (u !== undefined && v !== undefined && u !== v) edgePairs.push([u, v]);
    }

    const dx = new Float64Array(nodes.length);
    const dy = new Float64Array(nodes.length);
    const kSq = k * k;

    for (let iter = 0; iter < iterations; iter++) {
      dx.fill(0);
      dy.fill(0);
      const temp = k * 0.6 * (1 - iter / iterations) + 4;

      // Pairwise repulsion
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          let vx = cx[i]! - cx[j]!;
          let vy = cy[i]! - cy[j]!;
          let dist = Math.hypot(vx, vy);
          if (dist < 1) {
            vx = 1;
            vy = 0;
            dist = 1;
          }
          const force = kSq / dist;
          const fx = (vx / dist) * force;
          const fy = (vy / dist) * force;
          dx[i]! += fx;
          dy[i]! += fy;
          dx[j]! -= fx;
          dy[j]! -= fy;
        }
      }

      // Edge attraction
      for (const [u, v] of edgePairs) {
        const vx = cx[u]! - cx[v]!;
        const vy = cy[u]! - cy[v]!;
        const dist = Math.max(1, Math.hypot(vx, vy));
        const force = (dist * dist) / k;
        const fx = (vx / dist) * force;
        const fy = (vy / dist) * force;
        dx[u]! -= fx;
        dy[u]! -= fy;
        dx[v]! += fx;
        dy[v]! += fy;
      }

      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i]!.pinned) continue;
        const disp = Math.hypot(dx[i]!, dy[i]!);
        if (disp > 0) {
          const step = Math.min(disp, temp);
          cx[i]! += (dx[i]! / disp) * step;
          cy[i]! += (dy[i]! / disp) * step;
        }
      }
    }

    // Box-overlap separation passes
    for (let pass = 0; pass < 12; pass++) {
      let moved = false;
      for (let i = 0; i < nodes.length; i++) {
        const ni = nodes[i]!;
        for (let j = i + 1; j < nodes.length; j++) {
          const nj = nodes[j]!;
          const minX = (ni.w + nj.w) / 2 + spacing;
          const minY = (ni.h + nj.h) / 2 + spacing;
          const ox = minX - Math.abs(cx[i]! - cx[j]!);
          const oy = minY - Math.abs(cy[i]! - cy[j]!);
          if (ox > 0 && oy > 0) {
            moved = true;
            if (ox < oy) {
              const sign = cx[i]! >= cx[j]! ? 1 : -1;
              if (!ni.pinned) cx[i]! += sign * (ox / 2 + 1);
              if (!nj.pinned) cx[j]! -= sign * (ox / 2 + 1);
            } else {
              const sign = cy[i]! >= cy[j]! ? 1 : -1;
              if (!ni.pinned) cy[i]! += sign * (oy / 2 + 1);
              if (!nj.pinned) cy[j]! -= sign * (oy / 2 + 1);
            }
          }
        }
      }
      if (!moved) break;
    }

    // Shift into positive coordinate space with padding (unless pinned)
    let minX = Infinity;
    let minY = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      minX = Math.min(minX, cx[i]! - n.w / 2);
      minY = Math.min(minY, cy[i]! - n.h / 2);
    }
    const shiftX = pad - minX;
    const shiftY = pad - minY;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      positions[n.id] = {
        x: Math.round(cx[i]! - n.w / 2 + shiftX),
        y: Math.round(cy[i]! - n.h / 2 + shiftY),
      };
    }

    applyPinnedOverrides(nodes, positions);
    return {
      epoch: snapshot.epoch,
      positions,
      bounds: computeBounds(nodes, positions),
      durationMs: performance.now() - t0,
    };
  }

  dispose(): void {
    // Stateless
  }
}

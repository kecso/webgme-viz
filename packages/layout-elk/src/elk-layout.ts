import ELK, {
  type ELK as ElkInstance,
  type ElkExtendedEdge,
  type ElkNode,
  type ElkPort,
} from 'elkjs/lib/elk.bundled.js';
import type { CardinalSide, Point, Rect } from '@webgme-viz/diagram-core';
import type {
  ILayoutEngine,
  LayoutCapabilities,
  LayoutDirection,
  LayoutNodeInput,
  LayoutResult,
  LayoutSnapshot,
} from '@webgme-viz/routing-core';

export interface ElkLayoutOptions {
  /** Override default ELK algorithm (defaults to `'layered'`). */
  algorithm?: string;
  /** Additional raw ELK layout options merged onto the root graph. */
  elkOptions?: Record<string, string>;
}

const DIRECTION_MAP: Record<LayoutDirection, string> = {
  LR: 'RIGHT',
  TB: 'DOWN',
  RL: 'LEFT',
  BT: 'UP',
};

const SIDE_MAP: Record<CardinalSide, string> = {
  N: 'NORTH',
  E: 'EAST',
  S: 'SOUTH',
  W: 'WEST',
};

function portKey(nodeId: string, portId: string): string {
  return `${nodeId}::${portId}`;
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
  return Number.isFinite(minX) ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : undefined;
}

/**
 * Flat port-aware and mental-map-anchored ELK layout engine (`elkjs/lib/elk.bundled.js`).
 */
export class ElkLayoutEngine implements ILayoutEngine {
  readonly id = 'elk-layered';
  readonly capabilities: LayoutCapabilities = {
    supportsDirections: true,
    supportsPinnedNodes: true,
    producesRoutes: false,
  };

  private elk: ElkInstance | null = null;
  private readonly algorithm: string;
  private readonly extraElkOptions: Record<string, string>;

  constructor(options: ElkLayoutOptions = {}) {
    this.algorithm = options.algorithm ?? 'layered';
    this.extraElkOptions = options.elkOptions ?? {};
  }

  private getElk(): ElkInstance {
    if (!this.elk) {
      this.elk = new ELK();
    }
    return this.elk;
  }

  async layout(snapshot: LayoutSnapshot, signal?: AbortSignal): Promise<LayoutResult> {
    const t0 = performance.now();
    const { nodes, edges, options } = snapshot;
    const positions: Record<string, Point> = {};

    if (signal?.aborted) {
      throw new Error('Layout aborted');
    }

    if (nodes.length === 0) {
      return { epoch: snapshot.epoch, positions, durationMs: performance.now() - t0 };
    }

    const direction = DIRECTION_MAP[options?.direction ?? 'LR'];
    const nodeSpacing = options?.nodeSpacing ?? 48;
    const layerSpacing = options?.layerSpacing ?? 72;
    const pad = options?.padding ?? 40;
    const hasPartition = nodes.some((n) => n.partition !== undefined);

    // Deterministic input order so mental-map stability holds across perspective toggles
    const sortedNodes = [...nodes].sort((a, b) => {
      const oa = a.orderIndex ?? Number.MAX_SAFE_INTEGER;
      const ob = b.orderIndex ?? Number.MAX_SAFE_INTEGER;
      if (oa !== ob) return oa - ob;
      return a.id.localeCompare(b.id);
    });

    const nodePortIds = new Map<string, Set<string>>();
    const children: ElkNode[] = sortedNodes.map((n) => {
      const portIds = new Set<string>();
      const ports: ElkPort[] | undefined = n.ports?.map((p) => {
        const eid = portKey(n.id, p.id);
        portIds.add(p.id);
        const portSide = p.side ? SIDE_MAP[p.side] : undefined;
        return {
          id: eid,
          x: p.localX,
          y: p.localY,
          width: 8,
          height: 8,
          ...(portSide ? { layoutOptions: { 'org.eclipse.elk.port.side': portSide } } : {}),
        };
      });
      nodePortIds.set(n.id, portIds);

      const nodeOpts: Record<string, string> = {};
      if (ports && ports.length > 0) {
        nodeOpts['org.eclipse.elk.portConstraints'] = 'FIXED_SIDE';
      }
      if (n.partition !== undefined) {
        nodeOpts['org.eclipse.elk.partitioning.partition'] = String(n.partition);
      }

      return {
        id: n.id,
        width: n.w,
        height: n.h,
        ...(ports ? { ports } : {}),
        ...(Object.keys(nodeOpts).length > 0 ? { layoutOptions: nodeOpts } : {}),
      };
    });

    const nodeIds = new Set(nodes.map((n) => n.id));
    const elkEdges: ElkExtendedEdge[] = [];
    for (const e of edges) {
      if (!nodeIds.has(e.srcNodeId) || !nodeIds.has(e.dstNodeId)) continue;
      const srcPorts = nodePortIds.get(e.srcNodeId);
      const dstPorts = nodePortIds.get(e.dstNodeId);
      const srcRef =
        e.srcPortId && srcPorts?.has(e.srcPortId)
          ? portKey(e.srcNodeId, e.srcPortId)
          : e.srcNodeId;
      const dstRef =
        e.dstPortId && dstPorts?.has(e.dstPortId)
          ? portKey(e.dstNodeId, e.dstPortId)
          : e.dstNodeId;
      elkEdges.push({
        id: e.id,
        sources: [srcRef],
        targets: [dstRef],
      });
    }

    const graphOptions: Record<string, string> = {
      'org.eclipse.elk.algorithm': this.algorithm,
      'org.eclipse.elk.direction': direction,
      'org.eclipse.elk.spacing.nodeNode': String(nodeSpacing),
      'org.eclipse.elk.spacing.edgeNode': '28',
      'org.eclipse.elk.layered.spacing.nodeNodeBetweenLayers': String(layerSpacing),
      'org.eclipse.elk.layered.spacing.edgeNodeBetweenLayers': '28',
      'org.eclipse.elk.padding': `[top=${pad},left=${pad},bottom=${pad},right=${pad}]`,
      'org.eclipse.elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      ...(hasPartition ? { 'org.eclipse.elk.partitioning.activate': 'true' } : {}),
      ...this.extraElkOptions,
    };

    const laidOut = await this.getElk().layout({
      id: 'root',
      layoutOptions: graphOptions,
      children,
      edges: elkEdges,
    });

    if (signal?.aborted) {
      throw new Error('Layout aborted');
    }

    for (const child of laidOut.children ?? []) {
      positions[child.id] = {
        x: Math.round(child.x ?? pad),
        y: Math.round(child.y ?? pad),
      };
    }

    // Preserve pinned coordinates when provided
    for (const n of nodes) {
      if (n.pinned && n.x !== undefined && n.y !== undefined) {
        positions[n.id] = { x: n.x, y: n.y };
      }
    }

    return {
      epoch: snapshot.epoch,
      positions,
      bounds: computeBounds(nodes, positions),
      durationMs: performance.now() - t0,
    };
  }

  dispose(): void {
    this.elk = null;
  }
}

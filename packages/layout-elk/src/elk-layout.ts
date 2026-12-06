import ELK, {
  type ELK as ElkInstance,
  type ElkExtendedEdge,
  type ElkNode,
  type ElkPort,
} from 'elkjs/lib/elk.bundled.js';
import { SideMask, type CardinalSide, type Point, type Rect, type Size } from '@webgme-viz/diagram-core';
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
  /**
   * Compound container layout mode:
   * - `'include'` (default): passes `'INCLUDE_CHILDREN'` globally across all nested graphs
   *   so ELK aligns cross-boundary transitions cleanly with external nodes.
   * - `'separate'`: lays out each compound container independently (`SEPARATE_CHILDREN`)
   *   and lifts cross-boundary edges to LCA containers (preserves outer order, opt-in).
   */
  hierarchyHandling?: 'separate' | 'include';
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
  private readonly hierarchyHandling: 'separate' | 'include';
  private readonly extraElkOptions: Record<string, string>;

  constructor(options: ElkLayoutOptions = {}) {
    this.algorithm = options.algorithm ?? 'layered';
    this.hierarchyHandling = options.hierarchyHandling ?? 'include';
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
    // Deterministic input order so mental-map stability holds across perspective toggles
    const sortedNodes = [...nodes].sort((a, b) => {
      const oa = a.orderIndex ?? Number.MAX_SAFE_INTEGER;
      const ob = b.orderIndex ?? Number.MAX_SAFE_INTEGER;
      if (oa !== ob) return oa - ob;
      return a.id.localeCompare(b.id);
    });

    const frameNodes = sortedNodes.filter((n) => n.isFrame === true);
    const cornerNodes = sortedNodes.filter((n) => !n.isFrame && n.cornerPlacement !== undefined);
    const flowNodes = sortedNodes.filter((n) => !n.isFrame && n.cornerPlacement === undefined);
    const hasPartition = flowNodes.some((n) => n.partition !== undefined);
    const containerSizes: Record<string, Size> = {};

    if (flowNodes.length > 0) {
      const flowNodeById = new Map(flowNodes.map((n) => [n.id, n]));
      const effectiveParent = new Map<string, string>();
      for (const n of flowNodes) {
        if (!n.parentId || n.parentId === n.id || !flowNodeById.has(n.parentId)) continue;
        // Cycle guard along parent chain
        const seen = new Set<string>([n.id]);
        let cur: string | undefined = n.parentId;
        let valid = true;
        while (cur) {
          if (seen.has(cur)) {
            valid = false;
            break;
          }
          seen.add(cur);
          const parentNode = flowNodeById.get(cur);
          cur = parentNode?.parentId && flowNodeById.has(parentNode.parentId) ? parentNode.parentId : undefined;
        }
        if (valid) {
          effectiveParent.set(n.id, n.parentId);
        }
      }

      const childrenByParent = new Map<string, LayoutNodeInput[]>();
      const topLevelFlowNodes: LayoutNodeInput[] = [];
      for (const n of flowNodes) {
        const pid = effectiveParent.get(n.id);
        if (pid) {
          const list = childrenByParent.get(pid) ?? [];
          list.push(n);
          childrenByParent.set(pid, list);
        } else {
          topLevelFlowNodes.push(n);
        }
      }

      const hasCompound = flowNodes.some((n) => effectiveParent.has(n.id) || n.isContainer === true);
      const nodePortIds = new Map<string, Set<string>>();

      for (const n of flowNodes) {
        const portIds = new Set<string>();
        for (const p of n.ports ?? []) {
          portIds.add(p.id);
        }
        nodePortIds.set(n.id, portIds);
      }

      const edgesByContainer = new Map<string, ElkExtendedEdge[]>();
      const rootEdges: ElkExtendedEdge[] = [];
      const ancestorChain = (nodeId: string): string[] => {
        const list = [nodeId];
        const seen = new Set<string>([nodeId]);
        let cur = effectiveParent.get(nodeId);
        while (cur && !seen.has(cur)) {
          seen.add(cur);
          list.push(cur);
          cur = effectiveParent.get(cur);
        }
        return list;
      };

      const flowNodeIds = new Set(flowNodes.map((n) => n.id));
      for (const e of edges) {
        if (!flowNodeIds.has(e.srcNodeId) || !flowNodeIds.has(e.dstNodeId)) continue;
        const srcPorts = nodePortIds.get(e.srcNodeId);
        const dstPorts = nodePortIds.get(e.dstNodeId);
        const srcChain = ancestorChain(e.srcNodeId);
        const dstChain = ancestorChain(e.dstNodeId);

        if (this.hierarchyHandling === 'include') {
          const srcRef =
            e.srcPortId && srcPorts?.has(e.srcPortId)
              ? portKey(e.srcNodeId, e.srcPortId)
              : e.srcNodeId;
          const dstRef =
            e.dstPortId && dstPorts?.has(e.dstPortId)
              ? portKey(e.dstNodeId, e.dstPortId)
              : e.dstNodeId;
          const elkEdge: ElkExtendedEdge = {
            id: e.id,
            sources: [srcRef],
            targets: [dstRef],
          };
          const dstAncSet = new Set(dstChain.slice(1));
          const lca = srcChain.slice(1).find((a) => dstAncSet.has(a));
          if (lca) {
            const list = edgesByContainer.get(lca) ?? [];
            list.push(elkEdge);
            edgesByContainer.set(lca, list);
          } else {
            rootEdges.push(elkEdge);
          }
          continue;
        }

        // Opt-in `'separate'` hierarchy handling: skip parent-descendant edges and lift
        // cross-boundary edges to LCA children so inner expansion preserves outer topology.
        if (e.srcNodeId !== e.dstNodeId && (srcChain.includes(e.dstNodeId) || dstChain.includes(e.srcNodeId))) {
          continue;
        }
        const dstAncSet = new Set(dstChain.slice(1));
        const lca = srcChain.slice(1).find((a) => dstAncSet.has(a));
        const liftedSrcNode = lca ? srcChain[srcChain.indexOf(lca) - 1]! : srcChain[srcChain.length - 1]!;
        const liftedDstNode = lca ? dstChain[dstChain.indexOf(lca) - 1]! : dstChain[dstChain.length - 1]!;
        const srcRef =
          liftedSrcNode === e.srcNodeId && e.srcPortId && srcPorts?.has(e.srcPortId)
            ? portKey(e.srcNodeId, e.srcPortId)
            : liftedSrcNode;
        const dstRef =
          liftedDstNode === e.dstNodeId && e.dstPortId && dstPorts?.has(e.dstPortId)
            ? portKey(e.dstNodeId, e.dstPortId)
            : liftedDstNode;
        const elkEdge: ElkExtendedEdge = {
          id: e.id,
          sources: [srcRef],
          targets: [dstRef],
        };
        if (lca) {
          const list = edgesByContainer.get(lca) ?? [];
          list.push(elkEdge);
          edgesByContainer.set(lca, list);
        } else {
          rootEdges.push(elkEdge);
        }
      }

      const buildElkNode = (n: LayoutNodeInput): ElkNode => {
        const ports: ElkPort[] | undefined = n.ports?.map((p) => {
          const eid = portKey(n.id, p.id);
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

        const nodeOpts: Record<string, string> = {};
        if (ports && ports.length > 0) {
          nodeOpts['org.eclipse.elk.portConstraints'] = 'FIXED_SIDE';
        }
        if (n.partition !== undefined) {
          nodeOpts['org.eclipse.elk.partitioning.partition'] = String(n.partition);
        }

        const childList = childrenByParent.get(n.id) ?? [];
        const isContainerNode = childList.length > 0 || n.isContainer === true;
        if (isContainerNode) {
          const cPad = n.containerPadding ?? 24;
          const headerH = n.containerHeaderHeight ?? 34;
          nodeOpts['org.eclipse.elk.padding'] = `[top=${headerH + cPad},left=${cPad},bottom=${cPad},right=${cPad}]`;
          nodeOpts['org.eclipse.elk.nodeSize.constraints'] = 'MINIMUM_SIZE';
          nodeOpts['org.eclipse.elk.nodeSize.minimum'] = `(${Math.max(n.w, 120)},${Math.max(n.h, headerH + cPad * 2)})`;
          nodeOpts['org.eclipse.elk.spacing.nodeNode'] = String(Math.max(24, Math.round(nodeSpacing * 0.75)));
          nodeOpts['org.eclipse.elk.layered.spacing.nodeNodeBetweenLayers'] = String(
            Math.max(40, Math.round(layerSpacing * 0.75)),
          );
          if (this.hierarchyHandling === 'separate') {
            nodeOpts['org.eclipse.elk.layered.considerModelOrder.strategy'] = 'NODES_AND_EDGES';
            nodeOpts['org.eclipse.elk.direction'] = DIRECTION_MAP[n.containerDirection ?? options?.direction ?? 'LR'];
          } else if (n.containerDirection) {
            nodeOpts['org.eclipse.elk.direction'] = DIRECTION_MAP[n.containerDirection];
          }
        }

        const containerEdges = edgesByContainer.get(n.id);
        return {
          id: n.id,
          width: n.w,
          height: n.h,
          ...(ports ? { ports } : {}),
          ...(childList.length > 0 ? { children: childList.map(buildElkNode) } : {}),
          ...(containerEdges && containerEdges.length > 0 ? { edges: containerEdges } : {}),
          ...(Object.keys(nodeOpts).length > 0 ? { layoutOptions: nodeOpts } : {}),
        };
      };

      const children: ElkNode[] = topLevelFlowNodes.map(buildElkNode);

      const edgeNodeSpacing = Math.max(28, Math.round(nodeSpacing * 0.42));
      const edgeEdgeSpacing = Math.max(16, Math.round(nodeSpacing * 0.28));

      const graphOptions: Record<string, string> = {
        'org.eclipse.elk.algorithm': this.algorithm,
        'org.eclipse.elk.direction': direction,
        'org.eclipse.elk.spacing.nodeNode': String(nodeSpacing),
        'org.eclipse.elk.spacing.edgeNode': String(edgeNodeSpacing),
        'org.eclipse.elk.spacing.edgeEdge': String(edgeEdgeSpacing),
        'org.eclipse.elk.layered.spacing.nodeNodeBetweenLayers': String(layerSpacing),
        'org.eclipse.elk.layered.spacing.edgeNodeBetweenLayers': String(edgeNodeSpacing),
        'org.eclipse.elk.layered.spacing.edgeEdgeBetweenLayers': String(edgeEdgeSpacing),
        'org.eclipse.elk.padding': `[top=${pad},left=${pad},bottom=${pad},right=${pad}]`,
        'org.eclipse.elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
        ...(hasCompound
          ? {
              'org.eclipse.elk.hierarchyHandling':
                this.hierarchyHandling === 'include' ? 'INCLUDE_CHILDREN' : 'SEPARATE_CHILDREN',
            }
          : {}),
        ...(hasPartition ? { 'org.eclipse.elk.partitioning.activate': 'true' } : {}),
        ...this.extraElkOptions,
      };

      const laidOut = await this.getElk().layout({
        id: 'root',
        layoutOptions: graphOptions,
        children,
        edges: rootEdges,
      });

      if (signal?.aborted) {
        throw new Error('Layout aborted');
      }

      const collectWorld = (elkNodes: readonly ElkNode[] | undefined, offsetX: number, offsetY: number, isRootLevel: boolean): void => {
        if (!elkNodes) return;
        for (const child of elkNodes) {
          const wx = Math.round(offsetX + (child.x ?? (isRootLevel ? pad : 0)));
          const wy = Math.round(offsetY + (child.y ?? (isRootLevel ? pad : 0)));
          positions[child.id] = { x: wx, y: wy };
          const orig = flowNodeById.get(child.id);
          const isContainerNode =
            (childrenByParent.get(child.id)?.length ?? 0) > 0 || orig?.isContainer === true;
          if (orig && isContainerNode) {
            containerSizes[child.id] = {
              w: Math.round(Math.max(orig.w, child.width ?? orig.w)),
              h: Math.round(Math.max(orig.h, child.height ?? orig.h)),
            };
          }
          if (child.children && child.children.length > 0) {
            collectWorld(child.children, wx, wy, false);
          }
        }
      };

      collectWorld(laidOut.children, 0, 0, true);

      // Preserve pinned coordinates when provided on flow nodes
      for (const n of flowNodes) {
        if (n.pinned && n.x !== undefined && n.y !== undefined) {
          positions[n.id] = { x: n.x, y: n.y };
        }
      }
    }

    const effectiveFlowNodes = flowNodes.map((n) =>
      containerSizes[n.id] ? { ...n, ...containerSizes[n.id] } : n,
    );

    if (cornerNodes.length > 0) {
      const cornerGap = Math.max(24, Math.round(nodeSpacing * 0.6));
      const topLeftNodes = cornerNodes.filter((n) => n.cornerPlacement === 'top-left');
      const topRightNodes = cornerNodes.filter((n) => n.cornerPlacement === 'top-right');
      const bottomLeftNodes = cornerNodes.filter((n) => n.cornerPlacement === 'bottom-left');
      const bottomRightNodes = cornerNodes.filter((n) => n.cornerPlacement === 'bottom-right');

      let topLeftBottom = pad;
      let tlY = pad;
      for (const cn of topLeftNodes) {
        positions[cn.id] = { x: pad, y: tlY };
        tlY += cn.h + 16;
        topLeftBottom = tlY - 16;
      }

      const flowBounds = computeBounds(effectiveFlowNodes, positions);
      if (flowBounds) {
        const minFlowY = topLeftNodes.length > 0 ? topLeftBottom + cornerGap : pad;
        const dy = flowBounds.y < minFlowY ? minFlowY - flowBounds.y : 0;
        const dx = flowBounds.x < pad ? pad - flowBounds.x : 0;
        if (dx !== 0 || dy !== 0) {
          for (const n of flowNodes) {
            if (n.pinned) continue;
            const cur = positions[n.id];
            if (cur) {
              positions[n.id] = { x: Math.round(cur.x + dx), y: Math.round(cur.y + dy) };
            }
          }
        }
      }

      const shiftedBounds = computeBounds(effectiveFlowNodes, positions) ?? { x: pad, y: pad, w: 220, h: 120 };
      let trY = pad;
      for (const cn of topRightNodes) {
        positions[cn.id] = { x: Math.round(shiftedBounds.x + shiftedBounds.w + cornerGap), y: trY };
        trY += cn.h + 16;
      }
      let blY = Math.round(shiftedBounds.y + shiftedBounds.h + cornerGap);
      for (const cn of bottomLeftNodes) {
        positions[cn.id] = { x: pad, y: blY };
        blY += cn.h + 16;
      }
      let brY = Math.round(shiftedBounds.y + shiftedBounds.h + cornerGap);
      for (const cn of bottomRightNodes) {
        positions[cn.id] = { x: Math.round(shiftedBounds.x + shiftedBounds.w + cornerGap), y: brY };
        brY += cn.h + 16;
      }
    }

    let sizes: Record<string, Size> | undefined =
      Object.keys(containerSizes).length > 0 ? { ...containerSizes } : undefined;
    let portPositions: LayoutResult['portPositions'];

    const distributeRange = (start: number, end: number, idx: number, count: number): number => {
      const lo = Math.min(start, end);
      const hi = Math.max(start, end);
      return Math.round(lo + ((hi - lo) * (idx + 1)) / (count + 1));
    };

    for (const [cid, cSize] of Object.entries(containerSizes)) {
      const orig = flowNodes.find((n) => n.id === cid);
      if (!orig?.ports || orig.ports.length === 0) continue;
      portPositions = portPositions ?? {};
      const cMap: Record<string, { localX: number; localY: number; angleDeg?: number; sideMask?: SideMask }> = {};
      const sidePort = (p: NonNullable<typeof orig.ports>[number]): CardinalSide => {
        if (p.side) return p.side;
        const lx = p.localX ?? 0;
        const ly = p.localY ?? 0;
        if (lx <= 1) return 'W';
        if (lx >= orig.w - 1) return 'E';
        if (ly <= 1) return 'N';
        return 'S';
      };
      const wPorts = orig.ports.filter((p) => sidePort(p) === 'W');
      const ePorts = orig.ports.filter((p) => sidePort(p) === 'E');
      const nPorts = orig.ports.filter((p) => sidePort(p) === 'N');
      const sPorts = orig.ports.filter((p) => sidePort(p) === 'S');
      const topSafeY = (orig.containerHeaderHeight ?? 34) + 16;
      const botSafeY = Math.max(topSafeY, cSize.h - 14);
      wPorts.forEach((p, idx) => {
        cMap[p.id] = {
          localX: 0,
          localY: distributeRange(topSafeY, botSafeY, idx, wPorts.length),
          angleDeg: 180,
          sideMask: SideMask.W,
        };
      });
      ePorts.forEach((p, idx) => {
        cMap[p.id] = {
          localX: cSize.w,
          localY: distributeRange(topSafeY, botSafeY, idx, ePorts.length),
          angleDeg: 0,
          sideMask: SideMask.E,
        };
      });
      sPorts.forEach((p, idx) => {
        cMap[p.id] = {
          localX: distributeRange(16, Math.max(24, cSize.w - 16), idx, sPorts.length),
          localY: cSize.h,
          angleDeg: 90,
          sideMask: SideMask.S,
        };
      });
      nPorts.forEach((p, idx) => {
        cMap[p.id] = {
          localX: distributeRange(16, Math.max(24, cSize.w - 16), idx, nPorts.length),
          localY: 0,
          angleDeg: 270,
          sideMask: SideMask.N,
        };
      });
      portPositions[cid] = cMap;
    }

    if (frameNodes.length > 0) {
      sizes = sizes ?? {};
      portPositions = portPositions ?? {};
      const innerNodes = [...effectiveFlowNodes, ...cornerNodes];

      for (const frame of frameNodes) {
        const framePad = frame.framePadding ?? 36;
        const tlW = frame.frameInset?.w ?? 0;
        const tlH = frame.frameInset?.h ?? 0;
        const trW = frame.frameTopRightInset?.w ?? 0;
        const trH = frame.frameTopRightInset?.h ?? 0;
        const headerH = Math.max(tlH, trH);
        const topContentGap = headerH > 0 ? headerH + Math.max(24, Math.round(framePad * 0.75)) : framePad;
        const minHeaderW = tlW > 0 && trW > 0 ? tlW + trW + 32 : Math.max(tlW, trW) + framePad * 2;

        const contentBounds = computeBounds(innerNodes, positions);
        if (contentBounds) {
          const minInnerX = pad + framePad;
          const minInnerY = pad + topContentGap;
          const dx = contentBounds.x < minInnerX ? minInnerX - contentBounds.x : 0;
          const dy = contentBounds.y < minInnerY ? minInnerY - contentBounds.y : 0;
          if (dx !== 0 || dy !== 0) {
            for (const n of innerNodes) {
              if (n.pinned) continue;
              const cur = positions[n.id];
              if (cur) {
                positions[n.id] = { x: Math.round(cur.x + dx), y: Math.round(cur.y + dy) };
              }
            }
          }
        }

        const finalBounds = computeBounds(innerNodes, positions);
        let frameX = pad;
        let frameY = pad;
        if (finalBounds) {
          if (finalBounds.x - framePad < frameX) {
            frameX = Math.round(finalBounds.x - framePad);
          }
          if (finalBounds.y - topContentGap < frameY) {
            frameY = Math.round(finalBounds.y - topContentGap);
          }
        }

        const framePorts = frame.ports ?? [];
        const westPorts = framePorts.filter((p) => p.side === 'W');
        const eastPorts = framePorts.filter((p) => p.side === 'E');
        const southPorts = framePorts.filter((p) => p.side === 'S');
        const northPorts = framePorts.filter((p) => p.side === 'N');

        const westTopSafeY = tlH > 0 ? tlH + 28 : 28;
        const eastTopSafeY = trH > 0 ? trH + 28 : 28;
        const westSpan = westPorts.length > 0 ? westTopSafeY + (westPorts.length + 1) * 36 + 16 : 0;
        const eastSpan = eastPorts.length > 0 ? eastTopSafeY + (eastPorts.length + 1) * 36 + 16 : 0;
        const northStartX = tlW > 0 ? tlW + 24 : 24;
        const northEndPad = trW > 0 ? trW + 24 : 24;
        const northSpan =
          northPorts.length > 0 ? northStartX + northEndPad + (northPorts.length + 1) * 72 : 0;
        const southSpan = southPorts.length > 0 ? 24 + (southPorts.length + 1) * 72 + 24 : 0;

        const minHForPorts = Math.max(westSpan, eastSpan);
        const minWForPorts = Math.max(northSpan, southSpan);

        const contentRightSpan = finalBounds ? finalBounds.x + finalBounds.w + framePad - frameX : 0;
        const contentBottomSpan = finalBounds ? finalBounds.y + finalBounds.h + framePad - frameY : 0;

        const frameW = Math.round(
          Math.max(frame.w || 280, minHeaderW, minWForPorts, contentRightSpan),
        );
        const frameH = Math.round(
          Math.max(frame.h || 180, topContentGap + framePad + 60, minHForPorts, contentBottomSpan),
        );

        positions[frame.id] = { x: Math.round(frameX), y: Math.round(frameY) };
        sizes[frame.id] = { w: frameW, h: frameH };

        if (framePorts.length > 0) {
          const pMap: Record<string, { localX: number; localY: number; angleDeg?: number; sideMask?: SideMask }> = {};
          const distributeRange = (start: number, end: number, idx: number, count: number): number => {
            const lo = Math.min(start, end);
            const hi = Math.max(start, end);
            return Math.round(lo + ((hi - lo) * (idx + 1)) / (count + 1));
          };

          westPorts.forEach((p, idx) => {
            pMap[p.id] = {
              localX: 0,
              localY: distributeRange(westTopSafeY, Math.max(westTopSafeY + 20, frameH - 20), idx, westPorts.length),
              angleDeg: 0,
              sideMask: SideMask.E,
            };
          });
          eastPorts.forEach((p, idx) => {
            pMap[p.id] = {
              localX: frameW,
              localY: distributeRange(eastTopSafeY, Math.max(eastTopSafeY + 20, frameH - 20), idx, eastPorts.length),
              angleDeg: 180,
              sideMask: SideMask.W,
            };
          });
          southPorts.forEach((p, idx) => {
            pMap[p.id] = {
              localX: distributeRange(24, Math.max(44, frameW - 24), idx, southPorts.length),
              localY: frameH,
              angleDeg: 270,
              sideMask: SideMask.N,
            };
          });
          northPorts.forEach((p, idx) => {
            pMap[p.id] = {
              localX: distributeRange(
                northStartX,
                Math.max(northStartX + 20, frameW - northEndPad),
                idx,
                northPorts.length,
              ),
              localY: 0,
              angleDeg: 90,
              sideMask: SideMask.S,
            };
          });
          portPositions[frame.id] = pMap;
        }
      }
    }

    const effectiveNodes = nodes.map((n) => (sizes?.[n.id] ? { ...n, ...sizes[n.id] } : n));

    return {
      epoch: snapshot.epoch,
      positions,
      ...(sizes && Object.keys(sizes).length > 0 ? { sizes } : {}),
      ...(portPositions && Object.keys(portPositions).length > 0 ? { portPositions } : {}),
      bounds: computeBounds(effectiveNodes, positions),
      durationMs: performance.now() - t0,
    };
  }

  dispose(): void {
    this.elk = null;
  }
}

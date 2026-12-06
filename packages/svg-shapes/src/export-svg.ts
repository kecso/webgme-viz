import type { Point, SceneEdge, SceneNode, ScenePort } from '@webgme-viz/diagram-core';
import { createDefaultShapeResolver, renderDefaultModelBoxSvg } from './presets.js';
import type { ShapeResolver } from './providers.js';
import { applyFixedPortsToSvgTree, extractSvgPorts } from './svg-geometry.js';
import { h } from './svg-template.js';
import { SVG_NS, serializeSvgVNode } from './svg-xml.js';
import {
  createNodeRenderContextFromSceneNode,
  type PortOverflowBadge,
  type SvgElementNode,
  type SvgVNode,
} from './types.js';

export interface ExportSvgOptions {
  /** Tightly fit exported viewBox around all nodes & routed edges (default true) */
  fitContent?: boolean;
  /** Padding around content bounding box in world units (default 24) */
  padding?: number;
  /** Optional solid background fill (default '#ffffff', pass 'none' for transparent) */
  background?: string;
  /** Embed self-contained typography & print CSS inside `<style>` (default true) */
  embedPrintStyles?: boolean;
  /** ShapeResolver used to render each node's SVG body (defaults to createDefaultShapeResolver()) */
  shapeResolver?: ShapeResolver;
  /** Optional custom edge path builder (e.g. pointsToSvgPath with crossing jump-arcs) */
  buildEdgePath?: (edge: SceneEdge, points: Point[]) => string;
  /** Optional SVG title metadata */
  title?: string;
}

export interface PortLabelLayout {
  readonly x: number;
  readonly y: number;
  readonly textAnchor: 'start' | 'end' | 'middle';
  readonly fontSize: number;
  readonly fontWeight?: number;
  readonly fill: string;
  readonly haloStroke?: string;
}

/**
 * Computes consistent local coordinates and typography attributes for a port label,
 * supporting `'auto'` (inward/outward), `'above'` (elevated above frame pins), and
 * `'outside'` (clear outside action pins away from rounded box corners).
 */
export function resolvePortLabelLayout(port: ScenePort, nodeW: number, nodeH: number): PortLabelLayout {
  const placement =
    port.labelPlacement ?? (port.data?.['labelPlacement'] as string | undefined) ?? 'auto';
  if (placement === 'outside') {
    const isWest =
      port.localX <= 1 || (port.localX < nodeW - 1 && port.angleDeg >= 135 && port.angleDeg < 225);
    const isEast =
      port.localX >= nodeW - 1 || (port.localX > 1 && (port.angleDeg < 45 || port.angleDeg >= 315));
    if (isWest || isEast) {
      return {
        x: isWest ? -7 : 7,
        y: -6,
        textAnchor: isWest ? 'end' : 'start',
        fontSize: 9.5,
        fontWeight: 600,
        fill: '#0f172a',
        haloStroke: '#ffffff',
      };
    }
    const isNorth = port.localY <= 1 || port.angleDeg >= 225;
    return {
      x: 0,
      y: isNorth ? -9 : 15,
      textAnchor: 'middle',
      fontSize: 9.5,
      fontWeight: 600,
      fill: '#0f172a',
      haloStroke: '#ffffff',
    };
  }
  if (placement === 'above') {
    const rawSide = port.data?.['frameSide'] as string | undefined;
    const frameSide =
      rawSide === 'N' || rawSide === 'E' || rawSide === 'S' || rawSide === 'W'
        ? rawSide
        : port.localX <= 1
          ? 'W'
          : port.localX >= nodeW - 1
            ? 'E'
            : port.localY <= 1
              ? 'N'
              : 'S';
    return {
      x: frameSide === 'W' ? 6 : frameSide === 'E' ? -6 : 0,
      y: frameSide === 'W' || frameSide === 'E' ? -9 : -10,
      textAnchor: frameSide === 'W' ? 'start' : frameSide === 'E' ? 'end' : 'middle',
      fontSize: 10,
      fontWeight: 600,
      fill: '#0f172a',
      haloStroke: '#ffffff',
    };
  }
  const isRight = port.angleDeg < 45 || port.angleDeg >= 315;
  const isLeft = port.angleDeg >= 135 && port.angleDeg < 225;
  return {
    x: isRight ? -8 : isLeft ? 8 : 0,
    y: isRight || isLeft ? 3 : port.angleDeg < 180 ? -8 : 13,
    textAnchor: isRight ? 'end' : isLeft ? 'start' : 'middle',
    fontSize: 9,
    fill: '#334155',
  };
}

function defaultEdgePoints(edge: SceneEdge, nodeMap: Map<string, SceneNode>): Point[] {
  if (edge.routedPoints && edge.routedPoints.length >= 2) return edge.routedPoints;
  const resolveRef = (ref: { nodeId: string; portId?: string }): Point | null => {
    const n = nodeMap.get(ref.nodeId);
    if (!n) return null;
    if (ref.portId) {
      const p = n.ports.find((x) => x.id === ref.portId);
      if (p) return { x: n.x + p.localX, y: n.y + p.localY };
    }
    return { x: n.x + n.w / 2, y: n.y + n.h / 2 };
  };
  const src = resolveRef(edge.src);
  const dst = resolveRef(edge.dst);
  if (!src || !dst) return [];
  return [src, ...(edge.waypoints ?? []), dst];
}

function defaultBuildEdgePath(edge: SceneEdge, pts: Point[]): string {
  if (pts.length === 0) return '';
  if (edge.style?.lineType === 'bezier' && pts.length === 4) {
    const [p0, c1, c2, p3] = pts as [Point, Point, Point, Point];
    return `M ${p0.x} ${p0.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p3.x} ${p3.y}`;
  }
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
}

function buildMarkerDefs(): SvgElementNode {
  const mk = (
    id: string,
    refX: number,
    refY: number,
    w: number,
    hVal: number,
    child: SvgElementNode,
  ) =>
    h(
      'marker',
      {
        id,
        viewBox: `0 0 ${w} ${hVal}`,
        refX,
        refY,
        markerWidth: w,
        markerHeight: hVal,
        orient: 'auto-start-reverse',
        markerUnits: 'userSpaceOnUse',
      },
      child,
    );

  return h(
    'defs',
    {},
    mk('marker-arrow-classic', 10, 5, 10, 10, h('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: 'context-stroke' })),
    mk(
      'marker-arrow-open',
      10,
      5,
      10,
      10,
      h('path', { d: 'M 1 1 L 9 5 L 1 9', fill: 'none', stroke: 'context-stroke', 'stroke-width': 1.5 }),
    ),
    mk(
      'marker-inheritance',
      12,
      6,
      12,
      12,
      h('path', { d: 'M 1 1 L 11 6 L 1 11 z', fill: '#ffffff', stroke: 'context-stroke', 'stroke-width': 1.5 }),
    ),
    mk(
      'marker-diamond-filled',
      12,
      6,
      12,
      12,
      h('path', { d: 'M 0 6 L 6 1 L 12 6 L 6 11 z', fill: 'context-stroke' }),
    ),
    mk(
      'marker-diamond-hollow',
      12,
      6,
      12,
      12,
      h('path', { d: 'M 1 6 L 6 1 L 11 6 L 6 11 z', fill: '#ffffff', stroke: 'context-stroke', 'stroke-width': 1.5 }),
    ),
    mk('marker-oval', 5, 5, 10, 10, h('circle', { cx: 5, cy: 5, r: 3.5, fill: 'context-stroke' })),
  );
}

/**
 * Pure, headless, print-ready standalone SVG exporter working identically in
 * Node.js (SSR / CI snapshots / documentation generation) and browsers.
 */
export function exportSceneToSvg(
  nodes: readonly SceneNode[],
  edges: readonly SceneEdge[],
  options: ExportSvgOptions = {},
): string {
  const fitContent = options.fitContent ?? true;
  const padding = options.padding ?? 24;
  const background = options.background ?? '#ffffff';
  const embedPrintStyles = options.embedPrintStyles ?? true;
  const resolver = options.shapeResolver ?? createDefaultShapeResolver();
  const buildPath = options.buildEdgePath ?? defaultBuildEdgePath;

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const expandBounds = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const n of nodes) {
    expandBounds(n.x, n.y);
    expandBounds(n.x + n.w, n.y + n.h);
  }

  const edgeVNodes: SvgVNode[] = [];
  for (const edge of edges) {
    const pts = defaultEdgePoints(edge, nodeMap);
    if (pts.length < 2) continue;
    for (const p of pts) expandBounds(p.x, p.y);

    const d = buildPath(edge, pts);
    const attrs: Record<string, string | number | undefined> = {
      d,
      fill: 'none',
      stroke: edge.style?.color ?? '#1f2937',
      'stroke-width': edge.style?.width ?? 1.5,
      'stroke-dasharray': edge.style?.dashArray,
      'marker-start':
        edge.style?.startMarker && edge.style.startMarker !== 'none'
          ? `url(#marker-${edge.style.startMarker})`
          : undefined,
      'marker-end':
        edge.style?.endMarker && edge.style.endMarker !== 'none'
          ? `url(#marker-${edge.style.endMarker})`
          : undefined,
    };

    const children: SvgVNode[] = [h('path', attrs)];
    if (edge.labels?.name) {
      const mid = pts[Math.floor(pts.length / 2)]!;
      children.push(
        h(
          'text',
          {
            x: mid.x + (edge.labels.offsetX ?? 0),
            y: mid.y + (edge.labels.offsetY ?? -8),
            'text-anchor': 'middle',
            'font-size': 11,
            fill: edge.style?.color ?? '#1f2937',
          },
          edge.labels.name,
        ),
      );
    }
    if (edge.labels?.dstText) {
      const dstPt = pts[pts.length - 1]!;
      children.push(
        h(
          'text',
          { x: dstPt.x, y: dstPt.y - 8, 'text-anchor': 'middle', 'font-size': 10, fill: '#475569' },
          edge.labels.dstText,
        ),
      );
    }
    edgeVNodes.push(h('g', { class: 'gme-export-edge', 'data-edge-id': edge.id }, ...children));
  }

  const nodeVNodes: SvgVNode[] = [];
  for (const node of nodes) {
    const isFrame = node.data?.['isDiagramFrame'] === true;
    let bodyTree: SvgVNode | null = null;
    let embeddedSlots = new Set<string>();
    if (!isFrame || node.svgTemplate) {
      const ctx = createNodeRenderContextFromSceneNode(node);
      const resolved = resolver.resolveSync(ctx, node);
      bodyTree = resolved ? resolved.template.render(ctx) : renderDefaultModelBoxSvg(ctx);
      const extracted = extractSvgPorts(bodyTree, node.w, node.h);
      if (extracted.fixedSlots.length > 0) {
        applyFixedPortsToSvgTree(bodyTree, node.ports, extracted.fixedSlots);
      }
      embeddedSlots = new Set(extracted.fixedSlots.map((s) => s.slotId));
    }

    const portNodes: SvgVNode[] = node.ports.map((port) => {
      const hasEmbedded =
        port.kind === 'fixed' && port.slotOrAreaId !== undefined && embeddedSlots.has(port.slotOrAreaId);
      const isRight = port.angleDeg < 45 || port.angleDeg >= 315;
      const isLeft = port.angleDeg >= 135 && port.angleDeg < 225;
      const isSquare = port.data?.['shape'] === 'square' || isFrame;
      const children: SvgVNode[] = [
        isSquare
          ? h('rect', {
              x: -5.5,
              y: -5.5,
              width: 11,
              height: 11,
              rx: 1,
              fill: '#ffffff',
              stroke: '#0f172a',
              'stroke-width': 1.5,
            })
          : h('circle', {
              cx: 0,
              cy: 0,
              r: port.kind === 'fixed' ? 5 : 4.5,
              fill: port.kind === 'fixed' ? '#fef08a' : '#ffffff',
              stroke: '#1f2937',
              'stroke-width': 1.5,
            }),
      ];
      if (!port.hideLabel && !hasEmbedded) {
        const lbl = resolvePortLabelLayout(port, node.w, node.h);
        children.push(
          h(
            'text',
            {
              class: 'port-label',
              x: lbl.x,
              y: lbl.y,
              'text-anchor': lbl.textAnchor,
              'font-size': lbl.fontSize,
              ...(lbl.fontWeight !== undefined ? { 'font-weight': lbl.fontWeight } : {}),
              fill: lbl.fill,
              ...(lbl.haloStroke
                ? {
                    'paint-order': 'stroke',
                    stroke: lbl.haloStroke,
                    'stroke-width': 3,
                    'stroke-linejoin': 'round',
                  }
                : {}),
            },
            port.displayName ?? port.name,
          ),
        );
      }
      return h(
        'g',
        {
          transform: `translate(${port.localX} ${port.localY})`,
          opacity: port.unused ? 0.35 : 1,
        },
        ...children,
      );
    });

    const badges = (node.data?.['portOverflowBadges'] as PortOverflowBadge[] | undefined) ?? [];
    for (const badge of badges) {
      portNodes.push(
        h(
          'g',
          { transform: `translate(${badge.anchor.x} ${badge.anchor.y})` },
          h('rect', { x: -11, y: -7, width: 22, height: 14, rx: 7, fill: '#f59e0b', stroke: '#92400e', 'stroke-width': 1 }),
          h('text', { x: 0, y: 3.5, 'text-anchor': 'middle', 'font-size': 9, 'font-weight': 700, fill: '#ffffff' }, `+${badge.count}`),
        ),
      );
    }

    const transform = `translate(${node.x} ${node.y})${
      node.rotation ? ` rotate(${node.rotation} ${node.w / 2} ${node.h / 2})` : ''
    }`;
    const children: SvgVNode[] = [];
    if (isFrame) {
      children.push(
        h('rect', {
          x: 0,
          y: 0,
          width: node.w,
          height: node.h,
          rx: 0,
          fill: 'none',
          stroke: node.borderColor ?? '#0f172a',
          'stroke-width': 1.5,
        }),
      );
    }
    if (bodyTree) children.push(bodyTree);
    const trSvg = isFrame && typeof node.data?.['frameTopRightSvg'] === 'string' ? node.data['frameTopRightSvg'] : '';
    if (trSvg) {
      const trFakeNode: SceneNode = { ...node, svgTemplate: trSvg };
      const trCtx = createNodeRenderContextFromSceneNode(trFakeNode);
      const trResolved = resolver.resolveSync(trCtx, trFakeNode);
      const trTree = trResolved ? trResolved.template.render(trCtx) : renderDefaultModelBoxSvg(trCtx);
      const trInset = node.data?.['frameTopRightInset'] as { w?: number; h?: number } | undefined;
      const trW = Number(trInset?.w) || Number(trTree.attrs['width']) || 0;
      children.push(
        h('g', { transform: `translate(${Math.max(0, Math.round(node.w - trW))} 0)` }, trTree),
      );
    }
    children.push(...portNodes);
    nodeVNodes.push(
      h('g', { class: 'gme-export-node', 'data-node-id': node.id, transform }, ...children),
    );
  }

  const hasBounds = Number.isFinite(minX) && Number.isFinite(minY);
  const vbX = fitContent && hasBounds ? minX - padding : 0;
  const vbY = fitContent && hasBounds ? minY - padding : 0;
  const vbW = hasBounds ? Math.max(100, maxX - (fitContent ? minX : 0) + padding * 2) : 400;
  const vbH = hasBounds ? Math.max(80, maxY - (fitContent ? minY : 0) + padding * 2) : 300;

  const rootChildren: SvgVNode[] = [];
  if (options.title) {
    rootChildren.push(h('title', {}, options.title));
  }
  rootChildren.push(buildMarkerDefs());
  if (embedPrintStyles) {
    rootChildren.push(
      h(
        'style',
        {},
        'text { font-family: "Helvetica Neue", Helvetica, Arial, system-ui, sans-serif; } @media print { svg { max-width: 100%; height: auto; page-break-inside: avoid; } }',
      ),
    );
  }
  if (background !== 'none') {
    rootChildren.push(h('rect', { x: vbX, y: vbY, width: vbW, height: vbH, fill: background }));
  }
  rootChildren.push(h('g', { class: 'gme-export-edges' }, ...edgeVNodes));
  rootChildren.push(h('g', { class: 'gme-export-nodes' }, ...nodeVNodes));

  const root = h(
    'svg',
    {
      xmlns: SVG_NS,
      viewBox: `${vbX} ${vbY} ${vbW} ${vbH}`,
      width: vbW,
      height: vbH,
    },
    ...rootChildren,
  );

  return serializeSvgVNode(root);
}

import {
  DiagramEngine,
  dragSession,
  endpointKey,
  isWebGmeDragEvent,
  readDragPayload,
  type ActiveDropFeedback,
  type ConnectionDraftState,
  type DropActionDescriptor,
  type DropTarget,
  type EndpointRef,
  type NodeDragMode,
  type Point,
  type SceneEdge,
  type SceneNode,
  type ScenePort,
  type WebGmeDragPayload,
} from '@webgme-viz/diagram-core';
import {
  computeLabelAnchor,
  computeSegmentCrossings,
  pointsToSvgPath,
} from '@webgme-viz/routing-core';
import {
  applyFixedPortsToSvgTree,
  createDefaultShapeResolver,
  createNodeRenderContextFromSceneNode,
  exportSceneToSvg,
  extractSvgPorts,
  patchSvgDom,
  renderDefaultModelBoxSvg,
  type ExportSvgOptions,
  type PortOverflowBadge,
  type ShapeResolver,
} from '@webgme-viz/svg-shapes';
import type { WebGMEVisualizer } from '@webgme-viz/visualizer';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
  }
  return el;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface NodeDomEntry {
  group: SVGGElement;
  bodyContainer: SVGGElement;
  selectionRing: SVGRectElement;
  portsContainer: SVGGElement;
}

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Pure-SVG Web Component `<gme-diagram-canvas>` with zero UI framework dependencies.
 * Works identically inside React, Vue, Svelte, Angular, Vanilla JS, and classic WebGME.
 */
export class GmeDiagramCanvasElement extends BaseHTMLElement {
  private svg!: SVGSVGElement;
  private gridPattern!: SVGPatternElement;
  private viewportGroup!: SVGGElement;
  private edgesLayer!: SVGGElement;
  private nodesLayer!: SVGGElement;
  private overlayLayer!: SVGGElement;
  private menuContainer!: HTMLDivElement;

  private engine: DiagramEngine | null = null;
  private visualizer: WebGMEVisualizer | null = null;
  private _nodeDragMode: NodeDragMode | null = null;
  private shapeResolver: ShapeResolver = createDefaultShapeResolver();
  private unsubShapeLoaded: (() => void) | null = null;
  private unsubs: Array<() => void> = [];
  private nodeDomCache = new Map<string, NodeDomEntry>();

  private dragState:
    | { kind: 'pan'; startScreen: Point; origTx: number; origTy: number }
    | {
        kind: 'move';
        mode: 'live' | 'ghost';
        startWorld: Point;
        initialPositions: Map<string, Point>;
        ghostPositions: Map<string, Point>;
        dirtyEdgeIds: Set<string>;
      }
    | { kind: 'marquee'; startWorld: Point; currentWorld: Point; additive: boolean }
    | { kind: 'connect' }
    | null = null;

  get nodeDragMode(): NodeDragMode {
    return this.getEffectiveDragMode();
  }

  set nodeDragMode(mode: NodeDragMode | null) {
    this._nodeDragMode = mode;
    this.visualizer?.setNodeDragMode(mode);
    this.render();
  }

  private getEffectiveDragMode(): NodeDragMode {
    if (this._nodeDragMode) return this._nodeDragMode;
    return this.visualizer?.getNodeDragMode() ?? 'live';
  }

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          display: block;
          position: relative;
          width: 100%;
          height: 100%;
          overflow: hidden;
          background: var(--gme-bg, #ffffff);
          font-family: var(--gme-font-family, system-ui, sans-serif);
          user-select: none;
        }
        svg.canvas-root {
          width: 100%;
          height: 100%;
          display: block;
          touch-action: none;
        }
        .node-group { cursor: grab; }
        .node-group:active { cursor: grabbing; }
        .node-group.drag-disabled, .node-group.drag-disabled:active { cursor: default; }
        .drag-ghost {
          fill: var(--gme-selection-fill, rgba(59,130,246,0.10));
          stroke: var(--gme-selection-color, #3b82f6);
          stroke-width: 1.75;
          stroke-dasharray: 6,3;
          pointer-events: none;
        }
        .node-group.selected .selection-ring { stroke: var(--gme-selection-color, #3b82f6); stroke-width: 2; fill: none; }
        .node-group.search-match .selection-ring { stroke: var(--gme-search-match, #f59e0b); stroke-width: 2.5; fill: none; }
        .node-group.drop-accept .selection-ring { stroke: var(--gme-valid-target, #16a34a); stroke-width: 2.5; fill: rgba(22,163,74,0.08); }
        .node-group.drop-reject .selection-ring { stroke: var(--gme-invalid-target, #dc2626); stroke-width: 2; stroke-dasharray: 4,2; fill: rgba(220,38,38,0.06); }
        .port-pin { cursor: crosshair; transition: r 0.1s ease; }
        .port-pin.valid-target { stroke: var(--gme-valid-target, #16a34a) !important; fill: #bbf7d0 !important; stroke-width: 2.5 !important; }
        .port-pin.dimmed { opacity: 0.25; }
        .edge-hit { fill: none; stroke: transparent; stroke-width: 14; cursor: pointer; }
        .edge-shadow { fill: none; stroke: var(--gme-edge-shadow, #b9dcf7); stroke-width: 6; opacity: 0; pointer-events: none; }
        .edge-group.selected .edge-shadow, .edge-group:hover .edge-shadow { opacity: 0.9; }
        .edge-path { fill: none; pointer-events: none; }
        .canvas-drop-accept { outline: 2px dashed var(--gme-valid-target, #16a34a); outline-offset: -4px; }
        .canvas-drop-reject { outline: 2px dashed var(--gme-invalid-target, #dc2626); outline-offset: -4px; }
        .popover-menu {
          position: absolute;
          z-index: 20;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
          padding: 4px;
          min-width: 160px;
          display: none;
        }
        .popover-menu button {
          display: block;
          width: 100%;
          text-align: left;
          background: transparent;
          border: 0;
          padding: 6px 10px;
          border-radius: 4px;
          font-size: 12px;
          cursor: pointer;
          color: #0f172a;
        }
        .popover-menu button:hover { background: #eff6ff; color: #1d4ed8; }
      </style>
    `;

    this.svg = svgEl('svg', {
      class: 'canvas-root',
      xmlns: SVG_NS,
      role: 'application',
      'aria-label': 'WebGME Diagram Canvas',
      tabindex: '0',
    });
    this.buildDefs();

    // Background grid rect
    const bg = svgEl('rect', {
      x: 0,
      y: 0,
      width: '100%',
      height: '100%',
      fill: 'url(#gme-grid-pattern)',
      class: 'canvas-bg',
    });
    this.svg.appendChild(bg);

    this.viewportGroup = svgEl('g', { class: 'viewport-group' });
    this.edgesLayer = svgEl('g', { class: 'edges-layer' });
    this.nodesLayer = svgEl('g', { class: 'nodes-layer' });
    this.overlayLayer = svgEl('g', { class: 'overlay-layer' });
    this.viewportGroup.append(this.edgesLayer, this.nodesLayer, this.overlayLayer);
    this.svg.appendChild(this.viewportGroup);

    this.menuContainer = document.createElement('div');
    this.menuContainer.className = 'popover-menu';

    shadow.append(this.svg, this.menuContainer);
    this.attachDomListeners();
  }

  private buildDefs(): void {
    const defs = svgEl('defs');

    this.gridPattern = svgEl('pattern', {
      id: 'gme-grid-pattern',
      width: 20,
      height: 20,
      patternUnits: 'userSpaceOnUse',
    });
    this.gridPattern.appendChild(
      svgEl('path', {
        d: 'M 20 0 L 0 0 0 20',
        fill: 'none',
        stroke: 'var(--gme-grid-color, #eceff4)',
        'stroke-width': 1,
      }),
    );
    defs.appendChild(this.gridPattern);

    const addMarker = (
      id: string,
      refX: number,
      refY: number,
      w: number,
      h: number,
      content: SVGElement,
    ) => {
      const m = svgEl('marker', {
        id,
        viewBox: `0 0 ${w} ${h}`,
        refX,
        refY,
        markerWidth: w,
        markerHeight: h,
        orient: 'auto-start-reverse',
        markerUnits: 'userSpaceOnUse',
      });
      m.appendChild(content);
      defs.appendChild(m);
    };

    addMarker(
      'marker-arrow-classic',
      10,
      5,
      10,
      10,
      svgEl('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: 'context-stroke' }),
    );
    addMarker(
      'marker-arrow-open',
      10,
      5,
      10,
      10,
      svgEl('path', {
        d: 'M 1 1 L 9 5 L 1 9',
        fill: 'none',
        stroke: 'context-stroke',
        'stroke-width': 1.5,
      }),
    );
    addMarker(
      'marker-inheritance',
      12,
      6,
      12,
      12,
      svgEl('path', {
        d: 'M 1 1 L 11 6 L 1 11 z',
        fill: '#ffffff',
        stroke: 'context-stroke',
        'stroke-width': 1.5,
      }),
    );
    addMarker(
      'marker-diamond-filled',
      12,
      6,
      12,
      12,
      svgEl('path', { d: 'M 0 6 L 6 1 L 12 6 L 6 11 z', fill: 'context-stroke' }),
    );
    addMarker(
      'marker-diamond-hollow',
      12,
      6,
      12,
      12,
      svgEl('path', {
        d: 'M 1 6 L 6 1 L 11 6 L 6 11 z',
        fill: '#ffffff',
        stroke: 'context-stroke',
        'stroke-width': 1.5,
      }),
    );
    addMarker(
      'marker-oval',
      5,
      5,
      10,
      10,
      svgEl('circle', { cx: 5, cy: 5, r: 3.5, fill: 'context-stroke' }),
    );

    this.svg.appendChild(defs);
  }

  setShapeResolver(resolver: ShapeResolver): void {
    this.unsubShapeLoaded?.();
    this.shapeResolver = resolver;
    this.unsubShapeLoaded = this.shapeResolver.onShapeLoaded(() => {
      this.render();
    });
    this.render();
  }

  getShapeResolver(): ShapeResolver {
    return this.shapeResolver;
  }

  attachVisualizer(visualizer: WebGMEVisualizer): void {
    this.visualizer = visualizer;
    this.attachEngine(visualizer.engine);
  }

  attachEngine(engine: DiagramEngine): void {
    this.detach();
    this.engine = engine;
    this.unsubShapeLoaded = this.shapeResolver.onShapeLoaded(() => {
      this.render();
    });
    this.unsubs = [
      engine.on('sceneChange', () => this.render()),
      engine.on('viewportChange', () => this.applyViewport()),
      engine.on('selectionChange', () => this.render()),
      engine.on('highlightChange', () => this.render()),
      engine.on('connectionDraftChange', () => this.renderOverlay()),
      engine.on('dropFeedbackChange', () => this.renderDropFeedback()),
    ];
    this.applyViewport();
    this.render();
  }

  detach(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.unsubShapeLoaded?.();
    this.unsubShapeLoaded = null;
    this.nodeDomCache.clear();
    this.engine = null;
  }

  disconnectedCallback(): void {
    this.detach();
  }

  /**
   * One-line pristine SVG export of the entire scene (ModelEditor or MetaEditor).
   * Defaults to tightly framed, print-ready standalone SVG with markers and jump-crossings.
   */
  exportSvg(options?: ExportSvgOptions): string {
    if (!this.engine) {
      const serializer = new XMLSerializer();
      return serializer.serializeToString(this.svg);
    }
    const nodes = this.engine.getNodes();
    const edges = this.engine.getEdges();
    const routeMap = new Map<string, Point[]>();
    for (const edge of edges) {
      if (edge.routedPoints && edge.routedPoints.length >= 2) {
        routeMap.set(edge.id, edge.routedPoints);
      }
    }
    const crossings = computeSegmentCrossings(routeMap);

    return exportSceneToSvg(nodes, edges, {
      shapeResolver: this.shapeResolver,
      buildEdgePath: (edge, pts) =>
        pointsToSvgPath(pts, {
          bezier: edge.style?.lineType === 'bezier',
          cornerRadius: edge.style?.cornerRadius ?? (edge.style?.lineType === 'orthogonal' ? 5 : 0),
          crossings: edge.style?.jumpCrossings ? crossings.get(edge.id) : undefined,
        }),
      ...options,
    });
  }

  /** Opens a clean print-ready SVG document in a print window. */
  printSvg(options?: ExportSvgOptions): void {
    const svgMarkup = this.exportSvg({ embedPrintStyles: true, ...options });
    const win = window.open('', '_blank', 'noopener,noreferrer');
    if (!win) return;
    win.document.write(
      `<!doctype html><html><head><title>${escapeXml(options?.title ?? 'WebGME Diagram')}</title>` +
        `<style>html,body{margin:0;padding:12px;background:#fff;display:flex;justify-content:center;}` +
        `svg{max-width:100%;height:auto;}</style></head><body>${svgMarkup}</body></html>`,
    );
    win.document.close();
    win.focus();
    win.print();
  }

  private getScreenPoint(ev: { clientX: number; clientY: number }): Point {
    const rect = this.svg.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  private applyViewport(): void {
    if (!this.engine) return;
    const vp = this.engine.getViewport();
    this.viewportGroup.setAttribute('transform', `translate(${vp.tx} ${vp.ty}) scale(${vp.scale})`);
    const step = Math.max(8, this.engine.gridSize * 2 * vp.scale);
    this.gridPattern.setAttribute('width', String(step));
    this.gridPattern.setAttribute('height', String(step));
    this.gridPattern.setAttribute(
      'patternTransform',
      `translate(${vp.tx % step} ${vp.ty % step})`,
    );
  }

  private getOrCreateNodeEntry(nodeId: string): NodeDomEntry {
    let entry = this.nodeDomCache.get(nodeId);
    if (!entry) {
      const group = svgEl('g', { class: 'node-group', 'data-node-id': nodeId });
      const bodyContainer = svgEl('g', { class: 'node-body' });
      const selectionRing = svgEl('rect', {
        class: 'selection-ring',
        x: -3,
        y: -3,
        rx: 6,
        fill: 'none',
        'pointer-events': 'none',
      });
      const portsContainer = svgEl('g', { class: 'node-ports' });
      group.append(bodyContainer, selectionRing, portsContainer);
      entry = { group, bodyContainer, selectionRing, portsContainer };
      this.nodeDomCache.set(nodeId, entry);
    }
    return entry;
  }

  private render(): void {
    if (!this.engine) return;
    const nodes = this.engine.getNodes();
    const edges = this.engine.getEdges();
    const sel = this.engine.getSelection();
    const selectedNodes = new Set(sel.nodeIds);
    const selectedEdges = new Set(sel.edgeIds);
    const validTargets = this.engine.getHighlights('valid-target');
    const searchMatches = this.engine.getHighlights('search-match');
    const draft = this.engine.getConnectionDraft();
    const dropFb = this.engine.getExternalDropFeedback();

    // 1. Render Edges
    this.edgesLayer.replaceChildren();
    const routeMap = new Map<string, Point[]>();
    for (const edge of edges) {
      if (edge.routedPoints && edge.routedPoints.length >= 2) {
        routeMap.set(edge.id, edge.routedPoints);
      }
    }
    const crossings = computeSegmentCrossings(routeMap);

    for (const edge of edges) {
      const pts = edge.routedPoints;
      if (!pts || pts.length < 2) continue;

      const g = svgEl('g', {
        class: `edge-group${selectedEdges.has(edge.id) ? ' selected' : ''}`,
        'data-edge-id': edge.id,
      });

      const d = pointsToSvgPath(pts, {
        bezier: edge.style?.lineType === 'bezier',
        cornerRadius: edge.style?.cornerRadius ?? (edge.style?.lineType === 'orthogonal' ? 5 : 0),
        crossings: edge.style?.jumpCrossings ? crossings.get(edge.id) : undefined,
      });

      g.appendChild(svgEl('path', { class: 'edge-shadow', d }));
      g.appendChild(svgEl('path', { class: 'edge-hit', d }));

      const pathAttrs: Record<string, string | number> = {
        class: 'edge-path',
        d,
        stroke: edge.style?.color ?? 'var(--gme-edge-color, #1f2937)',
        'stroke-width': edge.style?.width ?? 1.5,
      };
      if (edge.style?.dashArray) pathAttrs['stroke-dasharray'] = edge.style.dashArray;
      if (edge.style?.startMarker && edge.style.startMarker !== 'none') {
        pathAttrs['marker-start'] = `url(#marker-${edge.style.startMarker})`;
      }
      if (edge.style?.endMarker && edge.style.endMarker !== 'none') {
        pathAttrs['marker-end'] = `url(#marker-${edge.style.endMarker})`;
      }
      g.appendChild(svgEl('path', pathAttrs));

      // Labels
      if (edge.labels?.name) {
        const anchor = computeLabelAnchor(
          pts,
          edge.labels.placement ?? 'mid',
          edge.labels.offsetX ?? 0,
          edge.labels.offsetY ?? -8,
        );
        const text = svgEl('text', {
          x: anchor.x,
          y: anchor.y,
          'text-anchor': 'middle',
          'font-size': 11,
          fill: edge.style?.color ?? '#1f2937',
        });
        text.textContent = edge.labels.name;
        g.appendChild(text);
      }
      if (edge.labels?.dstText) {
        const anchor = computeLabelAnchor(pts, 'dst', 0, -8);
        const text = svgEl('text', {
          x: anchor.x,
          y: anchor.y,
          'text-anchor': 'middle',
          'font-size': 10,
          fill: '#475569',
        });
        text.textContent = edge.labels.dstText;
        g.appendChild(text);
      }

      this.edgesLayer.appendChild(g);
    }

    // 2. Render Nodes & Ports via @webgme-viz/svg-shapes with Fine-Grained Keyed DOM Patching
    const activeNodeIds = new Set(nodes.map((n) => n.id));
    for (const [cachedId, cachedEntry] of this.nodeDomCache.entries()) {
      if (!activeNodeIds.has(cachedId)) {
        cachedEntry.group.remove();
        this.nodeDomCache.delete(cachedId);
      }
    }

    for (let idx = 0; idx < nodes.length; idx++) {
      const node = nodes[idx]!;
      const entry = this.getOrCreateNodeEntry(node.id);
      const classes = ['node-group'];
      if (selectedNodes.has(node.id)) classes.push('selected');
      if (searchMatches.has(node.id)) classes.push('search-match');
      if (dropFb && dropFb.target.kind === 'node' && dropFb.target.nodeId === node.id) {
        classes.push(dropFb.accepted ? 'drop-accept' : 'drop-reject');
      }

      if (this.getEffectiveDragMode() === 'disabled') {
        classes.push('drag-disabled');
      }

      entry.group.setAttribute('class', classes.join(' '));
      entry.group.setAttribute(
        'transform',
        `translate(${node.x} ${node.y})${node.rotation ? ` rotate(${node.rotation} ${node.w / 2} ${node.h / 2})` : ''}`,
      );

      // Resolve & render shape through @webgme-viz/svg-shapes (Tier 1 directives, Tier 2 svg``, or async asset)
      const ctx = createNodeRenderContextFromSceneNode(node);
      const resolved = this.shapeResolver.resolveSync(ctx, node);
      const svgTree = resolved ? resolved.template.render(ctx) : renderDefaultModelBoxSvg(ctx);

      // Bind fixed SVG port slots (`data-gme-port`) directly onto the evaluated SVG tree
      const extracted = extractSvgPorts(svgTree, node.w, node.h);
      if (extracted.fixedSlots.length > 0) {
        applyFixedPortsToSvgTree(svgTree, node.ports, extracted.fixedSlots);
      }
      const embeddedFixedSlots = new Set(extracted.fixedSlots.map((s) => s.slotId));

      // Fine-grained keyed DOM patch on the node's body container
      const bodyEl = patchSvgDom(entry.bodyContainer, svgTree, document);
      const renderedH = Number(svgTree.attrs['height']) || node.h;
      const renderedW = Number(svgTree.attrs['width']) || node.w;

      // Update selection / search / drop highlight frame
      entry.selectionRing.setAttribute('width', String(Math.max(node.w, renderedW) + 6));
      entry.selectionRing.setAttribute('height', String(Math.max(node.h, renderedH) + 6));

      // Render ports + node-level valid-target dot + cluster overflow badges
      entry.portsContainer.replaceChildren();
      const nodeEpKey = endpointKey({ nodeId: node.id });
      if (draft && validTargets.has(nodeEpKey)) {
        entry.portsContainer.appendChild(
          svgEl('circle', {
            cx: node.w / 2,
            cy: node.h / 2,
            r: 7,
            class: 'port-pin valid-target',
            'data-node-id': node.id,
          }),
        );
      }

      for (const port of node.ports) {
        const hasEmbeddedSlot =
          port.kind === 'fixed' && port.slotOrAreaId !== undefined && embeddedFixedSlots.has(port.slotOrAreaId);
        entry.portsContainer.appendChild(
          this.renderPort(node, port, draft, validTargets, bodyEl, hasEmbeddedSlot),
        );
      }

      // Render '+N' cluster overflow badges if present
      const overflowBadges = node.data?.['portOverflowBadges'] as PortOverflowBadge[] | undefined;
      if (Array.isArray(overflowBadges)) {
        for (const badge of overflowBadges) {
          entry.portsContainer.appendChild(this.renderOverflowBadge(badge));
        }
      }

      // Keep DOM ordering synchronized without removing unchanged nodes
      const currentAtIdx = this.nodesLayer.childNodes[idx];
      if (currentAtIdx !== entry.group) {
        this.nodesLayer.insertBefore(entry.group, currentAtIdx ?? null);
      }
    }

    this.renderOverlay();
  }

  private renderOverflowBadge(badge: PortOverflowBadge): SVGGElement {
    const g = svgEl('g', {
      class: 'port-overflow-badge',
      transform: `translate(${badge.anchor.x} ${badge.anchor.y})`,
    });
    g.appendChild(
      svgEl('rect', {
        x: -11,
        y: -7,
        width: 22,
        height: 14,
        rx: 7,
        fill: '#f59e0b',
        stroke: '#92400e',
        'stroke-width': 1,
      }),
    );
    const txt = svgEl('text', {
      x: 0,
      y: 3.5,
      'text-anchor': 'middle',
      'font-size': 9,
      'font-weight': 700,
      fill: '#ffffff',
      'pointer-events': 'none',
    });
    txt.textContent = `+${badge.count}`;
    g.appendChild(txt);
    const title = svgEl('title');
    title.textContent = `${badge.count} additional ports in '${badge.areaId}'`;
    g.appendChild(title);
    return g;
  }

  private renderPort(
    node: SceneNode,
    port: ScenePort,
    draft: ConnectionDraftState | null,
    validTargets: ReadonlySet<string>,
    bodyEl: SVGElement,
    hasEmbeddedSlot: boolean,
  ): SVGGElement {
    const pg = svgEl('g', {
      class: 'port-group',
      transform: `translate(${port.localX} ${port.localY})`,
      'data-node-id': node.id,
      'data-port-id': port.id,
      opacity: port.unused ? 0.35 : 1,
    });

    const title = svgEl('title');
    title.textContent = port.tooltip ?? port.displayName ?? port.name;
    pg.appendChild(title);

    const epKey = endpointKey({ nodeId: node.id, portId: port.id });
    const pinClasses = ['port-pin'];
    if (draft) {
      if (validTargets.has(epKey)) pinClasses.push('valid-target');
      else if (endpointKey(draft.source) !== epKey) pinClasses.push('dimmed');
    }

    // Optional SVG <defs> template (`data-gme-port-template="#pin-tpl"`)
    let usedCustomTemplate = false;
    if (port.templateId && port.templateId.startsWith('#')) {
      const tplId = port.templateId.slice(1);
      const tpl = bodyEl.querySelector(`[id="${CSS.escape(tplId)}"]`);
      if (tpl) {
        const clone = tpl.cloneNode(true) as SVGElement;
        clone.removeAttribute('id');
        clone.setAttribute('class', `${clone.getAttribute('class') ?? ''} ${pinClasses.join(' ')}`.trim());
        clone.setAttribute('data-node-id', node.id);
        clone.setAttribute('data-port-id', port.id);
        const tplLabel = clone.querySelector('[data-gme-port-label]');
        if (tplLabel) {
          if (port.hideLabel) {
            tplLabel.remove();
          } else {
            tplLabel.textContent = port.displayName ?? port.name;
          }
        }
        pg.appendChild(clone);
        usedCustomTemplate = true;
      }
    }

    if (!usedCustomTemplate) {
      const r = port.kind === 'fixed' ? 5 : 4.5;
      pg.appendChild(
        svgEl('circle', {
          class: pinClasses.join(' '),
          cx: 0,
          cy: 0,
          r,
          fill: port.kind === 'fixed' ? '#fef08a' : 'var(--gme-port-fill, #fff)',
          stroke: 'var(--gme-port-stroke, #1f2937)',
          'stroke-width': 1.5,
          'data-node-id': node.id,
          'data-port-id': port.id,
        }),
      );

      // Smart inward port label unless hidden by compression or drawn inside an embedded fixed SVG slot
      if (!port.hideLabel && !hasEmbeddedSlot) {
        const isRight = port.angleDeg < 45 || port.angleDeg >= 315;
        const isLeft = port.angleDeg >= 135 && port.angleDeg < 225;
        const label = svgEl('text', {
          x: isRight ? -8 : isLeft ? 8 : 0,
          y: isRight || isLeft ? 3 : port.angleDeg < 180 ? -8 : 13,
          'text-anchor': isRight ? 'end' : isLeft ? 'start' : 'middle',
          'font-size': 9,
          fill: '#334155',
          'pointer-events': 'none',
        });
        label.textContent = port.displayName ?? port.name;
        pg.appendChild(label);
      }
    }

    return pg;
  }

  private renderOverlay(): void {
    this.overlayLayer.replaceChildren();
    if (!this.engine) return;

    // Live marquee rectangle
    if (this.dragState?.kind === 'marquee') {
      const { startWorld, currentWorld } = this.dragState;
      this.overlayLayer.appendChild(
        svgEl('rect', {
          x: Math.min(startWorld.x, currentWorld.x),
          y: Math.min(startWorld.y, currentWorld.y),
          width: Math.abs(currentWorld.x - startWorld.x),
          height: Math.abs(currentWorld.y - startWorld.y),
          fill: 'var(--gme-selection-fill, rgba(59,130,246,0.12))',
          stroke: 'var(--gme-selection-color, #3b82f6)',
          'stroke-width': 1,
          'stroke-dasharray': '4,2',
        }),
      );
    }

    // Lightweight ghost placeholders during ghost-drag mode
    if (this.dragState?.kind === 'move' && this.dragState.mode === 'ghost') {
      for (const [id, pos] of this.dragState.ghostPositions.entries()) {
        const node = this.engine.getNode(id);
        if (!node) continue;
        this.overlayLayer.appendChild(
          svgEl('rect', {
            class: 'drag-ghost',
            x: pos.x,
            y: pos.y,
            width: node.w,
            height: node.h,
            rx: 6,
            ry: 6,
          }),
        );
      }
    }

    // Live connection drawing rubberband
    const draft = this.engine.getConnectionDraft();
    if (draft) {
      const srcPt = this.resolveEndpointWorld(draft.source);
      if (srcPt) {
        const stroke = draft.hoveredTarget
          ? draft.isHoveredTargetValid
            ? 'var(--gme-valid-target, #16a34a)'
            : 'var(--gme-invalid-target, #dc2626)'
          : 'var(--gme-selection-color, #3b82f6)';
        this.overlayLayer.appendChild(
          svgEl('line', {
            x1: srcPt.x,
            y1: srcPt.y,
            x2: draft.cursorWorld.x,
            y2: draft.cursorWorld.y,
            stroke,
            'stroke-width': 2,
            'stroke-dasharray': '5,3',
            'marker-end': 'url(#marker-arrow-classic)',
            'pointer-events': 'none',
          }),
        );
      }
    }
  }

  private renderDropFeedback(): void {
    const fb = this.engine?.getExternalDropFeedback();
    this.svg.classList.remove('canvas-drop-accept', 'canvas-drop-reject');
    if (fb && fb.target.kind === 'canvas') {
      this.svg.classList.add(fb.accepted ? 'canvas-drop-accept' : 'canvas-drop-reject');
    }
    this.render();
  }

  private resolveEndpointWorld(ref: EndpointRef): Point | null {
    const node = this.engine?.getNode(ref.nodeId);
    if (!node) return null;
    if (ref.portId) {
      const p = node.ports.find((x) => x.id === ref.portId);
      if (p) return { x: node.x + p.localX, y: node.y + p.localY };
    }
    return { x: node.x + node.w / 2, y: node.y + node.h / 2 };
  }

  private showActionMenu(
    screenPt: Point,
    items: Array<{ label: string; onSelect: () => void }>,
  ): void {
    this.menuContainer.innerHTML = '';
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.innerHTML = escapeXml(item.label);
      btn.addEventListener('click', () => {
        this.hideActionMenu();
        item.onSelect();
      });
      this.menuContainer.appendChild(btn);
    }
    this.menuContainer.style.left = `${screenPt.x}px`;
    this.menuContainer.style.top = `${screenPt.y}px`;
    this.menuContainer.style.display = 'block';
  }

  private hideActionMenu(): void {
    this.menuContainer.style.display = 'none';
  }

  private resolveEndpointFromTarget(target: EventTarget | null): EndpointRef | null {
    const el = target instanceof Element ? target : null;
    if (!el) return null;
    const portEl = el.closest('[data-port-id]');
    if (portEl) {
      const nodeId = portEl.getAttribute('data-node-id');
      const portId = portEl.getAttribute('data-port-id');
      if (nodeId && portId) return { nodeId, portId };
    }
    const nodeEl = el.closest('[data-node-id]');
    if (nodeEl) {
      const nodeId = nodeEl.getAttribute('data-node-id');
      if (nodeId) return { nodeId };
    }
    return null;
  }

  private attachDomListeners(): void {
    this.svg.addEventListener('pointerdown', (ev) => {
      if (!this.engine) return;
      this.hideActionMenu();
      const targetEl = ev.target instanceof Element ? ev.target : null;

      // 1. Declarative SVG action trigger (e.g., MetaCard '+ attribute' button)
      const actionEl = targetEl?.closest('[data-gme-action]');
      const actionNodeEl = targetEl?.closest('[data-node-id]');
      if (actionEl && actionNodeEl) {
        const action = actionEl.getAttribute('data-gme-action')!;
        const nodeId = actionNodeEl.getAttribute('data-node-id')!;
        this.engine.dispatchIntent({ type: 'nodeAction', nodeId, action });
        ev.stopPropagation();
        return;
      }

      const screenPt = this.getScreenPoint(ev);
      const worldPt = this.engine.screenToWorld(screenPt);

      // 2. Port click -> start meta-aware connection draft
      const portEl = targetEl?.closest('[data-port-id]');
      if (portEl && ev.button === 0 && !this.engine.readOnly) {
        const nodeId = portEl.getAttribute('data-node-id')!;
        const portId = portEl.getAttribute('data-port-id')!;
        if (this.visualizer) {
          this.visualizer.startConnectionFrom({ nodeId, portId }, worldPt);
        } else {
          this.engine.beginConnectionDraft({ nodeId, portId }, worldPt);
        }
        this.dragState = { kind: 'connect' };
        this.svg.setPointerCapture(ev.pointerId);
        return;
      }

      // 3. Node click -> select & begin drag move (live or ghost) unless disabled
      const nodeEl = targetEl?.closest('[data-node-id]');
      if (nodeEl && ev.button === 0) {
        const nodeId = nodeEl.getAttribute('data-node-id')!;
        const sel = this.engine.getSelection();
        if (!sel.nodeIds.includes(nodeId) || ev.shiftKey) {
          this.engine.toggleNodeSelection(nodeId, ev.shiftKey);
        }
        const dragMode = this.getEffectiveDragMode();
        const canDrag =
          dragMode !== 'disabled' &&
          (this.visualizer ? this.visualizer.canDragNode(nodeId) : !this.engine.readOnly);
        if (canDrag) {
          const initialPositions = new Map<string, Point>();
          const ghostPositions = new Map<string, Point>();
          const selectedSet = new Set(this.engine.getSelection().nodeIds);
          for (const id of selectedSet) {
            const n = this.engine.getNode(id);
            if (n) {
              initialPositions.set(id, { x: n.x, y: n.y });
              ghostPositions.set(id, { x: n.x, y: n.y });
            }
          }
          const dirtyEdgeIds = new Set<string>();
          for (const edge of this.engine.getEdges()) {
            if (selectedSet.has(edge.src.nodeId) || selectedSet.has(edge.dst.nodeId)) {
              dirtyEdgeIds.add(edge.id);
            }
          }
          this.dragState = {
            kind: 'move',
            mode: dragMode === 'ghost' ? 'ghost' : 'live',
            startWorld: worldPt,
            initialPositions,
            ghostPositions,
            dirtyEdgeIds,
          };
          this.svg.setPointerCapture(ev.pointerId);
        }
        return;
      }

      // 4. Edge click -> select edge
      const edgeEl = targetEl?.closest('[data-edge-id]');
      if (edgeEl && ev.button === 0) {
        const edgeId = edgeEl.getAttribute('data-edge-id')!;
        this.engine.setSelection([], [edgeId]);
        return;
      }

      // 5. Background -> Shift+drag marquee OR drag pan
      if (ev.shiftKey) {
        this.dragState = {
          kind: 'marquee',
          startWorld: worldPt,
          currentWorld: worldPt,
          additive: ev.ctrlKey || ev.metaKey,
        };
      } else {
        this.engine.clearSelection();
        const vp = this.engine.getViewport();
        this.dragState = { kind: 'pan', startScreen: screenPt, origTx: vp.tx, origTy: vp.ty };
      }
      this.svg.setPointerCapture(ev.pointerId);
    });

    this.svg.addEventListener('pointermove', (ev) => {
      if (!this.engine || !this.dragState) return;
      const screenPt = this.getScreenPoint(ev);
      const worldPt = this.engine.screenToWorld(screenPt);

      if (this.dragState.kind === 'pan') {
        this.engine.setViewport({
          tx: this.dragState.origTx + (screenPt.x - this.dragState.startScreen.x),
          ty: this.dragState.origTy + (screenPt.y - this.dragState.startScreen.y),
        });
      } else if (this.dragState.kind === 'marquee') {
        this.dragState.currentWorld = worldPt;
        this.renderOverlay();
      } else if (this.dragState.kind === 'connect') {
        const hovered = this.resolveEndpointFromTarget(
          this.shadowRoot?.elementFromPoint(ev.clientX, ev.clientY) ?? null,
        );
        this.engine.updateConnectionDraft(worldPt, hovered);
      } else if (this.dragState.kind === 'move') {
        const dx = worldPt.x - this.dragState.startWorld.x;
        const dy = worldPt.y - this.dragState.startWorld.y;
        if (this.dragState.mode === 'ghost') {
          for (const [id, orig] of this.dragState.initialPositions.entries()) {
            this.dragState.ghostPositions.set(id, {
              x: this.engine.snap(orig.x + dx),
              y: this.engine.snap(orig.y + dy),
            });
          }
          this.renderOverlay();
        } else {
          const moves: Array<{ id: string; x: number; y: number }> = [];
          for (const [id, orig] of this.dragState.initialPositions.entries()) {
            const node = this.engine.getNode(id);
            if (node) {
              node.x = this.engine.snap(orig.x + dx);
              node.y = this.engine.snap(orig.y + dy);
              moves.push({ id, x: node.x, y: node.y });
            }
          }
          this.render();
          if (this.visualizer && moves.length > 0) {
            void this.visualizer.rerouteForDrag(this.dragState.dirtyEdgeIds);
          }
        }
      }
    });

    this.svg.addEventListener('pointerup', (ev) => {
      if (!this.engine || !this.dragState) return;
      const state = this.dragState;
      this.dragState = null;

      if (state.kind === 'marquee') {
        this.engine.selectInRect(
          {
            x: state.startWorld.x,
            y: state.startWorld.y,
            w: state.currentWorld.x - state.startWorld.x,
            h: state.currentWorld.y - state.startWorld.y,
          },
          state.additive,
        );
        this.renderOverlay();
      } else if (state.kind === 'move') {
        const moves: Array<{ id: string; x: number; y: number }> = [];
        let moved = false;
        for (const [id, orig] of state.initialPositions.entries()) {
          const n = this.engine.getNode(id);
          if (!n) continue;
          if (state.mode === 'ghost') {
            const target = state.ghostPositions.get(id) ?? orig;
            n.x = target.x;
            n.y = target.y;
          }
          if (n.x !== orig.x || n.y !== orig.y) moved = true;
          moves.push({ id, x: n.x, y: n.y });
        }
        if (state.mode === 'ghost') {
          this.renderOverlay();
          this.render();
        }
        if (moved && moves.length > 0) {
          this.engine.dispatchIntent({ type: 'moveNodes', moves });
          if (this.visualizer) {
            void this.visualizer.rerouteCurrentScene();
          }
        }
      } else if (state.kind === 'connect') {
        const draft = this.engine.getConnectionDraft();
        const hovered = this.resolveEndpointFromTarget(
          this.shadowRoot?.elementFromPoint(ev.clientX, ev.clientY) ?? null,
        );
        if (draft && hovered && draft.validTargetKeys.has(endpointKey(hovered))) {
          const choices = this.visualizer
            ? this.visualizer.getPossibleConnectionTypes(draft.source, hovered)
            : [];
          if (choices.length > 1) {
            const screenPt = this.getScreenPoint(ev);
            const src = draft.source;
            this.engine.cancelConnectionDraft();
            this.showActionMenu(
              screenPt,
              choices.map((c) => ({
                label: c.label,
                onSelect: () => {
                  this.engine?.dispatchIntent({
                    type: 'createEdge',
                    src,
                    dst: hovered,
                    edgeKind: c.edgeKind,
                    connectionTypeId: c.id,
                  });
                },
              })),
            );
          } else {
            this.engine.commitConnectionDraft(hovered, choices[0]?.id);
          }
        } else {
          this.engine.cancelConnectionDraft();
        }
      }
    });

    this.svg.addEventListener('dblclick', (ev) => {
      if (!this.engine) return;
      const nodeEl = ev.target instanceof Element ? ev.target.closest('[data-node-id]') : null;
      if (nodeEl) {
        const nodeId = nodeEl.getAttribute('data-node-id')!;
        this.engine.dispatchIntent({ type: 'openNode', nodeId });
      }
    });

    this.svg.addEventListener(
      'wheel',
      (ev) => {
        if (!this.engine) return;
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.1 : 1 / 1.1;
        this.engine.zoomAt(this.getScreenPoint(ev), factor);
      },
      { passive: false },
    );

    // ---- Standardized Cross-Widget HTML5 Drag & Drop ----
    const resolveDropTarget = (ev: DragEvent): DropTarget => {
      const worldPos = this.engine!.screenToWorld(this.getScreenPoint(ev));
      const el = this.shadowRoot?.elementFromPoint(ev.clientX, ev.clientY) ?? null;
      const nodeEl = el?.closest('[data-node-id]');
      if (nodeEl) {
        const nodeId = nodeEl.getAttribute('data-node-id')!;
        return { kind: 'node', nodeId, worldPos };
      }
      return { kind: 'canvas', worldPos };
    };

    this.svg.addEventListener('dragover', (ev) => {
      if (!this.engine || !this.visualizer || !isWebGmeDragEvent(ev.dataTransfer)) return;
      const payload = readDragPayload(ev.dataTransfer);
      if (!payload) return;
      const target = resolveDropTarget(ev);
      const fb = this.visualizer.evaluateDrop(payload, target);
      if (fb.accepted) {
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
      }
    });

    this.svg.addEventListener('dragleave', () => {
      this.engine?.clearExternalDropFeedback();
    });

    this.svg.addEventListener('drop', (ev) => {
      if (!this.engine || !this.visualizer) return;
      const payload: WebGmeDragPayload | null = readDragPayload(ev.dataTransfer);
      dragSession.end();
      if (!payload) return;
      ev.preventDefault();

      const target = resolveDropTarget(ev);
      const fb = this.visualizer.evaluateDrop(payload, target);
      this.engine.clearExternalDropFeedback();

      if (fb.actions.length === 1) {
        void this.visualizer.executeDrop(fb.actions[0]!, payload, target);
      } else if (fb.actions.length > 1) {
        const screenPt = this.getScreenPoint(ev);
        this.showActionMenu(
          screenPt,
          fb.actions.map((action: DropActionDescriptor) => ({
            label: action.label,
            onSelect: () => {
              void this.visualizer?.executeDrop(action, payload, target);
            },
          })),
        );
      }
    });

    // ---- Keyboard Accessibility Shortcuts ----
    this.svg.addEventListener('keydown', (ev) => {
      if (!this.engine) return;
      const mod = ev.ctrlKey || ev.metaKey;

      if (ev.key === 'Escape') {
        this.hideActionMenu();
        this.engine.cancelConnectionDraft();
        this.engine.clearSelection();
        return;
      }

      if (mod && ev.key.toLowerCase() === 'a') {
        ev.preventDefault();
        this.engine.setSelection(
          this.engine.getNodes().map((n) => n.id),
          this.engine.getEdges().map((e) => e.id),
        );
        return;
      }

      if ((ev.key === 'Delete' || ev.key === 'Backspace') && !this.engine.readOnly) {
        const sel = this.engine.getSelection();
        if (sel.nodeIds.length > 0 || sel.edgeIds.length > 0) {
          ev.preventDefault();
          this.engine.dispatchIntent({
            type: 'deleteSelection',
            nodeIds: sel.nodeIds,
            edgeIds: sel.edgeIds,
          });
        }
        return;
      }

      if (ev.key === '+' || ev.key === '=') {
        ev.preventDefault();
        const vp = this.engine.getViewport();
        this.engine.setViewport({ scale: vp.scale * 1.15 });
        return;
      }
      if (ev.key === '-' || ev.key === '_') {
        ev.preventDefault();
        const vp = this.engine.getViewport();
        this.engine.setViewport({ scale: vp.scale / 1.15 });
        return;
      }
      if (ev.key === '0' && mod) {
        ev.preventDefault();
        this.engine.setViewport({ tx: 0, ty: 0, scale: 1 });
        return;
      }

      const step = ev.shiftKey ? this.engine.gridSize * 5 : this.engine.gridSize;
      const deltas: Record<string, Point> = {
        ArrowUp: { x: 0, y: -step },
        ArrowDown: { x: 0, y: step },
        ArrowLeft: { x: -step, y: 0 },
        ArrowRight: { x: step, y: 0 },
      };
      const delta = deltas[ev.key];
      if (delta) {
        ev.preventDefault();
        const sel = this.engine.getSelection();
        if (sel.nodeIds.length > 0 && !this.engine.readOnly) {
          const moves = sel.nodeIds
            .map((id) => this.engine!.getNode(id))
            .filter((n): n is SceneNode => Boolean(n))
            .map((n) => ({ id: n.id, x: n.x + delta.x, y: n.y + delta.y }));
          if (moves.length > 0) {
            this.engine.dispatchIntent({ type: 'moveNodes', moves });
          }
        } else {
          this.engine.panBy(-delta.x, -delta.y);
        }
      }
    });
  }
}

export function defineDiagramCanvasElement(tagName = 'gme-diagram-canvas'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeDiagramCanvasElement);
  }
}

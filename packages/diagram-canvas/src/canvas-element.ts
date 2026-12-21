import {
  DiagramEngine,
  computeReadableScale,
  dragSession,
  endpointKey,
  isWebGmeDragEvent,
  readDragPayload,
  type ActiveDropFeedback,
  type ConnectionDraftState,
  type DropActionDescriptor,
  type DropTarget,
  type EndpointRef,
  type HighlightChannel,
  type NodeDragMode,
  type Point,
  type Rect,
  type SceneBadge,
  type SceneEdge,
  type SceneNode,
  type ScenePort,
  type WebGmeDragPayload,
} from '@webgme-viz/diagram-core';
import { fanTrunk, type FanTrunk } from './fan-trunk.js';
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
  resolvePortLabelLayout,
  type ExportSvgOptions,
  type PortOverflowBadge,
  type ShapeResolver,
} from '@webgme-viz/svg-shapes';
import {
  GME_WORKSPACE_CONTEXT,
  canAutoFocusOnHover,
  isActionFormFieldVisible,
  requestContext,
  validateActionFormValues,
  type FlavorModalRequest,
  type GmeWorkspaceStore,
  type ModalHostLike,
  type RegisteredModalHandler,
  type WebGMEVisualizer,
} from '@webgme-viz/visualizer';

const SVG_NS = 'http://www.w3.org/2000/svg';

function parseSvgActionPayload(raw: string | null): unknown {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('"') ||
    trimmed === 'true' ||
    trimmed === 'false' ||
    /^-?\d+(\.\d+)?$/.test(trimmed)
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw;
    }
  }
  return raw;
}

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

function rectsOverlapArea(a: Rect, b: Rect, pad: number): number {
  const ox = Math.max(0, Math.min(a.x + a.w + pad, b.x + b.w) - Math.max(a.x - pad, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h + pad, b.y + b.h) - Math.max(a.y - pad, b.y));
  return ox * oy;
}

/**
 * Computes a collision-free world-coordinate bounding box for an edge endpoint
 * pill badge (`dstText` / `srcText`) along an edge polyline, avoiding nodes and
 * already-placed sibling badges.
 */
export function placeEndpointBadgeRect(
  points: readonly Point[],
  side: 'src' | 'dst',
  w: number,
  h: number,
  occupiedRects: readonly Rect[],
): Rect {
  if (points.length === 0) {
    return { x: -w / 2, y: -h / 2, w, h };
  }
  if (points.length === 1) {
    return { x: points[0]!.x - w / 2, y: points[0]!.y - h - 4, w, h };
  }

  let total = 0;
  const segLens: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const l = Math.hypot(points[i + 1]!.x - points[i]!.x, points[i + 1]!.y - points[i]!.y);
    segLens.push(l);
    total += l;
  }
  if (total === 0) {
    return { x: points[0]!.x - w / 2, y: points[0]!.y - h - 4, w, h };
  }

  const endSegLen = side === 'dst' ? segLens[segLens.length - 1]! : segLens[0]!;
  const baseDist = Math.min(26, Math.max(14, endSegLen * 0.45));
  const distSteps = [baseDist, baseDist + 16, baseDist + 32, baseDist + 48];

  const sampleAtArc = (arcDist: number): { px: number; py: number; tx: number; ty: number } => {
    let remaining = Math.max(0, Math.min(total, arcDist));
    for (let i = 0; i < segLens.length; i++) {
      const l = segLens[i]!;
      if (remaining <= l || i === segLens.length - 1) {
        const t = l > 0 ? Math.min(1, remaining / l) : 0;
        const a = points[i]!;
        const b = points[i + 1]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        return {
          px: a.x + dx * t,
          py: a.y + dy * t,
          tx: dx / len,
          ty: dy / len,
        };
      }
      remaining -= l;
    }
    const p = points[0]!;
    return { px: p.x, py: p.y, tx: 1, ty: 0 };
  };

  let bestRect: Rect | null = null;
  let bestOverlap = Infinity;

  for (const rawDist of distSteps) {
    const dist = Math.max(6, Math.min(total - 6, rawDist));
    const arcDist = side === 'dst' ? total - dist : dist;
    const { px, py, tx, ty } = sampleAtArc(arcDist);
    const offsets: Array<[number, number]> =
      Math.abs(tx) >= Math.abs(ty)
        ? [
            [0, -(h / 2 + 6)],
            [0, h / 2 + 6],
          ]
        : [
            [w / 2 + 7, 0],
            [-(w / 2 + 7), 0],
          ];

    for (const [ox, oy] of offsets) {
      const cand: Rect = {
        x: Math.round((px + ox - w / 2) * 10) / 10,
        y: Math.round((py + oy - h / 2) * 10) / 10,
        w,
        h,
      };
      let overlap = 0;
      for (const occ of occupiedRects) {
        overlap += rectsOverlapArea(cand, occ, 3);
      }
      if (overlap === 0) {
        return cand;
      }
      if (overlap < bestOverlap) {
        bestOverlap = overlap;
        bestRect = cand;
      }
    }
  }

  return bestRect ?? { x: points[0]!.x - w / 2, y: points[0]!.y - h - 4, w, h };
}

export interface InlineEditOptions {
  readonly rect: { left: number; top: number; width: number; height: number };
  readonly value: string;
  readonly placeholder?: string;
  readonly fontFamily?: string;
  readonly fontSize?: number;
  readonly fontWeight?: string;
  readonly textAlign?: 'left' | 'center' | 'right';
  readonly selectAll?: boolean;
}

export type ZoomHudMode = 'hover' | 'pinned' | 'hidden';

export interface CanvasOverlayContext {
  readonly overlayLayer: SVGGElement;
  readonly engine: DiagramEngine;
  readonly visualizer: WebGMEVisualizer | null;
  readonly svgEl: typeof svgEl;
}

const SEMANTIC_HIGHLIGHT_CHANNELS: readonly HighlightChannel[] = [
  'focus',
  'added',
  'modified',
  'deleted',
  'moved',
  'conflicted',
  'soft-warning',
  'cascade-drop',
  'cascade-resolve',
];

const BADGE_TONE_STYLES: Record<
  NonNullable<SceneBadge['tone']>,
  { fill: string; stroke: string; text: string }
> = {
  mine: { fill: '#dbeafe', stroke: '#2563eb', text: '#1d4ed8' },
  theirs: { fill: '#fee2e2', stroke: '#dc2626', text: '#b91c1c' },
  neutral: { fill: '#f1f5f9', stroke: '#cbd5e1', text: '#334155' },
  info: { fill: '#e0f2fe', stroke: '#7dd3fc', text: '#0369a1' },
  accent: { fill: '#cffafe', stroke: '#67e8f9', text: '#0e7490' },
  success: { fill: '#dcfce7', stroke: '#86efac', text: '#15803d' },
  warning: { fill: '#fef3c7', stroke: '#fcd34d', text: '#b45309' },
  danger: { fill: '#fee2e2', stroke: '#fca5a5', text: '#b91c1c' },
  alert: { fill: '#dc2626', stroke: '#991b1b', text: '#ffffff' },
  both: { fill: '#ede9fe', stroke: '#7c3aed', text: '#5b21b6' },
  muted: { fill: '#f8fafc', stroke: '#e2e8f0', text: '#64748b' },
};

interface NodeDomEntry {
  group: SVGGElement;
  frameBorder?: SVGRectElement;
  bodyContainer: SVGGElement;
  frameTopRightContainer?: SVGGElement;
  selectionRing: SVGRectElement;
  portsContainer: SVGGElement;
  badgesContainer: SVGGElement;
}

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

const ICON_LOCK_OPEN =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 4.7-1.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const ICON_LOCK_CLOSED =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const ICON_FIT_VIEW =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 5.5V2.5h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_ZOOM_OUT =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const ICON_ZOOM_IN =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const ICON_ZOOM_SEARCH =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.4 10.4L13.5 13.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

/**
 * Pure-SVG Web Component `<gme-diagram-canvas>` with zero UI framework dependencies.
 * Works identically inside React, Vue, Svelte, Angular, Vanilla JS, and classic WebGME.
 */
export class GmeDiagramCanvasElement extends BaseHTMLElement implements ModalHostLike {
  static observedAttributes = ['zoom-controls', 'zoom-hud-mode'];

  private svg!: SVGSVGElement;
  private gridPattern!: SVGPatternElement;
  private viewportGroup!: SVGGElement;
  private containersLayer!: SVGGElement;
  private edgesLayer!: SVGGElement;
  private nodesLayer!: SVGGElement;
  private overlayLayer!: SVGGElement;
  private menuContainer!: HTMLDivElement;
  private zoomHudEl!: HTMLDivElement;
  private zoomDrawerEl!: HTMLDivElement;
  private zoomTriggerBtn!: HTMLButtonElement;
  private zoomTriggerPctEl!: HTMLSpanElement;
  private zoomOutBtn!: HTMLButtonElement;
  private zoomInBtn!: HTMLButtonElement;
  private zoomSliderEl!: HTMLInputElement;
  private zoomPctBtn!: HTMLButtonElement;
  private zoomLockBtn!: HTMLButtonElement;
  private zoomFitBtn!: HTMLButtonElement;
  private zoomReadBtn!: HTMLButtonElement;
  private inlineEditorEl!: HTMLInputElement;
  private inlineEditCancel: (() => void) | null = null;
  private inlineEditCommit: (() => void) | null = null;
  private modalBackdrop!: HTMLDivElement;
  private externalDropZone!: HTMLDivElement;
  private externalDropPill!: HTMLDivElement;
  private hoveringExternalBorder = false;

  private engine: DiagramEngine | null = null;
  private visualizer: WebGMEVisualizer | null = null;
  private _nodeDragMode: NodeDragMode | null = null;
  private _showHiddenInternals: boolean | null = null;
  private _autoFocusOnHover: boolean | null = null;
  private _showZoomControls: boolean | null = null;
  private _zoomHudMode: ZoomHudMode = 'hover';
  private zoomHudPinned = false;
  private lastReadableScale: number | null = null;
  private _overlayContributor: ((ctx: CanvasOverlayContext) => void) | null = null;
  private readonly modalHandlers = new Map<string, RegisteredModalHandler>();
  private lastContextWorldPt: Point | undefined;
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

  get showZoomControls(): boolean {
    if (this._showZoomControls !== null) return this._showZoomControls;
    return this.getAttribute('zoom-controls') !== 'false';
  }

  set showZoomControls(value: boolean | null) {
    this._showZoomControls = value === null ? null : Boolean(value);
    this.syncZoomHud();
  }

  get zoomHudMode(): ZoomHudMode {
    return this._zoomHudMode;
  }

  set zoomHudMode(mode: ZoomHudMode) {
    const normalized: ZoomHudMode =
      mode === 'pinned' || mode === 'hidden' ? mode : 'hover';
    this._zoomHudMode = normalized;
    this.syncZoomHud();
  }

  get zoomLocked(): boolean {
    return Boolean(this.engine?.isZoomLocked());
  }

  set zoomLocked(locked: boolean) {
    this.engine?.setZoomLocked(Boolean(locked));
  }

  attributeChangedCallback(name: string, _oldVal: string | null, newVal: string | null): void {
    if (name === 'zoom-controls') {
      this._showZoomControls = newVal === null ? null : newVal !== 'false';
      this.syncZoomHud();
    } else if (name === 'zoom-hud-mode') {
      this._zoomHudMode = newVal === 'pinned' || newVal === 'hidden' ? newVal : 'hover';
      this.syncZoomHud();
    }
  }

  get overlayContributor(): ((ctx: CanvasOverlayContext) => void) | null {
    return this._overlayContributor;
  }

  set overlayContributor(fn: ((ctx: CanvasOverlayContext) => void) | null) {
    this._overlayContributor = fn;
    this.renderOverlay();
  }

  focusNode(nodeId: string, padding = 64): boolean {
    const vw = this.svg?.clientWidth || this.clientWidth || 800;
    const vh = this.svg?.clientHeight || this.clientHeight || 600;
    if (this.visualizer) {
      return this.visualizer.focusNode(nodeId, { w: vw, h: vh }, padding);
    }
    const node = this.engine?.getNode(nodeId);
    if (!this.engine || !node) return false;
    this.engine.focusRect({ x: node.x, y: node.y, w: node.w, h: node.h }, { w: vw, h: vh }, padding);
    return true;
  }

  fitToContent(padding = 40, options?: { respectZoomLock?: boolean }): boolean {
    const vw = this.svg?.clientWidth || this.clientWidth || 800;
    const vh = this.svg?.clientHeight || this.clientHeight || 600;
    if (this.visualizer) {
      return this.visualizer.fitToContent({ w: vw, h: vh }, padding, options);
    }
    const nodes = this.engine?.getNodes() ?? [];
    if (!this.engine || nodes.length === 0) return false;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x + n.w > maxX) maxX = n.x + n.w;
      if (n.y + n.h > maxY) maxY = n.y + n.h;
    }
    this.engine.fitToBounds(
      { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
      { w: vw, h: vh },
      padding,
      options,
    );
    return true;
  }

  /**
   * Scales the canvas so median diagram body text renders at a comfortable
   * reading size (default `16px` / `12pt`) and optionally locks zoom for
   * jitter-free touchpad panning.
   */
  zoomToReadable(options: { targetFontSizePx?: number; lockZoom?: boolean } = {}): boolean {
    if (!this.engine) return false;
    const fontSizes: number[] = [];
    for (const layer of [this.containersLayer, this.nodesLayer]) {
      if (!layer) continue;
      for (const el of Array.from(layer.querySelectorAll('text'))) {
        if (!el.textContent?.trim()) continue;
        const raw = Number.parseFloat(el.getAttribute('font-size') || '');
        if (Number.isFinite(raw) && raw > 0) fontSizes.push(raw);
      }
    }
    const targetScale = computeReadableScale(fontSizes, {
      targetFontSizePx: options.targetFontSizePx ?? 16,
      minZoom: this.engine.minZoom,
      maxZoom: this.engine.maxZoom,
    });
    this.lastReadableScale = targetScale;

    const vw = this.svg?.clientWidth || this.clientWidth || 800;
    const vh = this.svg?.clientHeight || this.clientHeight || 600;
    const center = { x: vw / 2, y: vh / 2 };

    const selIds = this.engine.getSelection().nodeIds.filter(
      (id) => this.engine?.getNode(id)?.data?.['isDiagramFrame'] !== true,
    );
    if (selIds.length === 1) {
      const selNode = this.engine.getNode(selIds[0]!);
      if (selNode) {
        this.engine.setViewport({
          scale: targetScale,
          tx: vw / 2 - (selNode.x + selNode.w / 2) * targetScale,
          ty: vh / 2 - (selNode.y + selNode.h / 2) * targetScale,
        });
      }
    } else {
      const nodes = this.engine.getNodes();
      this.engine.zoomToScale(targetScale, center, { force: true });
      if (nodes.length > 0) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const n of nodes) {
          if (n.x < minX) minX = n.x;
          if (n.y < minY) minY = n.y;
          if (n.x + n.w > maxX) maxX = n.x + n.w;
          if (n.y + n.h > maxY) maxY = n.y + n.h;
        }
        const vp = this.engine.getViewport();
        const sLeft = minX * vp.scale + vp.tx;
        const sTop = minY * vp.scale + vp.ty;
        const sRight = maxX * vp.scale + vp.tx;
        const sBottom = maxY * vp.scale + vp.ty;
        const intersects = sRight >= 24 && sLeft <= vw - 24 && sBottom >= 24 && sTop <= vh - 24;
        if (!intersects) {
          this.engine.centerBoundsAtCurrentScale(
            { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
            { w: vw, h: vh },
          );
        }
      }
    }

    if (options.lockZoom !== false) {
      this.engine.setZoomLocked(true);
    }
    this.syncZoomHud();
    return true;
  }

  /**
   * Registers an external UI component handler for a specific `FlavorModalRequest.kind`
   * (e.g. `'property-editor'` wired by `@webgme-viz/property-editor` or `'part-browser'`
   * wired by `@webgme-viz/part-browser`). Returns an unsubscribe function.
   */
  registerModalHandler(kind: string, handler: RegisteredModalHandler): () => void {
    this.modalHandlers.set(kind, handler);
    return () => {
      if (this.modalHandlers.get(kind) === handler) {
        this.modalHandlers.delete(kind);
      }
    };
  }

  /** Returns the currently attached `WebGMEVisualizer`, if any. */
  getVisualizer(): WebGMEVisualizer | null {
    return this.visualizer;
  }

  /** Raw-debug toggle forwarded to scopes that support `setShowHiddenInternals`. */
  get showHiddenInternals(): boolean {
    const scope = this.visualizer?.getFlavor().scope as
      | { getShowHiddenInternals?: () => boolean }
      | undefined;
    if (scope?.getShowHiddenInternals) {
      return scope.getShowHiddenInternals();
    }
    return this._showHiddenInternals ?? false;
  }

  set showHiddenInternals(value: boolean) {
    this._showHiddenInternals = Boolean(value);
    const scope = this.visualizer?.getFlavor().scope as
      | { setShowHiddenInternals?: (show: boolean) => void }
      | undefined;
    if (scope?.setShowHiddenInternals) {
      scope.setShowHiddenInternals(this._showHiddenInternals);
      this.visualizer?.reproject();
    }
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
        .node-group.diagram-frame, .node-group.diagram-frame:active { cursor: default; pointer-events: none; }
        .node-group.diagram-frame .node-body, .node-group.diagram-frame .node-frame-tr, .node-group.diagram-frame .node-ports { pointer-events: auto; }
        .node-group.diagram-frame .selection-ring { display: none; }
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
        .node-group.status-added .selection-ring, .node-group.hl-added .selection-ring { stroke: var(--gme-diff-added, #16a34a); stroke-width: 2; fill: rgba(22,163,74,0.04); }
        .node-group.status-modified .selection-ring, .node-group.hl-modified .selection-ring { stroke: var(--gme-diff-modified, #0284c7); stroke-width: 2; fill: rgba(2,132,199,0.04); }
        .node-group.status-moved .selection-ring, .node-group.hl-moved .selection-ring { stroke: var(--gme-diff-moved, #0891b2); stroke-width: 2; stroke-dasharray: 6,2; fill: rgba(8,145,178,0.05); }
        .node-group.status-deleted .selection-ring, .node-group.hl-deleted .selection-ring { stroke: var(--gme-diff-deleted, #dc2626); stroke-width: 2; stroke-dasharray: 5,3; fill: rgba(220,38,38,0.05); }
        .node-group.status-soft-warning .selection-ring, .node-group.hl-soft-warning .selection-ring { stroke: var(--gme-diff-soft-warning, #d97706); stroke-width: 2.25; fill: rgba(217,119,6,0.07); }
        .node-group.status-conflicted .selection-ring, .node-group.hl-conflicted .selection-ring { stroke: var(--gme-diff-conflicted, #dc2626); stroke-width: 2.75; fill: rgba(220,38,38,0.08); }
        .node-group.hl-focus .selection-ring { stroke: var(--gme-focus-color, #2563eb); stroke-width: 3; fill: rgba(37,99,235,0.07); }
        .node-group.hl-cascade-drop .selection-ring { stroke: var(--gme-cascade-drop, #ea580c); stroke-width: 2.75; stroke-dasharray: 4,2; fill: rgba(234,88,12,0.10); }
        .node-group.hl-cascade-resolve .selection-ring { stroke: var(--gme-cascade-resolve, #16a34a); stroke-width: 2.75; fill: rgba(22,163,74,0.10); }
        /* Which side changed it (merge): mine blue, theirs red, both purple. The status gives the line style. */
        .node-group.side-mine .selection-ring { stroke: var(--gme-side-mine, #2563eb); fill: rgba(37,99,235,0.07); }
        .node-group.side-theirs .selection-ring { stroke: var(--gme-side-theirs, #dc2626); fill: rgba(220,38,38,0.07); }
        .node-group.side-both .selection-ring { stroke: var(--gme-side-both, #7c3aed); fill: rgba(124,58,237,0.07); }
        .node-group.status-deleted.side-mine .selection-ring, .node-group.status-deleted.side-theirs .selection-ring, .node-group.status-deleted.side-both .selection-ring { stroke-dasharray: 5,3; stroke-width: 2.25; }
        .node-group.status-conflicted.side-mine .selection-ring, .node-group.status-conflicted.side-theirs .selection-ring, .node-group.status-conflicted.side-both .selection-ring { stroke-width: 3.25; }
        .node-group.status-conflicted { filter: drop-shadow(0 0 3px var(--gme-diff-conflicted-glow, #f59e0b)); }
        .node-group.is-dropped .selection-ring { stroke-dasharray: 3,3; }
        .node-group.is-ghost { opacity: 0.55; }
        .node-group.drop-accept .selection-ring { stroke: var(--gme-valid-target, #16a34a); stroke-width: 2.5; fill: rgba(22,163,74,0.08); }
        .node-group.drop-reject .selection-ring { stroke: var(--gme-invalid-target, #dc2626); stroke-width: 2; stroke-dasharray: 4,2; fill: rgba(220,38,38,0.06); }
        .node-group.valid-conn-target .selection-ring { stroke: var(--gme-valid-target, #16a34a); stroke-width: 2.25; stroke-dasharray: 4,2; fill: rgba(22,163,74,0.06); }
        .node-diff-badge rect { stroke-width: 1; }
        .node-diff-badge[data-gme-action] { cursor: pointer; }
        .node-diff-badge[data-gme-action]:hover rect { stroke-width: 2; filter: brightness(0.95); }
        .node-diff-badge text { font-size: 7.5px; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; pointer-events: none; }
        .edge-group.status-added .edge-path, .edge-group.hl-added .edge-path { stroke: var(--gme-diff-added, #16a34a); stroke-width: 2; }
        .edge-group.status-modified .edge-path, .edge-group.hl-modified .edge-path { stroke: var(--gme-diff-modified, #0284c7); stroke-width: 2; }
        .edge-group.status-moved .edge-path, .edge-group.hl-moved .edge-path { stroke: var(--gme-diff-moved, #0891b2); stroke-dasharray: 6,2; stroke-width: 2; }
        .edge-group.status-deleted .edge-path, .edge-group.hl-deleted .edge-path { stroke: var(--gme-diff-deleted, #dc2626); stroke-dasharray: 5,3; }
        .edge-group.status-soft-warning .edge-path, .edge-group.hl-soft-warning .edge-path { stroke: var(--gme-diff-soft-warning, #d97706); stroke-width: 2.25; }
        .edge-group.status-conflicted .edge-path, .edge-group.hl-conflicted .edge-path { stroke: var(--gme-diff-conflicted, #dc2626); stroke-width: 2.5; }
        .edge-group.hl-focus .edge-path { stroke: var(--gme-focus-color, #2563eb); stroke-width: 2.75; }
        .edge-group.hl-cascade-drop .edge-path { stroke: var(--gme-cascade-drop, #ea580c); stroke-dasharray: 4,2; stroke-width: 2.75; }
        .edge-group.hl-cascade-resolve .edge-path { stroke: var(--gme-cascade-resolve, #16a34a); stroke-width: 2.75; }
        .edge-group.side-mine .edge-path { stroke: var(--gme-side-mine, #2563eb); stroke-width: 2.5; }
        .edge-group.side-theirs .edge-path { stroke: var(--gme-side-theirs, #dc2626); stroke-width: 2.5; }
        .edge-group.side-both .edge-path { stroke: var(--gme-side-both, #7c3aed); stroke-width: 2.5; }
        .edge-group.is-dropped .edge-path, .edge-group.status-deleted .edge-path { stroke-dasharray: 5,3; }
        .edge-group.status-conflicted { filter: drop-shadow(0 0 2.5px var(--gme-diff-conflicted-glow, #f59e0b)); }
        .edge-group.is-ghost { opacity: 0.5; }
        .port-pin { cursor: crosshair; transition: r 0.1s ease; }
        .port-pin.valid-target { stroke: var(--gme-valid-target, #16a34a) !important; fill: #bbf7d0 !important; stroke-width: 2.5 !important; }
        .port-pin.dimmed { opacity: 0.25; }
        .conn-side-hit { stroke: transparent; stroke-width: 7; fill: none; cursor: crosshair; pointer-events: none; }
        .node-group:hover .conn-side-hit { pointer-events: stroke; }
        .conn-handle { fill: #eff6ff; stroke: #2563eb; stroke-width: 1.5; cursor: crosshair; opacity: 0; pointer-events: none; transition: opacity 0.12s ease; }
        .node-group:hover .conn-handle { opacity: 0.92; pointer-events: auto; }
        .conn-handle.valid-target { fill: #bbf7d0; stroke: var(--gme-valid-target, #16a34a); stroke-width: 2; opacity: 0.95; pointer-events: auto; }
        svg.canvas-root.is-connecting .node-group:hover .conn-side-hit { pointer-events: none; }
        svg.canvas-root.is-connecting .node-group:not(.valid-conn-target) .conn-handle { opacity: 0; pointer-events: none; }
        .edge-hit { fill: none; stroke: transparent; stroke-width: 14; cursor: pointer; }
        .edge-shadow { fill: none; stroke: var(--gme-edge-shadow, #b9dcf7); stroke-width: 6; opacity: 0; pointer-events: none; }
        .edge-group.selected .edge-shadow, .edge-group:hover .edge-shadow { opacity: 0.9; }
        .edge-path { fill: none; pointer-events: none; }
        .edge-label {
          cursor: pointer;
          user-select: none;
          paint-order: stroke;
          stroke: var(--gme-canvas-bg, #ffffff);
          stroke-width: 3px;
          stroke-linejoin: round;
        }
        .edge-label:hover { text-decoration: underline; }
        .edge-cardinality-badge rect.edge-badge-bg { fill: #f8fafc; stroke: #94a3b8; stroke-width: 0.85; }
        .edge-cardinality-badge text.edge-cardinality {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 7.5px;
          font-weight: 600;
          fill: #334155;
          stroke: none;
        }
        svg.canvas-root:not(.is-readonly) .edge-cardinality-badge[data-gme-inline-edit] { cursor: text; }
        svg.canvas-root:not(.is-readonly) .edge-cardinality-badge[data-gme-inline-edit]:hover rect.edge-badge-bg { fill: #eff6ff; stroke: #2563eb; }
        svg.canvas-root:not(.is-readonly) .edge-cardinality-badge[data-gme-inline-edit]:hover text.edge-cardinality { fill: #1d4ed8; text-decoration: none; }
        .edge-meta-badge { cursor: pointer; }
        .edge-meta-badge rect.edge-badge-bg { stroke-width: 0.85; }
        .edge-meta-badge text { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 7.5px; font-weight: 700; stroke: none; pointer-events: none; }
        .edge-meta-badge:hover rect.edge-badge-bg { stroke: #2563eb; fill: #eff6ff; }
        .edge-meta-badge:hover text { fill: #1d4ed8; }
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
          min-width: 185px;
          display: none;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .popover-menu button {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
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
        .popover-menu button:hover:not(:disabled) { background: #eff6ff; color: #1d4ed8; }
        .popover-menu button.danger { color: #b91c1c; }
        .popover-menu button.danger:hover:not(:disabled) { background: #fef2f2; color: #dc2626; }
        .popover-menu button:disabled { opacity: 0.45; cursor: not-allowed; }
        .popover-menu .menu-divider { height: 1px; background: #e2e8f0; margin: 4px 2px; }
        .popover-menu .menu-shortcut { font-size: 10px; color: #94a3b8; font-family: monospace; }
        .external-drop-zone {
          position: absolute;
          inset: 0;
          pointer-events: none;
          z-index: 12;
          opacity: 0;
          transition: opacity 0.12s ease, box-shadow 0.12s ease;
        }
        .external-drop-zone.visible {
          opacity: 1;
          box-shadow: inset 0 0 0 36px rgba(59, 130, 246, 0.08);
        }
        .external-drop-zone.active {
          opacity: 1;
          box-shadow:
            inset 0 0 0 36px rgba(37, 99, 235, 0.20),
            inset 0 0 0 38px rgba(37, 99, 235, 0.65);
        }
        .external-drop-pill {
          position: absolute;
          top: 7px;
          left: 50%;
          transform: translateX(-50%);
          background: rgba(15, 23, 42, 0.88);
          color: #f8fafc;
          border: 1px solid #334155;
          border-radius: 999px;
          padding: 3px 12px;
          font-size: 11px;
          font-weight: 600;
          white-space: nowrap;
          box-shadow: 0 4px 12px rgba(15, 23, 42, 0.22);
        }
        .external-drop-zone.active .external-drop-pill {
          background: #1d4ed8;
          border-color: #1e40af;
        }
        svg.canvas-root:not(.is-readonly) [data-gme-inline-edit] { cursor: text; }
        svg.canvas-root:not(.is-readonly) [data-gme-inline-edit]:hover rect.inline-edit-hit { fill: rgba(37, 99, 235, 0.08); }
        svg.canvas-root:not(.is-readonly) [data-gme-inline-edit]:hover text {
          text-decoration: underline;
          text-decoration-style: dotted;
          text-underline-offset: 2px;
        }
        .gme-inline-editor {
          position: absolute;
          z-index: 30;
          box-sizing: border-box;
          background: #ffffff;
          color: #0f172a;
          border: 1.5px solid #2563eb;
          border-radius: 3px;
          box-shadow: 0 2px 10px rgba(37, 99, 235, 0.22);
          outline: none;
          padding: 1px 5px;
          display: none;
        }
        .gme-modal-backdrop {
          position: absolute;
          inset: 0;
          z-index: 40;
          background: rgba(15, 23, 42, 0.45);
          display: none;
          align-items: center;
          justify-content: center;
          padding: 16px;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .gme-modal-backdrop.open { display: flex; }
        .gme-modal {
          background: #ffffff;
          color: #0f172a;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          box-shadow: 0 18px 40px rgba(15, 23, 42, 0.25);
          width: min(540px, 100%);
          max-height: 88vh;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        .gme-modal-header {
          padding: 12px 16px;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 14px;
          font-weight: 600;
        }
        .gme-modal-desc { padding: 8px 16px 0; font-size: 12px; color: #475569; margin: 0; }
        .gme-modal-body {
          padding: 12px 16px;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .gme-checkbox-group {
          display: flex;
          flex-wrap: wrap;
          gap: 8px 18px;
          padding: 2px 0;
        }
        .gme-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
        .gme-field.checkbox-row { flex-direction: row; align-items: center; gap: 6px; }
        .gme-field label { font-weight: 600; color: #334155; }
        .gme-field input[type="text"],
        .gme-field input[type="number"],
        .gme-field select,
        .gme-field textarea {
          font-family: inherit;
          font-size: 12px;
          padding: 6px 8px;
          border: 1px solid #cbd5e1;
          border-radius: 4px;
          color: #0f172a;
          background: #ffffff;
        }
        .gme-field textarea { min-height: 76px; resize: vertical; font-family: monospace; }
        .gme-field-error { color: #dc2626; font-size: 11px; }
        .gme-readonly-list {
          margin: 0;
          padding: 8px 10px;
          list-style: none;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 4px;
          font-size: 12px;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .gme-modal-footer {
          padding: 10px 16px;
          border-top: 1px solid #e2e8f0;
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 8px;
        }
        .gme-modal-footer button {
          font-size: 12px;
          padding: 6px 12px;
          border-radius: 5px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #1e293b;
          cursor: pointer;
        }
        .gme-modal-footer button.primary {
          background: #2563eb;
          border-color: #2563eb;
          color: #ffffff;
          font-weight: 600;
        }
        .gme-modal-footer button.danger {
          margin-right: auto;
          background: #fef2f2;
          border-color: #fecaca;
          color: #dc2626;
        }
        .gme-zoom-hud {
          position: absolute;
          right: 12px;
          bottom: 12px;
          z-index: 15;
          display: inline-flex;
          align-items: center;
          gap: 2px;
          padding: 3px 4px;
          background: rgba(255, 255, 255, 0.94);
          backdrop-filter: blur(6px);
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          box-shadow: 0 4px 14px rgba(15, 23, 42, 0.12);
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          color: #1e293b;
          user-select: none;
        }
        .gme-zoom-hud[hidden] { display: none; }
        .gme-zoom-drawer {
          display: inline-flex;
          align-items: center;
          gap: 3px;
          max-width: 0;
          opacity: 0;
          overflow: hidden;
          pointer-events: none;
          transition: max-width 0.18s ease, opacity 0.14s ease;
        }
        .gme-zoom-hud:hover .gme-zoom-drawer,
        .gme-zoom-hud:focus-within .gme-zoom-drawer,
        .gme-zoom-hud.is-pinned .gme-zoom-drawer {
          max-width: 340px;
          opacity: 1;
          pointer-events: auto;
          margin-right: 2px;
        }
        .gme-zoom-trigger {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          height: 24px;
          padding: 0 7px;
          border: 1px solid transparent;
          border-radius: 6px;
          background: transparent;
          color: #334155;
          font-size: 10.5px;
          font-weight: 600;
          cursor: pointer;
          line-height: 1;
        }
        .gme-zoom-trigger svg { width: 12px; height: 12px; display: block; }
        .gme-zoom-trigger:hover { background: #f1f5f9; color: #0f172a; }
        .gme-zoom-trigger.active {
          background: #eff6ff;
          border-color: #2563eb;
          color: #1d4ed8;
        }
        .gme-zoom-trigger-pct {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-variant-numeric: tabular-nums;
        }
        .gme-zoom-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          height: 24px;
          min-width: 24px;
          padding: 0 5px;
          border: 1px solid transparent;
          border-radius: 5px;
          background: transparent;
          color: #334155;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          line-height: 1;
        }
        .gme-zoom-btn svg { width: 13px; height: 13px; display: block; }
        .gme-zoom-btn:hover:not(:disabled) { background: #f1f5f9; color: #0f172a; }
        .gme-zoom-btn.active {
          background: #eff6ff;
          border-color: #2563eb;
          color: #1d4ed8;
        }
        .gme-zoom-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .gme-zoom-pct {
          min-width: 40px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 10.5px;
          font-variant-numeric: tabular-nums;
          color: #334155;
        }
        .gme-zoom-slider {
          width: 72px;
          height: 4px;
          margin: 0 2px;
          accent-color: #2563eb;
          cursor: pointer;
        }
        .gme-zoom-slider:disabled { opacity: 0.4; cursor: not-allowed; }
        .gme-zoom-sep {
          width: 1px;
          height: 16px;
          background: #e2e8f0;
          margin: 0 2px;
        }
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
    this.containersLayer = svgEl('g', { class: 'containers-layer' });
    this.edgesLayer = svgEl('g', { class: 'edges-layer' });
    this.nodesLayer = svgEl('g', { class: 'nodes-layer' });
    this.overlayLayer = svgEl('g', { class: 'overlay-layer' });
    this.viewportGroup.append(this.containersLayer, this.edgesLayer, this.nodesLayer, this.overlayLayer);
    this.svg.appendChild(this.viewportGroup);

    this.menuContainer = document.createElement('div');
    this.menuContainer.className = 'popover-menu';

    this.inlineEditorEl = document.createElement('input');
    this.inlineEditorEl.type = 'text';
    this.inlineEditorEl.className = 'gme-inline-editor';
    this.inlineEditorEl.autocomplete = 'off';
    this.inlineEditorEl.spellcheck = false;

    this.externalDropZone = document.createElement('div');
    this.externalDropZone.className = 'external-drop-zone';
    this.externalDropPill = document.createElement('div');
    this.externalDropPill.className = 'external-drop-pill';
    this.externalDropZone.appendChild(this.externalDropPill);

    this.modalBackdrop = document.createElement('div');
    this.modalBackdrop.className = 'gme-modal-backdrop';

    this.zoomHudEl = document.createElement('div');
    this.zoomHudEl.className = 'gme-zoom-hud';
    this.zoomHudEl.setAttribute('role', 'toolbar');
    this.zoomHudEl.setAttribute('aria-label', 'Canvas Zoom Controls');

    this.zoomDrawerEl = document.createElement('div');
    this.zoomDrawerEl.className = 'gme-zoom-drawer';

    const makeHudBtn = (
      action: string,
      opts: { title: string; ariaLabel: string; className?: string; html?: string; text?: string },
    ): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = opts.className ? `gme-zoom-btn ${opts.className}` : 'gme-zoom-btn';
      btn.setAttribute('data-zoom-action', action);
      btn.title = opts.title;
      btn.setAttribute('aria-label', opts.ariaLabel);
      if (opts.html !== undefined) btn.innerHTML = opts.html;
      if (opts.text !== undefined) btn.textContent = opts.text;
      return btn;
    };

    this.zoomOutBtn = makeHudBtn('zoom-out', {
      title: 'Zoom out (-)',
      ariaLabel: 'Zoom out',
      html: ICON_ZOOM_OUT,
    });
    this.zoomSliderEl = document.createElement('input');
    this.zoomSliderEl.type = 'range';
    this.zoomSliderEl.className = 'gme-zoom-slider';
    this.zoomSliderEl.setAttribute('min', '15');
    this.zoomSliderEl.setAttribute('max', '400');
    this.zoomSliderEl.setAttribute('step', '1');
    this.zoomSliderEl.value = '100';
    this.zoomSliderEl.setAttribute('aria-label', 'Zoom level');
    this.zoomSliderEl.title = 'Adjust zoom level';

    this.zoomPctBtn = makeHudBtn('reset-100', {
      className: 'gme-zoom-pct',
      title: 'Reset zoom to 100% (Cmd/Ctrl+0)',
      ariaLabel: 'Reset zoom to 100%',
      text: '100%',
    });
    this.zoomInBtn = makeHudBtn('zoom-in', {
      title: 'Zoom in (+)',
      ariaLabel: 'Zoom in',
      html: ICON_ZOOM_IN,
    });
    const zoomSep = document.createElement('span');
    zoomSep.className = 'gme-zoom-sep';
    zoomSep.setAttribute('aria-hidden', 'true');

    this.zoomLockBtn = makeHudBtn('toggle-lock', {
      title: 'Lock zoom (touchpad scroll pans canvas)',
      ariaLabel: 'Lock zoom',
      html: ICON_LOCK_OPEN,
    });
    this.zoomLockBtn.setAttribute('aria-pressed', 'false');

    this.zoomFitBtn = makeHudBtn('fit-view', {
      title: 'Fit diagram to view (unlocks zoom)',
      ariaLabel: 'Fit diagram to view',
      html: ICON_FIT_VIEW,
    });
    this.zoomReadBtn = makeHudBtn('reading-zoom', {
      title: 'Reading Zoom — scale text to legible 12pt and lock zoom',
      ariaLabel: 'Reading Zoom (12pt)',
      text: 'Aa',
    });

    this.zoomDrawerEl.append(
      this.zoomOutBtn,
      this.zoomSliderEl,
      this.zoomPctBtn,
      this.zoomInBtn,
      zoomSep,
      this.zoomLockBtn,
      this.zoomFitBtn,
      this.zoomReadBtn,
    );

    this.zoomTriggerBtn = document.createElement('button');
    this.zoomTriggerBtn.type = 'button';
    this.zoomTriggerBtn.className = 'gme-zoom-trigger';
    this.zoomTriggerBtn.setAttribute('data-zoom-action', 'toggle-hud-pin');
    this.zoomTriggerBtn.title = 'Zoom controls (hover to expand, click to pin/unpin)';
    this.zoomTriggerBtn.setAttribute('aria-label', 'Toggle zoom controls');
    this.zoomTriggerBtn.innerHTML = ICON_ZOOM_SEARCH;
    this.zoomTriggerPctEl = document.createElement('span');
    this.zoomTriggerPctEl.className = 'gme-zoom-trigger-pct';
    this.zoomTriggerPctEl.textContent = '100%';
    this.zoomTriggerBtn.appendChild(this.zoomTriggerPctEl);
    this.zoomTriggerBtn.addEventListener('click', () => {
      this.zoomHudPinned = !this.zoomHudPinned;
      this.syncZoomHud();
    });

    this.zoomHudEl.append(this.zoomDrawerEl, this.zoomTriggerBtn);

    for (const evtName of ['pointerdown', 'wheel', 'dblclick', 'contextmenu']) {
      this.zoomHudEl.addEventListener(evtName, (ev) => ev.stopPropagation());
    }
    const viewportCenter = (): Point => ({
      x: (this.svg?.clientWidth || this.clientWidth || 800) / 2,
      y: (this.svg?.clientHeight || this.clientHeight || 600) / 2,
    });
    this.zoomOutBtn.addEventListener('click', () => {
      this.engine?.zoomAt(viewportCenter(), 1 / 1.2);
    });
    this.zoomInBtn.addEventListener('click', () => {
      this.engine?.zoomAt(viewportCenter(), 1.2);
    });
    this.zoomPctBtn.addEventListener('click', () => {
      this.engine?.zoomToScale(1, viewportCenter());
    });
    this.zoomSliderEl.addEventListener('input', () => {
      const pct = Number(this.zoomSliderEl.value);
      if (Number.isFinite(pct) && pct > 0) {
        this.engine?.zoomToScale(pct / 100, viewportCenter());
      }
    });
    this.zoomLockBtn.addEventListener('click', () => {
      if (!this.engine) return;
      this.engine.setZoomLocked(!this.engine.isZoomLocked());
    });
    this.zoomFitBtn.addEventListener('click', () => {
      if (!this.engine) return;
      this.engine.setZoomLocked(false);
      this.fitToContent(36);
    });
    this.zoomReadBtn.addEventListener('click', () => {
      this.zoomToReadable({ targetFontSizePx: 16, lockZoom: true });
    });

    shadow.append(
      this.svg,
      this.externalDropZone,
      this.zoomHudEl,
      this.menuContainer,
      this.inlineEditorEl,
      this.modalBackdrop,
    );
    this.attachDomListeners();
    this.syncZoomHud();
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

  private workspace: GmeWorkspaceStore | null = null;
  private editorId: string = `editor-${Math.random().toString(36).slice(2, 8)}`;
  private unsubWorkspaceContext: (() => void) | null = null;
  private unsubWorkspaceState: (() => void) | null = null;
  private unsubWorkspaceEditor: (() => void) | null = null;
  private focusActivateHandler: (() => void) | null = null;
  private hoverFocusHandler: ((ev: PointerEvent) => void) | null = null;

  get autoFocusOnHover(): boolean {
    if (this._autoFocusOnHover !== null) return this._autoFocusOnHover;
    const attr = this.getAttribute('auto-focus');
    if (attr !== null) return attr === 'hover' || attr === 'true' || attr === '';
    return Boolean(this.workspace?.getState().autoFocusOnHover);
  }

  set autoFocusOnHover(value: boolean | null) {
    this._autoFocusOnHover = value === null ? null : Boolean(value);
  }

  connectedCallback(): void {
    if (this.id) this.editorId = this.id;
    if (!this.hoverFocusHandler) {
      this.hoverFocusHandler = (ev: PointerEvent) => {
        if ((ev.buttons ?? 0) !== 0) return;
        if (!this.autoFocusOnHover) return;
        if (!canAutoFocusOnHover(this)) return;
        this.svg?.focus({ preventScroll: true });
        if (this.workspace && this.visualizer) {
          this.workspace.setActiveEditor(this.editorId);
        }
      };
      this.addEventListener('pointerenter', this.hoverFocusHandler);
    }
    if (this.getAttribute('auto-wire') === 'false') return;
    this.unsubWorkspaceContext?.();
    this.unsubWorkspaceContext = requestContext(
      this,
      GME_WORKSPACE_CONTEXT,
      (ws) => {
        this.bindWorkspace(ws);
      },
      true,
    );
    if (!this.focusActivateHandler) {
      this.focusActivateHandler = () => {
        if (this.workspace && this.visualizer) {
          this.workspace.setActiveEditor(this.editorId);
        }
      };
      this.addEventListener('pointerdown', this.focusActivateHandler);
      this.addEventListener('focusin', this.focusActivateHandler);
    }
  }

  private bindWorkspace(ws: GmeWorkspaceStore): void {
    if (this.workspace === ws) return;
    this.unbindWorkspace();
    this.workspace = ws;
    this.unsubWorkspaceState = ws.subscribe((st) => {
      this.toggleAttribute('data-gme-active', st.activeEditorId === this.editorId);
    });
    if (this.visualizer) {
      this.registerWithWorkspace();
    }
  }

  private registerWithWorkspace(): void {
    if (!this.workspace || !this.visualizer) return;
    if (this.id) this.editorId = this.id;
    this.unsubWorkspaceEditor?.();
    this.unsubWorkspaceEditor = this.workspace.registerEditor(this.editorId, this.visualizer, {
      canvas: this,
    });
    this.toggleAttribute(
      'data-gme-active',
      this.workspace.getState().activeEditorId === this.editorId,
    );
  }

  private unbindWorkspace(): void {
    this.unsubWorkspaceEditor?.();
    this.unsubWorkspaceEditor = null;
    this.unsubWorkspaceState?.();
    this.unsubWorkspaceState = null;
    this.workspace = null;
  }

  attachVisualizer(visualizer: WebGMEVisualizer): void {
    this.visualizer = visualizer;
    if (this._showHiddenInternals !== null) {
      const scope = visualizer.getFlavor().scope as
        | { setShowHiddenInternals?: (show: boolean) => void }
        | undefined;
      if (scope?.setShowHiddenInternals) {
        scope.setShowHiddenInternals(this._showHiddenInternals);
      }
    }
    visualizer.setDefaultModalHandler((req) => this.openModal(req));
    this.attachEngine(visualizer.engine);
    this.registerWithWorkspace();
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
      engine.on('connectionDraftChange', () => {
        this.renderOverlay();
        this.updateExternalDropZone();
      }),
      engine.on('dropFeedbackChange', () => this.renderDropFeedback()),
    ];
    this.applyViewport();
    this.render();
  }

  detach(): void {
    this.hideInlineEditor(false);
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.unsubShapeLoaded?.();
    this.unsubShapeLoaded = null;
    for (const entry of this.nodeDomCache.values()) {
      entry.group.remove();
    }
    this.nodeDomCache.clear();
    this.containersLayer?.replaceChildren();
    this.nodesLayer?.replaceChildren();
    this.edgesLayer?.replaceChildren();
    this.overlayLayer?.replaceChildren();
    this.hoveringExternalBorder = false;
    this.lastReadableScale = null;
    this.engine = null;
    this.updateExternalDropZone();
    this.syncZoomHud();
  }

  disconnectedCallback(): void {
    this.unsubWorkspaceContext?.();
    this.unsubWorkspaceContext = null;
    this.unbindWorkspace();
    if (this.focusActivateHandler) {
      this.removeEventListener('pointerdown', this.focusActivateHandler);
      this.removeEventListener('focusin', this.focusActivateHandler);
      this.focusActivateHandler = null;
    }
    if (this.hoverFocusHandler) {
      this.removeEventListener('pointerenter', this.hoverFocusHandler);
      this.hoverFocusHandler = null;
    }
    this.visualizer?.setDefaultModalHandler(null);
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

  private isConnectAllowed(): boolean {
    return !this.engine?.readOnly && this.visualizer?.getFlavor().capabilities.allowConnect !== false;
  }

  private isExternalDropAllowed(): boolean {
    return Boolean(
      this.isConnectAllowed() &&
        this.visualizer?.getFlavor().capabilities.allowExternalConnectionDrop,
    );
  }

  private isPointInExternalBorder(screenPt: Point, insetPx = 36): boolean {
    const w = this.svg?.clientWidth || this.clientWidth || 0;
    const h = this.svg?.clientHeight || this.clientHeight || 0;
    if (w <= 0 || h <= 0) return false;
    const effInset = Math.min(insetPx, Math.floor(Math.min(w, h) / 4));
    return (
      screenPt.x <= effInset ||
      screenPt.y <= effInset ||
      screenPt.x >= w - effInset ||
      screenPt.y >= h - effInset
    );
  }

  private updateExternalDropZone(): void {
    if (!this.externalDropZone) return;
    const draft = this.engine?.getConnectionDraft() ?? null;
    const show = Boolean(draft && this.isExternalDropAllowed());
    this.externalDropZone.classList.toggle('visible', show);
    const active = show && this.hoveringExternalBorder;
    this.externalDropZone.classList.toggle('active', active);
    if (show) {
      const label =
        this.visualizer?.getFlavor().capabilities.externalConnectionDropLabel ||
        'Drop on outer edge to link external element...';
      this.externalDropPill.textContent = label;
    }
  }

  private getScreenPoint(ev: { clientX: number; clientY: number }): Point {
    const rect = this.svg.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  private applyViewport(): void {
    if (!this.engine) {
      this.syncZoomHud();
      return;
    }
    const vp = this.engine.getViewport();
    this.viewportGroup.setAttribute('transform', `translate(${vp.tx} ${vp.ty}) scale(${vp.scale})`);
    const step = Math.max(8, this.engine.gridSize * 2 * vp.scale);
    this.gridPattern.setAttribute('width', String(step));
    this.gridPattern.setAttribute('height', String(step));
    this.gridPattern.setAttribute(
      'patternTransform',
      `translate(${vp.tx % step} ${vp.ty % step})`,
    );
    this.syncZoomHud();
  }

  private syncZoomHud(): void {
    if (!this.zoomHudEl) return;
    const show = this.showZoomControls && this._zoomHudMode !== 'hidden' && Boolean(this.engine);
    this.zoomHudEl.hidden = !show;
    if (!show || !this.engine) return;

    const vp = this.engine.getViewport();
    const locked = this.engine.isZoomLocked();
    const pinned = this._zoomHudMode === 'pinned' || this.zoomHudPinned;
    this.zoomHudEl.classList.toggle('is-pinned', pinned);
    const minPct = Math.max(5, Math.round(this.engine.minZoom * 100));
    const maxPct = Math.max(minPct + 10, Math.round(this.engine.maxZoom * 100));
    const curPct = Math.round(vp.scale * 100);

    this.zoomSliderEl.min = String(minPct);
    this.zoomSliderEl.max = String(maxPct);
    this.zoomSliderEl.value = String(Math.min(maxPct, Math.max(minPct, curPct)));
    this.zoomSliderEl.disabled = locked;
    this.zoomOutBtn.disabled = locked;
    this.zoomInBtn.disabled = locked;
    this.zoomPctBtn.disabled = locked;
    this.zoomPctBtn.textContent = `${curPct}%`;
    this.zoomTriggerPctEl.textContent = `${curPct}%`;
    this.zoomTriggerBtn.classList.toggle('active', locked || pinned);

    this.zoomLockBtn.innerHTML = locked ? ICON_LOCK_CLOSED : ICON_LOCK_OPEN;
    this.zoomLockBtn.classList.toggle('active', locked);
    this.zoomLockBtn.setAttribute('aria-pressed', locked ? 'true' : 'false');
    this.zoomLockBtn.title = locked
      ? 'Zoom locked — touchpad scroll pans canvas (click to unlock)'
      : 'Lock zoom (touchpad scroll pans canvas)';

    const atReadable =
      locked &&
      this.lastReadableScale !== null &&
      Math.abs(vp.scale - this.lastReadableScale) <= 0.03;
    this.zoomReadBtn.classList.toggle('active', atReadable);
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
      const badgesContainer = svgEl('g', { class: 'node-badges' });
      group.append(bodyContainer, selectionRing, portsContainer, badgesContainer);
      entry = { group, bodyContainer, selectionRing, portsContainer, badgesContainer };
      this.nodeDomCache.set(nodeId, entry);
    }
    return entry;
  }

  private render(): void {
    if (!this.engine) return;
    this.svg.classList.toggle('is-readonly', Boolean(this.engine.readOnly));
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
    const occupiedEdgeBadgeRects: Rect[] = nodes
      .filter((n) => n.data?.['isDiagramFrame'] !== true && n.isContainer !== true)
      .map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h }));

    // Edges of one fan group (`data.fanGroup`, e.g. the branches of a retyped part) leave their box on one shared run.
    const fans = new Map<string, FanTrunk>();
    const fanGroups = new Map<string, { id: string; points: Point[] }[]>();
    for (const edge of edges) {
      const group = edge.data?.['fanGroup'];
      if (typeof group !== 'string' || !edge.routedPoints || edge.routedPoints.length < 3) continue;
      const list = fanGroups.get(group) ?? [];
      list.push({ id: edge.id, points: edge.routedPoints });
      fanGroups.set(group, list);
    }
    for (const [group, list] of fanGroups) {
      const fan = fanTrunk(list);
      if (fan) fans.set(group, fan);
    }
    const drawnTrunks = new Set<FanTrunk>();

    for (const edge of edges) {
      let pts = edge.routedPoints;
      if (!pts || pts.length < 2) continue;
      const groupKey = edge.data?.['fanGroup'];
      const fan = typeof groupKey === 'string' ? fans.get(groupKey) : undefined;
      const fanRoute = fan?.routes.get(edge.id);
      if (fanRoute) pts = fanRoute.full;

      const edgeChannels = this.engine.getEntityHighlightChannels(edge.id);
      const edgeClasses = ['edge-group'];
      if (selectedEdges.has(edge.id)) edgeClasses.push('selected');
      if (edge.status && edge.status !== 'unchanged') edgeClasses.push(`status-${edge.status}`);
      if (edge.ghost) edgeClasses.push('is-ghost');
      if (edge.cssClass) edgeClasses.push(edge.cssClass);
      for (const ch of edgeChannels) {
        if (SEMANTIC_HIGHLIGHT_CHANNELS.includes(ch)) edgeClasses.push(`hl-${ch}`);
      }

      const g = svgEl('g', {
        class: edgeClasses.join(' '),
        'data-edge-id': edge.id,
      });
      if (edge.opacity !== undefined) {
        g.setAttribute('opacity', String(edge.opacity));
      }
      const edgeTooltip =
        edge.tooltip ?? (typeof edge.data?.['tooltip'] === 'string' ? edge.data['tooltip'] : undefined);
      if (edgeTooltip) {
        const titleEl = svgEl('title');
        titleEl.textContent = edgeTooltip;
        g.appendChild(titleEl);
      }

      const pathOptions = {
        bezier: edge.style?.lineType === 'bezier',
        cornerRadius: edge.style?.cornerRadius ?? (edge.style?.lineType === 'orthogonal' ? 5 : 0),
        crossings: edge.style?.jumpCrossings ? crossings.get(edge.id) : undefined,
      };
      const hitD = pointsToSvgPath(pts, pathOptions);
      // The colour is drawn from the fork on; the run before it is drawn once, in the neutral colour.
      const d = fanRoute ? pointsToSvgPath(fanRoute.branch, pathOptions) : hitD;

      g.appendChild(svgEl('path', { class: 'edge-shadow', d: hitD }));
      g.appendChild(svgEl('path', { class: 'edge-hit', d: hitD }));

      const pathAttrs: Record<string, string | number> = {
        class: 'edge-path',
        d,
        stroke: edge.style?.color ?? 'var(--gme-edge-color, #1f2937)',
        'stroke-width': edge.style?.width ?? 1.5,
      };
      if (edge.style?.dashArray) pathAttrs['stroke-dasharray'] = edge.style.dashArray;
      if (edge.style?.startMarker && edge.style.startMarker !== 'none' && !fanRoute) {
        pathAttrs['marker-start'] = `url(#marker-${edge.style.startMarker})`;
      }
      if (fan && fanRoute && !drawnTrunks.has(fan)) {
        drawnTrunks.add(fan);
        const trunkG = svgEl('g', { class: 'edge-group edge-fan-trunk', 'pointer-events': 'none' });
        const trunkAttrs: Record<string, string | number> = {
          class: 'edge-path',
          d: pointsToSvgPath(fan.trunk, { bezier: false, cornerRadius: 0 }),
          stroke: 'var(--gme-edge-color, #1f2937)',
          'stroke-width': edge.style?.width ?? 1.5,
        };
        if (edge.style?.startMarker && edge.style.startMarker !== 'none') {
          trunkAttrs['marker-start'] = `url(#marker-${edge.style.startMarker})`;
        }
        trunkG.appendChild(svgEl('path', trunkAttrs));
        trunkG.appendChild(
          svgEl('circle', { cx: fan.fork.x, cy: fan.fork.y, r: 3, fill: 'var(--gme-edge-color, #1f2937)' }),
        );
        this.edgesLayer.appendChild(trunkG);
      }
      if (edge.style?.endMarker && edge.style.endMarker !== 'none') {
        pathAttrs['marker-end'] = `url(#marker-${edge.style.endMarker})`;
      }
      g.appendChild(svgEl('path', pathAttrs));

      // Labels (wired as declarative SVG action links so clicking e.g. '0..*' opens cardinality form)
      const labelAnchor =
        edge.labels?.name || (edge.badges && edge.badges.length > 0)
          ? computeLabelAnchor(
              pts,
              edge.labels?.placement ?? 'mid',
              edge.labels?.offsetX ?? 0,
              edge.labels?.offsetY ?? -8,
            )
          : null;
      if (edge.labels?.name && labelAnchor) {
        const text = svgEl('text', {
          class: 'edge-label',
          'data-gme-action': 'edit-edge-label',
          x: labelAnchor.x,
          y: labelAnchor.y,
          'text-anchor': 'middle',
          'font-size': 11,
          fill: edge.style?.color ?? '#1f2937',
        });
        text.textContent = edge.labels.name;
        g.appendChild(text);
      }
      if (edge.badges && edge.badges.length > 0 && labelAnchor) {
        const badgeH = 11.5;
        const badgeWidths = edge.badges.map((b) => Math.max(14, b.text.length * 4.8 + 7));
        const totalBadgesW =
          badgeWidths.reduce((acc, w) => acc + w, 0) + Math.max(0, edge.badges.length - 1) * 3;
        let badgeCursorX = edge.labels?.name
          ? labelAnchor.x + Math.round(edge.labels.name.length * 3.1) + 6
          : labelAnchor.x - totalBadgesW / 2;
        const badgeY = labelAnchor.y - 9.5;
        edge.badges.forEach((badge, bIdx) => {
          const w = badgeWidths[bIdx]!;
          const tone = BADGE_TONE_STYLES[badge.tone ?? 'neutral'];
          const bg = svgEl('g', {
            class: 'edge-badge edge-meta-badge',
            'data-gme-action': 'inspect-edge',
            'data-gme-action-payload': JSON.stringify({ badgeText: badge.text }),
            'pointer-events': 'all',
          });
          if (badge.title) {
            const titleEl = svgEl('title');
            titleEl.textContent = badge.title;
            bg.appendChild(titleEl);
          }
          bg.appendChild(
            svgEl('rect', {
              class: 'edge-badge-bg',
              x: badgeCursorX,
              y: badgeY,
              width: w,
              height: badgeH,
              rx: badgeH / 2,
              fill: tone.fill,
              stroke: tone.stroke,
            }),
          );
          const bTxt = svgEl('text', {
            x: badgeCursorX + w / 2,
            y: badgeY + badgeH * 0.72,
            'text-anchor': 'middle',
            'font-size': 7.5,
            fill: tone.text,
          });
          bTxt.textContent = badge.text;
          bg.appendChild(bTxt);
          g.appendChild(bg);
          badgeCursorX += w + 3;
        });
      }
      for (const side of ['src', 'dst'] as const) {
        const textStr = side === 'dst' ? edge.labels?.dstText : edge.labels?.srcText;
        if (!textStr) continue;
        const badgeW = Math.max(18, textStr.length * 4.8 + 8);
        const badgeH = 12;
        const rect = placeEndpointBadgeRect(pts, side, badgeW, badgeH, occupiedEdgeBadgeRects);
        occupiedEdgeBadgeRects.push(rect);
        const badgeG = svgEl('g', {
          class: 'edge-badge edge-cardinality-badge',
          'data-gme-action': 'edit-cardinality',
          'data-gme-inline-edit': 'edit-cardinality',
          'data-gme-inline-value': textStr,
          'data-gme-inline-placeholder': '0..*',
          'data-gme-inline-payload': JSON.stringify({ field: side === 'dst' ? 'dstText' : 'srcText' }),
        });
        badgeG.appendChild(
          svgEl('rect', {
            class: 'edge-badge-bg inline-edit-hit',
            x: rect.x,
            y: rect.y,
            width: rect.w,
            height: rect.h,
            rx: rect.h / 2,
          }),
        );
        const txt = svgEl('text', {
          class: 'edge-label edge-cardinality',
          x: rect.x + rect.w / 2,
          y: rect.y + rect.h * 0.72,
          'text-anchor': 'middle',
          'font-size': 7.5,
          'font-weight': 600,
          fill: '#334155',
        });
        txt.textContent = textStr;
        badgeG.appendChild(txt);
        g.appendChild(badgeG);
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

    this.svg.classList.toggle('is-connecting', Boolean(draft));

    const nodeById = new Map<string, SceneNode>(nodes.map((n) => [n.id, n]));
    const depthCache = new Map<string, number>();
    const getDepth = (node: SceneNode): number => {
      const cached = depthCache.get(node.id);
      if (cached !== undefined) return cached;
      if (node.data?.['isDiagramFrame'] === true) {
        depthCache.set(node.id, -1);
        return -1;
      }
      let depth = 0;
      const seen = new Set<string>([node.id]);
      let pid =
        typeof node.parentId === 'string' && node.parentId.length > 0
          ? node.parentId
          : typeof node.data?.['parentId'] === 'string' && node.data['parentId'].length > 0
            ? node.data['parentId']
            : undefined;
      while (pid && !seen.has(pid)) {
        const parent = nodeById.get(pid);
        if (!parent) break;
        seen.add(pid);
        depth += 1;
        pid =
          typeof parent.parentId === 'string' && parent.parentId.length > 0
            ? parent.parentId
            : typeof parent.data?.['parentId'] === 'string' && parent.data['parentId'].length > 0
              ? parent.data['parentId']
              : undefined;
      }
      depthCache.set(node.id, depth);
      return depth;
    };

    const isContainerNode = (node: SceneNode): boolean =>
      node.data?.['isDiagramFrame'] !== true &&
      (node.isContainer === true || node.data?.['isContainer'] === true);

    const indexedNodes = nodes.map((node, origIdx) => ({
      node,
      origIdx,
      isFrame: node.data?.['isDiagramFrame'] === true,
      isContainer: isContainerNode(node),
      depth: getDepth(node),
    }));
    const orderedEntries = [
      ...indexedNodes
        .filter((item) => item.isFrame || item.isContainer)
        .sort((a, b) => a.depth - b.depth || a.origIdx - b.origIdx),
      ...indexedNodes
        .filter((item) => !item.isFrame && !item.isContainer)
        .sort((a, b) => a.depth - b.depth || a.origIdx - b.origIdx),
    ];

    let containerDomIdx = 0;
    let nodeDomIdx = 0;

    for (let idx = 0; idx < orderedEntries.length; idx++) {
      const { node, isFrame, isContainer } = orderedEntries[idx]!;
      const entry = this.getOrCreateNodeEntry(node.id);
      const nodeEpKey = endpointKey({ nodeId: node.id });
      const isValidPortlessTarget = Boolean(draft && node.ports.length === 0 && validTargets.has(nodeEpKey));
      const nodeChannels = this.engine.getEntityHighlightChannels(node.id);
      const classes = ['node-group'];
      if (isFrame) classes.push('diagram-frame');
      if (isContainer) classes.push('node-container');
      if (selectedNodes.has(node.id)) classes.push('selected');
      if (searchMatches.has(node.id)) classes.push('search-match');
      if (node.status && node.status !== 'unchanged') classes.push(`status-${node.status}`);
      if (node.ghost) classes.push('is-ghost');
      if (node.cssClass) classes.push(node.cssClass);
      for (const ch of nodeChannels) {
        if (SEMANTIC_HIGHLIGHT_CHANNELS.includes(ch)) classes.push(`hl-${ch}`);
      }
      if (isValidPortlessTarget) classes.push('valid-conn-target');
      if (dropFb && dropFb.target.kind === 'node' && dropFb.target.nodeId === node.id) {
        classes.push(dropFb.accepted ? 'drop-accept' : 'drop-reject');
      }

      if (this.getEffectiveDragMode() === 'disabled') {
        classes.push('drag-disabled');
      }

      entry.group.setAttribute('class', classes.join(' '));
      if (node.opacity !== undefined) {
        entry.group.setAttribute('opacity', String(node.opacity));
      } else {
        entry.group.removeAttribute('opacity');
      }
      entry.group.setAttribute(
        'transform',
        `translate(${node.x} ${node.y})${node.rotation ? ` rotate(${node.rotation} ${node.w / 2} ${node.h / 2})` : ''}`,
      );

      if (isFrame || isContainer) {
        if (!entry.frameBorder) {
          entry.frameBorder = svgEl('rect', { class: 'frame-border', 'pointer-events': 'none' });
          entry.group.insertBefore(entry.frameBorder, entry.bodyContainer);
        }
        entry.frameBorder.setAttribute('x', '0');
        entry.frameBorder.setAttribute('y', '0');
        entry.frameBorder.setAttribute('width', String(node.w));
        entry.frameBorder.setAttribute('height', String(node.h));
        if (isFrame) {
          entry.frameBorder.setAttribute('rx', '0');
          entry.frameBorder.setAttribute('fill', 'none');
          entry.frameBorder.setAttribute('stroke', node.borderColor ?? '#0f172a');
          entry.frameBorder.setAttribute('stroke-width', '1.5');
          entry.frameBorder.removeAttribute('stroke-dasharray');
        } else {
          const radius =
            typeof node.data?.['containerRadius'] === 'number' ? node.data['containerRadius'] : 12;
          const strokeWidth =
            typeof node.data?.['containerStrokeWidth'] === 'number'
              ? node.data['containerStrokeWidth']
              : 1.5;
          entry.frameBorder.setAttribute('rx', String(radius));
          entry.frameBorder.setAttribute('fill', node.color ?? '#ffffff');
          entry.frameBorder.setAttribute('stroke', node.borderColor ?? '#0f172a');
          entry.frameBorder.setAttribute('stroke-width', String(strokeWidth));
          if (typeof node.data?.['containerDashArray'] === 'string' && node.data['containerDashArray']) {
            entry.frameBorder.setAttribute('stroke-dasharray', node.data['containerDashArray']);
          } else {
            entry.frameBorder.removeAttribute('stroke-dasharray');
          }
        }
      } else if (entry.frameBorder) {
        entry.frameBorder.remove();
        entry.frameBorder = undefined;
      }

      let bodyEl: SVGElement = entry.bodyContainer;
      let boxW = node.w;
      let boxH = node.h;
      if (isFrame && !node.svgTemplate) {
        entry.bodyContainer.replaceChildren();
      } else {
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
        bodyEl = patchSvgDom(entry.bodyContainer, svgTree, document);
        const renderedH = Number(svgTree.attrs['height']) || node.h;
        const renderedW = Number(svgTree.attrs['width']) || node.w;
        boxW = isFrame || isContainer ? node.w : Math.max(node.w, renderedW);
        boxH = isFrame || isContainer ? node.h : Math.max(node.h, renderedH);

        // Update selection / search / drop highlight frame
        entry.selectionRing.setAttribute('width', String(boxW + 6));
        entry.selectionRing.setAttribute('height', String(boxH + 6));

        // Render explicit ports OR transient WebGME whole-side connection areas for portless boxes
        entry.portsContainer.replaceChildren();
        if (node.ports.length === 0) {
          if (this.isConnectAllowed() && node.data?.['nonConnectable'] !== true) {
            const hInset = Math.min(28, Math.max(6, Math.floor(boxW * 0.2)));
            const vInset = Math.min(24, Math.max(6, Math.floor(boxH * 0.2)));
            const sides: Array<{ x1: number; y1: number; x2: number; y2: number; mx: number; my: number }> = [
              { x1: hInset, y1: 0, x2: boxW - hInset, y2: 0, mx: boxW / 2, my: 0 },
              { x1: hInset, y1: boxH, x2: boxW - hInset, y2: boxH, mx: boxW / 2, my: boxH },
              { x1: 0, y1: vInset, x2: 0, y2: boxH - vInset, mx: 0, my: boxH / 2 },
              { x1: boxW, y1: vInset, x2: boxW, y2: boxH - vInset, mx: boxW, my: boxH / 2 },
            ];
            for (const s of sides) {
              entry.portsContainer.appendChild(
                svgEl('line', {
                  x1: s.x1,
                  y1: s.y1,
                  x2: s.x2,
                  y2: s.y2,
                  class: 'conn-side-hit',
                  'data-connect-node-id': node.id,
                }),
              );
              entry.portsContainer.appendChild(
                svgEl('circle', {
                  cx: s.mx,
                  cy: s.my,
                  r: isValidPortlessTarget ? 5.5 : 4.5,
                  class: isValidPortlessTarget ? 'conn-handle valid-target' : 'conn-handle',
                  'data-connect-node-id': node.id,
                }),
              );
            }
          }
        } else {
          if (draft && validTargets.has(nodeEpKey)) {
            entry.portsContainer.appendChild(
              svgEl('circle', {
                cx: boxW / 2,
                cy: boxH / 2,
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
        }
      }

      if (isFrame && !node.svgTemplate) {
        entry.selectionRing.setAttribute('width', String(boxW + 6));
        entry.selectionRing.setAttribute('height', String(boxH + 6));
        entry.portsContainer.replaceChildren();
        for (const port of node.ports) {
          entry.portsContainer.appendChild(
            this.renderPort(node, port, draft, validTargets, bodyEl, false),
          );
        }
      }

      const trSvg = isFrame && typeof node.data?.['frameTopRightSvg'] === 'string'
        ? node.data['frameTopRightSvg']
        : '';
      if (trSvg) {
        if (!entry.frameTopRightContainer) {
          entry.frameTopRightContainer = svgEl('g', { class: 'node-frame-tr' });
          entry.group.insertBefore(entry.frameTopRightContainer, entry.selectionRing);
        }
        const trFakeNode: SceneNode = { ...node, svgTemplate: trSvg };
        const trCtx = createNodeRenderContextFromSceneNode(trFakeNode);
        const trResolved = this.shapeResolver.resolveSync(trCtx, trFakeNode);
        const trTree = trResolved ? trResolved.template.render(trCtx) : renderDefaultModelBoxSvg(trCtx);
        patchSvgDom(entry.frameTopRightContainer, trTree, document);
        const trInset = node.data?.['frameTopRightInset'] as { w?: number; h?: number } | undefined;
        const trW = Number(trInset?.w) || Number(trTree.attrs['width']) || 0;
        entry.frameTopRightContainer.setAttribute(
          'transform',
          `translate(${Math.max(0, Math.round(boxW - trW))} 0)`,
        );
      } else if (entry.frameTopRightContainer) {
        entry.frameTopRightContainer.remove();
        entry.frameTopRightContainer = undefined;
      }

      // Render '+N' cluster overflow badges if present
      const overflowBadges = node.data?.['portOverflowBadges'] as PortOverflowBadge[] | undefined;
      if (Array.isArray(overflowBadges)) {
        for (const badge of overflowBadges) {
          entry.portsContainer.appendChild(this.renderOverflowBadge(badge));
        }
      }

      // Render semantic / diff-merge SVG badges at top-right of box
      entry.badgesContainer.replaceChildren();
      if (node.badges && node.badges.length > 0) {
        let rightCursor = boxW - 2;
        for (let bIdx = node.badges.length - 1; bIdx >= 0; bIdx--) {
          const badge = node.badges[bIdx]!;
          const tone = BADGE_TONE_STYLES[badge.tone ?? 'neutral'];
          const big = badge.strong === true;
          const w = big ? Math.max(20, badge.text.length * 6.6 + 10) : Math.max(15, badge.text.length * 4.9 + 8);
          const h = big ? 16 : 12.5;
          rightCursor -= w;
          const bg = svgEl('g', {
            class: 'node-diff-badge',
            transform: `translate(${rightCursor} ${big ? -9 : -7})`,
            ...(badge.action ? { 'data-gme-action': badge.action } : {}),
          });
          if (badge.title) {
            const titleEl = svgEl('title');
            titleEl.textContent = badge.title;
            bg.appendChild(titleEl);
          }
          bg.appendChild(
            svgEl('rect', {
              x: 0,
              y: 0,
              width: w,
              height: h,
              rx: h / 2,
              fill: tone.fill,
              stroke: tone.stroke,
            }),
          );
          const txt = svgEl('text', {
            x: w / 2,
            y: big ? 11.8 : 8.8,
            'text-anchor': 'middle',
            'font-size': big ? 10 : 7.5,
            ...(big ? { style: 'font-size:10px;font-weight:800' } : {}),
            fill: tone.text,
          });
          txt.textContent = badge.text;
          bg.appendChild(txt);
          entry.badgesContainer.appendChild(bg);
          rightCursor -= 3;
        }
      }

      // Keep DOM ordering synchronized per layer without removing unchanged nodes
      const targetLayer = isFrame || isContainer ? this.containersLayer : this.nodesLayer;
      const layerIdx = isFrame || isContainer ? containerDomIdx++ : nodeDomIdx++;
      const currentAtIdx = targetLayer.childNodes[layerIdx];
      if (entry.group.parentNode !== targetLayer || currentAtIdx !== entry.group) {
        targetLayer.insertBefore(entry.group, currentAtIdx ?? null);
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
      ...(port.action ? { 'data-gme-action': port.action, style: 'cursor:pointer' } : {}),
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
      if (port.data?.['shape'] === 'square' || node.data?.['isDiagramFrame'] === true) {
        // A port that is not there (gone from the merge): an empty dashed red square with a cross.
        const goneSquare = port.ghost === true;
        pg.appendChild(
          svgEl('rect', {
            class: pinClasses.join(' '),
            x: goneSquare ? -6.5 : -5.5,
            y: goneSquare ? -6.5 : -5.5,
            width: goneSquare ? 13 : 11,
            height: goneSquare ? 13 : 11,
            rx: 1,
            fill: '#ffffff',
            stroke: goneSquare ? '#b91c1c' : 'var(--gme-port-stroke, #0f172a)',
            'stroke-width': 1.5,
            ...(goneSquare ? { 'stroke-dasharray': '2.5,2' } : {}),
            'data-node-id': node.id,
            'data-port-id': port.id,
          }),
        );
        if (goneSquare) {
          pg.appendChild(
            svgEl('path', {
              d: 'M -3 -3 L 3 3 M 3 -3 L -3 3',
              stroke: '#b91c1c',
              'stroke-width': 1.6,
              fill: 'none',
              'pointer-events': 'none',
            }),
          );
        }
      } else {
        const r = port.kind === 'fixed' ? 5 : 4.5;
        // A port that is not there (gone from the merge): an empty dashed red pin with a cross.
        const gone = port.ghost === true;
        pg.appendChild(
          svgEl('circle', {
            class: pinClasses.join(' '),
            cx: 0,
            cy: 0,
            r: gone ? 6 : r,
            fill: gone ? '#ffffff' : port.kind === 'fixed' ? 'var(--gme-port-fixed-fill, #fef08a)' : 'var(--gme-port-fill, #fff)',
            stroke: gone ? '#b91c1c' : 'var(--gme-port-stroke, #1f2937)',
            'stroke-width': 1.5,
            ...(gone ? { 'stroke-dasharray': '2.5,2' } : {}),
            'data-node-id': node.id,
            'data-port-id': port.id,
          }),
        );
        if (gone) {
          pg.appendChild(
            svgEl('path', {
              d: 'M -3 -3 L 3 3 M 3 -3 L -3 3',
              stroke: '#b91c1c',
              'stroke-width': 1.6,
              fill: 'none',
              'pointer-events': 'none',
            }),
          );
        }
      }

      // Smart inward/above port label unless hidden by compression or drawn inside an embedded fixed SVG slot
      if (!port.hideLabel && !hasEmbeddedSlot) {
        const lbl = resolvePortLabelLayout(port, node.w, node.h);
        const label = svgEl('text', {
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
      const srcPt = this.resolveEndpointWorld(draft.source, draft.cursorWorld);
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

    this._overlayContributor?.({
      overlayLayer: this.overlayLayer,
      engine: this.engine,
      visualizer: this.visualizer,
      svgEl,
    });
  }

  private renderDropFeedback(): void {
    const fb = this.engine?.getExternalDropFeedback();
    this.svg.classList.remove('canvas-drop-accept', 'canvas-drop-reject');
    if (fb && fb.target.kind === 'canvas') {
      this.svg.classList.add(fb.accepted ? 'canvas-drop-accept' : 'canvas-drop-reject');
    }
    this.render();
  }

  private resolveEndpointWorld(ref: EndpointRef, toward?: Point): Point | null {
    const node = this.engine?.getNode(ref.nodeId);
    if (!node) return null;
    if (ref.portId) {
      const p = node.ports.find((x) => x.id === ref.portId);
      if (p) return { x: node.x + p.localX, y: node.y + p.localY };
    }
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    if (!toward) return { x: cx, y: cy };
    const dx = toward.x - cx;
    const dy = toward.y - cy;
    if (Math.abs(dx) / Math.max(1, node.w) >= Math.abs(dy) / Math.max(1, node.h)) {
      return {
        x: dx >= 0 ? node.x + node.w : node.x,
        y: Math.max(node.y + 8, Math.min(node.y + node.h - 8, toward.y)),
      };
    }
    return {
      x: Math.max(node.x + 8, Math.min(node.x + node.w - 8, toward.x)),
      y: dy >= 0 ? node.y + node.h : node.y,
    };
  }

  private showActionMenu(
    screenPt: Point,
    items: Array<{
      label: string;
      onSelect: () => void;
      disabled?: boolean;
      danger?: boolean;
      group?: string;
      shortcut?: string;
    }>,
  ): void {
    if (items.length === 0) {
      this.hideActionMenu();
      return;
    }
    this.menuContainer.innerHTML = '';
    let prevGroup: string | undefined;
    items.forEach((item, idx) => {
      if (idx > 0 && item.group !== prevGroup && (item.group || prevGroup)) {
        const div = document.createElement('div');
        div.className = 'menu-divider';
        this.menuContainer.appendChild(div);
      }
      prevGroup = item.group;

      const btn = document.createElement('button');
      btn.type = 'button';
      if (item.danger) btn.classList.add('danger');
      if (item.disabled) btn.disabled = true;
      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.label;
      btn.appendChild(labelSpan);
      if (item.shortcut) {
        const sc = document.createElement('span');
        sc.className = 'menu-shortcut';
        sc.textContent = item.shortcut;
        btn.appendChild(sc);
      }
      btn.addEventListener('click', () => {
        this.hideActionMenu();
        if (!item.disabled) item.onSelect();
      });
      this.menuContainer.appendChild(btn);
    });

    this.menuContainer.style.display = 'block';
    const hostRect = this.getBoundingClientRect();
    const menuRect = this.menuContainer.getBoundingClientRect();
    const clampedX = Math.max(4, Math.min(screenPt.x, Math.max(4, hostRect.width - menuRect.width - 8)));
    const clampedY = Math.max(4, Math.min(screenPt.y, Math.max(4, hostRect.height - menuRect.height - 8)));
    this.menuContainer.style.left = `${clampedX}px`;
    this.menuContainer.style.top = `${clampedY}px`;
  }

  private hideActionMenu(): void {
    this.menuContainer.style.display = 'none';
  }

  /** Closes any active in-place SVG text editor overlay, optionally committing its current value. */
  hideInlineEditor(commit = false): void {
    if (commit) {
      this.inlineEditCommit?.();
    } else {
      this.inlineEditCancel?.();
    }
  }

  /** Opens an in-place text input overlay aligned to a viewport bounding box and resolves on commit/cancel. */
  openInlineEditor(options: InlineEditOptions): Promise<string | null> {
    this.hideInlineEditor(false);
    this.hideActionMenu();

    return new Promise((resolve) => {
      const inp = this.inlineEditorEl;
      const hostRect = this.getBoundingClientRect();
      const rawLeft = options.rect.left - hostRect.left;
      const rawTop = options.rect.top - hostRect.top;
      const width = Math.max(96, Math.round(options.rect.width + 18));
      const height = Math.max(20, Math.round(options.rect.height + 4));
      const maxLeft = hostRect.width > 0 ? Math.max(4, hostRect.width - width - 4) : rawLeft;
      const maxTop = hostRect.height > 0 ? Math.max(4, hostRect.height - height - 4) : rawTop;
      const left = hostRect.width > 0 ? Math.max(4, Math.min(rawLeft - 4, maxLeft)) : Math.round(rawLeft - 4);
      const top = hostRect.height > 0 ? Math.max(4, Math.min(rawTop - 2, maxTop)) : Math.round(rawTop - 2);

      inp.style.left = `${left}px`;
      inp.style.top = `${top}px`;
      inp.style.width = `${width}px`;
      inp.style.height = `${height}px`;
      inp.style.fontFamily =
        options.fontFamily || 'var(--gme-font-family, system-ui, -apple-system, sans-serif)';
      inp.style.fontSize = `${Math.max(10, Math.round(options.fontSize ?? 11))}px`;
      inp.style.fontWeight = options.fontWeight ?? '600';
      inp.style.textAlign = options.textAlign ?? 'left';
      inp.placeholder = options.placeholder ?? '';
      inp.value = options.value;
      inp.style.display = 'block';

      let settled = false;
      const cleanup = () => {
        inp.removeEventListener('keydown', onKeyDown);
        inp.removeEventListener('blur', onBlur);
        inp.style.display = 'none';
        if (this.inlineEditCancel === cancel) this.inlineEditCancel = null;
        if (this.inlineEditCommit === commit) this.inlineEditCommit = null;
      };
      const commit = () => {
        if (settled) return;
        settled = true;
        const val = inp.value;
        cleanup();
        resolve(val);
      };
      const cancel = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(null);
      };
      const onKeyDown = (ev: KeyboardEvent) => {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          ev.preventDefault();
          commit();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          cancel();
        }
      };
      const onBlur = () => {
        commit();
      };

      this.inlineEditCancel = cancel;
      this.inlineEditCommit = commit;
      inp.addEventListener('keydown', onKeyDown);
      inp.addEventListener('blur', onBlur);
      inp.focus?.();
      if (options.selectAll !== false) {
        inp.select?.();
      }
    });
  }

  /**
   * Built-in zero-dependency modal dialog rendering any `FlavorModalRequest`
   * driven by a JSON-serializable `ActionFormSchema`. Used automatically as the
   * fallback modal handler when attached to a `WebGMEVisualizer`.
   */
  openModal(req: FlavorModalRequest): Promise<Record<string, unknown> | null> {
    const registered = this.modalHandlers.get(req.kind);
    if (registered) {
      this.hideActionMenu();
      return registered(req, { worldPos: this.lastContextWorldPt, host: this });
    }

    if (req.kind === 'property-editor') {
      this.hideActionMenu();
      const rawIds = req.initialData?.['nodeIds'];
      const nodeIds = Array.isArray(rawIds)
        ? rawIds.map(String)
        : [req.nodeId ?? req.edgeId].filter((x): x is string => Boolean(x));
      this.dispatchEvent(
        new CustomEvent('gme-open-properties', {
          detail: { nodeIds, groups: req.initialData?.['groups'] },
          bubbles: true,
          composed: true,
        }),
      );
      return Promise.resolve(null);
    }

    if (req.kind === 'part-browser') {
      this.hideActionMenu();
      this.dispatchEvent(
        new CustomEvent('gme-open-part-browser', {
          detail: { worldPos: this.lastContextWorldPt },
          bubbles: true,
          composed: true,
        }),
      );
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      this.hideActionMenu();
      const backdrop = this.modalBackdrop;
      backdrop.replaceChildren();

      const schema = req.form ?? { fields: [], submitLabel: 'OK' };
      const values: Record<string, unknown> = { ...(req.initialData ?? {}) };
      for (const f of schema.fields) {
        if (values[f.name] === undefined && f.defaultValue !== undefined) {
          values[f.name] = f.defaultValue;
        }
      }

      const dialog = document.createElement('form');
      dialog.className = 'gme-modal';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.noValidate = true;

      const header = document.createElement('div');
      header.className = 'gme-modal-header';
      header.textContent = req.title;
      dialog.appendChild(header);

      if (req.description) {
        const desc = document.createElement('p');
        desc.className = 'gme-modal-desc';
        desc.textContent = req.description;
        dialog.appendChild(desc);
      }

      const body = document.createElement('div');
      body.className = 'gme-modal-body';
      dialog.appendChild(body);

      const fieldWrappers = new Map<string, HTMLDivElement>();
      const checkboxEls = new Map<string, HTMLInputElement>();
      const inputEls = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
      const errorEls = new Map<string, HTMLDivElement>();
      let firstFocusable: HTMLElement | null = null;

      const updateVisibility = () => {
        let changed = true;
        let passes = 0;
        while (changed && passes < 4) {
          changed = false;
          passes++;
          for (const f of schema.fields) {
            if (!f.visibleWhen) continue;
            const wrap = fieldWrappers.get(f.name);
            if (!wrap) continue;
            const visible = isActionFormFieldVisible(f, values);
            wrap.style.display = visible ? '' : 'none';
            // Clear hidden boolean checkboxes so switching types never leaves stale flags hiding valid fields
            if (!visible && f.type === 'boolean' && values[f.name] === true) {
              values[f.name] = false;
              const cb = checkboxEls.get(f.name);
              if (cb) cb.checked = false;
              changed = true;
            }
          }
        }
      };

      let activeCheckboxGroup: HTMLDivElement | null = null;

      for (const field of schema.fields) {
        const wrap = document.createElement('div');
        wrap.className = field.type === 'boolean' ? 'gme-field checkbox-row' : 'gme-field';
        fieldWrappers.set(field.name, wrap);

        const inputId = `gme_f_${field.name}`;
        const label = document.createElement('label');
        label.htmlFor = inputId;
        label.textContent = field.label + (field.required ? ' *' : '');

        if (field.type !== 'boolean') {
          activeCheckboxGroup = null;
        }

        if (field.type === 'readonly-list') {
          wrap.appendChild(label);
          const ul = document.createElement('ul');
          ul.className = 'gme-readonly-list';
          const items = Array.isArray(values[field.name]) ? (values[field.name] as unknown[]) : [];
          for (const item of items) {
            const li = document.createElement('li');
            li.textContent = String(item);
            ul.appendChild(li);
          }
          wrap.appendChild(ul);
          body.appendChild(wrap);
          continue;
        }

        if (field.type === 'boolean') {
          const cb = document.createElement('input');
          cb.id = inputId;
          cb.type = 'checkbox';
          cb.checked = Boolean(values[field.name]);
          checkboxEls.set(field.name, cb);
          cb.addEventListener('change', () => {
            values[field.name] = cb.checked;
            if (cb.checked && field.mutuallyExclusiveWith) {
              for (const otherName of field.mutuallyExclusiveWith) {
                values[otherName] = false;
                const otherCb = checkboxEls.get(otherName);
                if (otherCb) otherCb.checked = false;
              }
            }
            // Keep single-line and multiline default values synchronized when toggling multiline
            if (field.name === 'multiline') {
              const singleEl = inputEls.get('default');
              const multiEl = inputEls.get('defaultMultiline');
              if (cb.checked && multiEl && singleEl && !multiEl.value && singleEl.value) {
                multiEl.value = singleEl.value;
                values['defaultMultiline'] = singleEl.value;
              } else if (!cb.checked && singleEl && multiEl && !singleEl.value && multiEl.value) {
                singleEl.value = multiEl.value;
                values['default'] = multiEl.value;
              }
            }
            updateVisibility();
          });
          wrap.append(cb, label);
          if (!firstFocusable) firstFocusable = cb;
        } else if (field.type === 'select') {
          wrap.appendChild(label);
          const sel = document.createElement('select');
          sel.id = inputId;
          for (const opt of field.options ?? []) {
            const o = document.createElement('option');
            o.value = opt.value;
            o.textContent = opt.label;
            if (String(values[field.name] ?? '') === opt.value) o.selected = true;
            sel.appendChild(o);
          }
          if (values[field.name] === undefined && field.options?.[0]) {
            values[field.name] = field.options[0].value;
          }
          sel.addEventListener('change', () => {
            values[field.name] = sel.value;
            updateVisibility();
          });
          wrap.appendChild(sel);
          if (!firstFocusable) firstFocusable = sel;
        } else if (field.type === 'textarea') {
          wrap.appendChild(label);
          const ta = document.createElement('textarea');
          ta.id = inputId;
          ta.placeholder = field.placeholder ?? '';
          ta.value = values[field.name] !== undefined && values[field.name] !== null ? String(values[field.name]) : '';
          inputEls.set(field.name, ta);
          ta.addEventListener('input', () => {
            values[field.name] = ta.value;
          });
          wrap.appendChild(ta);
          if (!firstFocusable) firstFocusable = ta;
        } else {
          wrap.appendChild(label);
          const inp = document.createElement('input');
          inp.id = inputId;
          inp.type = field.type === 'number' ? 'number' : 'text';
          inp.placeholder = field.placeholder ?? '';
          if (field.min !== undefined) inp.min = String(field.min);
          if (field.max !== undefined) inp.max = String(field.max);
          if (field.step !== undefined) inp.step = String(field.step);
          inp.value = values[field.name] !== undefined && values[field.name] !== null ? String(values[field.name]) : '';
          inputEls.set(field.name, inp);
          inp.addEventListener('input', () => {
            values[field.name] = field.type === 'number' && inp.value !== '' ? Number(inp.value) : inp.value;
            updateVisibility();
          });
          wrap.appendChild(inp);
          if (!firstFocusable) firstFocusable = inp;
        }

        const errEl = document.createElement('div');
        errEl.className = 'gme-field-error';
        errorEls.set(field.name, errEl);
        wrap.appendChild(errEl);

        if (field.type === 'boolean') {
          if (!activeCheckboxGroup) {
            activeCheckboxGroup = document.createElement('div');
            activeCheckboxGroup.className = 'gme-checkbox-group';
            body.appendChild(activeCheckboxGroup);
          }
          activeCheckboxGroup.appendChild(wrap);
        } else {
          body.appendChild(wrap);
        }
      }

      updateVisibility();

      const footer = document.createElement('div');
      footer.className = 'gme-modal-footer';

      const close = (result: Record<string, unknown> | null) => {
        backdrop.classList.remove('open');
        backdrop.replaceChildren();
        window.removeEventListener('keydown', onKeyDown);
        resolve(result);
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          close(null);
        }
      };

      if (schema.dangerAction) {
        const dangerBtn = document.createElement('button');
        dangerBtn.type = 'button';
        dangerBtn.className = 'danger';
        dangerBtn.textContent = schema.dangerAction.label;
        const resultKey = schema.dangerAction.resultKey;
        dangerBtn.addEventListener('click', () => close({ [resultKey]: true }));
        footer.appendChild(dangerBtn);
      }

      const hasEditableFields = schema.fields.some((f) => f.type !== 'readonly-list');
      if (hasEditableFields) {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.textContent = schema.cancelLabel ?? 'Cancel';
        cancelBtn.addEventListener('click', () => close(null));
        footer.appendChild(cancelBtn);
      }

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'primary';
      submitBtn.textContent = schema.submitLabel ?? 'Save';
      footer.appendChild(submitBtn);
      dialog.appendChild(footer);

      dialog.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const check = validateActionFormValues(schema, values);
        for (const [name, el] of errorEls.entries()) {
          el.textContent = check.errors[name] ?? '';
        }
        if (!check.valid) return;
        close({ ...values });
      });

      backdrop.onclick = (ev) => {
        if (ev.target === backdrop) close(null);
      };
      backdrop.appendChild(dialog);
      backdrop.classList.add('open');
      window.addEventListener('keydown', onKeyDown);
      firstFocusable?.focus();
    });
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
      // Right-click / secondary buttons are handled exclusively by `contextmenu` and never affect selection or pan
      if (ev.button !== 0) return;

      this.svg.focus({ preventScroll: true });
      this.hideActionMenu();
      this.hideInlineEditor(true);
      const targetEl = ev.target instanceof Element ? ev.target : null;

      // 1. Declarative SVG action / click trigger on nodes OR edges
      const triggerEl = targetEl?.closest('[data-gme-action], [data-gme-click]');
      if (triggerEl) {
        const actionAttr = triggerEl.getAttribute('data-gme-action');
        const clickAttr = triggerEl.getAttribute('data-gme-click');
        const trigger: 'action' | 'click' = actionAttr !== null ? 'action' : 'click';
        const action = (actionAttr ?? clickAttr)!;
        const payload = parseSvgActionPayload(triggerEl.getAttribute('data-gme-action-payload'));

        const actionNodeEl = targetEl?.closest('[data-node-id]');
        if (actionNodeEl) {
          const nodeId = actionNodeEl.getAttribute('data-node-id')!;
          this.engine.dispatchIntent({ type: 'nodeAction', nodeId, action, payload, trigger });
          ev.stopPropagation();
          return;
        }
        const actionEdgeEl = targetEl?.closest('[data-edge-id]');
        if (actionEdgeEl) {
          const edgeId = actionEdgeEl.getAttribute('data-edge-id')!;
          this.engine.dispatchIntent({ type: 'edgeAction', edgeId, action, payload, trigger });
          ev.stopPropagation();
          return;
        }
      }

      const screenPt = this.getScreenPoint(ev);
      const worldPt = this.engine.screenToWorld(screenPt);

      // 2a. Explicit port click -> start meta-aware port connection draft
      const portEl = targetEl?.closest('[data-port-id]');
      if (portEl && this.isConnectAllowed()) {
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

      // 2b. Portless whole-side connection area / transient handle -> start node-level connection draft
      const connectEl = targetEl?.closest('[data-connect-node-id]');
      if (connectEl && this.isConnectAllowed()) {
        const nodeId = connectEl.getAttribute('data-connect-node-id')!;
        if (this.visualizer) {
          this.visualizer.startConnectionFrom({ nodeId }, worldPt);
        } else {
          this.engine.beginConnectionDraft({ nodeId }, worldPt);
        }
        this.dragState = { kind: 'connect' };
        this.svg.setPointerCapture(ev.pointerId);
        return;
      }

      // 3. Node click -> select & begin drag move (live or ghost) unless disabled
      // Action/click buttons handle single-click on pointerdown; double-clicking them must not drill into the node
      if (targetEl?.closest('[data-gme-action], [data-gme-click]')) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }

      const nodeEl = targetEl?.closest('[data-node-id]');
      if (nodeEl && ev.button === 0) {
        const nodeId = nodeEl.getAttribute('data-node-id')!;
        if (this.engine.getNode(nodeId)?.data?.['isDiagramFrame'] === true) {
          return;
        }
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
          const dragSet = new Set<string>(this.engine.getSelection().nodeIds);
          // Collect transitive descendants when dragging expanded containers
          const allSceneNodes = this.engine.getNodes();
          const childrenByPid = new Map<string, string[]>();
          for (const candidate of allSceneNodes) {
            const pid =
              typeof candidate.parentId === 'string' && candidate.parentId.length > 0
                ? candidate.parentId
                : typeof candidate.data?.['parentId'] === 'string' && candidate.data['parentId'].length > 0
                  ? candidate.data['parentId']
                  : undefined;
            if (pid) {
              const list = childrenByPid.get(pid) ?? [];
              list.push(candidate.id);
              childrenByPid.set(pid, list);
            }
          }
          const stack = Array.from(dragSet);
          while (stack.length > 0) {
            const curId = stack.pop()!;
            const curNode = this.engine.getNode(curId);
            const curIsContainer =
              curNode?.isContainer === true || curNode?.data?.['isContainer'] === true;
            if (!curIsContainer) continue;
            for (const cid of childrenByPid.get(curId) ?? []) {
              if (!dragSet.has(cid)) {
                dragSet.add(cid);
                stack.push(cid);
              }
            }
          }
          for (const id of dragSet) {
            const n = this.engine.getNode(id);
            if (n) {
              initialPositions.set(id, { x: n.x, y: n.y });
              ghostPositions.set(id, { x: n.x, y: n.y });
            }
          }
          const dirtyEdgeIds = new Set<string>();
          for (const edge of this.engine.getEdges()) {
            if (dragSet.has(edge.src.nodeId) || dragSet.has(edge.dst.nodeId)) {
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
        this.hoveringExternalBorder =
          !hovered && this.isExternalDropAllowed() && this.isPointInExternalBorder(screenPt);
        this.engine.updateConnectionDraft(worldPt, hovered);
        this.updateExternalDropZone();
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
          // Bottom-up auto-grow any expanded containers whose children exceed current bounds,
          // then keep enclosing diagram frames wrapping all inner nodes.
          const allNodes = this.engine.getNodes();
          const allNodeById = new Map<string, SceneNode>(allNodes.map((node) => [node.id, node]));
          const readParentId = (node: SceneNode): string | undefined => {
            if (typeof node.parentId === 'string' && node.parentId.length > 0) return node.parentId;
            const raw = node.data?.['parentId'];
            return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
          };
          const nodeDepth = (node: SceneNode): number => {
            let depth = 0;
            const seen = new Set<string>([node.id]);
            let pid = readParentId(node);
            while (pid && !seen.has(pid)) {
              const p = allNodeById.get(pid);
              if (!p) break;
              seen.add(pid);
              depth += 1;
              pid = readParentId(p);
            }
            return depth;
          };

          const containerNodes = allNodes
            .filter(
              (node) =>
                node.data?.['isDiagramFrame'] !== true &&
                (node.isContainer === true || node.data?.['isContainer'] === true),
            )
            .sort((a, b) => nodeDepth(b) - nodeDepth(a));

          let frameResized = false;
          for (const container of containerNodes) {
            const directChildren = allNodes.filter((node) => readParentId(node) === container.id);
            if (directChildren.length === 0) continue;
            const cPad =
              typeof container.data?.['containerPadding'] === 'number'
                ? container.data['containerPadding']
                : 24;
            const headerH =
              typeof container.containerHeaderHeight === 'number'
                ? container.containerHeaderHeight
                : typeof container.data?.['containerHeaderHeight'] === 'number'
                  ? container.data['containerHeaderHeight']
                  : 34;
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const child of directChildren) {
              if (child.x < minX) minX = child.x;
              if (child.y < minY) minY = child.y;
              if (child.x + child.w > maxX) maxX = child.x + child.w;
              if (child.y + child.h > maxY) maxY = child.y + child.h;
            }
            const nextLeft = Math.min(container.x, Math.round(minX - cPad));
            const nextTop = Math.min(container.y, Math.round(minY - headerH - cPad));
            const nextRight = Math.max(container.x + container.w, Math.round(maxX + cPad));
            const nextBottom = Math.max(container.y + container.h, Math.round(maxY + cPad));
            const nextW = nextRight - nextLeft;
            const nextH = nextBottom - nextTop;
            if (
              nextLeft !== container.x ||
              nextTop !== container.y ||
              nextW !== container.w ||
              nextH !== container.h
            ) {
              container.x = nextLeft;
              container.y = nextTop;
              container.w = nextW;
              container.h = nextH;
              frameResized = true;
            }
          }

          const frameNodes = allNodes.filter((node) => node.data?.['isDiagramFrame'] === true);
          for (const frame of frameNodes) {
            const innerNodes = allNodes.filter((node) => node.data?.['isDiagramFrame'] !== true);
            if (innerNodes.length === 0) continue;
            const pad = typeof frame.data?.['framePadding'] === 'number' ? frame.data['framePadding'] : 36;
            const rawInset = frame.data?.['frameInset'] as { w?: number; h?: number } | undefined;
            const rawTrInset = frame.data?.['frameTopRightInset'] as { w?: number; h?: number } | undefined;
            const tlW = rawInset && typeof rawInset.w === 'number' ? rawInset.w : 0;
            const tlH = rawInset && typeof rawInset.h === 'number' ? rawInset.h : 0;
            const trW = rawTrInset && typeof rawTrInset.w === 'number' ? rawTrInset.w : 0;
            const trH = rawTrInset && typeof rawTrInset.h === 'number' ? rawTrInset.h : 0;
            const headerH = Math.max(tlH, trH);
            const topGap = headerH > 0 ? headerH + Math.max(24, Math.round(pad * 0.75)) : pad;
            const minHeaderW = tlW > 0 && trW > 0 ? tlW + trW + 32 : Math.max(tlW, trW) + pad * 2;
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const inner of innerNodes) {
              if (inner.x < minX) minX = inner.x;
              if (inner.y < minY) minY = inner.y;
              if (inner.x + inner.w > maxX) maxX = inner.x + inner.w;
              if (inner.y + inner.h > maxY) maxY = inner.y + inner.h;
            }
            const nextLeft = Math.min(frame.x, Math.round(minX - pad));
            const nextTop = Math.min(frame.y, Math.round(minY - topGap));
            const nextRight = Math.max(frame.x + frame.w, nextLeft + minHeaderW, Math.round(maxX + pad));
            const nextBottom = Math.max(frame.y + frame.h, Math.round(maxY + pad));
            const nextW = nextRight - nextLeft;
            const nextH = nextBottom - nextTop;
            if (nextLeft !== frame.x || nextTop !== frame.y || nextW !== frame.w || nextH !== frame.h) {
              const oldW = Math.max(1, frame.w);
              const oldH = Math.max(1, frame.h);
              frame.x = nextLeft;
              frame.y = nextTop;
              frame.w = nextW;
              frame.h = nextH;
              for (const port of frame.ports) {
                const side = port.data?.['frameSide'];
                if (side === 'E' || port.localX >= oldW - 1) port.localX = nextW;
                if (side === 'S' || port.localY >= oldH - 1) port.localY = nextH;
              }
              frameResized = true;
            }
          }
          if (frameResized) {
            this.render();
          }
          this.engine.dispatchIntent({ type: 'moveNodes', moves });
          if (this.visualizer) {
            void this.visualizer.rerouteCurrentScene();
          }
        }
      } else if (state.kind === 'connect') {
        const draft = this.engine.getConnectionDraft();
        const screenPt = this.getScreenPoint(ev);
        const hovered = this.resolveEndpointFromTarget(
          this.shadowRoot?.elementFromPoint(ev.clientX, ev.clientY) ?? null,
        );
        const onExternalBorder =
          !hovered && this.isExternalDropAllowed() && this.isPointInExternalBorder(screenPt);
        this.hoveringExternalBorder = false;
        if (draft && hovered && draft.validTargetKeys.has(endpointKey(hovered))) {
          const choices = this.visualizer
            ? this.visualizer.getPossibleConnectionTypes(draft.source, hovered)
            : [];
          if (choices.length > 1) {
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
        } else if (draft && onExternalBorder) {
          const src = draft.source;
          const worldPt = this.engine.screenToWorld(screenPt);
          this.engine.cancelConnectionDraft();
          this.engine.dispatchIntent({
            type: 'createEdgeToExternal',
            src,
            worldPos: worldPt,
            screenPos: screenPt,
          });
        } else {
          this.engine.cancelConnectionDraft();
        }
        this.updateExternalDropZone();
      }
    });

    this.svg.addEventListener('dblclick', (ev) => {
      if (!this.engine) return;
      const targetEl = ev.target instanceof Element ? ev.target : null;

      // 1. Declarative in-place editing (`data-gme-inline-edit`) before `openNode` / edge actions
      const editEl = targetEl?.closest('[data-gme-inline-edit]');
      if (editEl && !this.engine.readOnly) {
        ev.preventDefault();
        ev.stopPropagation();
        const nodeEl = editEl.closest('[data-node-id]');
        const edgeEl = editEl.closest('[data-edge-id]');
        const field = editEl.getAttribute('data-gme-inline-edit') || 'label';
        const initialValue =
          editEl.getAttribute('data-gme-inline-value') ?? editEl.textContent?.trim() ?? '';
        const placeholder = editEl.getAttribute('data-gme-inline-placeholder') ?? undefined;
        const rawPayload = parseSvgActionPayload(editEl.getAttribute('data-gme-inline-payload'));
        const textEl = editEl.querySelector('text') ?? editEl;
        const anchorAttr = textEl.getAttribute('text-anchor');
        const textAlign: 'left' | 'center' | 'right' =
          anchorAttr === 'middle' ? 'center' : anchorAttr === 'end' ? 'right' : 'left';
        const rawFs = Number(textEl.getAttribute('font-size'));
        const fontSize = Number.isFinite(rawFs) && rawFs > 0 ? rawFs : 11;
        const fontWeight = textEl.getAttribute('font-weight') ?? undefined;
        const fontFamily = textEl.getAttribute('font-family') ?? undefined;
        const rectEl = editEl.querySelector('rect.inline-edit-hit') ?? editEl;

        void this.openInlineEditor({
          rect: rectEl.getBoundingClientRect(),
          value: initialValue,
          placeholder,
          fontFamily,
          fontSize,
          fontWeight,
          textAlign,
        }).then((val) => {
          if (val === null || val === initialValue) return;
          const payloadObj =
            rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
              ? (rawPayload as Record<string, unknown>)
              : rawPayload !== undefined
                ? { raw: rawPayload }
                : {};
          if (nodeEl) {
            const nodeId = nodeEl.getAttribute('data-node-id')!;
            if (field === 'label' || field === 'edit-label') {
              const trimmed = val.trim();
              if (!trimmed || trimmed === initialValue) return;
              this.engine?.dispatchIntent({ type: 'editNodeLabel', nodeId, newValue: trimmed });
            } else {
              this.engine?.dispatchIntent({
                type: 'nodeAction',
                nodeId,
                action: field,
                payload: { ...payloadObj, value: val },
                trigger: 'action',
              });
            }
          } else if (edgeEl) {
            const edgeId = edgeEl.getAttribute('data-edge-id')!;
            this.engine?.dispatchIntent({
              type: 'edgeAction',
              edgeId,
              action: field,
              payload: { ...payloadObj, value: val },
              trigger: 'action',
            });
          }
        });
        return;
      }

      // 2. Boundary port pin double-click -> inline rename via `edit-port-label` nodeAction
      const portEl = targetEl?.closest('[data-port-id]');
      if (portEl && !this.engine.readOnly) {
        const nodeId = portEl.getAttribute('data-node-id');
        const portId = portEl.getAttribute('data-port-id');
        const port = nodeId && portId
          ? this.engine.getNode(nodeId)?.ports.find((p) => p.id === portId)
          : undefined;
        if (nodeId && portId && port && !port.unused) {
          ev.preventDefault();
          ev.stopPropagation();
          void this.openInlineEditor({
            rect: portEl.getBoundingClientRect(),
            value: port.name,
            placeholder: 'Port name',
            fontSize: 10.5,
            fontWeight: '600',
          }).then((val) => {
            if (val === null) return;
            const trimmed = val.trim();
            if (!trimmed || trimmed === port.name) return;
            this.engine?.dispatchIntent({
              type: 'nodeAction',
              nodeId,
              action: 'edit-port-label',
              payload: { portId, value: trimmed },
              trigger: 'action',
            });
          });
          return;
        }
      }

      // Action/click buttons handle single-click on pointerdown; double-clicking them must not drill into the node
      if (targetEl?.closest('[data-gme-action], [data-gme-click]')) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }

      const nodeEl = targetEl?.closest('[data-node-id]');
      if (nodeEl) {
        const nodeId = nodeEl.getAttribute('data-node-id')!;
        this.engine.dispatchIntent({ type: 'openNode', nodeId });
        return;
      }
      const edgeEl = targetEl?.closest('[data-edge-id]');
      if (edgeEl && this.visualizer) {
        const edgeId = edgeEl.getAttribute('data-edge-id')!;
        const edgeActions = this.visualizer
          .getActions('edge-context', { edgeId })
          .filter((a) => a.group !== 'danger' && this.visualizer!.isActionEnabled(a, { edgeId }));
        if (edgeActions[0]) {
          void this.visualizer.invokeAction(edgeActions[0].id, { edgeId });
        }
      }
    });

    // ---- Right-Click Context Menu on Nodes, Edges, and Canvas Background (never alters selection) ----
    this.svg.addEventListener('contextmenu', (ev) => {
      if (!this.engine || !this.visualizer) return;
      ev.preventDefault();
      const rawTarget = ev.target instanceof Element ? ev.target : null;
      const targetEl =
        (rawTarget && rawTarget !== this.svg ? rawTarget : null) ??
        this.shadowRoot?.elementFromPoint(ev.clientX, ev.clientY) ??
        rawTarget;
      const screenPt = this.getScreenPoint(ev);
      this.lastContextWorldPt = this.engine.screenToWorld(screenPt);

      // Action/click buttons handle single-click on pointerdown; double-clicking them must not drill into the node
      if (targetEl?.closest('[data-gme-action], [data-gme-click]')) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }

      const nodeEl = targetEl?.closest('[data-node-id]');
      if (nodeEl) {
        const nodeId = nodeEl.getAttribute('data-node-id')!;
        const actions = this.visualizer.getActions('node-context', { nodeId });
        this.showActionMenu(
          screenPt,
          actions.map((a) => ({
            label: this.visualizer!.resolveActionLabel(a, { nodeId }),
            group: a.group,
            danger: a.group === 'danger',
            shortcut: a.shortcut,
            disabled: !this.visualizer!.isActionEnabled(a, { nodeId }),
            onSelect: () => {
              void this.visualizer?.invokeAction(a.id, { nodeId });
            },
          })),
        );
        return;
      }

      const edgeEl = targetEl?.closest('[data-edge-id]');
      if (edgeEl) {
        const edgeId = edgeEl.getAttribute('data-edge-id')!;
        const actions = this.visualizer.getActions('edge-context', { edgeId });
        this.showActionMenu(
          screenPt,
          actions.map((a) => ({
            label: this.visualizer!.resolveActionLabel(a, { edgeId }),
            group: a.group,
            danger: a.group === 'danger',
            shortcut: a.shortcut,
            disabled: !this.visualizer!.isActionEnabled(a, { edgeId }),
            onSelect: () => {
              void this.visualizer?.invokeAction(a.id, { edgeId });
            },
          })),
        );
        return;
      }

      const canvasActions = this.visualizer.getActions('canvas-context');
      this.showActionMenu(
        screenPt,
        canvasActions.map((a) => ({
          label: this.visualizer!.resolveActionLabel(a),
          group: a.group,
          danger: a.group === 'danger',
          shortcut: a.shortcut,
          disabled: !this.visualizer!.isActionEnabled(a),
          onSelect: () => {
            void this.visualizer?.invokeAction(a.id);
          },
        })),
      );
    });

    this.svg.addEventListener(
      'wheel',
      (ev) => {
        if (!this.engine) return;
        ev.preventDefault();
        this.hideInlineEditor(false);
        if (this.engine.isZoomLocked()) {
          this.engine.panBy(-ev.deltaX, -ev.deltaY);
          return;
        }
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

      if (fb.actions.length === 1 && fb.actions[0]!.meta?.['confirm'] !== true) {
        void this.visualizer.executeDrop(fb.actions[0]!, payload, target);
      } else if (fb.actions.length > 0) {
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
        this.hideInlineEditor(false);
        this.engine.cancelConnectionDraft();
        this.engine.clearSelection();
        return;
      }

      if (ev.key === 'F2' && !this.engine.readOnly) {
        const sel = this.engine.getSelection();
        if (sel.nodeIds.length === 1) {
          const nodeId = sel.nodeIds[0]!;
          const node = this.engine.getNode(nodeId);
          const groupEl = this.nodeDomCache.get(nodeId)?.group;
          const labelEditEl = groupEl?.querySelector('[data-gme-inline-edit="label"]') ?? null;
          const rectEl = labelEditEl?.querySelector('rect.inline-edit-hit') ?? labelEditEl ?? groupEl;
          const anchorRect = rectEl?.getBoundingClientRect();
          if (node && anchorRect) {
            ev.preventDefault();
            const initialValue = labelEditEl?.getAttribute('data-gme-inline-value') ?? node.name;
            void this.openInlineEditor({
              rect: anchorRect,
              value: initialValue,
              placeholder: labelEditEl?.getAttribute('data-gme-inline-placeholder') ?? 'Element name',
              fontSize: 12,
              fontWeight: '700',
              textAlign: 'center',
            }).then((val) => {
              if (val === null) return;
              const trimmed = val.trim();
              if (!trimmed || trimmed === initialValue) return;
              this.engine?.dispatchIntent({ type: 'editNodeLabel', nodeId, newValue: trimmed });
            });
          }
        }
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
        if (!this.engine.isZoomLocked()) {
          const vp = this.engine.getViewport();
          this.engine.setViewport({ scale: vp.scale * 1.15 });
        }
        return;
      }
      if (ev.key === '-' || ev.key === '_') {
        ev.preventDefault();
        if (!this.engine.isZoomLocked()) {
          const vp = this.engine.getViewport();
          this.engine.setViewport({ scale: vp.scale / 1.15 });
        }
        return;
      }
      if (ev.key === '0' && mod) {
        ev.preventDefault();
        if (!this.engine.isZoomLocked()) {
          this.engine.setViewport({ tx: 0, ty: 0, scale: 1 });
        }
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

defineDiagramCanvasElement();

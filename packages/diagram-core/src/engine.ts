import {
  endpointKey,
  type AlignMode,
  type ConnectionDraftState,
  type DiagramIntent,
  type DistributeMode,
  type EndpointRef,
  type HighlightChannel,
  type Point,
  type Rect,
  type SceneEdge,
  type SceneNode,
  type Size,
  type TabDescriptor,
  type ViewportState,
} from './types.js';
import type {
  ActiveDropFeedback,
  DropActionDescriptor,
  DropTarget,
  WebGmeDragPayload,
} from './dnd.js';

export type ConnectionTargetFilter = (
  source: EndpointRef,
  candidates: EndpointRef[],
  edgeKind?: string,
) => EndpointRef[];

export type ReconnectionTargetFilter = (
  edgeId: string,
  end: 'src' | 'dst',
  candidates: EndpointRef[],
) => EndpointRef[];

export type DropQueryHandler = (
  payload: WebGmeDragPayload,
  target: DropTarget,
) => DropActionDescriptor[];

export interface DiagramEngineEvents {
  sceneChange: { nodes: SceneNode[]; edges: SceneEdge[] };
  viewportChange: ViewportState;
  selectionChange: { nodeIds: string[]; edgeIds: string[] };
  highlightChange: Map<HighlightChannel, Set<string>>;
  connectionDraftChange: ConnectionDraftState | null;
  dropFeedbackChange: ActiveDropFeedback | null;
  tabsChange: { tabs: TabDescriptor[]; activeTabId: string | null };
  intent: DiagramIntent;
}

type Listener<T> = (payload: T) => void;

export interface DiagramEngineOptions {
  gridSize?: number;
  snapToGrid?: boolean;
  readOnly?: boolean;
  minZoom?: number;
  maxZoom?: number;
}

/**
 * Headless, zero-dependency diagram state machine & interaction helper engine.
 * Shared identically across ModelEditor, MetaEditor, and custom WebGME flavors.
 */
/**
 * Computes the zoom scale at which a diagram's body text renders at a legible
 * screen font size (defaulting to `16px` / `12pt`), ignoring tiny micro-badge
 * labels when larger text sizes exist.
 */
export function computeReadableScale(
  worldFontSizes: readonly number[],
  options: {
    targetFontSizePx?: number;
    defaultWorldFontSize?: number;
    minZoom?: number;
    maxZoom?: number;
  } = {},
): number {
  const targetPx = options.targetFontSizePx ?? 16;
  const minZoom = options.minZoom ?? 0.15;
  const maxZoom = options.maxZoom ?? 4.0;
  const positive = worldFontSizes.filter((s) => typeof s === 'number' && Number.isFinite(s) && s > 0);
  const bodySizes = positive.filter((s) => s >= 8.5);
  const pool = (bodySizes.length > 0 ? bodySizes : positive).slice().sort((a, b) => a - b);
  let medianWorldSize = options.defaultWorldFontSize ?? 10;
  if (pool.length > 0) {
    const mid = Math.floor(pool.length / 2);
    medianWorldSize =
      pool.length % 2 === 1 ? pool[mid]! : (pool[mid - 1]! + pool[mid]!) / 2;
  }
  const rawScale = targetPx / Math.max(1, medianWorldSize);
  return Math.min(maxZoom, Math.max(minZoom, rawScale));
}

export class DiagramEngine {
  private nodes = new Map<string, SceneNode>();
  private edges = new Map<string, SceneEdge>();
  private selectedNodes = new Set<string>();
  private selectedEdges = new Set<string>();
  private highlights = new Map<HighlightChannel, Set<string>>();
  private transientHighlights = new Map<HighlightChannel, Set<string>>();
  private viewport: ViewportState = { tx: 0, ty: 0, scale: 1 };
  private zoomLocked = false;
  private connectionDraft: ConnectionDraftState | null = null;
  private dropFeedback: ActiveDropFeedback | null = null;
  private tabs: TabDescriptor[] = [];
  private activeTabId: string | null = null;

  private listeners = new Map<keyof DiagramEngineEvents, Set<Listener<unknown>>>();

  public gridSize: number;
  public snapToGrid: boolean;
  public readOnly: boolean;
  public minZoom: number;
  public maxZoom: number;

  constructor(options: DiagramEngineOptions = {}) {
    this.gridSize = options.gridSize ?? 10;
    this.snapToGrid = options.snapToGrid ?? true;
    this.readOnly = options.readOnly ?? false;
    this.minZoom = options.minZoom ?? 0.15;
    this.maxZoom = options.maxZoom ?? 4.0;
  }

  on<K extends keyof DiagramEngineEvents>(
    event: K,
    listener: Listener<DiagramEngineEvents[K]>,
  ): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as Listener<unknown>);
    return () => {
      set?.delete(listener as Listener<unknown>);
    };
  }

  private emit<K extends keyof DiagramEngineEvents>(
    event: K,
    payload: DiagramEngineEvents[K],
  ): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) fn(payload);
  }

  // ---- Scene Management ----

  setScene(nodes: SceneNode[], edges: SceneEdge[]): void {
    this.nodes.clear();
    for (const n of nodes) this.nodes.set(n.id, n);
    this.edges.clear();
    for (const e of edges) this.edges.set(e.id, e);

    // Prune selection for removed entities
    let selChanged = false;
    for (const id of Array.from(this.selectedNodes)) {
      if (!this.nodes.has(id)) {
        this.selectedNodes.delete(id);
        selChanged = true;
      }
    }
    for (const id of Array.from(this.selectedEdges)) {
      if (!this.edges.has(id)) {
        this.selectedEdges.delete(id);
        selChanged = true;
      }
    }

    this.emit('sceneChange', { nodes: this.getNodes(), edges: this.getEdges() });
    if (selChanged) this.emitSelection();
  }

  getNodes(): SceneNode[] {
    return Array.from(this.nodes.values());
  }

  getEdges(): SceneEdge[] {
    return Array.from(this.edges.values());
  }

  getNode(id: string): SceneNode | undefined {
    return this.nodes.get(id);
  }

  getEdge(id: string): SceneEdge | undefined {
    return this.edges.get(id);
  }

  updateEdgeRoutes(routes: Map<string, Point[]>): void {
    let changed = false;
    for (const [edgeId, pts] of routes.entries()) {
      const edge = this.edges.get(edgeId);
      if (edge) {
        edge.routedPoints = pts;
        changed = true;
      }
    }
    if (changed) {
      this.emit('sceneChange', { nodes: this.getNodes(), edges: this.getEdges() });
    }
  }

  setTabs(tabs: TabDescriptor[], activeTabId?: string | null): void {
    this.tabs = tabs;
    if (activeTabId !== undefined) {
      this.activeTabId = activeTabId;
    } else if (this.activeTabId && !tabs.some((t) => t.id === this.activeTabId)) {
      this.activeTabId = tabs[0]?.id ?? null;
    }
    this.emit('tabsChange', { tabs: this.tabs, activeTabId: this.activeTabId });
  }

  getTabs(): { tabs: TabDescriptor[]; activeTabId: string | null } {
    return { tabs: this.tabs, activeTabId: this.activeTabId };
  }

  // ---- Viewport & Coordinate Transforms ----

  getViewport(): ViewportState {
    return { ...this.viewport };
  }

  isZoomLocked(): boolean {
    return this.zoomLocked;
  }

  setZoomLocked(locked: boolean): void {
    const next = Boolean(locked);
    if (this.zoomLocked === next) return;
    this.zoomLocked = next;
    this.emit('viewportChange', this.getViewport());
  }

  setViewport(next: Partial<ViewportState>): void {
    const scale =
      next.scale !== undefined
        ? Math.min(this.maxZoom, Math.max(this.minZoom, next.scale))
        : this.viewport.scale;
    this.viewport = {
      tx: next.tx ?? this.viewport.tx,
      ty: next.ty ?? this.viewport.ty,
      scale,
    };
    this.emit('viewportChange', this.getViewport());
  }

  zoomAt(screenPt: Point, factor: number, options?: { force?: boolean }): void {
    if (this.zoomLocked && !options?.force) return;
    const worldBefore = this.screenToWorld(screenPt);
    const nextScale = Math.min(this.maxZoom, Math.max(this.minZoom, this.viewport.scale * factor));
    const tx = screenPt.x - worldBefore.x * nextScale;
    const ty = screenPt.y - worldBefore.y * nextScale;
    this.setViewport({ tx, ty, scale: nextScale });
  }

  zoomToScale(
    nextScale: number,
    screenAnchor?: Point,
    options?: { force?: boolean },
  ): ViewportState {
    if (this.zoomLocked && !options?.force) return this.getViewport();
    const clamped = Math.min(this.maxZoom, Math.max(this.minZoom, nextScale));
    if (screenAnchor) {
      const worldBefore = this.screenToWorld(screenAnchor);
      this.setViewport({
        tx: screenAnchor.x - worldBefore.x * clamped,
        ty: screenAnchor.y - worldBefore.y * clamped,
        scale: clamped,
      });
    } else {
      this.setViewport({ scale: clamped });
    }
    return this.getViewport();
  }

  centerBoundsAtCurrentScale(bounds: Rect, viewportSize: Size): ViewportState {
    const vw = Math.max(1, viewportSize.w);
    const vh = Math.max(1, viewportSize.h);
    const scale = this.viewport.scale;
    const cx = bounds.x + bounds.w / 2;
    const cy = bounds.y + bounds.h / 2;
    this.setViewport({
      scale,
      tx: vw / 2 - cx * scale,
      ty: vh / 2 - cy * scale,
    });
    return this.getViewport();
  }

  panBy(dxScreen: number, dyScreen: number): void {
    this.setViewport({
      tx: this.viewport.tx + dxScreen,
      ty: this.viewport.ty + dyScreen,
    });
  }

  fitToBounds(
    bounds: Rect,
    viewportSize: Size,
    padding = 40,
    options?: { respectZoomLock?: boolean },
  ): ViewportState {
    if (options?.respectZoomLock && this.zoomLocked) {
      return this.centerBoundsAtCurrentScale(bounds, viewportSize);
    }
    const vw = Math.max(1, viewportSize.w);
    const vh = Math.max(1, viewportSize.h);
    const pad = Math.max(0, padding);
    const availW = Math.max(1, vw - pad * 2);
    const availH = Math.max(1, vh - pad * 2);
    const bw = Math.max(1, bounds.w);
    const bh = Math.max(1, bounds.h);
    const rawScale = Math.min(availW / bw, availH / bh);
    const scale = Math.min(this.maxZoom, Math.max(this.minZoom, rawScale));
    const cx = bounds.x + bounds.w / 2;
    const cy = bounds.y + bounds.h / 2;
    this.setViewport({
      scale,
      tx: vw / 2 - cx * scale,
      ty: vh / 2 - cy * scale,
    });
    return this.getViewport();
  }

  focusRect(rect: Rect, viewportSize: Size, padding = 64): ViewportState {
    const vw = Math.max(1, viewportSize.w);
    const vh = Math.max(1, viewportSize.h);
    const pad = Math.max(0, padding);
    const availW = Math.max(1, vw - pad * 2);
    const availH = Math.max(1, vh - pad * 2);
    const rw = Math.max(1, rect.w);
    const rh = Math.max(1, rect.h);
    const scale = Math.min(this.maxZoom, Math.max(this.minZoom, Math.min(1, availW / rw, availH / rh)));
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    this.setViewport({
      scale,
      tx: vw / 2 - cx * scale,
      ty: vh / 2 - cy * scale,
    });
    return this.getViewport();
  }

  screenToWorld(pt: Point): Point {
    return {
      x: (pt.x - this.viewport.tx) / this.viewport.scale,
      y: (pt.y - this.viewport.ty) / this.viewport.scale,
    };
  }

  worldToScreen(pt: Point): Point {
    return {
      x: pt.x * this.viewport.scale + this.viewport.tx,
      y: pt.y * this.viewport.scale + this.viewport.ty,
    };
  }

  snap(value: number): number {
    if (!this.snapToGrid || this.gridSize <= 1) return value;
    return Math.round(value / this.gridSize) * this.gridSize;
  }

  // ---- Selection & Marquee ----

  getSelection(): { nodeIds: string[]; edgeIds: string[] } {
    return {
      nodeIds: Array.from(this.selectedNodes),
      edgeIds: Array.from(this.selectedEdges),
    };
  }

  setSelection(nodeIds: string[], edgeIds: string[] = []): void {
    this.selectedNodes = new Set(nodeIds.filter((id) => this.nodes.has(id)));
    this.selectedEdges = new Set(edgeIds.filter((id) => this.edges.has(id)));
    this.emitSelection();
  }

  toggleNodeSelection(nodeId: string, additive: boolean): void {
    if (!this.nodes.has(nodeId)) return;
    if (!additive) {
      this.selectedNodes = new Set([nodeId]);
      this.selectedEdges.clear();
    } else if (this.selectedNodes.has(nodeId)) {
      this.selectedNodes.delete(nodeId);
    } else {
      this.selectedNodes.add(nodeId);
    }
    this.emitSelection();
  }

  selectInRect(worldRect: Rect, additive = false): void {
    const x1 = Math.min(worldRect.x, worldRect.x + worldRect.w);
    const y1 = Math.min(worldRect.y, worldRect.y + worldRect.h);
    const x2 = Math.max(worldRect.x, worldRect.x + worldRect.w);
    const y2 = Math.max(worldRect.y, worldRect.y + worldRect.h);

    if (!additive) {
      this.selectedNodes.clear();
      this.selectedEdges.clear();
    }
    for (const node of this.nodes.values()) {
      if (node.data?.['isDiagramFrame'] === true) continue;
      const overlaps =
        node.x + node.w >= x1 && node.x <= x2 && node.y + node.h >= y1 && node.y <= y2;
      if (overlaps) this.selectedNodes.add(node.id);
    }
    this.emitSelection();
  }

  clearSelection(): void {
    if (this.selectedNodes.size === 0 && this.selectedEdges.size === 0) return;
    this.selectedNodes.clear();
    this.selectedEdges.clear();
    this.emitSelection();
  }

  private emitSelection(): void {
    this.emit('selectionChange', this.getSelection());
  }

  // ---- Alignment & Distribution ----

  alignSelected(mode: AlignMode): void {
    const selected = Array.from(this.selectedNodes)
      .map((id) => this.nodes.get(id))
      .filter((n): n is SceneNode => Boolean(n));
    if (selected.length < 2) return;

    const minX = Math.min(...selected.map((n) => n.x));
    const maxX = Math.max(...selected.map((n) => n.x + n.w));
    const minY = Math.min(...selected.map((n) => n.y));
    const maxY = Math.max(...selected.map((n) => n.y + n.h));
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;

    const moves = selected.map((n) => {
      let x = n.x;
      let y = n.y;
      switch (mode) {
        case 'left':
          x = minX;
          break;
        case 'right':
          x = maxX - n.w;
          break;
        case 'top':
          y = minY;
          break;
        case 'bottom':
          y = maxY - n.h;
          break;
        case 'center-h':
          x = this.snap(midX - n.w / 2);
          break;
        case 'center-v':
          y = this.snap(midY - n.h / 2);
          break;
      }
      return { id: n.id, x, y };
    });

    this.dispatchIntent({ type: 'moveNodes', moves });
  }

  distributeSelected(mode: DistributeMode): void {
    const selected = Array.from(this.selectedNodes)
      .map((id) => this.nodes.get(id))
      .filter((n): n is SceneNode => Boolean(n));
    if (selected.length < 3) return;

    if (mode === 'horizontal') {
      selected.sort((a, b) => a.x - b.x);
      const first = selected[0]!;
      const last = selected[selected.length - 1]!;
      const totalWidth = selected.reduce((sum, n) => sum + n.w, 0);
      const span = last.x + last.w - first.x;
      const gap = (span - totalWidth) / (selected.length - 1);
      let cursor = first.x;
      const moves = selected.map((n) => {
        const pos = { id: n.id, x: this.snap(cursor), y: n.y };
        cursor += n.w + gap;
        return pos;
      });
      this.dispatchIntent({ type: 'moveNodes', moves });
    } else {
      selected.sort((a, b) => a.y - b.y);
      const first = selected[0]!;
      const last = selected[selected.length - 1]!;
      const totalHeight = selected.reduce((sum, n) => sum + n.h, 0);
      const span = last.y + last.h - first.y;
      const gap = (span - totalHeight) / (selected.length - 1);
      let cursor = first.y;
      const moves = selected.map((n) => {
        const pos = { id: n.id, x: n.x, y: this.snap(cursor) };
        cursor += n.h + gap;
        return pos;
      });
      this.dispatchIntent({ type: 'moveNodes', moves });
    }
  }

  // ---- Highlighting & Search Helpers ----

  private buildMergedHighlights(): Map<HighlightChannel, Set<string>> {
    const merged = new Map<HighlightChannel, Set<string>>();
    for (const [ch, ids] of this.highlights) {
      merged.set(ch, new Set(ids));
    }
    for (const [ch, ids] of this.transientHighlights) {
      const existing = merged.get(ch);
      if (existing) {
        for (const id of ids) existing.add(id);
      } else {
        merged.set(ch, new Set(ids));
      }
    }
    return merged;
  }

  setHighlights(channel: HighlightChannel, ids: Iterable<string>): void {
    this.highlights.set(channel, new Set(ids));
    this.emit('highlightChange', this.buildMergedHighlights());
  }

  clearHighlights(channel?: HighlightChannel): void {
    if (channel) {
      this.highlights.delete(channel);
    } else {
      this.highlights.clear();
    }
    this.emit('highlightChange', this.buildMergedHighlights());
  }

  /**
   * Sets transient entity-to-channel highlights (e.g. hover cascade previews or temporary
   * conflict borders) without disturbing persistent `search-match` or `valid-target` sets.
   */
  setTransientHighlights(map: Readonly<Record<string, HighlightChannel>>): void {
    this.transientHighlights.clear();
    for (const [id, channel] of Object.entries(map)) {
      let set = this.transientHighlights.get(channel);
      if (!set) {
        set = new Set();
        this.transientHighlights.set(channel, set);
      }
      set.add(id);
    }
    this.emit('highlightChange', this.buildMergedHighlights());
  }

  clearTransientHighlights(): void {
    if (this.transientHighlights.size === 0) return;
    this.transientHighlights.clear();
    this.emit('highlightChange', this.buildMergedHighlights());
  }

  getHighlights(channel: HighlightChannel): ReadonlySet<string> {
    const persistent = this.highlights.get(channel);
    const transient = this.transientHighlights.get(channel);
    if (!persistent && !transient) return new Set();
    if (!transient) return persistent!;
    if (!persistent) return transient;
    const out = new Set(persistent);
    for (const id of transient) out.add(id);
    return out;
  }

  getEntityHighlightChannels(id: string): HighlightChannel[] {
    const channels: HighlightChannel[] = [];
    const merged = this.buildMergedHighlights();
    for (const [ch, ids] of merged) {
      if (ids.has(id)) channels.push(ch);
    }
    return channels;
  }

  search(
    query: string,
    customMatcher?: (node: SceneNode, normalizedQuery: string) => boolean,
  ): string[] {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      this.clearHighlights('search-match');
      return [];
    }
    const matches: string[] = [];
    for (const node of this.nodes.values()) {
      const matched = customMatcher
        ? customMatcher(node, trimmed)
        : node.displayName.toLowerCase().includes(trimmed) ||
          node.name.toLowerCase().includes(trimmed) ||
          node.id.toLowerCase().includes(trimmed);
      if (matched) matches.push(node.id);
    }
    this.setHighlights('search-match', matches);
    return matches;
  }

  // ---- Meta-Aware Connection & Reconnection Draft Helpers ----

  getAllCandidateEndpoints(): EndpointRef[] {
    const result: EndpointRef[] = [];
    for (const node of this.nodes.values()) {
      result.push({ nodeId: node.id });
      for (const port of node.ports) {
        if (!port.unused) {
          result.push({ nodeId: node.id, portId: port.id });
        }
      }
    }
    return result;
  }

  beginConnectionDraft(
    source: EndpointRef,
    cursorWorld: Point,
    options?: {
      edgeKind?: string;
      filterTargets?: ConnectionTargetFilter;
    },
  ): ConnectionDraftState {
    const allCandidates = this.getAllCandidateEndpoints();
    const validTargets = options?.filterTargets
      ? options.filterTargets(source, allCandidates, options.edgeKind)
      : allCandidates;
    const validTargetKeys = new Set(validTargets.map(endpointKey));

    this.connectionDraft = {
      mode: 'create',
      source,
      edgeKind: options?.edgeKind,
      cursorWorld,
      validTargetKeys,
      hoveredTarget: null,
      isHoveredTargetValid: false,
    };

    this.setHighlights('valid-target', validTargetKeys);
    this.emit('connectionDraftChange', this.connectionDraft);
    return this.connectionDraft;
  }

  beginReconnectDraft(
    edgeId: string,
    end: 'src' | 'dst',
    cursorWorld: Point,
    filterTargets?: ReconnectionTargetFilter,
  ): ConnectionDraftState | null {
    const edge = this.edges.get(edgeId);
    if (!edge) return null;

    const allCandidates = this.getAllCandidateEndpoints();
    const validTargets = filterTargets
      ? filterTargets(edgeId, end, allCandidates)
      : allCandidates;
    const validTargetKeys = new Set(validTargets.map(endpointKey));

    this.connectionDraft = {
      mode: end === 'src' ? 'reconnect-src' : 'reconnect-dst',
      edgeId,
      source: end === 'src' ? edge.dst : edge.src,
      edgeKind: edge.kind,
      cursorWorld,
      validTargetKeys,
      hoveredTarget: null,
      isHoveredTargetValid: false,
    };

    this.setHighlights('valid-target', validTargetKeys);
    this.emit('connectionDraftChange', this.connectionDraft);
    return this.connectionDraft;
  }

  updateConnectionDraft(cursorWorld: Point, hoveredTarget: EndpointRef | null = null): void {
    if (!this.connectionDraft) return;
    const isValid = hoveredTarget
      ? this.connectionDraft.validTargetKeys.has(endpointKey(hoveredTarget))
      : false;
    this.connectionDraft = {
      ...this.connectionDraft,
      cursorWorld,
      hoveredTarget,
      isHoveredTargetValid: isValid,
    };
    this.emit('connectionDraftChange', this.connectionDraft);
  }

  commitConnectionDraft(target: EndpointRef, connectionTypeId?: string): boolean {
    const draft = this.connectionDraft;
    if (!draft) return false;
    const isValid = draft.validTargetKeys.has(endpointKey(target));
    this.cancelConnectionDraft();
    if (!isValid) return false;

    if (draft.mode === 'create') {
      this.dispatchIntent({
        type: 'createEdge',
        src: draft.source,
        dst: target,
        edgeKind: draft.edgeKind,
        connectionTypeId,
      });
    } else if (draft.edgeId) {
      this.dispatchIntent({
        type: 'reconnectEdge',
        edgeId: draft.edgeId,
        end: draft.mode === 'reconnect-src' ? 'src' : 'dst',
        newEndpoint: target,
      });
    }
    return true;
  }

  cancelConnectionDraft(): void {
    if (!this.connectionDraft) return;
    this.connectionDraft = null;
    this.clearHighlights('valid-target');
    this.emit('connectionDraftChange', null);
  }

  getConnectionDraft(): ConnectionDraftState | null {
    return this.connectionDraft;
  }

  // ---- External Cross-Widget Drag & Drop Helper ----

  evaluateExternalDrop(
    payload: WebGmeDragPayload,
    target: DropTarget,
    queryDropActions: DropQueryHandler,
  ): ActiveDropFeedback {
    const actions = this.readOnly ? [] : queryDropActions(payload, target);
    this.dropFeedback = {
      target,
      payload,
      actions,
      accepted: actions.length > 0,
    };
    this.emit('dropFeedbackChange', this.dropFeedback);
    return this.dropFeedback;
  }

  clearExternalDropFeedback(): void {
    if (!this.dropFeedback) return;
    this.dropFeedback = null;
    this.emit('dropFeedbackChange', null);
  }

  getExternalDropFeedback(): ActiveDropFeedback | null {
    return this.dropFeedback;
  }

  // ---- Intent Dispatch ----

  dispatchIntent(intent: DiagramIntent): void {
    if (
      this.readOnly &&
      intent.type !== 'openNode' &&
      intent.type !== 'selectTab' &&
      // The merge view is read-only, and its badges still navigate.
      !(intent.type === 'nodeAction' && intent.action.startsWith('diff:'))
    ) {
      return;
    }
    this.emit('intent', intent);
  }
}

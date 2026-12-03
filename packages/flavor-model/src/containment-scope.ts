import {
  endpointKey,
  type CardinalSide,
  type ConnectionTypeChoice,
  type DiagramIntent,
  type DropActionDescriptor,
  type DropTarget,
  type EdgeLineType,
  type EdgeMarkerType,
  type EdgeStyle,
  type EndpointRef,
  type Point,
  type PortChildInput,
  type PortLayoutRules,
  type SceneEdge,
  type SceneNode,
  type TabDescriptor,
  type WebGmeDragPayload,
} from '@webgme-viz/diagram-core';
import {
  createDefaultShapeResolver,
  createNodeRenderContextFromSceneNode,
  resolveShapeAndPorts,
  type ShapeResolver,
} from '@webgme-viz/svg-shapes';
import type {
  GmeClientLike,
  GmeNodeLike,
  INodeScope,
  MoreNodesParams,
  ScopeContext,
  ScopeProjection,
  TerritoryPatterns,
} from '@webgme-viz/visualizer';
import { resolveValidConnectionTypes } from './connection-types.js';

export const ALL_ASPECT_ID = 'All';

export interface ModelClipboardData {
  sourceParentId: string;
  nodeIds: string[];
}

export interface ModelEditorFlavorOptions {
  shapeResolver?: ShapeResolver;
  defaultNodeSize?: { w: number; h: number };
  connectToConnection?: boolean;
  allowRotation?: boolean;
  allowDragCopy?: boolean;
  /** Hide children/ports whose relid starts with any of these prefixes (e.g. `['-s']`) unless `showHiddenInternals` is true. */
  hiddenRelidPrefixes?: readonly string[];
  /** Hide pointers whose name starts with any of these prefixes (e.g. `['t-']`) unless `showHiddenInternals` is true. */
  hiddenPointerPrefixes?: readonly string[];
  /** Hide sets whose name starts with any of these prefixes (e.g. `['t-']`) unless `showHiddenInternals` is true. */
  hiddenSetPrefixes?: readonly string[];
  /** Raw-debug toggle revealing nodes/pointers matching prefix filters (default `false`). */
  showHiddenInternals?: boolean;
  isPortNode?: (node: GmeNodeLike, client: GmeClientLike) => boolean;
  onOpenNode?: (nodeId: string) => void;
  onNodeAction?: (
    nodeId: string,
    action: string,
    payload: unknown,
    client: GmeClientLike,
  ) => void;
}

function readPosition(raw: unknown, fallbackX: number, fallbackY: number): Point {
  if (raw && typeof raw === 'object') {
    const p = raw as { x?: unknown; y?: unknown };
    const x = typeof p.x === 'number' && Number.isFinite(p.x) ? p.x : fallbackX;
    const y = typeof p.y === 'number' && Number.isFinite(p.y) ? p.y : fallbackY;
    return { x, y };
  }
  return { x: fallbackX, y: fallbackY };
}

function resolveMetaTypeName(node: GmeNodeLike, client: GmeClientLike): string {
  const baseId = node.getBaseId?.();
  if (baseId) {
    const base = client.getNode(baseId);
    const baseName = base?.getAttribute('name');
    if (typeof baseName === 'string' && baseName) return baseName;
  }
  const attrMeta = node.getRegistry('metaType');
  if (typeof attrMeta === 'string' && attrMeta) return attrMeta;
  return 'FCO';
}

function formatDisplayFormat(node: GmeNodeLike): string {
  const name = String(node.getAttribute('name') ?? node.getId());
  const fmt = node.getRegistry('DisplayFormat');
  if (typeof fmt !== 'string' || !fmt.trim()) return name;
  return fmt.replace(/\$([a-zA-Z0-9_]+)/g, (_m, attrName: string) => {
    const val = node.getAttribute(attrName);
    return val === undefined || val === null ? '' : String(val);
  });
}

function readCustomPoints(node: GmeNodeLike): Point[] | undefined {
  const lineStyle = node.getRegistry('lineStyle') as Record<string, unknown> | undefined;
  const raw =
    (Array.isArray(lineStyle?.['customPoints']) ? lineStyle['customPoints'] : undefined) ??
    (Array.isArray(node.getRegistry('LINE_CUSTOM_POINTS'))
      ? node.getRegistry('LINE_CUSTOM_POINTS')
      : undefined);

  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const pts: Point[] = [];
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      const x = Number(item[0]);
      const y = Number(item[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
    } else if (item && typeof item === 'object') {
      const o = item as { x?: unknown; y?: unknown };
      const x = Number(o.x);
      const y = Number(o.y);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
    }
  }
  return pts.length > 0 ? pts : undefined;
}

function readEdgeStyle(node: GmeNodeLike): EdgeStyle {
  const raw = (node.getRegistry('lineStyle') as Record<string, unknown> | undefined) ?? {};
  const style: EdgeStyle = {
    color: (raw['color'] as string | undefined) ?? (node.getRegistry('color') as string | undefined),
    width: typeof raw['width'] === 'number' ? raw['width'] : undefined,
    dashArray: (raw['pattern'] as string | undefined) ?? (raw['dashArray'] as string | undefined),
    lineType: (raw['type'] as EdgeLineType | undefined) ?? (raw['lineType'] as EdgeLineType | undefined) ?? 'orthogonal',
    startMarker: (raw['startArrow'] as EdgeMarkerType | undefined) ?? (raw['startMarker'] as EdgeMarkerType | undefined),
    endMarker:
      (raw['endArrow'] as EdgeMarkerType | undefined) ??
      (raw['endMarker'] as EdgeMarkerType | undefined) ??
      'arrow-classic',
    jumpCrossings: raw['jumpCrossings'] !== false,
  };
  return style;
}

function readNodeAttributes(node: GmeNodeLike): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  const names = node.getAttributeNames?.() ?? ['name'];
  for (const k of names) {
    attrs[k] = node.getAttribute(k);
  }
  return attrs;
}

function readNodeRegistry(node: GmeNodeLike): Record<string, unknown> {
  const reg: Record<string, unknown> = {};
  const names = node.getRegistryNames?.() ?? [];
  for (const k of names) {
    reg[k] = node.getRegistry(k);
  }
  return reg;
}

function matchesAnyPrefix(name: string, prefixes: readonly string[]): boolean {
  return prefixes.some((p) => p.length > 0 && name.startsWith(p));
}

function matchesRelidPrefix(nodeId: string, prefixes: readonly string[]): boolean {
  if (prefixes.length === 0 || !nodeId) return false;
  const idx = nodeId.lastIndexOf('/');
  const relid = idx >= 0 ? nodeId.slice(idx + 1) : nodeId;
  return matchesAnyPrefix(relid, prefixes);
}

function readNodePointers(
  node: GmeNodeLike,
  hiddenPointerPrefixes: readonly string[] = [],
): Record<string, string | null> {
  const pointers: Record<string, string | null> = {};
  const names = node.getPointerNames?.() ?? [];
  for (const k of names) {
    if (matchesAnyPrefix(k, hiddenPointerPrefixes)) continue;
    pointers[k] = node.getPointerId?.(k) ?? null;
  }
  return pointers;
}

function defaultIsPortNode(node: GmeNodeLike, client: GmeClientLike): boolean {
  if (node.getRegistry('isPort') === true) return true;
  const metaName = resolveMetaTypeName(node, client);
  return metaName.toLowerCase().includes('port');
}

function withTransaction(client: GmeClientLike, msg: string, fn: () => void): void {
  client.startTransaction?.(msg);
  try {
    fn();
  } finally {
    client.completeTransaction?.(msg);
  }
}

/**
 * WebGME ModelEditor `INodeScope`:
 * - 1-stage containment & aspect territory resolution (`children: 2` so ports load with boxes)
 * - Projects box nodes, fixed/dynamic SVG ports via `@webgme-viz/svg-shapes`,
 *   connection nodes, connection-to-connection edges, `LINE_CUSTOM_POINTS`, and Aspect tabs
 * - Translates all canvas intents back into atomic WebGME client transactions
 * - Provides meta-aware connection/reconnection validation, cross-widget DnD,
 *   search, guardrails, and clipboard copy/paste
 */
export class ContainmentScope implements INodeScope {
  public readonly id = 'webgme-model-containment';
  public readonly shapeResolver: ShapeResolver;

  private readonly defaultSize: { w: number; h: number };
  private readonly connectToConnection: boolean;
  private readonly allowRotation: boolean;
  private readonly allowDragCopy: boolean;
  private readonly isPortNodeFn: (node: GmeNodeLike, client: GmeClientLike) => boolean;
  private readonly hiddenRelidPrefixes: readonly string[];
  private readonly hiddenPointerPrefixes: readonly string[];
  private readonly hiddenSetPrefixes: readonly string[];
  private showHiddenInternals: boolean;
  private readonly onOpenNode?: (nodeId: string) => void;
  private readonly onNodeAction?: ModelEditorFlavorOptions['onNodeAction'];
  private clipboard: ModelClipboardData | null = null;

  constructor(options: ModelEditorFlavorOptions = {}) {
    this.shapeResolver = options.shapeResolver ?? createDefaultShapeResolver({ mode: 'model-first' });
    this.defaultSize = options.defaultNodeSize ?? { w: 140, h: 72 };
    this.connectToConnection = options.connectToConnection ?? true;
    this.allowRotation = options.allowRotation ?? true;
    this.allowDragCopy = options.allowDragCopy ?? true;
    this.isPortNodeFn = options.isPortNode ?? defaultIsPortNode;
    this.hiddenRelidPrefixes = options.hiddenRelidPrefixes ?? [];
    this.hiddenPointerPrefixes = options.hiddenPointerPrefixes ?? [];
    this.hiddenSetPrefixes = options.hiddenSetPrefixes ?? [];
    this.showHiddenInternals = options.showHiddenInternals ?? false;
    this.onOpenNode = options.onOpenNode;
    this.onNodeAction = options.onNodeAction;
  }

  getShowHiddenInternals(): boolean {
    return this.showHiddenInternals;
  }

  setShowHiddenInternals(show: boolean): void {
    this.showHiddenInternals = Boolean(show);
  }

  getHiddenRelidPrefixes(): readonly string[] {
    return this.hiddenRelidPrefixes;
  }

  getHiddenPointerPrefixes(): readonly string[] {
    return this.hiddenPointerPrefixes;
  }

  getHiddenSetPrefixes(): readonly string[] {
    return this.hiddenSetPrefixes;
  }

  resolvePatterns(ctx: ScopeContext, client: GmeClientLike): TerritoryPatterns {
    if (!ctx.activeObjectId) return {};
    if (ctx.activeTabId && ctx.activeTabId !== ALL_ASPECT_ID && client.getAspectTerritoryPattern) {
      const aspectRule = client.getAspectTerritoryPattern(ctx.activeObjectId, ctx.activeTabId);
      return {
        [ctx.activeObjectId]: {
          ...aspectRule,
          children: Math.max(2, aspectRule.children ?? 0),
        },
      };
    }
    return { [ctx.activeObjectId]: { children: 2 } };
  }

  private isReadOnly(ctx: ScopeContext, client: GmeClientLike): boolean {
    if (client.isProjectReadOnly?.() || client.isCommitReadOnly?.()) return true;
    if (!ctx.activeObjectId) return false;
    const active = client.getNode(ctx.activeObjectId);
    return Boolean(active?.isLibraryRoot?.() || active?.isLibraryElement?.());
  }

  project(
    ctx: ScopeContext,
    client: GmeClientLike,
    loadedIds: ReadonlySet<string>,
  ): ScopeProjection {
    if (!ctx.activeObjectId) {
      return { nodes: [], edges: [], tabs: [{ id: ALL_ASPECT_ID, title: 'All' }], activeTabId: ALL_ASPECT_ID };
    }

    const activeNode = client.getNode(ctx.activeObjectId);
    if (!activeNode) {
      return { nodes: [], edges: [], readOnly: this.isReadOnly(ctx, client) };
    }

    const readOnly = this.isReadOnly(ctx, client);
    const validAspects = activeNode.getValidAspectNames?.() ?? [];
    const tabs: TabDescriptor[] = [
      { id: ALL_ASPECT_ID, title: 'All', order: 0 },
      ...validAspects.map((name, idx) => ({ id: name, title: name, order: idx + 1 })),
    ];
    const activeTabId =
      ctx.activeTabId && tabs.some((t) => t.id === ctx.activeTabId)
        ? ctx.activeTabId
        : ALL_ASPECT_ID;

    const aspectMembers =
      activeTabId !== ALL_ASPECT_ID
        ? new Set(activeNode.getMemberIds?.(activeTabId) ?? [])
        : null;

    const relidPrefixes = this.showHiddenInternals ? [] : this.hiddenRelidPrefixes;
    const pointerPrefixes = this.showHiddenInternals ? [] : this.hiddenPointerPrefixes;

    const directChildren: GmeNodeLike[] = [];
    for (const cid of activeNode.getChildrenIds()) {
      if (matchesRelidPrefix(cid, relidPrefixes)) continue;
      if (!loadedIds.has(cid)) continue;
      const child = client.getNode(cid);
      if (child) directChildren.push(child);
    }

    // Separate connection nodes vs box nodes
    const connectionNodes: GmeNodeLike[] = [];
    const boxNodesRaw: GmeNodeLike[] = [];

    for (const child of directChildren) {
      const srcId = child.getPointerId?.('src') ?? null;
      const dstId = child.getPointerId?.('dst') ?? null;
      const isConn = Boolean(child.isConnection?.()) || (srcId !== null && dstId !== null);
      if (isConn && srcId && dstId) {
        connectionNodes.push(child);
      } else {
        if (aspectMembers && !aspectMembers.has(child.getId())) continue;
        boxNodesRaw.push(child);
      }
    }

    const nodes: SceneNode[] = [];
    const boxById = new Map<string, SceneNode>();
    const portOwnerById = new Map<string, string>();

    for (let idx = 0; idx < boxNodesRaw.length; idx++) {
      const gmeNode = boxNodesRaw[idx]!;
      const nodeId = gmeNode.getId();
      const rawPos =
        (activeTabId !== ALL_ASPECT_ID
          ? activeNode.getMemberRegistry?.(activeTabId, nodeId, 'position')
          : undefined) ?? gmeNode.getRegistry('position');
      const pos = readPosition(rawPos, 60 + (idx % 4) * 200, 60 + Math.floor(idx / 4) * 140);

      const rotationRaw = gmeNode.getRegistry('rotation');
      const rotation = typeof rotationRaw === 'number' ? rotationRaw : undefined;
      const color = gmeNode.getRegistry('color') as string | undefined;
      const borderColor = gmeNode.getRegistry('borderColor') as string | undefined;
      const textColor = gmeNode.getRegistry('textColor') as string | undefined;
      const svgIcon = gmeNode.getRegistry('SVGIcon') as string | undefined;
      const rules = gmeNode.getRegistry('PortLayoutRules') as PortLayoutRules | undefined;
      const displayName = formatDisplayFormat(gmeNode);
      const name = String(gmeNode.getAttribute('name') ?? nodeId);

      // Collect port children
      const portChildren: PortChildInput[] = [];
      for (const grandChildId of gmeNode.getChildrenIds()) {
        if (matchesRelidPrefix(grandChildId, relidPrefixes)) continue;
        if (!loadedIds.has(grandChildId)) continue;
        const gc = client.getNode(grandChildId);
        if (!gc || !this.isPortNodeFn(gc, client)) continue;
        const legacyPosRaw = gc.getRegistry('position');
        const legacyPos = legacyPosRaw ? readPosition(legacyPosRaw, 0, 0) : undefined;
        portChildren.push({
          id: gc.getId(),
          name: String(gc.getAttribute('name') ?? gc.getId()),
          displayName: formatDisplayFormat(gc),
          metaType: resolveMetaTypeName(gc, client),
          attributes: readNodeAttributes(gc),
          portSlot: gc.getRegistry('PortSlot') as string | undefined,
          portArea: gc.getRegistry('PortArea') as string | undefined,
          legacyOrientation: gc.getRegistry('PortOrientation') as CardinalSide | undefined,
          legacyPosition: legacyPos,
          svgIcon: gc.getRegistry('SVGIcon') as string | undefined,
        });
      }

      const sceneNode: SceneNode = {
        id: nodeId,
        name,
        displayName,
        x: pos.x,
        y: pos.y,
        w: this.defaultSize.w,
        h: this.defaultSize.h,
        rotation,
        metaType: resolveMetaTypeName(gmeNode, client),
        isAbstract: Boolean(gmeNode.isAbstract?.() || gmeNode.getRegistry('isAbstract') === true),
        isConnectionType: Boolean(gmeNode.isConnection?.()),
        isReplaceable: gmeNode.getRegistry('isReplaceable') === true,
        color,
        borderColor,
        textColor,
        svgTemplate: svgIcon,
        ports: [],
        data: {
          attributes: readNodeAttributes(gmeNode),
          registry: readNodeRegistry(gmeNode),
          pointers: readNodePointers(gmeNode, pointerPrefixes),
        },
      };

      const renderCtx = createNodeRenderContextFromSceneNode(sceneNode);
      const resolvedShape = this.shapeResolver.resolveSync(renderCtx, sceneNode);
      if (resolvedShape) {
        const solved = resolveShapeAndPorts({
          template: resolvedShape.template,
          ctx: renderCtx,
          children: portChildren,
          rules,
        });
        sceneNode.w = solved.size.w;
        sceneNode.h = solved.size.h;
        sceneNode.ports = solved.portResult.ports;
        if (solved.overflowBadges.length > 0) {
          sceneNode.data = {
            ...sceneNode.data,
            portOverflowBadges: solved.overflowBadges,
          };
        }
      }

      for (const p of sceneNode.ports) {
        if (!p.unused) portOwnerById.set(p.id, nodeId);
      }

      boxById.set(nodeId, sceneNode);
      nodes.push(sceneNode);
    }

    // Pass 1: Identify all valid connection nodes & which ones are referenced by other connections
    const connById = new Map<string, GmeNodeLike>();
    for (const c of connectionNodes) connById.set(c.getId(), c);

    const resolveEndpoint = (targetId: string): EndpointRef | null => {
      if (boxById.has(targetId)) return { nodeId: targetId };
      const ownerId = portOwnerById.get(targetId);
      if (ownerId) return { nodeId: ownerId, portId: targetId };
      if (this.connectToConnection && connById.has(targetId)) {
        return { nodeId: targetId };
      }
      return null;
    };

    const endpointCenter = (ref: EndpointRef): Point | null => {
      const box = boxById.get(ref.nodeId);
      if (!box) return null;
      if (ref.portId) {
        const p = box.ports.find((x) => x.id === ref.portId);
        if (p) return { x: box.x + p.localX, y: box.y + p.localY };
      }
      return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    };

    const referencedConnIds = new Set<string>();
    const validConnections: Array<{ gmeNode: GmeNodeLike; src: EndpointRef; dst: EndpointRef }> = [];

    for (const conn of connectionNodes) {
      const srcId = conn.getPointerId?.('src');
      const dstId = conn.getPointerId?.('dst');
      if (!srcId || !dstId) continue;
      const src = resolveEndpoint(srcId);
      const dst = resolveEndpoint(dstId);
      if (!src || !dst) continue;
      if (connById.has(src.nodeId)) referencedConnIds.add(src.nodeId);
      if (connById.has(dst.nodeId)) referencedConnIds.add(dst.nodeId);
      validConnections.push({ gmeNode: conn, src, dst });
    }

    // Pass 2: Synthesize lightweight midpoint junction nodes for connection-to-connection targets
    for (const targetConnId of referencedConnIds) {
      const targetEntry = validConnections.find((c) => c.gmeNode.getId() === targetConnId);
      if (!targetEntry) continue;
      const p1 = endpointCenter(targetEntry.src) ?? { x: 100, y: 100 };
      const p2 = endpointCenter(targetEntry.dst) ?? { x: 200, y: 100 };
      const midX = Math.round((p1.x + p2.x) / 2);
      const midY = Math.round((p1.y + p2.y) / 2);
      const junctionNode: SceneNode = {
        id: targetConnId,
        name: String(targetEntry.gmeNode.getAttribute('name') ?? targetConnId),
        displayName: '',
        x: midX - 5,
        y: midY - 5,
        w: 10,
        h: 10,
        svgTemplate:
          '<svg viewBox="0 0 10 10" width="10" height="10" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="5" r="4" fill="#334155" /></svg>',
        ports: [],
        data: { virtualConnectionJunction: true },
      };
      nodes.push(junctionNode);
      boxById.set(targetConnId, junctionNode);
    }

    const edges: SceneEdge[] = validConnections.map(({ gmeNode, src, dst }) => {
      const name = gmeNode.getAttribute('name');
      const srcText = gmeNode.getAttribute('srcText');
      const dstText = gmeNode.getAttribute('dstText');
      return {
        id: gmeNode.getId(),
        kind: resolveMetaTypeName(gmeNode, client),
        src,
        dst,
        style: readEdgeStyle(gmeNode),
        waypoints: readCustomPoints(gmeNode),
        labels: {
          name: typeof name === 'string' && name ? name : undefined,
          srcText: typeof srcText === 'string' && srcText ? srcText : undefined,
          dstText: typeof dstText === 'string' && dstText ? dstText : undefined,
          editableName: !readOnly,
        },
        reconnectable: !readOnly,
        editable: !readOnly,
      };
    });

    return {
      nodes,
      edges,
      tabs,
      activeTabId,
      readOnly,
    };
  }

  applyIntent(intent: DiagramIntent, ctx: ScopeContext, client: GmeClientLike): void {
    if (intent.type === 'openNode') {
      this.onOpenNode?.(intent.nodeId);
      return;
    }
    if (intent.type === 'selectTab') {
      return;
    }
    if (this.isReadOnly(ctx, client)) return;

    const activeId = ctx.activeObjectId;
    const isAspect = Boolean(ctx.activeTabId && ctx.activeTabId !== ALL_ASPECT_ID);

    switch (intent.type) {
      case 'moveNodes': {
        if (intent.moves.length === 0) return;
        withTransaction(client, 'Move nodes', () => {
          for (const m of intent.moves) {
            const pos = { x: Math.round(m.x), y: Math.round(m.y) };
            if (isAspect && activeId && client.setMemberRegistry) {
              client.setMemberRegistry(activeId, m.id, ctx.activeTabId!, 'position', pos);
            } else {
              client.setRegistry?.(m.id, 'position', pos);
            }
          }
        });
        break;
      }

      case 'rotateNodes': {
        if (!this.allowRotation || intent.ids.length === 0) return;
        withTransaction(client, 'Rotate nodes', () => {
          for (const id of intent.ids) {
            const curr = Number(client.getNode(id)?.getRegistry('rotation') ?? 0);
            const next = (((curr + intent.deltaDeg) % 360) + 360) % 360;
            client.setRegistry?.(id, 'rotation', next);
          }
        });
        break;
      }

      case 'deleteSelection': {
        const ids = [...intent.nodeIds, ...intent.edgeIds];
        if (ids.length === 0) return;
        withTransaction(client, 'Delete selection', () => {
          if (client.deleteNodes) {
            client.deleteNodes(ids);
          } else {
            for (const id of ids) client.deleteNode?.(id);
          }
        });
        break;
      }

      case 'createEdge': {
        if (!activeId) return;
        const srcTarget = intent.src.portId ?? intent.src.nodeId;
        const dstTarget = intent.dst.portId ?? intent.dst.nodeId;
        const baseId =
          intent.connectionTypeId ??
          this.getPossibleConnectionTypes(intent.src, intent.dst, ctx, client)[0]?.metaTypeId;
        if (!baseId) return;

        withTransaction(client, 'Create connection', () => {
          const newId = client.createNode?.({ parentId: activeId, baseId });
          if (newId) {
            client.setPointer?.(newId, 'src', srcTarget);
            client.setPointer?.(newId, 'dst', dstTarget);
          }
        });
        break;
      }

      case 'reconnectEdge': {
        const targetId = intent.newEndpoint.portId ?? intent.newEndpoint.nodeId;
        withTransaction(client, `Reconnect ${intent.end}`, () => {
          client.setPointer?.(intent.edgeId, intent.end, targetId);
        });
        break;
      }

      case 'updateWaypoints': {
        const existing =
          (client.getNode(intent.edgeId)?.getRegistry('lineStyle') as Record<string, unknown> | undefined) ??
          {};
        const customPoints = intent.waypoints.map((p) => [Math.round(p.x), Math.round(p.y)]);
        withTransaction(client, 'Update connection waypoints', () => {
          client.setRegistry?.(intent.edgeId, 'lineStyle', {
            ...existing,
            customPoints,
          });
        });
        break;
      }

      case 'editNodeLabel': {
        withTransaction(client, 'Rename node', () => {
          client.setAttribute?.(intent.nodeId, 'name', intent.newValue);
        });
        break;
      }

      case 'editEdgeLabel': {
        const attrName = intent.field === 'name' ? 'name' : intent.field;
        withTransaction(client, 'Edit connection label', () => {
          client.setAttribute?.(intent.edgeId, attrName, intent.newValue);
        });
        break;
      }

      case 'nodeAction': {
        if (intent.action === 'toggle-replaceable') {
          const curr = client.getNode(intent.nodeId)?.getRegistry('isReplaceable') === true;
          withTransaction(client, 'Toggle replaceable', () => {
            client.setRegistry?.(intent.nodeId, 'isReplaceable', !curr);
          });
        } else {
          this.onNodeAction?.(intent.nodeId, intent.action, intent.payload, client);
        }
        break;
      }
    }
  }

  // ---- Meta-Aware Interactive Helpers ----

  getPossibleConnectionTypes(
    source: EndpointRef,
    target: EndpointRef,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): ConnectionTypeChoice[] {
    if (!ctx.activeObjectId) return [];
    const srcId = source.portId ?? source.nodeId;
    const dstId = target.portId ?? target.nodeId;
    if (srcId === dstId) return [];

    const typeIds = resolveValidConnectionTypes(client, srcId, dstId, ctx.activeObjectId);
    return typeIds.map((metaId) => {
      const metaNode = client.getNode(metaId);
      const label = String(metaNode?.getAttribute('name') ?? metaId);
      return {
        id: metaId,
        label,
        metaTypeId: metaId,
        edgeKind: label,
      };
    });
  }

  filterValidConnectionTargets(
    source: EndpointRef,
    candidates: EndpointRef[],
    ctx: ScopeContext,
    client: GmeClientLike,
  ): EndpointRef[] {
    const srcKey = endpointKey(source);
    return candidates.filter((cand) => {
      if (endpointKey(cand) === srcKey) return false;
      return this.getPossibleConnectionTypes(source, cand, ctx, client).length > 0;
    });
  }

  filterValidReconnectionTargets(
    edgeId: string,
    end: 'src' | 'dst',
    candidates: EndpointRef[],
    ctx: ScopeContext,
    client: GmeClientLike,
  ): EndpointRef[] {
    const edgeNode = client.getNode(edgeId);
    if (!edgeNode) return [];
    const otherEnd = end === 'src' ? 'dst' : 'src';
    const otherTargetId = edgeNode.getPointerId?.(otherEnd);
    if (!otherTargetId) return [];

    const otherRef: EndpointRef = { nodeId: otherTargetId };
    return candidates.filter((cand) => {
      const pair = end === 'src' ? [cand, otherRef] : [otherRef, cand];
      return this.getPossibleConnectionTypes(pair[0]!, pair[1]!, ctx, client).length > 0;
    });
  }

  queryDropActions(
    payload: WebGmeDragPayload,
    target: DropTarget,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): DropActionDescriptor[] {
    if (this.isReadOnly(ctx, client) || !ctx.activeObjectId || payload.items.length === 0) {
      return [];
    }

    const actions: DropActionDescriptor[] = [];
    const activeNode = client.getNode(ctx.activeObjectId);

    if (target.kind === 'canvas') {
      const validChildren = new Set(activeNode?.getValidChildrenTypes?.() ?? []);
      const canCreate =
        validChildren.size === 0 ||
        payload.items.every((id) => {
          if (validChildren.has(id)) return true;
          const n = client.getNode(id);
          return Array.from(validChildren).some((vt) => n?.isTypeOf?.(vt));
        });

      if (canCreate) {
        if (payload.effects.includes('DRAG_CREATE_INSTANCE')) {
          actions.push({
            id: 'create-instance',
            effect: 'DRAG_CREATE_INSTANCE',
            label: 'Create instance here',
          });
        }
        if (payload.effects.includes('DRAG_COPY') && this.allowDragCopy) {
          actions.push({
            id: 'copy-here',
            effect: 'DRAG_COPY',
            label: 'Copy here',
          });
        }
        if (payload.effects.includes('DRAG_MOVE')) {
          actions.push({
            id: 'move-here',
            effect: 'DRAG_MOVE',
            label: 'Move here',
          });
        }
      }
      return actions;
    }

    // Target is an existing node on canvas: pointer / set / replaceable drops
    const targetNode = client.getNode(target.nodeId);
    if (!targetNode) return [];

    if (payload.effects.includes('DRAG_CREATE_POINTER') && payload.items.length === 1) {
      const ptrNames = (targetNode.getPointerNames?.() ?? []).filter(
        (p) => p !== 'base' && p !== 'src' && p !== 'dst',
      );
      for (const ptrName of ptrNames) {
        actions.push({
          id: `ptr:${ptrName}`,
          effect: 'DRAG_CREATE_POINTER',
          label: `Set pointer '${ptrName}'`,
          meta: { pointerName: ptrName },
        });
      }
    }

    if (payload.effects.includes('DRAG_ADD_MEMBER')) {
      const setNames = targetNode.getSetNames?.() ?? [];
      for (const setName of setNames) {
        actions.push({
          id: `set:${setName}`,
          effect: 'DRAG_ADD_MEMBER',
          label: `Add to set '${setName}'`,
          meta: { setName },
        });
      }
    }

    if (payload.effects.includes('DRAG_SET_REPLACEABLE')) {
      actions.push({
        id: 'set-replaceable',
        effect: 'DRAG_SET_REPLACEABLE',
        label: 'Mark replaceable',
      });
    }

    return actions;
  }

  executeDropAction(
    action: DropActionDescriptor,
    payload: WebGmeDragPayload,
    target: DropTarget,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): void {
    if (this.isReadOnly(ctx, client) || !ctx.activeObjectId || payload.items.length === 0) return;

    const activeId = ctx.activeObjectId;
    const basePos = { x: Math.round(target.worldPos.x), y: Math.round(target.worldPos.y) };

    if (action.effect === 'DRAG_CREATE_INSTANCE') {
      withTransaction(client, 'Create dropped instances', () => {
        payload.items.forEach((baseId, idx) => {
          const pos = { x: basePos.x + idx * 24, y: basePos.y + idx * 24 };
          const createdId = client.createNode?.({ parentId: activeId, baseId, position: pos });
          if (createdId) {
            client.setRegistry?.(createdId, 'position', pos);
          }
        });
      });
    } else if (action.effect === 'DRAG_COPY') {
      const params: MoreNodesParams = { parentId: activeId };
      payload.items.forEach((id, idx) => {
        params[id] = {
          registry: { position: { x: basePos.x + idx * 24, y: basePos.y + idx * 24 } },
        };
      });
      withTransaction(client, 'Copy dropped nodes', () => {
        client.copyMoreNodes?.(params);
      });
    } else if (action.effect === 'DRAG_MOVE') {
      const params: MoreNodesParams = { parentId: activeId };
      payload.items.forEach((id, idx) => {
        params[id] = {
          registry: { position: { x: basePos.x + idx * 24, y: basePos.y + idx * 24 } },
        };
      });
      withTransaction(client, 'Move dropped nodes', () => {
        client.moveMoreNodes?.(params);
      });
    } else if (action.effect === 'DRAG_CREATE_POINTER' && target.kind === 'node') {
      const ptrName = String(action.meta?.['pointerName'] ?? 'ref');
      withTransaction(client, `Set pointer ${ptrName}`, () => {
        client.setPointer?.(target.nodeId, ptrName, payload.items[0]!);
      });
    } else if (action.effect === 'DRAG_ADD_MEMBER' && target.kind === 'node') {
      const setName = String(action.meta?.['setName'] ?? 'members');
      withTransaction(client, `Add members to ${setName}`, () => {
        for (const itemId of payload.items) {
          client.addMember?.(target.nodeId, itemId, setName);
        }
      });
    } else if (action.effect === 'DRAG_SET_REPLACEABLE' && target.kind === 'node') {
      withTransaction(client, 'Set replaceable', () => {
        client.setRegistry?.(target.nodeId, 'isReplaceable', true);
      });
    }
  }

  canDragNode(nodeId: string, ctx: ScopeContext, client: GmeClientLike): boolean {
    if (this.isReadOnly(ctx, client)) return false;
    const n = client.getNode(nodeId);
    return !n?.isLibraryElement?.();
  }

  canCopyNode(_nodeId: string, ctx: ScopeContext, client: GmeClientLike): boolean {
    return this.allowDragCopy && !this.isReadOnly(ctx, client);
  }

  canCopyEdge(_edgeId: string, ctx: ScopeContext, client: GmeClientLike): boolean {
    return this.allowDragCopy && !this.isReadOnly(ctx, client);
  }

  searchNode(node: SceneNode, normalizedQuery: string): boolean {
    if (
      node.displayName.toLowerCase().includes(normalizedQuery) ||
      node.name.toLowerCase().includes(normalizedQuery) ||
      (node.metaType?.toLowerCase().includes(normalizedQuery) ?? false)
    ) {
      return true;
    }
    return node.ports.some(
      (p) =>
        p.name.toLowerCase().includes(normalizedQuery) ||
        (p.displayName?.toLowerCase().includes(normalizedQuery) ?? false),
    );
  }

  // ---- Clipboard Support ----

  copySelection(nodeIds: string[], edgeIds: string[], ctx: ScopeContext): ModelClipboardData | null {
    const ids = [...nodeIds, ...edgeIds];
    if (!ctx.activeObjectId || ids.length === 0) return null;
    this.clipboard = { sourceParentId: ctx.activeObjectId, nodeIds: ids };
    return this.clipboard;
  }

  getClipboard(): ModelClipboardData | null {
    return this.clipboard;
  }

  pasteSelection(
    ctx: ScopeContext,
    client: GmeClientLike,
    offset: Point = { x: 30, y: 30 },
  ): string[] {
    if (!this.clipboard || !ctx.activeObjectId || this.isReadOnly(ctx, client)) return [];
    const params: MoreNodesParams = { parentId: ctx.activeObjectId };
    for (const id of this.clipboard.nodeIds) {
      const orig = readPosition(client.getNode(id)?.getRegistry('position'), 60, 60);
      params[id] = {
        registry: { position: { x: orig.x + offset.x, y: orig.y + offset.y } },
      };
    }
    let createdMap: Record<string, string> | undefined;
    withTransaction(client, 'Paste selection', () => {
      const res = client.copyMoreNodes?.(params);
      if (res) createdMap = res;
    });
    return createdMap ? Object.values(createdMap) : [];
  }
}

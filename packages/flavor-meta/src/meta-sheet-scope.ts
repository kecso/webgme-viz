import {
  SideMask,
  endpointKey,
  portAcceptsEdgeKind,
  type ConnectionTypeChoice,
  type DiagramIntent,
  type DropActionDescriptor,
  type DropTarget,
  type EdgeStyle,
  type EndpointRef,
  type Point,
  type SceneEdge,
  type SceneNode,
  type ScenePort,
  type TabDescriptor,
  type WebGmeDragPayload,
} from '@webgme-viz/diagram-core';
import {
  PRESET_META_CARD,
  PRESET_META_DOC_NOTE,
  createDefaultShapeResolver,
  type ShapeResolver,
} from '@webgme-viz/svg-shapes';
import type {
  GmeClientLike,
  GmeJsonMeta,
  GmeNodeLike,
  INodeScope,
  ScopeContext,
  ScopeProjection,
  TerritoryPatterns,
} from '@webgme-viz/visualizer';
import { wouldCreateCycle } from './consistency.js';

export type MetaRelationKind = 'containment' | 'pointer' | 'set' | 'inheritance' | 'mixin';

export const ALL_META_RELATION_KINDS: readonly MetaRelationKind[] = [
  'containment',
  'pointer',
  'set',
  'inheritance',
  'mixin',
];

export const DEFAULT_META_SHEET_ID = 'MetaAspectSet';

export interface MetaSheetDescriptor {
  SetID: string;
  title: string;
  order: number;
}

export interface MetaEditorFlavorOptions {
  shapeResolver?: ShapeResolver;
  defaultCardWidth?: number;
  initialCreationMode?: MetaRelationKind;
  onOpenNode?: (nodeId: string) => void;
}

const META_EDGE_STYLES: Record<MetaRelationKind, EdgeStyle> = {
  inheritance: {
    color: '#dc2626',
    width: 1.75,
    lineType: 'orthogonal',
    endMarker: 'inheritance',
    jumpCrossings: true,
  },
  mixin: {
    color: '#7c3aed',
    width: 1.5,
    dashArray: '5,3',
    lineType: 'orthogonal',
    endMarker: 'inheritance',
    jumpCrossings: true,
  },
  containment: {
    color: '#0f172a',
    width: 1.5,
    lineType: 'orthogonal',
    startMarker: 'diamond-filled',
    jumpCrossings: true,
  },
  pointer: {
    color: '#2563eb',
    width: 1.5,
    lineType: 'orthogonal',
    endMarker: 'arrow-open',
    jumpCrossings: true,
  },
  set: {
    color: '#0d9488',
    width: 1.5,
    lineType: 'orthogonal',
    startMarker: 'diamond-hollow',
    endMarker: 'arrow-open',
    jumpCrossings: true,
  },
};

export function formatMultiplicity(min?: number, max?: number): string {
  const minVal = min === undefined || min < 0 ? 0 : min;
  const maxStr = max === undefined || max < 0 ? '*' : String(max);
  if (minVal === 0 && maxStr === '*') return '0..*';
  if (String(minVal) === maxStr) return maxStr;
  return `${minVal}..${maxStr}`;
}

export function parseMultiplicity(raw: string): { min: number; max: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === '*') return { min: -1, max: -1 };
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return { min: n, max: n };
  }
  const match = /^(\d+)\s*\.\.\s*(\*|\d+)$/.exec(trimmed);
  if (!match) return null;
  const min = Number(match[1]);
  const max = match[2] === '*' ? -1 : Number(match[2]);
  if (max !== -1 && max < min) return null;
  return { min, max };
}

interface ParsedMetaEdgeId {
  kind: MetaRelationKind;
  srcId: string;
  dstId: string;
  relName?: string;
}

export function encodeMetaEdgeId(
  kind: MetaRelationKind,
  srcId: string,
  dstId: string,
  relName?: string,
): string {
  const enc = (s: string) => encodeURIComponent(s);
  return relName
    ? `meta|${kind}|${enc(srcId)}|${enc(dstId)}|${enc(relName)}`
    : `meta|${kind}|${enc(srcId)}|${enc(dstId)}`;
}

export function decodeMetaEdgeId(edgeId: string): ParsedMetaEdgeId | null {
  const parts = edgeId.split('|');
  if (parts.length < 4 || parts[0] !== 'meta') return null;
  const kind = parts[1] as MetaRelationKind;
  if (!ALL_META_RELATION_KINDS.includes(kind)) return null;
  return {
    kind,
    srcId: decodeURIComponent(parts[2]!),
    dstId: decodeURIComponent(parts[3]!),
    relName: parts[4] ? decodeURIComponent(parts[4]) : undefined,
  };
}

function readSheets(rootNode: GmeNodeLike | null): MetaSheetDescriptor[] {
  const raw = rootNode?.getRegistry('MetaSheets');
  if (Array.isArray(raw) && raw.length > 0) {
    return raw
      .filter((s): s is MetaSheetDescriptor => Boolean(s && typeof (s as MetaSheetDescriptor).SetID === 'string'))
      .map((s, idx) => ({
        SetID: s.SetID,
        title: s.title || s.SetID,
        order: typeof s.order === 'number' ? s.order : idx,
      }))
      .sort((a, b) => a.order - b.order);
  }
  return [{ SetID: DEFAULT_META_SHEET_ID, title: 'META', order: 0 }];
}

function readPosition(raw: unknown, fallbackX: number, fallbackY: number): Point {
  if (raw && typeof raw === 'object') {
    const p = raw as { x?: unknown; y?: unknown };
    return {
      x: typeof p.x === 'number' && Number.isFinite(p.x) ? p.x : fallbackX,
      y: typeof p.y === 'number' && Number.isFinite(p.y) ? p.y : fallbackY,
    };
  }
  return { x: fallbackX, y: fallbackY };
}

function computeMetaCardHeight(
  attrCount: number,
  aspectCount: number,
  constraintCount: number,
): number {
  const headerH = 28;
  const sectionH = 18;
  const rowH = 17;
  return (
    headerH +
    sectionH +
    Math.max(1, attrCount) * rowH +
    (aspectCount > 0 ? sectionH + aspectCount * rowH : 0) +
    (constraintCount > 0 ? sectionH + constraintCount * rowH : 0) +
    8
  );
}

function buildMetaCardPorts(nodeId: string, w: number, h: number): ScenePort[] {
  return [
    {
      id: `${nodeId}::N`,
      ownerNodeId: nodeId,
      name: 'N',
      localX: w / 2,
      localY: 0,
      angleDeg: 270,
      sideMask: SideMask.N,
      kind: 'area',
      slotOrAreaId: 'N',
      acceptEdgeKinds: ['inheritance:src', 'mixin:src', 'containment', 'pointer', 'set'],
      hideLabel: true,
    },
    {
      id: `${nodeId}::S`,
      ownerNodeId: nodeId,
      name: 'S',
      localX: w / 2,
      localY: h,
      angleDeg: 90,
      sideMask: SideMask.S,
      kind: 'area',
      slotOrAreaId: 'S',
      acceptEdgeKinds: ['inheritance:dst', 'mixin:dst', 'containment', 'pointer', 'set'],
      hideLabel: true,
    },
    {
      id: `${nodeId}::W`,
      ownerNodeId: nodeId,
      name: 'W',
      localX: 0,
      localY: h / 2,
      angleDeg: 180,
      sideMask: SideMask.W,
      kind: 'area',
      slotOrAreaId: 'W',
      acceptEdgeKinds: ['containment', 'pointer', 'set'],
      hideLabel: true,
    },
    {
      id: `${nodeId}::E`,
      ownerNodeId: nodeId,
      name: 'E',
      localX: w,
      localY: h / 2,
      angleDeg: 0,
      sideMask: SideMask.E,
      kind: 'area',
      slotOrAreaId: 'E',
      acceptEdgeKinds: ['containment', 'pointer', 'set'],
      hideLabel: true,
    },
  ];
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
 * WebGME MetaEditor `INodeScope` running on the exact same unified visualizer engine:
 * - 2-stage reactive territory pattern expansion (`ROOT` / library root -> active `MetaSheet` members)
 * - Projects pure-SVG UML Class Cards (`preset:meta-card`) & Doc Notes (`preset:meta-doc-note`)
 * - Synthesizes all 5 meta-rule relation edge kinds (`containment`, `pointer`, `set`, `inheritance`, `mixin`)
 * - Enforces N/S inheritance/mixin port rules and cycle prevention
 * - Manages editable `MetaSheets` tabs (`add`, `rename`, `delete`, `reorder`) and library read-only mode
 */
export class MetaSheetScope implements INodeScope {
  public readonly id = 'webgme-meta-sheet';
  public readonly shapeResolver: ShapeResolver;
  public activeCreationMode: MetaRelationKind;

  private readonly defaultCardWidth: number;
  private readonly onOpenNode?: (nodeId: string) => void;

  constructor(options: MetaEditorFlavorOptions = {}) {
    this.shapeResolver =
      options.shapeResolver ?? createDefaultShapeResolver({ mode: 'preset-first' });
    this.defaultCardWidth = options.defaultCardWidth ?? 190;
    this.activeCreationMode = options.initialCreationMode ?? 'containment';
    this.onOpenNode = options.onOpenNode;
  }

  getRootId(ctx: ScopeContext): string {
    return ctx.libraryRootId ?? '';
  }

  getActiveSheetId(ctx: ScopeContext, client: GmeClientLike): string {
    const rootNode = client.getNode(this.getRootId(ctx));
    const sheets = readSheets(rootNode);
    if (ctx.activeTabId && sheets.some((s) => s.SetID === ctx.activeTabId)) {
      return ctx.activeTabId;
    }
    return sheets[0]!.SetID;
  }

  isReadOnly(ctx: ScopeContext, client: GmeClientLike): boolean {
    if (client.isProjectReadOnly?.() || client.isCommitReadOnly?.()) return true;
    if (ctx.libraryRootId) return true;
    const rootNode = client.getNode(this.getRootId(ctx));
    return Boolean(rootNode?.isLibraryRoot?.() || rootNode?.isLibraryElement?.());
  }

  resolvePatterns(ctx: ScopeContext, client: GmeClientLike): TerritoryPatterns {
    const rootId = this.getRootId(ctx);
    const patterns: TerritoryPatterns = { [rootId]: { children: 0 } };
    const rootNode = client.getNode(rootId);
    if (!rootNode) return patterns; // Stage 1: wait for ROOT / library root to load

    // Stage 2: expand patterns to every member of the active MetaSheet
    const activeSheetId = this.getActiveSheetId(ctx, client);
    for (const memberId of rootNode.getMemberIds?.(activeSheetId) ?? []) {
      patterns[memberId] = { children: 0 };
    }
    return patterns;
  }

  project(
    ctx: ScopeContext,
    client: GmeClientLike,
    loadedIds: ReadonlySet<string>,
  ): ScopeProjection {
    const rootId = this.getRootId(ctx);
    const rootNode = client.getNode(rootId);
    const readOnly = this.isReadOnly(ctx, client);
    if (!rootNode) {
      return { nodes: [], edges: [], readOnly };
    }

    const sheets = readSheets(rootNode);
    const activeSheetId = this.getActiveSheetId(ctx, client);
    const tabs: TabDescriptor[] = sheets.map((s) => ({
      id: s.SetID,
      title: s.title,
      order: s.order,
      deletable: !readOnly && sheets.length > 1,
      renamable: !readOnly,
    }));

    const memberIds = (rootNode.getMemberIds?.(activeSheetId) ?? []).filter((id) =>
      loadedIds.has(id),
    );
    const memberSet = new Set(memberIds);

    const nodes: SceneNode[] = [];
    const nodeById = new Map<string, SceneNode>();

    for (let idx = 0; idx < memberIds.length; idx++) {
      const id = memberIds[idx]!;
      const gmeNode = client.getNode(id);
      if (!gmeNode) continue;

      const pos = readPosition(
        rootNode.getMemberRegistry?.(activeSheetId, id, 'position'),
        80 + (idx % 4) * 240,
        60 + Math.floor(idx / 4) * 180,
      );
      const name = String(gmeNode.getAttribute('name') ?? id);
      const isDocNote = gmeNode.getRegistry('isMetaDocItem') === true;

      if (isDocNote) {
        const noteNode: SceneNode = {
          id,
          name,
          displayName: String(gmeNode.getAttribute('documentation') ?? name),
          x: pos.x,
          y: pos.y,
          w: 165,
          h: 76,
          svgTemplate: PRESET_META_DOC_NOTE,
          ports: [],
          data: { isMetaDocItem: true, attributes: { documentation: gmeNode.getAttribute('documentation') ?? name } },
        };
        nodes.push(noteNode);
        nodeById.set(id, noteNode);
        continue;
      }

      const ownMeta: GmeJsonMeta = gmeNode.getOwnJsonMeta?.() ?? gmeNode.getJsonMeta?.() ?? {};
      const attributes = Object.entries(ownMeta.attributes ?? {}).map(([attrName, schema]) => {
        const baseType = String(schema.type ?? 'string');
        const tags: string[] = [];
        if (schema.multiline) tags.push(schema.multilineType || 'multiline');
        if (schema.isPassword) tags.push('pwd');
        if (Array.isArray(schema.enum) && schema.enum.length > 0) tags.push('enum');
        if (schema.readonly) tags.push('ro');
        const displayType = tags.length > 0 ? `${baseType} [${tags.join(',')}]` : baseType;
        return {
          name: attrName,
          type: displayType,
          defaultValue: schema.default,
          enumValues: schema.enum?.map(String),
        };
      });
      const aspects = Object.keys(ownMeta.aspects ?? {});
      const constraints = Object.keys(ownMeta.constraints ?? {});
      const w = this.defaultCardWidth;
      const h = computeMetaCardHeight(attributes.length, aspects.length, constraints.length);

      const cardNode: SceneNode = {
        id,
        name,
        displayName: name,
        x: pos.x,
        y: pos.y,
        w,
        h,
        metaType: 'MetaNode',
        isAbstract: Boolean(gmeNode.isAbstract?.() || gmeNode.getRegistry('isAbstract') === true),
        isConnectionType: Boolean(gmeNode.isConnection?.()),
        color: gmeNode.getRegistry('color') as string | undefined,
        borderColor: gmeNode.getRegistry('borderColor') as string | undefined,
        textColor: gmeNode.getRegistry('textColor') as string | undefined,
        svgTemplate: PRESET_META_CARD,
        ports: buildMetaCardPorts(id, w, h),
        data: {
          attributes,
          aspects,
          constraints,
          pointers: Object.keys(ownMeta.pointers ?? {}),
          mixins: gmeNode.getOwnMixinPaths?.() ?? ownMeta.mixins ?? [],
        },
      };

      nodes.push(cardNode);
      nodeById.set(id, cardNode);
    }

    // Synthesize virtual meta-rule edges respecting filterState
    const isVisible = (kind: MetaRelationKind): boolean => ctx.filterState?.[kind] !== false;
    const edges: SceneEdge[] = [];

    for (const id of memberIds) {
      const gmeNode = client.getNode(id);
      if (!gmeNode || gmeNode.getRegistry('isMetaDocItem') === true) continue;
      const ownMeta: GmeJsonMeta = gmeNode.getOwnJsonMeta?.() ?? gmeNode.getJsonMeta?.() ?? {};

      // 1. Inheritance (N -> S)
      const baseId = gmeNode.getBaseId?.();
      if (isVisible('inheritance') && baseId && memberSet.has(baseId) && baseId !== id) {
        edges.push({
          id: encodeMetaEdgeId('inheritance', id, baseId),
          kind: 'inheritance',
          src: { nodeId: id, portId: `${id}::N` },
          dst: { nodeId: baseId, portId: `${baseId}::S` },
          style: META_EDGE_STYLES.inheritance,
          editable: !readOnly,
          reconnectable: false,
        });
      }

      // 2. Mixins (N -> S)
      if (isVisible('mixin')) {
        const mixins = gmeNode.getOwnMixinPaths?.() ?? ownMeta.mixins ?? [];
        for (const mixinId of mixins) {
          if (!memberSet.has(mixinId) || mixinId === id) continue;
          edges.push({
            id: encodeMetaEdgeId('mixin', id, mixinId),
            kind: 'mixin',
            src: { nodeId: id, portId: `${id}::N` },
            dst: { nodeId: mixinId, portId: `${mixinId}::S` },
            style: META_EDGE_STYLES.mixin,
            editable: !readOnly,
            reconnectable: false,
          });
        }
      }

      // 3. Containment
      if (isVisible('containment')) {
        for (const childItem of ownMeta.children?.items ?? []) {
          if (!memberSet.has(childItem.id)) continue;
          edges.push({
            id: encodeMetaEdgeId('containment', id, childItem.id),
            kind: 'containment',
            src: { nodeId: id },
            dst: { nodeId: childItem.id },
            style: META_EDGE_STYLES.containment,
            labels: {
              dstText: formatMultiplicity(childItem.min, childItem.max),
              editableDstText: !readOnly,
            },
            editable: !readOnly,
            reconnectable: false,
          });
        }
      }

      // 4. Pointers & 5. Sets
      for (const [ptrName, ptrRule] of Object.entries(ownMeta.pointers ?? {})) {
        if (ptrName === 'base') continue;
        const isSet = ptrRule.max === undefined || ptrRule.max !== 1;
        const kind: MetaRelationKind = isSet ? 'set' : 'pointer';
        if (!isVisible(kind)) continue;

        for (const item of ptrRule.items ?? []) {
          if (!memberSet.has(item.id)) continue;
          edges.push({
            id: encodeMetaEdgeId(kind, id, item.id, ptrName),
            kind,
            src: { nodeId: id },
            dst: { nodeId: item.id },
            style: META_EDGE_STYLES[kind],
            labels: {
              name: ptrName,
              dstText: formatMultiplicity(item.min, item.max),
              editableDstText: !readOnly,
            },
            editable: !readOnly,
            reconnectable: false,
          });
        }
      }
    }

    return {
      nodes,
      edges,
      tabs,
      activeTabId: activeSheetId,
      readOnly,
    };
  }

  applyIntent(intent: DiagramIntent, ctx: ScopeContext, client: GmeClientLike): void {
    if (intent.type === 'openNode') {
      this.onOpenNode?.(intent.nodeId);
      return;
    }
    if (intent.type === 'selectTab') return;
    if (this.isReadOnly(ctx, client)) return;

    const rootId = this.getRootId(ctx);
    const rootNode = client.getNode(rootId);
    const activeSheetId = this.getActiveSheetId(ctx, client);

    switch (intent.type) {
      case 'moveNodes': {
        if (intent.moves.length === 0) return;
        withTransaction(client, 'Move MetaSheet nodes', () => {
          for (const m of intent.moves) {
            client.setMemberRegistry?.(rootId, activeSheetId, m.id, 'position', {
              x: Math.round(m.x),
              y: Math.round(m.y),
            });
          }
        });
        break;
      }

      case 'createEdge': {
        const kind = (intent.edgeKind as MetaRelationKind | undefined) ?? this.activeCreationMode;
        const srcId = intent.src.nodeId;
        const dstId = intent.dst.nodeId;

        if (kind === 'inheritance') {
          if (wouldCreateCycle(srcId, dstId, client, 'inheritance')) return;
          withTransaction(client, 'Set base inheritance', () => {
            client.setBase?.(srcId, dstId);
          });
        } else if (kind === 'mixin') {
          if (wouldCreateCycle(srcId, dstId, client, 'mixin')) return;
          withTransaction(client, 'Add mixin', () => {
            client.addMixin?.(srcId, dstId);
          });
        } else if (kind === 'containment') {
          withTransaction(client, 'Add containment meta rule', () => {
            client.setChildMeta?.(srcId, dstId, -1, -1);
          });
        } else if (kind === 'pointer') {
          const ptrName = intent.connectionTypeId || 'ptr';
          withTransaction(client, `Add pointer meta '${ptrName}'`, () => {
            client.setPointerMetaTarget?.(srcId, ptrName, dstId, -1, 1);
          });
        } else if (kind === 'set') {
          const setName = intent.connectionTypeId || 'set';
          withTransaction(client, `Add set meta '${setName}'`, () => {
            client.setPointerMetaTarget?.(srcId, setName, dstId, -1, -1);
          });
        }
        break;
      }

      case 'deleteSelection': {
        if (intent.nodeIds.length === 0 && intent.edgeIds.length === 0) return;
        withTransaction(client, 'Remove MetaSheet items/rules', () => {
          for (const nodeId of intent.nodeIds) {
            if (client.getNode(nodeId)?.isLibraryElement?.()) continue;
            if (client.delMember) client.delMember(rootId, nodeId, activeSheetId);
            else client.removeMember?.(rootId, nodeId, activeSheetId);
          }
          for (const edgeId of intent.edgeIds) {
            const parsed = decodeMetaEdgeId(edgeId);
            if (!parsed) continue;
            if (parsed.kind === 'inheritance') {
              client.delBase?.(parsed.srcId);
            } else if (parsed.kind === 'mixin') {
              client.delMixin?.(parsed.srcId, parsed.dstId);
            } else if (parsed.kind === 'containment') {
              client.delChildMeta?.(parsed.srcId, parsed.dstId);
            } else if ((parsed.kind === 'pointer' || parsed.kind === 'set') && parsed.relName) {
              client.delPointerMetaTarget?.(parsed.srcId, parsed.relName, parsed.dstId);
            }
          }
        });
        break;
      }

      case 'editNodeLabel': {
        withTransaction(client, 'Rename meta node', () => {
          client.setAttribute?.(intent.nodeId, 'name', intent.newValue);
        });
        break;
      }

      case 'editEdgeLabel': {
        const parsed = decodeMetaEdgeId(intent.edgeId);
        if (!parsed) return;
        const mult = parseMultiplicity(intent.newValue);
        if (!mult) return;
        withTransaction(client, 'Update meta multiplicity', () => {
          if (parsed.kind === 'containment') {
            client.setChildMeta?.(parsed.srcId, parsed.dstId, mult.min, mult.max);
          } else if ((parsed.kind === 'pointer' || parsed.kind === 'set') && parsed.relName) {
            client.setPointerMetaTarget?.(parsed.srcId, parsed.relName, parsed.dstId, mult.min, mult.max);
          }
        });
        break;
      }

      case 'addTab': {
        const sheets = readSheets(rootNode);
        const newId = `MetaAspectSet_${sheets.length + 1}`;
        const nextSheets: MetaSheetDescriptor[] = [
          ...sheets,
          { SetID: newId, title: `Sheet ${sheets.length + 1}`, order: sheets.length },
        ];
        withTransaction(client, 'Add MetaSheet', () => {
          client.createSet?.(rootId, newId);
          client.setRegistry?.(rootId, 'MetaSheets', nextSheets);
        });
        break;
      }

      case 'renameTab': {
        const sheets = readSheets(rootNode);
        const nextSheets = sheets.map((s) =>
          s.SetID === intent.tabId ? { ...s, title: intent.title } : s,
        );
        withTransaction(client, 'Rename MetaSheet', () => {
          client.setRegistry?.(rootId, 'MetaSheets', nextSheets);
        });
        break;
      }

      case 'deleteTab': {
        const sheets = readSheets(rootNode);
        if (sheets.length <= 1) return;
        const nextSheets = sheets
          .filter((s) => s.SetID !== intent.tabId)
          .map((s, idx) => ({ ...s, order: idx }));
        withTransaction(client, 'Delete MetaSheet', () => {
          client.deleteSet?.(rootId, intent.tabId);
          client.setRegistry?.(rootId, 'MetaSheets', nextSheets);
        });
        break;
      }

      case 'reorderTabs': {
        const sheets = readSheets(rootNode);
        const byId = new Map(sheets.map((s) => [s.SetID, s]));
        const nextSheets: MetaSheetDescriptor[] = [];
        intent.tabIds.forEach((id, idx) => {
          const found = byId.get(id);
          if (found) nextSheets.push({ ...found, order: idx });
        });
        if (nextSheets.length === sheets.length) {
          withTransaction(client, 'Reorder MetaSheets', () => {
            client.setRegistry?.(rootId, 'MetaSheets', nextSheets);
          });
        }
        break;
      }
    }
  }

  // ---- Meta-Aware Validation, DnD & Search ----

  getPossibleConnectionTypes(
    source: EndpointRef,
    target: EndpointRef,
    _ctx: ScopeContext,
    client: GmeClientLike,
  ): ConnectionTypeChoice[] {
    const choices: ConnectionTypeChoice[] = [];
    for (const kind of ALL_META_RELATION_KINDS) {
      if (
        (kind === 'inheritance' || kind === 'mixin') &&
        wouldCreateCycle(source.nodeId, target.nodeId, client, kind)
      ) {
        continue;
      }
      choices.push({
        id: kind,
        label: kind.charAt(0).toUpperCase() + kind.slice(1),
        edgeKind: kind,
      });
    }
    return choices;
  }

  filterValidConnectionTargets(
    source: EndpointRef,
    candidates: EndpointRef[],
    _ctx: ScopeContext,
    client: GmeClientLike,
    edgeKind?: string,
  ): EndpointRef[] {
    const kind = (edgeKind as MetaRelationKind | undefined) ?? this.activeCreationMode;
    const srcKey = endpointKey(source);

    return candidates.filter((cand) => {
      if (endpointKey(cand) === srcKey) return false;
      if (kind === 'inheritance' || kind === 'mixin') {
        if (cand.portId) {
          const side = cand.portId.split('::')[1];
          const mockPort: ScenePort = {
            id: cand.portId,
            ownerNodeId: cand.nodeId,
            name: side ?? '',
            localX: 0,
            localY: 0,
            angleDeg: side === 'S' ? 90 : 0,
            sideMask: SideMask.ALL,
            kind: 'area',
            acceptEdgeKinds:
              side === 'S'
                ? ['inheritance:dst', 'mixin:dst', 'containment', 'pointer', 'set']
                : side === 'N'
                  ? ['inheritance:src', 'mixin:src', 'containment', 'pointer', 'set']
                  : ['containment', 'pointer', 'set'],
          };
          if (!portAcceptsEdgeKind(mockPort, kind, 'dst')) return false;
        }
        return !wouldCreateCycle(source.nodeId, cand.nodeId, client, kind);
      }
      return true;
    });
  }

  queryDropActions(
    payload: WebGmeDragPayload,
    target: DropTarget,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): DropActionDescriptor[] {
    if (this.isReadOnly(ctx, client) || target.kind !== 'canvas' || payload.items.length === 0) {
      return [];
    }
    return [
      {
        id: 'add-to-metasheet',
        effect: 'DRAG_ADD_MEMBER',
        label: 'Add to MetaSheet',
      },
    ];
  }

  executeDropAction(
    _action: DropActionDescriptor,
    payload: WebGmeDragPayload,
    target: DropTarget,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): void {
    if (this.isReadOnly(ctx, client) || payload.items.length === 0) return;
    const rootId = this.getRootId(ctx);
    const activeSheetId = this.getActiveSheetId(ctx, client);
    const basePos = { x: Math.round(target.worldPos.x), y: Math.round(target.worldPos.y) };

    withTransaction(client, 'Add nodes to MetaSheet', () => {
      payload.items.forEach((itemId, idx) => {
        client.addMember?.(rootId, itemId, activeSheetId);
        client.setMemberRegistry?.(rootId, activeSheetId, itemId, 'position', {
          x: basePos.x + idx * 30,
          y: basePos.y + idx * 30,
        });
      });
    });
  }

  canDragNode(_nodeId: string, ctx: ScopeContext, client: GmeClientLike): boolean {
    return !this.isReadOnly(ctx, client);
  }

  canCopyNode(): boolean {
    return false;
  }

  canCopyEdge(): boolean {
    return false;
  }

  searchNode(node: SceneNode, normalizedQuery: string): boolean {
    if (node.displayName.toLowerCase().includes(normalizedQuery)) return true;
    const attrs = (node.data?.['attributes'] as Array<{ name: string }> | undefined) ?? [];
    if (attrs.some((a) => a.name.toLowerCase().includes(normalizedQuery))) return true;
    const aspects = (node.data?.['aspects'] as string[] | undefined) ?? [];
    if (aspects.some((a) => a.toLowerCase().includes(normalizedQuery))) return true;
    const constraints = (node.data?.['constraints'] as string[] | undefined) ?? [];
    return constraints.some((c) => c.toLowerCase().includes(normalizedQuery));
  }
}

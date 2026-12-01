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
import { getMetaRuleItems } from '@webgme-viz/visualizer';
import { wouldCreateCycle } from './consistency.js';
import { addPointerRuleTarget, removePointerRuleTarget } from './pointer-rules.js';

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

/** Reads the ordered `MetaSheets` registry of a (project or library) root node. */
export function readMetaSheets(rootNode: GmeNodeLike | null): MetaSheetDescriptor[] {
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

/** Next unused `MetaAspectSet_<n>` sheet id (stable even after sheets were deleted). */
export function nextMetaSheetId(sheets: readonly MetaSheetDescriptor[]): string {
  const used = new Set(sheets.map((s) => s.SetID));
  let n = sheets.length + 1;
  while (used.has(`${DEFAULT_META_SHEET_ID}_${n}`)) n += 1;
  return `${DEFAULT_META_SHEET_ID}_${n}`;
}

/**
 * Library concepts may sit on project sheets as rule *targets*, but their own
 * rules (which live on the library node) are read-only.
 */
export function isLibraryMetaNode(client: GmeClientLike, nodeId: string | undefined | null): boolean {
  if (nodeId === undefined || nodeId === null) return false;
  const node = client.getNode(nodeId);
  return Boolean(node?.isLibraryElement?.() || node?.isLibraryRoot?.());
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
    const sheets = readMetaSheets(rootNode);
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

    const sheets = readMetaSheets(rootNode);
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
      const isLibrary = Boolean(gmeNode.isLibraryElement?.());
      const libraryNamespace = isLibrary ? (gmeNode.getNamespace?.() ?? '') : '';
      const w = this.defaultCardWidth;
      const h = computeMetaCardHeight(attributes.length, aspects.length, constraints.length);

      const cardNode: SceneNode = {
        id,
        name,
        displayName: libraryNamespace ? (gmeNode.getFullyQualifiedName?.() ?? `${libraryNamespace}.${name}`) : name,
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
        ports: [],
        data: {
          attributes,
          aspects,
          constraints,
          pointers: Object.keys(ownMeta.pointers ?? {}),
          mixins: gmeNode.getOwnMixinPaths?.() ?? ownMeta.mixins ?? [],
          ...(isLibrary ? { isLibraryElement: true, libraryNamespace } : {}),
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
      const rulesEditable = !readOnly && !gmeNode.isLibraryElement?.();

      // 1. Inheritance (whole top side N -> whole bottom side S, no permanent ports)
      const baseId = gmeNode.getBaseId?.();
      if (isVisible('inheritance') && baseId && memberSet.has(baseId) && baseId !== id) {
        edges.push({
          id: encodeMetaEdgeId('inheritance', id, baseId),
          kind: 'inheritance',
          src: { nodeId: id, sideMask: SideMask.N },
          dst: { nodeId: baseId, sideMask: SideMask.S },
          style: META_EDGE_STYLES.inheritance,
          editable: rulesEditable,
          reconnectable: false,
        });
      }

      // 2. Mixins (whole top side N -> whole bottom side S, no permanent ports)
      if (isVisible('mixin')) {
        const mixins = gmeNode.getOwnMixinPaths?.() ?? ownMeta.mixins ?? [];
        for (const mixinId of mixins) {
          if (!memberSet.has(mixinId) || mixinId === id) continue;
          edges.push({
            id: encodeMetaEdgeId('mixin', id, mixinId),
            kind: 'mixin',
            src: { nodeId: id, sideMask: SideMask.N },
            dst: { nodeId: mixinId, sideMask: SideMask.S },
            style: META_EDGE_STYLES.mixin,
            editable: rulesEditable,
            reconnectable: false,
          });
        }
      }

      // 3. Containment
      if (isVisible('containment')) {
        for (const childItem of getMetaRuleItems(ownMeta.children)) {
          if (!memberSet.has(childItem.id)) continue;
          edges.push({
            id: encodeMetaEdgeId('containment', id, childItem.id),
            kind: 'containment',
            src: { nodeId: id },
            dst: { nodeId: childItem.id },
            style: META_EDGE_STYLES.containment,
            labels: {
              dstText: formatMultiplicity(childItem.min, childItem.max),
              editableDstText: rulesEditable,
            },
            editable: rulesEditable,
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

        for (const item of getMetaRuleItems(ptrRule)) {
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
              editableDstText: rulesEditable,
            },
            editable: rulesEditable,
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
            client.setMemberRegistry?.(rootId, m.id, activeSheetId, 'position', {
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
        if (isLibraryMetaNode(client, srcId)) return;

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
            addPointerRuleTarget(client, srcId, ptrName, dstId, 'pointer');
          });
        } else if (kind === 'set') {
          const setName = intent.connectionTypeId || 'set';
          withTransaction(client, `Add set meta '${setName}'`, () => {
            addPointerRuleTarget(client, srcId, setName, dstId, 'set');
          });
        }
        break;
      }

      case 'deleteSelection': {
        if (intent.nodeIds.length === 0 && intent.edgeIds.length === 0) return;
        withTransaction(client, 'Remove MetaSheet items/rules', () => {
          for (const nodeId of intent.nodeIds) {
            if (client.delMember) client.delMember(rootId, nodeId, activeSheetId);
            else client.removeMember?.(rootId, nodeId, activeSheetId);
          }
          for (const edgeId of intent.edgeIds) {
            const parsed = decodeMetaEdgeId(edgeId);
            if (!parsed || isLibraryMetaNode(client, parsed.srcId)) continue;
            if (parsed.kind === 'inheritance') {
              client.delBase?.(parsed.srcId);
            } else if (parsed.kind === 'mixin') {
              client.delMixin?.(parsed.srcId, parsed.dstId);
            } else if (parsed.kind === 'containment') {
              client.delChildMeta?.(parsed.srcId, parsed.dstId);
            } else if ((parsed.kind === 'pointer' || parsed.kind === 'set') && parsed.relName) {
              removePointerRuleTarget(client, parsed.srcId, parsed.relName, parsed.dstId);
            }
          }
        });
        break;
      }

      case 'editNodeLabel': {
        if (isLibraryMetaNode(client, intent.nodeId)) return;
        withTransaction(client, 'Rename meta node', () => {
          client.setAttribute?.(intent.nodeId, 'name', intent.newValue);
        });
        break;
      }

      case 'editEdgeLabel': {
        const parsed = decodeMetaEdgeId(intent.edgeId);
        if (!parsed || isLibraryMetaNode(client, parsed.srcId)) return;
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
        const sheets = readMetaSheets(rootNode);
        const newId = nextMetaSheetId(sheets);
        const nextSheets: MetaSheetDescriptor[] = [
          ...sheets,
          { SetID: newId, title: intent.title?.trim() || `Sheet ${sheets.length + 1}`, order: sheets.length },
        ];
        withTransaction(client, 'Add MetaSheet', () => {
          client.createSet?.(rootId, newId);
          client.setRegistry?.(rootId, 'MetaSheets', nextSheets);
        });
        break;
      }

      case 'renameTab': {
        const sheets = readMetaSheets(rootNode);
        const nextSheets = sheets.map((s) =>
          s.SetID === intent.tabId ? { ...s, title: intent.title } : s,
        );
        withTransaction(client, 'Rename MetaSheet', () => {
          client.setRegistry?.(rootId, 'MetaSheets', nextSheets);
        });
        break;
      }

      case 'deleteTab': {
        const sheets = readMetaSheets(rootNode);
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
        const sheets = readMetaSheets(rootNode);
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
    if (isLibraryMetaNode(client, source.nodeId)) return [];

    return candidates.filter((cand) => {
      if (endpointKey(cand) === srcKey) return false;
      if (client.getNode(cand.nodeId)?.getRegistry('isMetaDocItem') === true) return false;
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

  /**
   * Two drop behaviors (classic MetaEditor offers them for different sources):
   * - **Show on this sheet**: represent an existing concept (project or library)
   *   on the active sheet so rules / relationships can be drawn to it.
   * - **Create derived meta type**: a new meta node whose base is the dragged
   *   concept (classic PartBrowser drop, `<name>_instance`).
   */
  queryDropActions(
    payload: WebGmeDragPayload,
    target: DropTarget,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): DropActionDescriptor[] {
    if (this.isReadOnly(ctx, client) || target.kind !== 'canvas' || payload.items.length === 0) {
      return [];
    }
    const rootNode = client.getNode(this.getRootId(ctx));
    const onSheet = new Set(rootNode?.getMemberIds?.(this.getActiveSheetId(ctx, client)) ?? []);
    const missing = payload.items.filter((id) => !onSheet.has(id));
    const label = (id: string) => {
      const n = client.getNode(id);
      return String(n?.getFullyQualifiedName?.() ?? n?.getAttribute('name') ?? id);
    };
    const subject = payload.items.length === 1 ? `"${label(payload.items[0]!)}"` : `${missing.length} items`;
    const actions: DropActionDescriptor[] = [];
    if (missing.length > 0) {
      actions.push({ id: 'add-to-metasheet', effect: 'DRAG_ADD_MEMBER', label: `Show ${subject} on this sheet` });
    }
    if (
      payload.items.length === 1 &&
      payload.effects.includes('DRAG_CREATE_INSTANCE') &&
      client.createNode &&
      client.getNode(payload.items[0]!)?.getRegistry('isMetaDocItem') !== true
    ) {
      actions.push({
        id: 'create-derived-meta-type',
        effect: 'DRAG_CREATE_INSTANCE',
        label: `Create new meta type derived from ${subject}`,
        meta: { confirm: true },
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
    if (this.isReadOnly(ctx, client) || payload.items.length === 0) return;
    const rootId = this.getRootId(ctx);
    const rootNode = client.getNode(rootId);
    const activeSheetId = this.getActiveSheetId(ctx, client);
    const basePos = { x: Math.round(target.worldPos.x), y: Math.round(target.worldPos.y) };
    const onSheet = new Set(rootNode?.getMemberIds?.(activeSheetId) ?? []);
    const metaSet = new Set(rootNode?.getMemberIds?.(DEFAULT_META_SHEET_ID) ?? []);

    const placeOnSheet = (id: string, pos: Point) => {
      client.addMember?.(rootId, id, activeSheetId);
      client.setMemberRegistry?.(rootId, id, activeSheetId, 'position', pos);
      const alreadyMeta = metaSet.has(id) || Boolean(client.getNode(id)?.isMetaNode?.());
      if (activeSheetId !== DEFAULT_META_SHEET_ID && !alreadyMeta) {
        client.addMember?.(rootId, id, DEFAULT_META_SHEET_ID);
        client.setMemberRegistry?.(rootId, id, DEFAULT_META_SHEET_ID, 'position', pos);
      }
    };

    if (action.id === 'create-derived-meta-type') {
      const baseId = payload.items[0]!;
      const baseName = String(client.getNode(baseId)?.getAttribute('name') ?? 'MetaType');
      withTransaction(client, `Create meta type derived from ${baseName}`, () => {
        const newId = client.createNode?.({ parentId: rootId, baseId, position: basePos });
        if (!newId) return;
        client.setAttribute?.(newId, 'name', `${baseName}_instance`);
        // `isAbstract` is inherited in webgme: a type derived from an abstract one must opt out explicitly
        const baseNode = client.getNode(baseId);
        if (baseNode?.isAbstract?.() || baseNode?.getRegistry('isAbstract') === true) {
          client.setRegistry?.(newId, 'isAbstract', false);
        }
        client.addMember?.(rootId, newId, activeSheetId);
        client.setMemberRegistry?.(rootId, newId, activeSheetId, 'position', basePos);
        if (activeSheetId !== DEFAULT_META_SHEET_ID) {
          client.addMember?.(rootId, newId, DEFAULT_META_SHEET_ID);
          client.setMemberRegistry?.(rootId, newId, DEFAULT_META_SHEET_ID, 'position', basePos);
        }
      });
      return;
    }

    withTransaction(client, 'Add nodes to MetaSheet', () => {
      payload.items
        .filter((id) => !onSheet.has(id))
        .forEach((itemId, idx) => {
          placeOnSheet(itemId, { x: basePos.x + idx * 30, y: basePos.y + idx * 30 });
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

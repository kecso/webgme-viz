import type {
  GmeClientLike,
  GmeNodeLike,
  ScopeContext,
  TerritoryPatterns,
} from '@webgme-viz/visualizer';
import type {
  SequenceDiagramModel,
  SequenceIntent,
  SequenceLifeline,
  SequenceMessage,
  SequenceMessageKind,
} from './types.js';

export interface ISequenceScope {
  readonly id: string;
  resolvePatterns(ctx: ScopeContext, client: GmeClientLike): TerritoryPatterns;
  project(
    ctx: ScopeContext,
    client: GmeClientLike,
    loadedIds: ReadonlySet<string>,
  ): SequenceDiagramModel;
  applyIntent(
    intent: SequenceIntent,
    ctx: ScopeContext,
    client: GmeClientLike,
  ): Promise<void> | void;
}

export interface GenericSequenceScopeOptions {
  readonly participantsSetName?: string;
  readonly orderAttribute?: string;
  readonly kindAttribute?: string;
  readonly guardAttribute?: string;
  readonly srcPointer?: string;
  readonly dstPointer?: string;
  readonly messageMetaTypeId?: string;
  readonly defaultMessageBaseId?: string;
}

const VALID_KINDS: ReadonlySet<string> = new Set([
  'sync',
  'async',
  'reply',
  'create',
  'destroy',
  'lost',
  'found',
]);

function normalizeKind(raw: unknown): SequenceMessageKind {
  return typeof raw === 'string' && VALID_KINDS.has(raw) ? (raw as SequenceMessageKind) : 'sync';
}

function isMessageNode(
  node: GmeNodeLike,
  srcPointer: string,
  dstPointer: string,
  kindAttribute: string,
  messageMetaTypeId?: string,
): boolean {
  if (messageMetaTypeId && node.isTypeOf?.(messageMetaTypeId)) return true;
  if (node.getPointerId?.(srcPointer) || node.getPointerId?.(dstPointer)) return true;
  if (typeof node.getAttribute(kindAttribute) === 'string') return true;
  return Boolean(node.isConnection?.());
}

/**
 * Generic WebGME sequence scope using declarative `sets` territory patterns:
 * `{ [activeObjectId]: { children: 1, sets: { [participantsSetName]: 0 } } }`
 * so both external participant lifelines and direct message children load in 1 call.
 */
export class GenericSequenceScope implements ISequenceScope {
  public readonly id = 'generic-sequence';

  private readonly participantsSetName: string;
  private readonly orderAttribute: string;
  private readonly kindAttribute: string;
  private readonly guardAttribute: string;
  private readonly srcPointer: string;
  private readonly dstPointer: string;
  private readonly messageMetaTypeId?: string;
  private readonly defaultMessageBaseId?: string;

  constructor(options: GenericSequenceScopeOptions = {}) {
    this.participantsSetName = options.participantsSetName ?? 'participants';
    this.orderAttribute = options.orderAttribute ?? 'order';
    this.kindAttribute = options.kindAttribute ?? 'messageKind';
    this.guardAttribute = options.guardAttribute ?? 'guard';
    this.srcPointer = options.srcPointer ?? 'src';
    this.dstPointer = options.dstPointer ?? 'dst';
    this.messageMetaTypeId = options.messageMetaTypeId;
    this.defaultMessageBaseId = options.defaultMessageBaseId;
  }

  resolvePatterns(ctx: ScopeContext): TerritoryPatterns {
    if (ctx.activeObjectId === null) return {};
    return {
      [ctx.activeObjectId]: {
        children: 1,
        sets: { [this.participantsSetName]: 0 },
      },
    };
  }

  project(
    ctx: ScopeContext,
    client: GmeClientLike,
    loadedIds: ReadonlySet<string>,
  ): SequenceDiagramModel {
    const readOnly = Boolean(client.isProjectReadOnly?.() || client.isCommitReadOnly?.());
    if (ctx.activeObjectId === null) {
      return { lifelines: [], messages: [], readOnly };
    }
    const owner = client.getNode(ctx.activeObjectId);
    if (!owner) {
      return { lifelines: [], messages: [], readOnly };
    }

    const title = String(owner.getAttribute('name') ?? owner.getId());
    const participantIds = new Set<string>();
    for (const memberId of owner.getMemberIds?.(this.participantsSetName) ?? []) {
      if (loadedIds.has(memberId) || client.getNode(memberId)) {
        participantIds.add(memberId);
      }
    }

    const lifelines: SequenceLifeline[] = [];
    const seenLifelines = new Set<string>();
    const addLifelineNode = (id: string, fallbackOrder: number) => {
      if (seenLifelines.has(id)) return;
      const node = client.getNode(id);
      if (!node) return;
      seenLifelines.add(id);
      const rawOrder = node.getAttribute(this.orderAttribute);
      const baseId = node.getBaseId?.() ?? null;
      const baseNode = baseId ? client.getNode(baseId) : null;
      const typeName = baseNode ? String(baseNode.getAttribute('name') ?? '') : undefined;
      lifelines.push({
        id,
        nodeId: id,
        name: String(node.getAttribute('name') ?? id),
        typeLabel: typeName || undefined,
        order: typeof rawOrder === 'number' ? rawOrder : fallbackOrder,
      });
    };

    let llOrder = 0;
    for (const pid of participantIds) {
      addLifelineNode(pid, llOrder++);
    }

    const messages: SequenceMessage[] = [];
    let msgOrder = 1;
    for (const cid of owner.getChildrenIds()) {
      const child = client.getNode(cid);
      if (!child) continue;
      if (
        isMessageNode(
          child,
          this.srcPointer,
          this.dstPointer,
          this.kindAttribute,
          this.messageMetaTypeId,
        )
      ) {
        const src = child.getPointerId?.(this.srcPointer) ?? null;
        const dst = child.getPointerId?.(this.dstPointer) ?? null;
        if (src) addLifelineNode(src, llOrder++);
        if (dst) addLifelineNode(dst, llOrder++);
        const rawOrder = child.getAttribute(this.orderAttribute);
        const rawGuard = child.getAttribute(this.guardAttribute);
        messages.push({
          id: cid,
          nodeId: cid,
          fromLifelineId: src,
          toLifelineId: dst,
          label: String(child.getAttribute('name') ?? cid),
          guard: typeof rawGuard === 'string' && rawGuard.length > 0 ? rawGuard : undefined,
          kind: normalizeKind(child.getAttribute(this.kindAttribute)),
          order: typeof rawOrder === 'number' ? rawOrder : msgOrder,
        });
        msgOrder += 1;
      } else {
        addLifelineNode(cid, llOrder++);
      }
    }

    lifelines.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    messages.sort((a, b) => a.order - b.order);
    return { title, readOnly, lifelines, messages };
  }

  applyIntent(intent: SequenceIntent, ctx: ScopeContext, client: GmeClientLike): void {
    if (ctx.activeObjectId === null) return;
    if (client.isProjectReadOnly?.() || client.isCommitReadOnly?.()) return;
    const ownerId = ctx.activeObjectId;

    switch (intent.type) {
      case 'addMessage': {
        const baseId = this.defaultMessageBaseId ?? this.messageMetaTypeId ?? '/1';
        client.startTransaction?.('sequence:addMessage');
        try {
          const newId = client.createNode?.({ parentId: ownerId, baseId });
          if (newId) {
            client.setAttribute?.(newId, 'name', intent.label);
            client.setPointer?.(newId, this.srcPointer, intent.fromLifelineId);
            client.setPointer?.(newId, this.dstPointer, intent.toLifelineId);
            client.setAttribute?.(newId, this.kindAttribute, intent.kind ?? 'sync');
            client.setAttribute?.(
              newId,
              this.orderAttribute,
              intent.afterOrder !== undefined ? intent.afterOrder + 1 : 999,
            );
          }
        } finally {
          client.completeTransaction?.('sequence:addMessage');
        }
        return;
      }
      case 'editMessageLabel': {
        client.setAttribute?.(intent.messageId, 'name', intent.label);
        return;
      }
      case 'reorderMessage': {
        client.setAttribute?.(intent.messageId, this.orderAttribute, intent.newOrder);
        return;
      }
      case 'deleteMessage': {
        client.deleteNode?.(intent.messageId);
        return;
      }
      case 'addLifeline': {
        client.addMember?.(ownerId, intent.nodeId, this.participantsSetName);
        return;
      }
      case 'removeLifeline': {
        client.removeMember?.(ownerId, intent.lifelineId, this.participantsSetName);
        return;
      }
    }
  }
}

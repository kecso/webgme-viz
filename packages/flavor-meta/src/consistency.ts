import { getMetaRuleItems, type GmeClientLike, type GmeNodeLike } from '@webgme-viz/visualizer';

export type MetaConsistencyCode =
  | 'INHERITANCE_CYCLE'
  | 'MIXIN_CYCLE'
  | 'MISSING_TARGET'
  | 'DUPLICATE_MIXIN_ATTRIBUTE';

export interface MetaConsistencyIssue {
  severity: 'error' | 'warning';
  code: MetaConsistencyCode;
  nodeId: string;
  targetId?: string;
  message: string;
}

function getMixins(node: GmeNodeLike): string[] {
  return node.getOwnMixinPaths?.() ?? node.getOwnJsonMeta?.().mixins ?? [];
}

/**
 * Checks whether assigning `targetBaseId` as a base (or mixin) of `sourceId`
 * would introduce a cycle in the inheritance/mixin graph.
 */
export function wouldCreateCycle(
  sourceId: string,
  targetId: string,
  client: GmeClientLike,
  mode: 'inheritance' | 'mixin',
): boolean {
  if (sourceId === targetId) return true;
  const visited = new Set<string>();
  const stack: string[] = [targetId];

  while (stack.length > 0) {
    const currId = stack.pop()!;
    if (currId === sourceId) return true;
    if (visited.has(currId)) continue;
    visited.add(currId);

    const node = client.getNode(currId);
    if (!node) continue;

    if (mode === 'inheritance') {
      const baseId = node.getBaseId?.();
      if (baseId) stack.push(baseId);
    } else {
      for (const m of getMixins(node)) stack.push(m);
    }
  }

  return false;
}

/**
 * Validates metamodel consistency across a set of MetaSheet member nodes,
 * detecting inheritance/mixin cycles, broken rule targets, and duplicate
 * attribute definitions inherited across multiple mixins.
 */
export function checkMetaConsistency(
  memberIds: Iterable<string>,
  client: GmeClientLike,
): MetaConsistencyIssue[] {
  const issues: MetaConsistencyIssue[] = [];

  for (const id of memberIds) {
    const node = client.getNode(id);
    if (!node) continue;

    // 1. Inheritance cycle check
    const baseId = node.getBaseId?.();
    if (baseId && wouldCreateCycle(id, baseId, client, 'inheritance')) {
      issues.push({
        severity: 'error',
        code: 'INHERITANCE_CYCLE',
        nodeId: id,
        targetId: baseId,
        message: `Inheritance cycle detected on '${id}' via base '${baseId}'.`,
      });
    }

    // 2. Mixin cycle & missing mixin target & duplicate mixin attribute check
    const mixins = getMixins(node);
    const seenMixinAttrs = new Map<string, string>();

    for (const mixinId of mixins) {
      const mixinNode = client.getNode(mixinId);
      if (!mixinNode) {
        issues.push({
          severity: 'error',
          code: 'MISSING_TARGET',
          nodeId: id,
          targetId: mixinId,
          message: `Mixin target '${mixinId}' referenced by '${id}' does not exist.`,
        });
        continue;
      }
      if (wouldCreateCycle(id, mixinId, client, 'mixin')) {
        issues.push({
          severity: 'error',
          code: 'MIXIN_CYCLE',
          nodeId: id,
          targetId: mixinId,
          message: `Mixin cycle detected on '${id}' via mixin '${mixinId}'.`,
        });
      }
      const mixinAttrs = Object.keys(mixinNode.getOwnJsonMeta?.().attributes ?? {});
      for (const attrName of mixinAttrs) {
        const prevOwner = seenMixinAttrs.get(attrName);
        if (prevOwner && prevOwner !== mixinId) {
          issues.push({
            severity: 'warning',
            code: 'DUPLICATE_MIXIN_ATTRIBUTE',
            nodeId: id,
            targetId: mixinId,
            message: `Attribute '${attrName}' is defined in both mixins '${prevOwner}' and '${mixinId}'.`,
          });
        } else {
          seenMixinAttrs.set(attrName, mixinId);
        }
      }
    }

    // 3. Broken child / pointer / set meta targets
    const ownMeta = node.getOwnJsonMeta?.();
    for (const childItem of getMetaRuleItems(ownMeta?.children)) {
      if (!client.getNode(childItem.id)) {
        issues.push({
          severity: 'warning',
          code: 'MISSING_TARGET',
          nodeId: id,
          targetId: childItem.id,
          message: `Containment target '${childItem.id}' on '${id}' is missing.`,
        });
      }
    }
    for (const [ptrName, ptrRule] of Object.entries(ownMeta?.pointers ?? {})) {
      for (const item of getMetaRuleItems(ptrRule)) {
        if (!client.getNode(item.id)) {
          issues.push({
            severity: 'warning',
            code: 'MISSING_TARGET',
            nodeId: id,
            targetId: item.id,
            message: `Pointer/set '${ptrName}' target '${item.id}' on '${id}' is missing.`,
          });
        }
      }
    }
  }

  return issues;
}

import type { GmeClientLike } from '@webgme-viz/visualizer';
import { getMetaRuleItems } from '@webgme-viz/visualizer';

export type PointerRuleKind = 'pointer' | 'set';

/**
 * Adds `dstId` as a valid target / member of the pointer or set `name`.
 *
 * webgme decides "pointer or set" from the RULE-LEVEL limit (`max === 1` is a pointer), which
 * `setPointerMetaTarget` alone never writes: a rule created that way is neither a valid
 * pointer name nor visible to meta exports. So a new rule (or an old rule that lacks the
 * limit) is created with `setPointerMeta`, which sets limits and target in one go.
 */
export function addPointerRuleTarget(
  client: GmeClientLike,
  srcId: string,
  name: string,
  dstId: string,
  kind: PointerRuleKind,
  min = -1,
  max = kind === 'pointer' ? 1 : -1,
): void {
  const rule = client.getNode(srcId)?.getOwnJsonMeta?.().pointers?.[name];
  const hasRuleLimits = rule?.max !== undefined;
  if (client.setPointerMeta && !hasRuleLimits) {
    const existing = getMetaRuleItems(rule).filter((i) => i.id !== dstId);
    client.setPointerMeta(srcId, name, {
      min: kind === 'pointer' ? 0 : -1,
      max: kind === 'pointer' ? 1 : -1,
      items: [...existing, { id: dstId, min, max }],
    });
    return;
  }
  client.setPointerMetaTarget?.(srcId, name, dstId, min, max);
}

/** Removes a target; drops the whole rule when it was the last one (as the core does on rename). */
export function removePointerRuleTarget(
  client: GmeClientLike,
  srcId: string,
  name: string,
  dstId: string,
): void {
  const items = getMetaRuleItems(client.getNode(srcId)?.getOwnJsonMeta?.().pointers?.[name]);
  if (items.length === 1 && items[0]!.id === dstId && client.delPointerMeta) {
    client.delPointerMeta(srcId, name);
    return;
  }
  client.delPointerMetaTarget?.(srcId, name, dstId);
}

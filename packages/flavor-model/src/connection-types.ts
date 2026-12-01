import { getMetaRuleItems, type GmeClientLike } from '@webgme-viz/visualizer';

/**
 * The META types that can connect `srcId` to `dstId` inside `containerId`.
 *
 * The stock webgme browser client has no `getValidConnectionTypes`, so without a fallback no
 * connection could ever be drawn. The fallback mirrors what the classic ModelEditor decides:
 * a concrete meta type with `src` and `dst` pointer rules, valid as a child of the container,
 * whose rules accept the (type of the) two endpoints. A client that does provide
 * `getValidConnectionTypes` is always trusted.
 */
export function resolveValidConnectionTypes(
  client: GmeClientLike,
  srcId: string,
  dstId: string,
  containerId: string,
): string[] {
  if (client.getValidConnectionTypes) {
    return client.getValidConnectionTypes(srcId, dstId, containerId) ?? [];
  }
  const src = client.getNode(srcId);
  const dst = client.getNode(dstId);
  if (!src?.isTypeOf || !dst?.isTypeOf) return [];
  const validChildren = client.getNode(containerId)?.getValidChildrenTypes?.() ?? [];

  const accepts = (endpoint: typeof src, targets: Array<{ id: string }>) =>
    targets.some((t) => endpoint.isTypeOf!(t.id));

  const result: string[] = [];
  for (const meta of client.getAllMetaNodes?.() ?? []) {
    const rules = meta.getJsonMeta?.().pointers;
    const srcTargets = getMetaRuleItems(rules?.['src']);
    const dstTargets = getMetaRuleItems(rules?.['dst']);
    if (srcTargets.length === 0 || dstTargets.length === 0) continue;
    if (meta.getRegistry('isAbstract') === true) continue;
    const metaId = meta.getId();
    const fitsContainer =
      validChildren.length === 0 ||
      validChildren.includes(metaId) ||
      validChildren.some((type) => meta.isTypeOf?.(type));
    if (fitsContainer && accepts(src, srcTargets) && accepts(dst, dstTargets)) result.push(metaId);
  }
  return result;
}

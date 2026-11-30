import {
  createOpenCreateWidgetAction,
  type CreateWidgetActionOptions,
  type CreateWidgetConfig,
  type CreateWidgetItem,
  type CreateWidgetMode,
  type GmeClientLike,
  type ScopeContext,
} from '@webgme-viz/visualizer';

export {
  createOpenCreateWidgetAction,
  type CreateWidgetActionOptions,
  type CreateWidgetConfig,
  type CreateWidgetItem,
  type CreateWidgetMode,
};

/**
 * Resolves the context-driven list of creatable items for the active object,
 * applying integrator/flavor whitelist, blacklist, abstract, and connection filters.
 */
export function resolveCreatableItems(
  client: GmeClientLike,
  ctx: ScopeContext,
  config: CreateWidgetConfig = {},
): CreateWidgetItem[] {
  const hideAbstract = config.hideAbstract ?? true;
  const hideConnections = config.hideConnections ?? true;
  const allowed = config.allowedIds ? new Set(config.allowedIds) : null;
  const hidden = new Set(config.hiddenIds ?? []);

  let raw: CreateWidgetItem[];
  if (config.resolveItems) {
    raw = [...config.resolveItems(ctx, client)];
  } else {
    const activeId = ctx.activeObjectId;
    const activeNode = activeId !== null && activeId !== undefined ? client.getNode(activeId) : null;
    const candidateIds: string[] = [];

    if (activeNode?.getValidChildrenTypes) {
      candidateIds.push(...activeNode.getValidChildrenTypes());
    } else if (activeNode?.getOwnJsonMeta?.().children?.items) {
      candidateIds.push(...activeNode.getOwnJsonMeta().children!.items!.map((i) => i.id));
    } else if (client.getAllMetaNodes) {
      candidateIds.push(...client.getAllMetaNodes().map((n) => n.getId()));
    }

    const seen = new Set<string>();
    raw = [];
    for (const id of candidateIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const metaNode = client.getNode(id);
      const name = String(metaNode?.getAttribute('name') ?? id.split('/').pop() ?? id);
      const isAbstract = Boolean(metaNode?.isAbstract?.() || metaNode?.getRegistry('isAbstract') === true);
      const isConnection = Boolean(metaNode?.isConnection?.());
      raw.push({
        id,
        name,
        category: isConnection ? 'Connections' : 'Elements',
        color: metaNode?.getRegistry('color') as string | undefined,
        borderColor: metaNode?.getRegistry('borderColor') as string | undefined,
        isAbstract,
        isConnection,
      });
    }
  }

  return raw
    .filter((item) => {
      if (allowed && !allowed.has(item.id)) return false;
      if (hidden.has(item.id)) return false;
      if (hideAbstract && item.isAbstract) return false;
      if (hideConnections && item.isConnection) return false;
      return true;
    })
    .sort((a, b) => (a.category ?? '').localeCompare(b.category ?? '') || a.name.localeCompare(b.name));
}

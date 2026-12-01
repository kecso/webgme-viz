import {
  getMetaRuleItems,
  CREATE_WIDGET_ALL_NAMESPACES,
  CREATE_WIDGET_PROJECT_ONLY,
  createOpenCreateWidgetAction,
  type CreateWidgetActionOptions,
  type CreateWidgetConfig,
  type CreateWidgetItem,
  type CreateWidgetMode,
  type GmeClientLike,
  type ScopeContext,
} from '@webgme-viz/visualizer';

export {
  CREATE_WIDGET_ALL_NAMESPACES,
  CREATE_WIDGET_PROJECT_ONLY,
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
      candidateIds.push(...getMetaRuleItems(activeNode.getOwnJsonMeta().children).map((i) => i.id));
    } else if (client.getAllMetaNodes) {
      candidateIds.push(...client.getAllMetaNodes().map((n) => n.getId()));
    }

    const seen = new Set<string>();
    raw = [];
    for (const id of candidateIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const metaNode = client.getNode(id);
      const namespace = metaNode?.getNamespace?.() ?? '';
      const shortName = String(metaNode?.getAttribute('name') ?? id.split('/').pop() ?? id);
      const name = namespace ? (metaNode?.getFullyQualifiedName?.() ?? `${namespace}.${shortName}`) : shortName;
      const isAbstract = Boolean(metaNode?.isAbstract?.() || metaNode?.getRegistry('isAbstract') === true);
      const isConnection = Boolean(metaNode?.isConnection?.());
      const kind = isConnection ? 'Connections' : 'Elements';
      raw.push({
        id,
        name,
        namespace,
        category: namespace ? `${namespace} · ${kind}` : kind,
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
    .sort(
      (a, b) =>
        Number(Boolean(a.namespace)) - Number(Boolean(b.namespace)) ||
        (a.category ?? '').localeCompare(b.category ?? '') ||
        a.name.localeCompare(b.name),
    );
}

/**
 * Classic PartBrowser library selector: `'*'` keeps everything, `''` keeps
 * project types only ("Exclude Libraries"), any other value keeps exactly that
 * library namespace (nested libraries are separate namespaces, e.g. `'a.b'`).
 */
export function filterItemsByLibrary(
  items: readonly CreateWidgetItem[],
  filter: string = CREATE_WIDGET_ALL_NAMESPACES,
): CreateWidgetItem[] {
  if (filter === CREATE_WIDGET_ALL_NAMESPACES) return [...items];
  return items.filter((item) => (item.namespace ?? '') === filter);
}

/** Library namespaces to offer in the selector: the client's libraries, else those found on items. */
export function listLibraryNamespaces(
  client: GmeClientLike | null,
  items: readonly CreateWidgetItem[] = [],
): string[] {
  const names = new Set<string>(client?.getLibraryNames?.() ?? []);
  for (const item of items) if (item.namespace) names.add(item.namespace);
  return Array.from(names).sort((a, b) => a.localeCompare(b));
}

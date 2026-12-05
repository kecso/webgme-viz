import {
  getMetaRuleItems,
  PART_BROWSER_ALL_NAMESPACES,
  PART_BROWSER_PROJECT_ONLY,
  createOpenPartBrowserAction,
  type PartBrowserActionOptions,
  type PartBrowserConfig,
  type PartBrowserItem,
  type PartBrowserMode,
  type PartPreviewCacheLike,
  type PartPreviewStructure,
  type GmeClientLike,
  type GmeNodeLike,
  type ScopeContext,
} from '@webgme-viz/visualizer';

export {
  PART_BROWSER_ALL_NAMESPACES,
  PART_BROWSER_PROJECT_ONLY,
  createOpenPartBrowserAction,
  type PartBrowserActionOptions,
  type PartBrowserConfig,
  type PartBrowserItem,
  type PartBrowserMode,
  type PartPreviewCacheLike,
  type PartPreviewStructure,
};

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * Builds a `PartBrowserItem` descriptor from a META `GmeNodeLike`.
 * Shared between valid-children resolution and eager META preview cache warming
 * so signatures match identically on first paint.
 */
export function buildPartBrowserItemFromNode(
  id: string,
  metaNode: GmeNodeLike | null,
  options: { readonly disabled?: boolean; readonly disabledReason?: string } = {},
): PartBrowserItem {
  const namespace = metaNode?.getNamespace?.() ?? '';
  const shortName = String(metaNode?.getAttribute('name') ?? id.split('/').pop() ?? id);
  const name = namespace ? (metaNode?.getFullyQualifiedName?.() ?? `${namespace}.${shortName}`) : shortName;
  const isAbstract = Boolean(metaNode?.isAbstract?.() || metaNode?.getRegistry('isAbstract') === true);
  const isConnection = Boolean(metaNode?.isConnection?.());
  const kind = isConnection ? 'Connections' : 'Elements';
  return {
    id,
    name,
    namespace,
    category: namespace ? `${namespace} · ${kind}` : kind,
    color: metaNode?.getRegistry('color') as string | undefined,
    borderColor: metaNode?.getRegistry('borderColor') as string | undefined,
    textColor: metaNode?.getRegistry('textColor') as string | undefined,
    svgIcon: stringOrUndefined(metaNode?.getRegistry('SVGIcon')),
    isAbstract,
    isConnection,
    ...(options.disabled
      ? {
          disabled: true,
          disabledReason:
            options.disabledReason ?? `The maximum number of ${shortName} children is reached`,
        }
      : {}),
  };
}

/**
 * Resolves the context-driven list of creatable items for the active object,
 * applying integrator/flavor whitelist, blacklist, abstract, and connection filters.
 */
export function resolvePartBrowserItems(
  client: GmeClientLike,
  ctx: ScopeContext,
  config: PartBrowserConfig = {},
): PartBrowserItem[] {
  const hideAbstract = config.hideAbstract ?? true;
  const hideConnections = config.hideConnections ?? true;
  const allowed = config.allowedIds ? new Set(config.allowedIds) : null;
  const hidden = new Set(config.hiddenIds ?? []);

  let raw: PartBrowserItem[];
  if (config.resolveItems) {
    raw = [...config.resolveItems(ctx, client)];
  } else {
    const activeId = ctx.activeObjectId;
    const activeNode = activeId !== null && activeId !== undefined ? client.getNode(activeId) : null;
    const candidateIds: string[] = [];
    const saturatedIds = new Set<string>();

    if (activeNode?.getValidChildrenTypesDetailed) {
      // What the classic PartBrowser lists: derived types included, `false` = multiplicity reached
      const aspect =
        ctx.activeTabId && activeNode.getValidAspectNames?.().includes(ctx.activeTabId) ? ctx.activeTabId : null;
      for (const [id, creatable] of Object.entries(activeNode.getValidChildrenTypesDetailed(aspect, true))) {
        candidateIds.push(id);
        if (!creatable) saturatedIds.add(id);
      }
    } else if (activeNode?.getValidChildrenTypes) {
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
      raw.push(buildPartBrowserItemFromNode(id, metaNode, { disabled: saturatedIds.has(id) }));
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
  items: readonly PartBrowserItem[],
  filter: string = PART_BROWSER_ALL_NAMESPACES,
): PartBrowserItem[] {
  if (filter === PART_BROWSER_ALL_NAMESPACES) return [...items];
  return items.filter((item) => (item.namespace ?? '') === filter);
}

/** Library namespaces to offer in the selector: the client's libraries, else those found on items. */
export function listLibraryNamespaces(
  client: GmeClientLike | null,
  items: readonly PartBrowserItem[] = [],
): string[] {
  const names = new Set<string>(client?.getLibraryNames?.() ?? []);
  for (const item of items) if (item.namespace) names.add(item.namespace);
  return Array.from(names).sort((a, b) => a.localeCompare(b));
}

export interface PartBrowserCategoryGroup {
  readonly category: string;
  readonly items: readonly PartBrowserItem[];
}

/** Groups items by category in order of first appearance. */
export function groupPartBrowserItemsByCategory(
  items: readonly PartBrowserItem[],
  fallbackCategory = 'Elements',
): PartBrowserCategoryGroup[] {
  const grouped = new Map<string, PartBrowserItem[]>();
  for (const item of items) {
    const cat = item.category || fallbackCategory;
    let bucket = grouped.get(cat);
    if (!bucket) {
      bucket = [];
      grouped.set(cat, bucket);
    }
    bucket.push(item);
  }
  return Array.from(grouped.entries(), ([category, list]) => ({ category, items: list }));
}

/** Resolves whether a collapsible PartBrowser category should be expanded. */
export function isPartBrowserCategoryExpanded(
  category: string,
  query: string,
  openState: ReadonlyMap<string, boolean>,
  config: Pick<PartBrowserConfig, 'collapsibleCategories' | 'defaultCollapsedCategories'>,
): boolean {
  if (!config.collapsibleCategories) return true;
  if (query.trim().length > 0) return true;
  return openState.get(category) ?? !config.defaultCollapsedCategories;
}

import type { Point } from '@webgme-viz/diagram-core';
import type { GmeClientLike } from './gme-client.js';
import type { FlavorActionDescriptor, FlavorActionSurface, ScopeContext } from './scope.js';

export type CreateWidgetMode = 'panel' | 'popup';

export interface CreateWidgetItem {
  readonly id: string;
  readonly name: string;
  readonly category?: string;
  readonly description?: string;
  readonly color?: string;
  readonly borderColor?: string;
  readonly isAbstract?: boolean;
  readonly isConnection?: boolean;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
}

export interface CreateWidgetConfig {
  /** Explicit whitelist of creatable type IDs */
  readonly allowedIds?: readonly string[];
  /** Blacklist of type IDs to hide from the widget */
  readonly hiddenIds?: readonly string[];
  /** Hide abstract meta types (default `true`, matching classic WebGME PartBrowser) */
  readonly hideAbstract?: boolean;
  /** Hide connection meta types (default `true` for box creation) */
  readonly hideConnections?: boolean;
  /** Optional custom context-driven resolver overriding automatic valid-children discovery */
  readonly resolveItems?: (
    ctx: ScopeContext,
    client: GmeClientLike,
  ) => readonly CreateWidgetItem[];
  /** Optional direct-creation handler when a user clicks an item (in popup or inplace mode) */
  readonly onCreate?: (
    item: CreateWidgetItem,
    ctx: ScopeContext,
    client: GmeClientLike,
    worldPos?: Point,
  ) => void;
}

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

export interface CreateWidgetActionOptions {
  readonly id?: string;
  readonly label?: string;
  readonly surfaces?: readonly FlavorActionSurface[];
}

/**
 * Reusable action opening the Create Widget in popup mode (e.g. from canvas context menu or toolbar).
 */
export function createOpenCreateWidgetAction(
  options: CreateWidgetActionOptions = {},
): FlavorActionDescriptor {
  return {
    id: options.id ?? 'gme:create-item',
    label: options.label ?? '+ Create Element...',
    group: 'create',
    surfaces: options.surfaces ?? ['canvas-context'],
    isEnabled: (_ctx, client) => !client.isProjectReadOnly?.() && !client.isCommitReadOnly?.(),
    async run({ requestModal }) {
      await requestModal({
        kind: 'create-widget',
        title: 'Create Element',
      });
    },
  };
}

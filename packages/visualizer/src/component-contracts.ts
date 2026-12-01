import type { Point } from '@webgme-viz/diagram-core';
import type { GmeClientLike } from './gme-client.js';
import type {
  FlavorActionDescriptor,
  FlavorActionSurface,
  FlavorModalRequest,
  ScopeContext,
} from './scope.js';
import type { WebGMEVisualizer } from './visualizer.js';

export type PropertyGroup = 'attributes' | 'pointers' | 'meta' | 'preferences';

export type PropertyEditorMode = 'panel' | 'popup';

export const ALL_PROPERTY_GROUPS: readonly PropertyGroup[] = [
  'attributes',
  'pointers',
  'meta',
  'preferences',
] as const;

export interface PropertyEditorConfig {
  /** Include attributes marked `hidden: true` in their meta schema (default `false`) */
  readonly showHidden?: boolean;
  /** Explicit whitelist of visible tabs (default all 4 groups) */
  readonly groups?: readonly PropertyGroup[];
  /** Blacklist entire tabs (e.g. `['meta']` in ModelEditor) */
  readonly hiddenGroups?: readonly PropertyGroup[];
  /** Blacklist preference subgroups (e.g. `['Icon']`) */
  readonly hiddenSubGroups?: readonly string[];
  /** Blacklist specific property names or qualified `group.name` keys (e.g. `'DisplayFormat'`, `'preferences.boxDecoration'`) */
  readonly hiddenKeys?: readonly string[];
  /** Force specific property names or qualified `group.name` keys read-only */
  readonly readOnlyKeys?: readonly string[];
}

export interface CreatePropertiesActionOptions {
  readonly id?: string;
  readonly label?: string;
  readonly surfaces?: readonly FlavorActionSurface[];
  readonly groups?: readonly PropertyGroup[];
}

/**
 * Reusable `Properties...` action that dispatches a `'property-editor'` modal
 * request. Any installed Property Editor package (`@webgme-viz/property-editor`)
 * or custom host UI can wire itself to handle this request.
 */
export function createPropertiesAction(
  options: CreatePropertiesActionOptions = {},
): FlavorActionDescriptor {
  return {
    id: options.id ?? 'gme:properties',
    label: options.label ?? 'Properties...',
    group: 'properties',
    surfaces: options.surfaces ?? ['node-context', 'edge-context'],
    async run({ client, nodeId, edgeId, requestModal }) {
      const targetId = nodeId ?? edgeId;
      if (!targetId) return;
      const nodeName = String(client.getNode(targetId)?.getAttribute('name') ?? targetId);
      await requestModal({
        kind: 'property-editor',
        title: `Properties: ${nodeName}`,
        nodeId,
        edgeId,
        initialData: {
          nodeIds: [targetId],
          groups: options.groups ?? ALL_PROPERTY_GROUPS,
        },
      });
    },
  };
}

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
  /** Library namespace of the meta type (`''` / undefined for project types) */
  readonly namespace?: string;
}

/** `CreateWidgetConfig.libraryFilter` value showing every type (classic PartBrowser "ALL") */
export const CREATE_WIDGET_ALL_NAMESPACES = '*';
/** `CreateWidgetConfig.libraryFilter` value hiding library types (classic "Exclude Libraries") */
export const CREATE_WIDGET_PROJECT_ONLY = '';

export interface CreateWidgetConfig {
  /** Explicit whitelist of creatable type IDs */
  readonly allowedIds?: readonly string[];
  /** Blacklist of type IDs to hide from the widget */
  readonly hiddenIds?: readonly string[];
  /** Hide abstract meta types (default `true`, matching classic WebGME PartBrowser) */
  readonly hideAbstract?: boolean;
  /** Hide connection meta types (default `true` for box creation) */
  readonly hideConnections?: boolean;
  /**
   * Initial library filter: `'*'` all types (default), `''` project types only,
   * or a library namespace (classic PartBrowser library selector).
   */
  readonly libraryFilter?: string;
  /** Show the library selector when the project has libraries (default `true`) */
  readonly showLibrarySelector?: boolean;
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

export interface CreateWidgetActionOptions {
  readonly id?: string;
  readonly label?: string;
  readonly surfaces?: readonly FlavorActionSurface[];
}

/**
 * Reusable action that dispatches a `'create-widget'` modal request.
 * Any installed Create Widget package (`@webgme-viz/create-widget`) or custom
 * host UI can wire itself to handle this request.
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

export interface ModalHostMeta {
  readonly worldPos?: Point;
  readonly host?: ModalHostLike;
}

export type RegisteredModalHandler = (
  req: FlavorModalRequest,
  meta: ModalHostMeta,
) => Promise<Record<string, unknown> | null>;

/**
 * Lightweight structural contract implemented by `<gme-diagram-canvas>` (or any
 * custom editor host) so standalone component packages (`@webgme-viz/property-editor`,
 * `@webgme-viz/create-widget`, etc.) can wire themselves cleanly without a hard
 * dependency on `@webgme-viz/diagram-canvas`.
 */
export interface ModalHostLike {
  registerModalHandler(kind: string, handler: RegisteredModalHandler): () => void;
  getVisualizer?(): WebGMEVisualizer | null;
}

export interface ToolbarButtonItemLike {
  readonly id: string;
  readonly kind: 'button';
  readonly label: string;
  readonly title?: string;
  readonly group?: string;
  readonly disabled?: boolean;
  readonly active?: boolean;
  readonly badgeText?: string;
  readonly variant?: 'default' | 'primary' | 'danger';
  readonly onClick: () => void | Promise<void>;
}

/**
 * Lightweight structural contract for a toolbar registry so standalone components
 * (like `@webgme-viz/object-browser`) can optionally register toolbar buttons
 * without a hard package dependency on `@webgme-viz/toolbar`.
 */
export interface ToolbarRegistryLike {
  registerSource(
    sourceId: string,
    items: readonly ToolbarButtonItemLike[],
    options?: { readonly active?: boolean; readonly priority?: number },
  ): () => void;
  setSourceActive?(sourceId: string, active: boolean): void;
}

import type { Point, PortChildInput, PortLayoutRules, SceneNode } from '@webgme-viz/diagram-core';
import type { GmeClientLike, GmeNodeLike } from './gme-client.js';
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

export interface PropertyPointerPickerConfig {
  /** Enable the interactive tree-based pointer target selector (default `true`). */
  readonly enabled?: boolean;
  /** Root node ID for the pointer target tree (default `''` for ROOT). */
  readonly rootId?: string;
  /** Hide connection nodes in the pointer target tree (default `false`). */
  readonly hideConnections?: boolean;
  /** Maximum traversal depth in the pointer target tree (default `16`). */
  readonly maxDepth?: number;
  /**
   * When `false` (default), prunes branches containing no valid targets while keeping
   * non-selectable ancestor containers leading to valid targets.
   * When `true`, displays all nodes with invalid targets disabled.
   */
  readonly showInvalidNodes?: boolean;
  /** Hide nodes whose relid starts with any of these prefixes (e.g. `['-s']`) unless `showHiddenInternals` is true. */
  readonly hiddenRelidPrefixes?: readonly string[];
  /** Raw-debug override revealing nodes otherwise matched by `hiddenRelidPrefixes` (default `false`). */
  readonly showHiddenInternals?: boolean;
}

export interface PropertyAttributeSectionRule {
  readonly title: string;
  /** Explicit attribute names assigned to this section. */
  readonly keys?: readonly string[];
  /** Optional predicate classifying attributes dynamically (e.g. own vs inherited vs technical). */
  readonly match?: (info: {
    readonly name: string;
    readonly isInherited: boolean;
    readonly value: unknown;
    readonly node: import('./gme-client.js').GmeNodeLike;
  }) => boolean;
}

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
  /** Property/pointer keys (e.g. `'pointers.base'`, `'attributes.srcPath'`) hidden unless `showHiddenInternals` is `true`. */
  readonly internalKeys?: readonly string[];
  /** Force specific property names or qualified `group.name` keys read-only */
  readonly readOnlyKeys?: readonly string[];
  /** Hide pointers whose name starts with any of these prefixes (e.g. `['t-']`) unless `showHiddenInternals` is true. */
  readonly hiddenPointerPrefixes?: readonly string[];
  /** Pointer names explicitly exempted from `hiddenPointerPrefixes` (so domain pointers remain visible). */
  readonly visiblePointers?: readonly string[];
  /** Optional display label overrides per pointer name when `showHiddenInternals` is false (e.g. `{ 't-src': 'source' }`). */
  readonly pointerLabels?: Readonly<Record<string, string>>;
  /** Optional context-aware pointer label resolver when `showHiddenInternals` is false (e.g. by meta type). */
  readonly formatPointerLabel?: (info: {
    readonly name: string;
    readonly node: GmeNodeLike;
    readonly client: GmeClientLike;
  }) => string | undefined;
  /** Optional display formatter for pointer target names when `showHiddenInternals` is false (e.g. qualified SysML names). */
  readonly formatPointerTarget?: (info: {
    readonly pointerName: string;
    readonly targetId: string;
    readonly targetNode: GmeNodeLike | null;
    readonly sourceNodes: readonly GmeNodeLike[];
    readonly client: GmeClientLike;
  }) => string | undefined;
  /** When `true` and `showHiddenInternals` is false, omit raw `(<path>)` suffixes on named pointer targets. */
  readonly hidePointerTargetPath?: boolean;
  /** Hide sets whose name starts with any of these prefixes (e.g. `['t-']`) unless `showHiddenInternals` is true. */
  readonly hiddenSetPrefixes?: readonly string[];
  /** Raw-debug override revealing pointers/sets otherwise matched by prefix filters (default `false`). */
  readonly showHiddenInternals?: boolean;
  /**
   * Optional ordered section classifiers for the `Attributes` tab. Each attribute
   * is placed into the first matching section (`subGroup`) and sorted by section order.
   */
  readonly attributeSections?: readonly PropertyAttributeSectionRule[];
  /**
   * Allow setting/clearing the `'base'` pointer from the Property Editor (default `false`).
   * By default, `'base'` is visualized only and cannot be changed via pointer target selection.
   */
  readonly allowBasePointerEdit?: boolean;
  /**
   * Additional pointer names that should be visualized only (cannot be edited or cleared
   * via the pointer target selector), e.g. `['src', 'dst']`.
   */
  readonly readOnlyPointers?: readonly string[];
  /** Configuration for the embedded tree-based pointer target selector. */
  readonly pointerPicker?: PropertyPointerPickerConfig;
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

export type PartBrowserMode = 'panel' | 'popup';

/**
 * Optional internal structure of a META prototype node (default ports, nested
 * child elements, or template data) used when rendering part previews.
 *
 * Ports and nested structures are NOT extracted by default so simple parts
 * incur zero extra work, while leaving the door open for DSMLs whose META
 * nodes define default ports or composite internal structures.
 */
export interface PartPreviewStructure {
  /** Prototype port children of the META node, solved through the shape port pipeline. */
  readonly ports?: readonly PortChildInput[];
  /** Optional port layout rules used when solving `ports`. */
  readonly portLayoutRules?: PortLayoutRules;
  /**
   * Optional nested child elements inside the META prototype, exposed to shape
   * templates via `ctx.children()` (`SceneNode.data.children`) and to `renderPreview`.
   */
  readonly children?: readonly SceneNode[];
  /** Optional extra data merged into the preview `SceneNode.data` bag. */
  readonly data?: Record<string, unknown>;
  /**
   * Optional explicit cache fingerprint for this structure. When omitted, the
   * preview cache derives a stable fingerprint from `ports`, `children`, and `data`.
   */
  readonly cacheKey?: string;
}

/**
 * Lightweight structural contract for a Part Browser SVG preview cache
 * (`PartPreviewCache` in `@webgme-viz/part-browser`), keeping `@webgme-viz/visualizer`
 * decoupled from `@webgme-viz/part-browser`.
 */
export interface PartPreviewCacheLike {
  readonly size: number;
  clear(): void;
  invalidate(id?: string): void;
}

export interface PartBrowserItem {
  readonly id: string;
  readonly name: string;
  readonly category?: string;
  readonly description?: string;
  readonly color?: string;
  readonly borderColor?: string;
  readonly textColor?: string;
  /**
   * The part's own `SVGIcon` registry value (inline SVG markup, a `preset:` id or an asset URL),
   * used to render its preview exactly like an instance would be drawn on the canvas.
   */
  readonly svgIcon?: string;
  readonly isAbstract?: boolean;
  readonly isConnection?: boolean;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  /** Library namespace of the meta type (`''` / undefined for project types) */
  readonly namespace?: string;
  /** Optional internal structure (prototype ports / nested children) carried directly on the item */
  readonly structure?: PartPreviewStructure;
}

/** `PartBrowserConfig.libraryFilter` value showing every type (classic PartBrowser "ALL") */
export const PART_BROWSER_ALL_NAMESPACES = '*';
/** `PartBrowserConfig.libraryFilter` value hiding library types (classic "Exclude Libraries") */
export const PART_BROWSER_PROJECT_ONLY = '';

/**
 * Structural view of `@webgme-viz/svg-shapes`' `ShapeResolver` (this package does not depend on it):
 * what the Part Browser needs to draw previews with the same shapes as the editor canvas.
 */
export interface PartBrowserShapeResolverLike {
  resolveSync(ctx: never, node?: never): { readonly template: { render(ctx: never): unknown } } | null;
  onShapeLoaded?(listener: (sourceKey: string) => void): () => void;
}

export type PartBrowserView = 'list' | 'grid';

export interface PartBrowserConfig {
  /** Explicit whitelist of placeable type IDs */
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
  /** Show each part with its SVG rendering (default `true`); `false` lists names only */
  readonly showPreviews?: boolean;
  /** Show small square color swatches when `showPreviews: false` (default `true`) */
  readonly showSwatches?: boolean;
  /** Group items under clickable collapsible category headers (default `false`) */
  readonly collapsibleCategories?: boolean;
  /** When `collapsibleCategories: true`, start categories collapsed until clicked or filtered (default `false`) */
  readonly defaultCollapsedCategories?: boolean;
  /** Initial layout: one part per row with its preview (`'list'`, default) or a tile grid (`'grid'`) */
  readonly view?: PartBrowserView;
  /** Size the parts are rendered at before being scaled into the thumbnail (default `{ w: 140, h: 72 }`) */
  readonly previewNodeSize?: { readonly w: number; readonly h: number };
  /**
   * Shapes used for the previews. Flavors pass their own resolver so a part looks like its
   * instances on the canvas; default is the stock model resolver (`SVGIcon` > asset > default box).
   */
  readonly shapeResolver?: PartBrowserShapeResolverLike;
  /** Full control: return SVG markup for a part (sanitized), or `null` for the default rendering */
  readonly renderPreview?: (
    item: PartBrowserItem,
    structure?: PartPreviewStructure | null,
  ) => string | null;
  /**
   * Optional hook inspecting a META node (and client) to extract its internal structure
   * (prototype ports, nested children, or template data) for preview rendering and caching.
   * Omitted by default — only the part's own shape is rendered unless supplied.
   */
  readonly resolveStructure?: (
    item: PartBrowserItem,
    node: GmeNodeLike | null,
    client: GmeClientLike | null,
  ) => PartPreviewStructure | null | undefined;
  /**
   * Cache rendered SVG previews across re-renders and pre-warm them from all loaded META nodes
   * when a project/client attaches (default `true`). Set `false` to disable caching.
   */
  readonly cachePreviews?: boolean;
  /**
   * Optional shared `PartPreviewCache` instance (e.g. pre-warmed right after project load or
   * shared across multiple Part Browser widgets). When omitted, `<gme-part-browser>` owns its own cache.
   */
  readonly previewCache?: PartPreviewCacheLike;
  /** Optional custom context-driven resolver overriding automatic valid-children discovery */
  readonly resolveItems?: (
    ctx: ScopeContext,
    client: GmeClientLike,
  ) => readonly PartBrowserItem[];
  /** Optional direct-creation handler when a user clicks an item (in popup or inplace mode) */
  readonly onCreate?: (
    item: PartBrowserItem,
    ctx: ScopeContext,
    client: GmeClientLike,
    worldPos?: Point,
  ) => void;
}

export interface PartBrowserActionOptions {
  readonly id?: string;
  readonly label?: string;
  readonly surfaces?: readonly FlavorActionSurface[];
}

/**
 * Reusable action that dispatches a `'part-browser'` modal request.
 * Any installed Part Browser package (`@webgme-viz/part-browser`) or custom
 * host UI can wire itself to handle this request.
 */
export function createOpenPartBrowserAction(
  options: PartBrowserActionOptions = {},
): FlavorActionDescriptor {
  return {
    id: options.id ?? 'gme:open-part-browser',
    label: options.label ?? '+ Part Browser...',
    group: 'create',
    surfaces: options.surfaces ?? ['canvas-context'],
    isEnabled: (_ctx, client) => !client.isProjectReadOnly?.() && !client.isCommitReadOnly?.(),
    async run({ requestModal }) {
      await requestModal({
        kind: 'part-browser',
        title: 'Part Browser',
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
 * `@webgme-viz/part-browser`, etc.) can wire themselves cleanly without a hard
 * dependency on `@webgme-viz/diagram-canvas`.
 */
export interface ModalHostLike {
  registerModalHandler(kind: string, handler: RegisteredModalHandler): () => void;
  getVisualizer?(): WebGMEVisualizer | null;
}

export type ToolbarDisplayMode = 'icon-only' | 'icon-text' | 'text';

export interface ToolbarButtonItemLike {
  readonly id: string;
  readonly kind: 'button';
  readonly label: string;
  readonly icon?: string;
  readonly displayMode?: ToolbarDisplayMode;
  readonly title?: string;
  readonly group?: string;
  readonly placement?: 'toolbar' | 'footer';
  readonly align?: 'start' | 'end';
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

import {
  createPropertiesAction,
  type FlavorActionDescriptor,
  type FlavorModalHandler,
  type GmeClientLike,
  type VisualizationFlavor,
} from '@webgme-viz/visualizer';
import { ContainmentScope, type ModelEditorFlavorOptions } from './containment-scope.js';

export interface ModelEditorFlavor extends VisualizationFlavor {
  readonly scope: ContainmentScope;
}

export interface CreateModelEditorFlavorOptions extends ModelEditorFlavorOptions {
  /** Additional or overriding UI-triggered actions (toolbar, context menus, SVG triggers) */
  actions?: readonly FlavorActionDescriptor[];
  /** Optional modal/dialog handler for specialized actions */
  onModalRequest?: FlavorModalHandler;
  /** Optional Property Editor configuration (defaults to hiding the `meta` tab for modelers) */
  propertyEditor?: import('@webgme-viz/visualizer').PropertyEditorConfig;
  /** Optional Part Browser configuration */
  partBrowser?: import('@webgme-viz/visualizer').PartBrowserConfig;
}

function mergeActions(
  builtIns: FlavorActionDescriptor[],
  custom?: readonly FlavorActionDescriptor[],
): FlavorActionDescriptor[] {
  if (!custom || custom.length === 0) return builtIns;
  const map = new Map(builtIns.map((a) => [a.id, a]));
  for (const act of custom) {
    map.set(act.id, act);
  }
  return Array.from(map.values());
}

function isWritable(client: GmeClientLike): boolean {
  return !client.isProjectReadOnly?.() && !client.isCommitReadOnly?.();
}

function buildModelActions(): FlavorActionDescriptor[] {
  return [
    createPropertiesAction(),
    {
      id: 'model:rename-node',
      label: 'Rename Node...',
      group: 'node',
      surfaces: ['node-context'],
      isEnabled: (_ctx, client) => isWritable(client),
      async run({ client, nodeId, node, requestModal }) {
        if (!nodeId) return;
        const currentName = String(client.getNode(nodeId)?.getAttribute('name') ?? node?.name ?? '');
        const res = await requestModal({
          kind: 'rename-node',
          title: 'Rename Node',
          nodeId,
          initialData: { name: currentName },
          form: {
            fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
            submitLabel: 'Rename',
          },
        });
        if (!res || typeof res['name'] !== 'string' || !res['name'].trim()) return;
        client.startTransaction?.('Rename node');
        try {
          client.setAttribute?.(nodeId, 'name', res['name'].trim());
        } finally {
          client.completeTransaction?.('Rename node');
        }
      },
    },
    {
      id: 'model:delete-node',
      label: 'Delete Node',
      group: 'danger',
      shortcut: 'Del',
      surfaces: ['node-context'],
      isEnabled: (_ctx, client) => isWritable(client),
      run({ nodeId, dispatchIntent }) {
        if (!nodeId) return;
        dispatchIntent?.({ type: 'deleteSelection', nodeIds: [nodeId], edgeIds: [] });
      },
    },
    {
      id: 'model:rename-edge',
      label: 'Rename Connection...',
      group: 'edge',
      surfaces: ['edge-context', 'svg-trigger'],
      svgAction: 'edit-edge-label',
      isEnabled: (_ctx, client) => isWritable(client),
      async run({ client, edgeId, edge, requestModal }) {
        if (!edgeId) return;
        const currentName = String(
          client.getNode(edgeId)?.getAttribute('name') ?? edge?.labels?.name ?? '',
        );
        const res = await requestModal({
          kind: 'rename-edge',
          title: 'Rename Connection',
          edgeId,
          initialData: { name: currentName },
          form: {
            fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
            submitLabel: 'Rename',
          },
        });
        if (!res || typeof res['name'] !== 'string' || !res['name'].trim()) return;
        client.startTransaction?.('Rename connection');
        try {
          client.setAttribute?.(edgeId, 'name', res['name'].trim());
        } finally {
          client.completeTransaction?.('Rename connection');
        }
      },
    },
    {
      id: 'model:delete-edge',
      label: 'Delete Connection',
      group: 'danger',
      shortcut: 'Del',
      surfaces: ['edge-context'],
      isEnabled: (_ctx, client) => isWritable(client),
      run({ edgeId, dispatchIntent }) {
        if (!edgeId) return;
        dispatchIntent?.({ type: 'deleteSelection', nodeIds: [], edgeIds: [edgeId] });
      },
    },
  ];
}

/**
 * Creates the predefined `ModelEditor` flavor bundling:
 * - `ContainmentScope` (containment children, aspects, connections, ports, mutations, clipboard)
 * - Model-first `ShapeResolver` wired as `shapeContributor` for territory extra patterns
 * - Standard ModelEditor capabilities (`allowRotation`, `connectToConnection`, `allowDragCopy`)
 * - Built-in node & edge context actions (rename, appearance, delete), overridable via `options.actions`
 */
export function createModelEditorFlavor(
  options: CreateModelEditorFlavorOptions = {},
): ModelEditorFlavor {
  const scope = new ContainmentScope(options);
  const hasInternalFilters =
    (options.hiddenRelidPrefixes?.length ?? 0) > 0 ||
    (options.hiddenPointerPrefixes?.length ?? 0) > 0 ||
    (options.hiddenSetPrefixes?.length ?? 0) > 0;
  const builtIns = buildModelActions();
  if (hasInternalFilters) {
    builtIns.push({
      id: 'model:toggle-internals',
      label: 'Raw Internals',
      group: 'debug',
      surfaces: ['toolbar'],
      isActive: () => scope.getShowHiddenInternals(),
      run({ setContext }) {
        scope.setShowHiddenInternals(!scope.getShowHiddenInternals());
        setContext({});
      },
    });
  }
  const actions = mergeActions(builtIns, options.actions);

  const basePropertyEditor = options.propertyEditor ?? { hiddenGroups: ['meta'] };
  const propertyEditor =
    options.hiddenPointerPrefixes !== undefined ||
    options.hiddenSetPrefixes !== undefined ||
    options.showHiddenInternals !== undefined
      ? {
          ...basePropertyEditor,
          ...(options.hiddenPointerPrefixes !== undefined
            ? { hiddenPointerPrefixes: options.hiddenPointerPrefixes }
            : {}),
          ...(options.hiddenSetPrefixes !== undefined
            ? { hiddenSetPrefixes: options.hiddenSetPrefixes }
            : {}),
          ...(options.showHiddenInternals !== undefined
            ? { showHiddenInternals: options.showHiddenInternals }
            : {}),
        }
      : basePropertyEditor;

  return {
    id: 'model-editor',
    scope,
    shapeContributor: scope.shapeResolver,
    actions,
    onModalRequest: options.onModalRequest,
    propertyEditor,
    // Previews use the scope's shape resolver so a part looks like its instances on the canvas
    partBrowser: { shapeResolver: scope.shapeResolver, ...options.partBrowser },
    capabilities: {
      allowRotation: options.allowRotation ?? true,
      connectToConnection: options.connectToConnection ?? true,
      allowDragCopy: options.allowDragCopy ?? true,
      editableTabs: false,
    },
  };
}

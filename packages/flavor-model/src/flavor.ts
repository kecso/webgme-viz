import type {
  FlavorActionDescriptor,
  FlavorModalHandler,
  GmeClientLike,
  VisualizationFlavor,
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
      id: 'model:edit-appearance',
      label: 'Edit Appearance...',
      group: 'node',
      surfaces: ['node-context'],
      isEnabled: (_ctx, client) => isWritable(client),
      async run({ client, nodeId, node, requestModal }) {
        if (!nodeId) return;
        const gmeNode = client.getNode(nodeId);
        const res = await requestModal({
          kind: 'node-appearance',
          title: 'Node Appearance',
          nodeId,
          initialData: {
            color: String(gmeNode?.getRegistry('color') ?? node?.color ?? '#f8fafc'),
            borderColor: String(gmeNode?.getRegistry('borderColor') ?? node?.borderColor ?? '#334155'),
            textColor: String(gmeNode?.getRegistry('textColor') ?? node?.textColor ?? '#0f172a'),
          },
          form: {
            fields: [
              { name: 'color', label: 'Fill Color', type: 'text', placeholder: '#f8fafc' },
              { name: 'borderColor', label: 'Border Color', type: 'text', placeholder: '#334155' },
              { name: 'textColor', label: 'Text Color', type: 'text', placeholder: '#0f172a' },
            ],
            submitLabel: 'Apply Style',
          },
        });
        if (!res) return;
        client.startTransaction?.('Update node appearance');
        try {
          if (typeof res['color'] === 'string' && res['color'].trim()) {
            client.setRegistry?.(nodeId, 'color', res['color'].trim());
          }
          if (typeof res['borderColor'] === 'string' && res['borderColor'].trim()) {
            client.setRegistry?.(nodeId, 'borderColor', res['borderColor'].trim());
          }
          if (typeof res['textColor'] === 'string' && res['textColor'].trim()) {
            client.setRegistry?.(nodeId, 'textColor', res['textColor'].trim());
          }
        } finally {
          client.completeTransaction?.('Update node appearance');
        }
      },
    },
    {
      id: 'model:delete-node',
      label: 'Delete Node',
      group: 'danger',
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
            fields: [{ name: 'name', label: 'Connection Label', type: 'text', required: true }],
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
  const actions = mergeActions(buildModelActions(), options.actions);

  return {
    id: 'model-editor',
    scope,
    shapeContributor: scope.shapeResolver,
    actions,
    onModalRequest: options.onModalRequest,
    capabilities: {
      allowRotation: options.allowRotation ?? true,
      connectToConnection: options.connectToConnection ?? true,
      allowDragCopy: options.allowDragCopy ?? true,
      editableTabs: false,
    },
  };
}

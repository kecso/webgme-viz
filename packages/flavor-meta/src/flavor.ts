import type {
  FlavorActionDescriptor,
  FlavorModalHandler,
  VisualizationFlavor,
} from '@webgme-viz/visualizer';
import { checkMetaConsistency } from './consistency.js';
import {
  ALL_META_RELATION_KINDS,
  MetaSheetScope,
  type MetaEditorFlavorOptions,
  type MetaRelationKind,
} from './meta-sheet-scope.js';

export interface MetaEditorFlavor extends VisualizationFlavor {
  readonly scope: MetaSheetScope;
}

export interface CreateMetaEditorFlavorOptions extends MetaEditorFlavorOptions {
  /** Additional or overriding UI-triggered actions (matched by id to override built-ins) */
  actions?: readonly FlavorActionDescriptor[];
  /** Decoupled modal handler (AttributeDetails, AspectDetails, ConstraintDetails, ConsistencyReport) */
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

function buildMetaActions(scope: MetaSheetScope): FlavorActionDescriptor[] {
  const modeActions: FlavorActionDescriptor[] = ALL_META_RELATION_KINDS.map((kind) => ({
    id: `meta:mode:${kind}`,
    label: `Mode: ${kind}`,
    surfaces: ['toolbar'],
    isActive: () => scope.activeCreationMode === kind,
    run: () => {
      scope.activeCreationMode = kind;
    },
  }));

  const filterActions: FlavorActionDescriptor[] = ALL_META_RELATION_KINDS.map((kind) => ({
    id: `meta:filter:${kind}`,
    label: `Filter: ${kind}`,
    surfaces: ['toolbar'],
    isActive: (ctx) => ctx.filterState?.[kind] !== false,
    run: ({ context, setContext }) => {
      const current = context.filterState?.[kind] !== false;
      setContext({
        filterState: {
          ...(context.filterState ?? {}),
          [kind]: !current,
        },
      });
    },
  }));

  const consistencyAction: FlavorActionDescriptor = {
    id: 'meta:check-consistency',
    label: 'Check Meta Consistency',
    surfaces: ['toolbar', 'canvas-context'],
    async run({ client, context, requestModal }) {
      const rootNode = client.getNode(scope.getRootId(context));
      const sheetId = scope.getActiveSheetId(context, client);
      const memberIds = rootNode?.getMemberIds?.(sheetId) ?? [];
      const issues = checkMetaConsistency(memberIds, client);
      await requestModal({
        kind: 'consistency-report',
        title: 'Metamodel Consistency Report',
        initialData: { issues, sheetId },
      });
    },
  };

  const addAttributeAction: FlavorActionDescriptor = {
    id: 'add-attribute',
    label: 'Add Attribute',
    surfaces: ['svg-trigger', 'node-context'],
    isEnabled: (ctx, client) => !scope.isReadOnly(ctx, client),
    async run({ client, nodeId, requestModal }) {
      if (!nodeId) return;
      const modalResult = await requestModal({
        kind: 'attribute-details',
        title: 'Add Attribute',
        nodeId,
        initialData: { name: '', type: 'string' },
      });
      const attrName =
        (typeof modalResult?.['name'] === 'string' && modalResult['name'].trim()) ||
        `attr_${Object.keys(client.getNode(nodeId)?.getOwnJsonMeta?.().attributes ?? {}).length + 1}`;
      const schema: Record<string, unknown> = {
        type: String(modalResult?.['type'] ?? 'string'),
      };
      if (modalResult?.['default'] !== undefined) schema['default'] = modalResult['default'];
      client.startTransaction?.(`Add attribute ${attrName}`);
      try {
        client.setAttributeMeta?.(nodeId, attrName, schema);
      } finally {
        client.completeTransaction?.(`Add attribute ${attrName}`);
      }
    },
  };

  const editAttributeAction: FlavorActionDescriptor = {
    id: 'edit-attribute',
    label: 'Edit Attribute',
    surfaces: ['svg-trigger', 'node-context'],
    svgActionPrefix: 'edit-attribute:',
    isEnabled: (ctx, client) => !scope.isReadOnly(ctx, client),
    async run({ client, nodeId, svgAction, requestModal }) {
      if (!nodeId || !svgAction) return;
      const attrName = svgAction.slice('edit-attribute:'.length);
      if (!attrName) return;
      const currentSchema = client.getNode(nodeId)?.getOwnJsonMeta?.().attributes?.[attrName] ?? {
        type: 'string',
      };
      const modalResult = await requestModal({
        kind: 'attribute-details',
        title: `Edit Attribute '${attrName}'`,
        nodeId,
        initialData: { name: attrName, ...currentSchema },
      });
      if (!modalResult) return;

      client.startTransaction?.(`Update attribute ${attrName}`);
      try {
        if (modalResult['delete'] === true) {
          client.delAttributeMeta?.(nodeId, attrName);
        } else {
          const nextName = String(modalResult['name'] ?? attrName);
          if (nextName !== attrName) client.delAttributeMeta?.(nodeId, attrName);
          client.setAttributeMeta?.(nodeId, nextName, {
            type: String(modalResult['type'] ?? currentSchema.type ?? 'string'),
          });
        }
      } finally {
        client.completeTransaction?.(`Update attribute ${attrName}`);
      }
    },
  };

  const addAspectAction: FlavorActionDescriptor = {
    id: 'add-aspect',
    label: 'Add Aspect',
    surfaces: ['svg-trigger', 'node-context'],
    isEnabled: (ctx, client) => !scope.isReadOnly(ctx, client),
    async run({ client, nodeId, requestModal }) {
      if (!nodeId) return;
      const modalResult = await requestModal({
        kind: 'aspect-details',
        title: 'Add Aspect',
        nodeId,
        initialData: { name: '', targetId: '' },
      });
      if (!modalResult || typeof modalResult['name'] !== 'string' || !modalResult['name'].trim()) {
        return;
      }
      client.startTransaction?.(`Add aspect ${modalResult['name']}`);
      try {
        client.setAspectMetaTarget?.(
          nodeId,
          modalResult['name'].trim(),
          String(modalResult['targetId'] ?? nodeId),
        );
      } finally {
        client.completeTransaction?.(`Add aspect ${modalResult['name']}`);
      }
    },
  };

  const addConstraintAction: FlavorActionDescriptor = {
    id: 'add-constraint',
    label: 'Add Constraint',
    surfaces: ['svg-trigger', 'node-context'],
    isEnabled: (ctx, client) => !scope.isReadOnly(ctx, client),
    async run({ client, nodeId, requestModal }) {
      if (!nodeId) return;
      const modalResult = await requestModal({
        kind: 'constraint-details',
        title: 'Add Constraint',
        nodeId,
        initialData: { name: '', script: '', priority: 1 },
      });
      if (!modalResult || typeof modalResult['name'] !== 'string' || !modalResult['name'].trim()) {
        return;
      }
      client.startTransaction?.(`Add constraint ${modalResult['name']}`);
      try {
        client.setConstraint?.(nodeId, modalResult['name'].trim(), {
          script: String(modalResult['script'] ?? ''),
          priority: Number(modalResult['priority'] ?? 1),
        });
      } finally {
        client.completeTransaction?.(`Add constraint ${modalResult['name']}`);
      }
    },
  };

  return [
    ...modeActions,
    ...filterActions,
    consistencyAction,
    addAttributeAction,
    editAttributeAction,
    addAspectAction,
    addConstraintAction,
  ];
}

/**
 * Creates the predefined `MetaEditor` flavor running on the exact same
 * unified visualizer engine as `ModelEditor`:
 * - `MetaSheetScope` (2-stage ROOT -> Sheet territory expansion, 5 meta-rule edge types, editable tabs)
 * - Preset-first `ShapeResolver` (`preset:meta-card` & `preset:meta-doc-note`)
 * - Full set of declarative UI-triggered `FlavorActionDescriptor`s (5 creation modes, 5 relation filters,
 *   consistency checker, and SVG card attribute/aspect/constraint actions via decoupled `onModalRequest`)
 */
export function createMetaEditorFlavor(
  options: CreateMetaEditorFlavorOptions = {},
): MetaEditorFlavor {
  const scope = new MetaSheetScope(options);
  const actions = mergeActions(buildMetaActions(scope), options.actions);

  return {
    id: 'meta-editor',
    scope,
    shapeContributor: scope.shapeResolver,
    actions,
    onModalRequest: options.onModalRequest,
    capabilities: {
      allowRotation: false,
      connectToConnection: false,
      allowDragCopy: false,
      editableTabs: true,
    },
  };
}

import type {
  ActionFormSchema,
  FlavorActionDescriptor,
  FlavorModalHandler,
  GmeClientLike,
  VisualizationFlavor,
} from '@webgme-viz/visualizer';
import { checkMetaConsistency } from './consistency.js';
import {
  ALL_META_RELATION_KINDS,
  MetaSheetScope,
  decodeMetaEdgeId,
  formatMultiplicity,
  parseMultiplicity,
  type MetaEditorFlavorOptions,
} from './meta-sheet-scope.js';

export interface MetaEditorFlavor extends VisualizationFlavor {
  readonly scope: MetaSheetScope;
}

export interface CreateMetaEditorFlavorOptions extends MetaEditorFlavorOptions {
  /** Additional or overriding UI-triggered actions (matched by id to override built-ins) */
  actions?: readonly FlavorActionDescriptor[];
  /** Decoupled modal handler (AttributeDetails, AspectDetails, ConstraintDetails, Cardinality, ConsistencyReport) */
  onModalRequest?: FlavorModalHandler;
}

const ATTRIBUTE_TYPE_OPTIONS = [
  { value: 'string', label: 'string' },
  { value: 'integer', label: 'integer' },
  { value: 'float', label: 'float' },
  { value: 'boolean', label: 'boolean' },
  { value: 'asset', label: 'asset' },
] as const;

const ADD_ATTRIBUTE_FORM: ActionFormSchema = {
  fields: [
    { name: 'name', label: 'Attribute Name', type: 'text', required: true, placeholder: 'e.g. gain' },
    { name: 'type', label: 'Type', type: 'select', required: true, defaultValue: 'string', options: ATTRIBUTE_TYPE_OPTIONS },
    { name: 'default', label: 'Default Value', type: 'text', placeholder: 'Optional default' },
    { name: 'enumValues', label: 'Enum Values (comma-separated)', type: 'text', placeholder: 'e.g. low, medium, high' },
  ],
  submitLabel: 'Add Attribute',
};

const EDIT_ATTRIBUTE_FORM: ActionFormSchema = {
  fields: ADD_ATTRIBUTE_FORM.fields,
  submitLabel: 'Save Attribute',
  dangerAction: { label: 'Delete Attribute', resultKey: 'delete' },
};

const CONSTRAINT_FORM: ActionFormSchema = {
  fields: [
    { name: 'name', label: 'Constraint Name', type: 'text', required: true, placeholder: 'e.g. PositiveGain' },
    { name: 'priority', label: 'Priority', type: 'number', defaultValue: 1, min: 0, max: 100 },
    { name: 'script', label: 'Script', type: 'textarea', placeholder: 'function(core, node, callback) { ... }' },
  ],
  submitLabel: 'Save Constraint',
};

const EDIT_CONSTRAINT_FORM: ActionFormSchema = {
  ...CONSTRAINT_FORM,
  dangerAction: { label: 'Delete Constraint', resultKey: 'delete' },
};

const CARDINALITY_FORM: ActionFormSchema = {
  fields: [
    {
      name: 'preset',
      label: 'Multiplicity Preset',
      type: 'select',
      defaultValue: 'custom',
      options: [
        { value: 'custom', label: 'Custom min / max' },
        { value: '0..*', label: '0..* (any)' },
        { value: '0..1', label: '0..1 (optional)' },
        { value: '1', label: '1 (exactly one)' },
        { value: '1..*', label: '1..* (at least one)' },
      ],
    },
    {
      name: 'min',
      label: 'Min Cardinality',
      type: 'number',
      min: 0,
      defaultValue: 0,
      visibleWhen: { field: 'preset', equals: 'custom' },
    },
    {
      name: 'max',
      label: 'Max Cardinality (* for unbounded)',
      type: 'text',
      defaultValue: '*',
      placeholder: '* or integer',
      pattern: '^(\\*|\\d+)$',
      visibleWhen: { field: 'preset', equals: 'custom' },
    },
  ],
  submitLabel: 'Update Cardinality',
};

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

function buildAttributeSchema(
  modalResult: Record<string, unknown> | null,
  fallbackType = 'string',
): Record<string, unknown> {
  const schema: Record<string, unknown> = {
    type: String(modalResult?.['type'] ?? fallbackType),
  };
  if (modalResult?.['default'] !== undefined && modalResult['default'] !== '') {
    schema['default'] = modalResult['default'];
  }
  if (typeof modalResult?.['enumValues'] === 'string' && modalResult['enumValues'].trim().length > 0) {
    schema['enum'] = modalResult['enumValues']
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return schema;
}

function withTx(client: GmeClientLike, msg: string, fn: () => void): void {
  client.startTransaction?.(msg);
  try {
    fn();
  } finally {
    client.completeTransaction?.(msg);
  }
}

function resolveCardinalityResult(
  modalResult: Record<string, unknown>,
): { min: number; max: number } | null {
  if (typeof modalResult['multiplicity'] === 'string') {
    return parseMultiplicity(modalResult['multiplicity']);
  }
  const preset = typeof modalResult['preset'] === 'string' ? modalResult['preset'] : 'custom';
  if (preset !== 'custom') {
    return parseMultiplicity(preset);
  }
  const minRaw = modalResult['min'];
  const maxRaw = modalResult['max'];
  const min = minRaw === '' || minRaw === undefined ? -1 : Number(minRaw);
  const max =
    maxRaw === '' || maxRaw === undefined || String(maxRaw).trim() === '*' ? -1 : Number(maxRaw);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (max !== -1 && min >= 0 && max < min) return null;
  return { min, max };
}

function buildMetaActions(scope: MetaSheetScope): FlavorActionDescriptor[] {
  const writable = (ctx: Parameters<MetaSheetScope['isReadOnly']>[0], client: GmeClientLike) =>
    !scope.isReadOnly(ctx, client);

  const modeActions: FlavorActionDescriptor[] = ALL_META_RELATION_KINDS.map((kind) => ({
    id: `meta:mode:${kind}`,
    label: `Mode: ${kind}`,
    group: 'mode',
    surfaces: ['toolbar'],
    isActive: () => scope.activeCreationMode === kind,
    run: () => {
      scope.activeCreationMode = kind;
    },
  }));

  const filterActions: FlavorActionDescriptor[] = ALL_META_RELATION_KINDS.map((kind) => ({
    id: `meta:filter:${kind}`,
    label: `Filter: ${kind}`,
    group: 'filter',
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

  const createMetaNodeAction: FlavorActionDescriptor = {
    id: 'meta:create-node',
    label: '+ New Meta Node',
    group: 'sheet',
    surfaces: ['toolbar', 'canvas-context'],
    isEnabled: writable,
    async run({ client, context, requestModal }) {
      const modalResult = await requestModal({
        kind: 'create-meta-node',
        title: 'Create Meta Node',
        form: {
          fields: [
            { name: 'name', label: 'Meta Type Name', type: 'text', required: true, placeholder: 'e.g. Sensor' },
            { name: 'isAbstract', label: 'Abstract Type', type: 'boolean', defaultValue: false },
          ],
          submitLabel: 'Create Node',
        },
        initialData: { name: '', isAbstract: false },
      });
      if (!modalResult || typeof modalResult['name'] !== 'string' || !modalResult['name'].trim()) {
        return;
      }
      const rootId = scope.getRootId(context);
      const sheetId = scope.getActiveSheetId(context, client);
      const memberCount = client.getNode(rootId)?.getMemberIds?.(sheetId)?.length ?? 0;
      const name = modalResult['name'].trim();
      const pos = { x: 80 + (memberCount % 4) * 230, y: 60 + Math.floor(memberCount / 4) * 180 };

      withTx(client, `Create meta node ${name}`, () => {
        const newId = client.createNode?.({ parentId: rootId, baseId: rootId, position: pos });
        if (!newId) return;
        client.setAttribute?.(newId, 'name', name);
        if (modalResult['isAbstract'] === true) {
          client.setRegistry?.(newId, 'isAbstract', true);
        }
        client.addMember?.(rootId, newId, sheetId);
        client.setMemberRegistry?.(rootId, sheetId, newId, 'position', pos);
      });
    },
  };

  const consistencyAction: FlavorActionDescriptor = {
    id: 'meta:check-consistency',
    label: 'Check Meta Consistency',
    group: 'sheet',
    surfaces: ['toolbar', 'canvas-context'],
    async run({ client, context, requestModal }) {
      const rootNode = client.getNode(scope.getRootId(context));
      const sheetId = scope.getActiveSheetId(context, client);
      const memberIds = rootNode?.getMemberIds?.(sheetId) ?? [];
      const issues = checkMetaConsistency(memberIds, client);
      const lines =
        issues.length === 0
          ? ['✓ No metamodel consistency issues found on this sheet.']
          : issues.map((i) => `[${i.severity.toUpperCase()}] ${i.message}`);
      await requestModal({
        kind: 'consistency-report',
        title: 'Metamodel Consistency Report',
        initialData: { issues, sheetId, report: lines },
        form: {
          fields: [{ name: 'report', label: `Sheet: ${sheetId}`, type: 'readonly-list' }],
          submitLabel: 'Close',
        },
      });
    },
  };

  const addAttributeAction: FlavorActionDescriptor = {
    id: 'add-attribute',
    label: 'Add Attribute...',
    group: 'meta-members',
    surfaces: ['svg-trigger', 'node-context'],
    form: ADD_ATTRIBUTE_FORM,
    isEnabled: writable,
    async run({ client, nodeId, hasModalHandler, requestModal }) {
      if (!nodeId) return;
      const modalResult = await requestModal({
        kind: 'attribute-details',
        title: 'Add Attribute',
        nodeId,
        initialData: { name: '', type: 'string', default: '', enumValues: '' },
        form: ADD_ATTRIBUTE_FORM,
      });
      if (hasModalHandler && !modalResult) return;

      const attrName =
        (typeof modalResult?.['name'] === 'string' && modalResult['name'].trim()) ||
        `attr_${Object.keys(client.getNode(nodeId)?.getOwnJsonMeta?.().attributes ?? {}).length + 1}`;
      const schema = buildAttributeSchema(modalResult, 'string');
      withTx(client, `Add attribute ${attrName}`, () => {
        client.setAttributeMeta?.(nodeId, attrName, schema);
      });
    },
  };

  const editAttributeAction: FlavorActionDescriptor = {
    id: 'edit-attribute',
    label: 'Edit Attribute',
    group: 'meta-members',
    surfaces: ['svg-trigger'],
    svgActionPrefix: 'edit-attribute:',
    form: EDIT_ATTRIBUTE_FORM,
    isEnabled: writable,
    async run({ client, nodeId, svgParam, svgAction, requestModal }) {
      const attrName = svgParam ?? svgAction?.slice('edit-attribute:'.length) ?? '';
      if (!nodeId || !attrName) return;
      const currentSchema = client.getNode(nodeId)?.getOwnJsonMeta?.().attributes?.[attrName] ?? {
        type: 'string',
      };
      const modalResult = await requestModal({
        kind: 'attribute-details',
        title: `Edit Attribute '${attrName}'`,
        nodeId,
        initialData: {
          name: attrName,
          ...currentSchema,
          enumValues: Array.isArray(currentSchema.enum) ? currentSchema.enum.join(', ') : '',
        },
        form: EDIT_ATTRIBUTE_FORM,
      });
      if (!modalResult) return;

      withTx(client, `Update attribute ${attrName}`, () => {
        if (modalResult['delete'] === true) {
          client.delAttributeMeta?.(nodeId, attrName);
        } else {
          const nextName = String(modalResult['name'] ?? attrName).trim() || attrName;
          if (nextName !== attrName) client.delAttributeMeta?.(nodeId, attrName);
          client.setAttributeMeta?.(
            nodeId,
            nextName,
            buildAttributeSchema(modalResult, currentSchema.type ?? 'string'),
          );
        }
      });
    },
  };

  const addAspectAction: FlavorActionDescriptor = {
    id: 'add-aspect',
    label: 'Add Aspect...',
    group: 'meta-members',
    surfaces: ['svg-trigger', 'node-context'],
    isEnabled: writable,
    async run({ client, context, nodeId, requestModal }) {
      if (!nodeId) return;
      const rootNode = client.getNode(scope.getRootId(context));
      const sheetId = scope.getActiveSheetId(context, client);
      const memberIds = rootNode?.getMemberIds?.(sheetId) ?? [];
      const targetOptions = memberIds.map((id) => ({
        value: id,
        label: String(client.getNode(id)?.getAttribute('name') ?? id),
      }));
      const modalResult = await requestModal({
        kind: 'aspect-details',
        title: 'Add Aspect',
        nodeId,
        initialData: { name: '', targetId: targetOptions[0]?.value ?? nodeId },
        form: {
          fields: [
            { name: 'name', label: 'Aspect Name', type: 'text', required: true, placeholder: 'e.g. DataFlow' },
            targetOptions.length > 0
              ? { name: 'targetId', label: 'Included Target Type', type: 'select', options: targetOptions }
              : { name: 'targetId', label: 'Target Node ID', type: 'text', placeholder: nodeId },
          ],
          submitLabel: 'Add Aspect',
        },
      });
      if (!modalResult || typeof modalResult['name'] !== 'string' || !modalResult['name'].trim()) {
        return;
      }
      const aspName = modalResult['name'].trim();
      withTx(client, `Add aspect ${aspName}`, () => {
        client.setAspectMetaTarget?.(nodeId, aspName, String(modalResult['targetId'] ?? nodeId));
      });
    },
  };

  const editAspectAction: FlavorActionDescriptor = {
    id: 'edit-aspect',
    label: 'Edit Aspect',
    group: 'meta-members',
    surfaces: ['svg-trigger'],
    svgActionPrefix: 'edit-aspect:',
    isEnabled: writable,
    async run({ client, nodeId, svgParam, svgAction, requestModal }) {
      const aspName = svgParam ?? svgAction?.slice('edit-aspect:'.length) ?? '';
      if (!nodeId || !aspName) return;
      const targets = client.getNode(nodeId)?.getOwnJsonMeta?.().aspects?.[aspName] ?? [];
      const modalResult = await requestModal({
        kind: 'aspect-details',
        title: `Edit Aspect '${aspName}'`,
        nodeId,
        initialData: { name: aspName, targetId: targets[0] ?? nodeId },
        form: {
          fields: [
            { name: 'name', label: 'Aspect Name', type: 'text', required: true },
            { name: 'targetId', label: 'Add Target ID (optional)', type: 'text' },
          ],
          submitLabel: 'Save Aspect',
          dangerAction: { label: 'Delete Aspect', resultKey: 'delete' },
        },
      });
      if (!modalResult) return;
      withTx(client, `Update aspect ${aspName}`, () => {
        if (modalResult['delete'] === true) {
          client.delAspectMeta?.(nodeId, aspName);
        } else {
          const nextName = String(modalResult['name'] ?? aspName).trim() || aspName;
          const targetId = String(modalResult['targetId'] ?? targets[0] ?? nodeId);
          if (nextName !== aspName) client.delAspectMeta?.(nodeId, aspName);
          client.setAspectMetaTarget?.(nodeId, nextName, targetId);
        }
      });
    },
  };

  const addConstraintAction: FlavorActionDescriptor = {
    id: 'add-constraint',
    label: 'Add Constraint...',
    group: 'meta-members',
    surfaces: ['svg-trigger', 'node-context'],
    form: CONSTRAINT_FORM,
    isEnabled: writable,
    async run({ client, nodeId, requestModal }) {
      if (!nodeId) return;
      const modalResult = await requestModal({
        kind: 'constraint-details',
        title: 'Add Constraint',
        nodeId,
        initialData: { name: '', script: '', priority: 1 },
        form: CONSTRAINT_FORM,
      });
      if (!modalResult || typeof modalResult['name'] !== 'string' || !modalResult['name'].trim()) {
        return;
      }
      const cName = modalResult['name'].trim();
      withTx(client, `Add constraint ${cName}`, () => {
        client.setConstraint?.(nodeId, cName, {
          script: String(modalResult['script'] ?? ''),
          priority: Number(modalResult['priority'] ?? 1),
        });
      });
    },
  };

  const editConstraintAction: FlavorActionDescriptor = {
    id: 'edit-constraint',
    label: 'Edit Constraint',
    group: 'meta-members',
    surfaces: ['svg-trigger'],
    svgActionPrefix: 'edit-constraint:',
    form: EDIT_CONSTRAINT_FORM,
    isEnabled: writable,
    async run({ client, nodeId, svgParam, svgAction, requestModal }) {
      const cName = svgParam ?? svgAction?.slice('edit-constraint:'.length) ?? '';
      if (!nodeId || !cName) return;
      const current = client.getNode(nodeId)?.getOwnJsonMeta?.().constraints?.[cName] ?? {};
      const modalResult = await requestModal({
        kind: 'constraint-details',
        title: `Edit Constraint '${cName}'`,
        nodeId,
        initialData: {
          name: cName,
          priority: typeof current['priority'] === 'number' ? current['priority'] : 1,
          script: typeof current['script'] === 'string' ? current['script'] : '',
        },
        form: EDIT_CONSTRAINT_FORM,
      });
      if (!modalResult) return;
      withTx(client, `Update constraint ${cName}`, () => {
        if (modalResult['delete'] === true) {
          client.delConstraint?.(nodeId, cName);
        } else {
          const nextName = String(modalResult['name'] ?? cName).trim() || cName;
          if (nextName !== cName) client.delConstraint?.(nodeId, cName);
          client.setConstraint?.(nodeId, nextName, {
            script: String(modalResult['script'] ?? ''),
            priority: Number(modalResult['priority'] ?? 1),
          });
        }
      });
    },
  };

  const toggleAbstractAction: FlavorActionDescriptor = {
    id: 'meta:toggle-abstract',
    label: 'Toggle Abstract',
    group: 'node',
    surfaces: ['node-context', 'svg-trigger'],
    svgClickId: 'meta-header-abstract',
    isEnabled: writable,
    run({ client, nodeId }) {
      if (!nodeId) return;
      const gmeNode = client.getNode(nodeId);
      const current = Boolean(gmeNode?.isAbstract?.() || gmeNode?.getRegistry('isAbstract'));
      withTx(client, 'Toggle abstract flag', () => {
        client.setRegistry?.(nodeId, 'isAbstract', !current);
      });
    },
  };

  const renameNodeAction: FlavorActionDescriptor = {
    id: 'meta:rename-node',
    label: 'Rename Meta Node...',
    group: 'node',
    surfaces: ['node-context'],
    isEnabled: writable,
    async run({ client, nodeId, node, requestModal }) {
      if (!nodeId) return;
      const currentName = String(client.getNode(nodeId)?.getAttribute('name') ?? node?.name ?? '');
      const modalResult = await requestModal({
        kind: 'rename-node',
        title: 'Rename Meta Node',
        nodeId,
        initialData: { name: currentName },
        form: {
          fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
          submitLabel: 'Rename',
        },
      });
      if (!modalResult || typeof modalResult['name'] !== 'string' || !modalResult['name'].trim()) {
        return;
      }
      withTx(client, 'Rename meta node', () => {
        client.setAttribute?.(nodeId, 'name', modalResult['name']!.toString().trim());
      });
    },
  };

  const removeFromSheetAction: FlavorActionDescriptor = {
    id: 'meta:remove-from-sheet',
    label: 'Remove from MetaSheet',
    group: 'danger',
    surfaces: ['node-context'],
    isEnabled: writable,
    run({ nodeId, dispatchIntent }) {
      if (!nodeId) return;
      dispatchIntent?.({ type: 'deleteSelection', nodeIds: [nodeId], edgeIds: [] });
    },
  };

  // ---- Edge Actions (Cardinality, Relation Rename, Delete Rule) ----

  const editCardinalityAction: FlavorActionDescriptor = {
    id: 'meta:edit-cardinality',
    label: 'Set Cardinality...',
    group: 'edge',
    surfaces: ['edge-context', 'svg-trigger'],
    svgAction: 'edit-cardinality',
    targetKinds: ['containment', 'pointer', 'set'],
    form: CARDINALITY_FORM,
    isEnabled: writable,
    async run({ client, edgeId, edge, requestModal }) {
      if (!edgeId) return;
      const parsed = decodeMetaEdgeId(edgeId);
      if (!parsed || (parsed.kind !== 'containment' && parsed.kind !== 'pointer' && parsed.kind !== 'set')) {
        return;
      }

      const srcMeta = client.getNode(parsed.srcId)?.getOwnJsonMeta?.();
      let curMin: number | undefined;
      let curMax: number | undefined;
      if (parsed.kind === 'containment') {
        const item = srcMeta?.children?.items?.find((x) => x.id === parsed.dstId);
        curMin = item?.min;
        curMax = item?.max;
      } else if (parsed.relName) {
        const item = srcMeta?.pointers?.[parsed.relName]?.items?.find((x) => x.id === parsed.dstId);
        curMin = item?.min;
        curMax = item?.max;
      }

      const currentText = edge?.labels?.dstText ?? formatMultiplicity(curMin, curMax);
      const modalResult = await requestModal({
        kind: 'cardinality-details',
        title: `Set ${parsed.kind} Cardinality${parsed.relName ? ` (${parsed.relName})` : ''}`,
        description: `Current multiplicity: ${currentText}`,
        edgeId,
        initialData: {
          preset: 'custom',
          min: curMin !== undefined && curMin >= 0 ? curMin : 0,
          max: curMax !== undefined && curMax >= 0 ? String(curMax) : '*',
        },
        form: CARDINALITY_FORM,
      });
      if (!modalResult) return;

      const mult = resolveCardinalityResult(modalResult);
      if (!mult) return;

      withTx(client, 'Update meta cardinality', () => {
        if (parsed.kind === 'containment') {
          client.setChildMeta?.(parsed.srcId, parsed.dstId, mult.min, mult.max);
        } else if (parsed.relName) {
          client.setPointerMetaTarget?.(parsed.srcId, parsed.relName, parsed.dstId, mult.min, mult.max);
        }
      });
    },
  };

  const renameRelationAction: FlavorActionDescriptor = {
    id: 'meta:rename-relation',
    label: 'Rename Relation...',
    group: 'edge',
    surfaces: ['edge-context'],
    targetKinds: ['pointer', 'set'],
    isEnabled: writable,
    async run({ client, edgeId, requestModal }) {
      if (!edgeId) return;
      const parsed = decodeMetaEdgeId(edgeId);
      if (!parsed || !parsed.relName || (parsed.kind !== 'pointer' && parsed.kind !== 'set')) return;

      const modalResult = await requestModal({
        kind: 'rename-relation',
        title: `Rename ${parsed.kind} '${parsed.relName}'`,
        edgeId,
        initialData: { name: parsed.relName },
        form: {
          fields: [{ name: 'name', label: 'Relation Name', type: 'text', required: true }],
          submitLabel: 'Rename',
        },
      });
      if (!modalResult || typeof modalResult['name'] !== 'string') return;
      const nextName = modalResult['name'].trim();
      if (!nextName || nextName === parsed.relName) return;

      const item = client
        .getNode(parsed.srcId)
        ?.getOwnJsonMeta?.()
        .pointers?.[parsed.relName]?.items?.find((x) => x.id === parsed.dstId);
      const min = item?.min ?? -1;
      const max = item?.max ?? (parsed.kind === 'pointer' ? 1 : -1);

      withTx(client, `Rename ${parsed.kind} to ${nextName}`, () => {
        client.delPointerMetaTarget?.(parsed.srcId, parsed.relName!, parsed.dstId);
        client.setPointerMetaTarget?.(parsed.srcId, nextName, parsed.dstId, min, max);
      });
    },
  };

  const deleteRelationAction: FlavorActionDescriptor = {
    id: 'meta:delete-relation',
    label: 'Delete Meta Rule',
    group: 'danger',
    surfaces: ['edge-context'],
    isEnabled: writable,
    run({ edgeId, dispatchIntent }) {
      if (!edgeId) return;
      dispatchIntent?.({ type: 'deleteSelection', nodeIds: [], edgeIds: [edgeId] });
    },
  };

  return [
    ...modeActions,
    ...filterActions,
    createMetaNodeAction,
    consistencyAction,
    addAttributeAction,
    editAttributeAction,
    addAspectAction,
    editAspectAction,
    addConstraintAction,
    editConstraintAction,
    toggleAbstractAction,
    renameNodeAction,
    removeFromSheetAction,
    editCardinalityAction,
    renameRelationAction,
    deleteRelationAction,
  ];
}

/**
 * Creates the predefined `MetaEditor` flavor running on the exact same
 * unified visualizer engine as `ModelEditor`:
 * - `MetaSheetScope` (2-stage ROOT -> Sheet territory expansion, 5 meta-rule edge types, editable tabs)
 * - Preset-first `ShapeResolver` (`preset:meta-card` & `preset:meta-doc-note`)
 * - Full set of structured, schema-form-driven `FlavorActionDescriptor`s for toolbar,
 *   node context menus, edge context menus (cardinality, rename, delete), canvas context menus,
 *   and inline SVG `data-gme-action` / `data-gme-click` triggers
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

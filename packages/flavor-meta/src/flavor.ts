import {
  createPropertiesAction,
  findMetaRuleItem,
  getMetaRuleItems,
  type ActionFormSchema,
  type PartBrowserConfig,
  type PartBrowserItem,
  type FlavorActionDescriptor,
  type FlavorModalHandler,
  type GmeClientLike,
  type VisualizationFlavor,
} from '@webgme-viz/visualizer';
import { checkMetaConsistency } from './consistency.js';
import { addPointerRuleTarget, removePointerRuleTarget, type PointerRuleKind } from './pointer-rules.js';
import {
  ALL_META_RELATION_KINDS,
  MetaSheetScope,
  decodeMetaEdgeId,
  formatMultiplicity,
  isLibraryMetaNode,
  nextMetaSheetId,
  parseMultiplicity,
  readMetaSheets,
  type MetaEditorFlavorOptions,
} from './meta-sheet-scope.js';

export interface MetaEditorFlavor extends VisualizationFlavor {
  readonly scope: MetaSheetScope;
}

export interface CreateMetaEditorFlavorOptions extends MetaEditorFlavorOptions {
  /** Additional or overriding UI-triggered actions (matched by id to override built-ins) */
  actions?: readonly FlavorActionDescriptor[];
  /** Decoupled modal handler (AttributeDetails, Cardinality, CreateMetaNode, ConsistencyReport) */
  onModalRequest?: FlavorModalHandler;
  /** Overrides for the default part-browser config (`createMetaPartBrowserConfig()`) */
  partBrowser?: PartBrowserConfig;
}

/**
 * Lists every meta concept of the project as a part-browser item, library
 * concepts included under their fully qualified names (classic MetaEditor uses
 * `getValidChildrenTypesDetailed(null, true)`, i.e. all meta nodes). Dropping an
 * item onto a sheet either shows it there or derives a new meta type from it.
 */
export function resolveAllMetaConcepts(client: GmeClientLike): PartBrowserItem[] {
  const items: PartBrowserItem[] = [];
  for (const node of client.getAllMetaNodes?.() ?? []) {
    const id = node.getId();
    if (id === '' || node.getRegistry('isMetaDocItem') === true || node.isLibraryRoot?.()) continue;
    const namespace = node.getNamespace?.() ?? '';
    const shortName = String(node.getAttribute('name') ?? id);
    const rawSvg = node.getRegistry('SVGIcon');
    items.push({
      id,
      name: namespace ? (node.getFullyQualifiedName?.() ?? `${namespace}.${shortName}`) : shortName,
      namespace,
      category: namespace ? `${namespace} · Library` : 'Meta Types',
      description: namespace
        ? 'Library concept: show it on this sheet or derive a new meta type'
        : 'Show on this sheet or derive a new meta type',
      isAbstract: Boolean(node.isAbstract?.() || node.getRegistry('isAbstract') === true),
      isConnection: Boolean(node.isConnection?.()),
      color: node.getRegistry('color') as string | undefined,
      borderColor: node.getRegistry('borderColor') as string | undefined,
      textColor: node.getRegistry('textColor') as string | undefined,
      svgIcon: typeof rawSvg === 'string' && rawSvg.trim() ? rawSvg : undefined,
    });
  }
  return items;
}

export function createMetaPartBrowserConfig(overrides: PartBrowserConfig = {}): PartBrowserConfig {
  return {
    hideAbstract: false,
    hideConnections: false,
    resolveItems: (_ctx, client) => resolveAllMetaConcepts(client),
    ...overrides,
  };
}

export const WEB_GME_ATTRIBUTE_TYPES = [
  { value: 'string', label: 'string' },
  { value: 'integer', label: 'integer' },
  { value: 'float', label: 'float' },
  { value: 'boolean', label: 'boolean' },
  { value: 'asset', label: 'asset' },
] as const;

/**
 * Official WebGME `CONSTANTS.ATTRIBUTE_MULTILINE_TYPES` language list
 * from `webgme-engine/src/common/Constants.js` (plus `json`).
 */
export const WEB_GME_MULTILINE_TYPES = [
  { value: '', label: '(plain / default)' },
  { value: 'plaintext', label: 'plaintext' },
  { value: 'c', label: 'c' },
  { value: 'cpp', label: 'cpp' },
  { value: 'csharp', label: 'csharp' },
  { value: 'css', label: 'css' },
  { value: 'erlang', label: 'erlang' },
  { value: 'html', label: 'html' },
  { value: 'java', label: 'java' },
  { value: 'javascript', label: 'javascript' },
  { value: 'json', label: 'json' },
  { value: 'latex', label: 'latex' },
  { value: 'lua', label: 'lua' },
  { value: 'markdown', label: 'markdown' },
  { value: 'mathematica', label: 'mathematica' },
  { value: 'modelica', label: 'modelica' },
  { value: 'python', label: 'python' },
  { value: 'sql', label: 'sql' },
  { value: 'tex', label: 'tex' },
  { value: 'ttcn', label: 'ttcn' },
  { value: 'yaml', label: 'yaml' },
] as const;

/**
 * Full WebGME Attribute Details schema matching classic `AttributeDetailsDialog`:
 * name, description, type, read-only, hidden, enumeration, multiline + syntax language
 * (`multilineType`), password, type-aware default value, regexp, numeric min/max range,
 * and per-line enum values.
 */
export const ATTRIBUTE_DETAILS_FORM: ActionFormSchema = {
  fields: [
    { name: 'name', label: 'Name', type: 'text', required: true, placeholder: 'e.g. gain' },
    { name: 'desc', label: 'Description', type: 'textarea', placeholder: 'Optional attribute description...' },
    {
      name: 'type',
      label: 'Type',
      type: 'select',
      required: true,
      defaultValue: 'string',
      options: WEB_GME_ATTRIBUTE_TYPES,
    },
    { name: 'readonly', label: 'Read-only (settable only on Meta nodes)', type: 'boolean', defaultValue: false },
    { name: 'hidden', label: 'Hidden (omitted from Property Editor GUI)', type: 'boolean', defaultValue: false },
    {
      name: 'isEnum',
      label: 'Enumeration',
      type: 'boolean',
      defaultValue: false,
      visibleWhen: { field: 'type', in: ['string', 'integer', 'float'] },
      mutuallyExclusiveWith: ['multiline', 'isPassword'],
    },
    {
      name: 'multiline',
      label: 'Multiline',
      type: 'boolean',
      defaultValue: false,
      visibleWhen: { field: 'type', equals: 'string' },
      mutuallyExclusiveWith: ['isEnum', 'isPassword'],
    },
    {
      name: 'isPassword',
      label: 'Password',
      type: 'boolean',
      defaultValue: false,
      visibleWhen: { field: 'type', equals: 'string' },
      mutuallyExclusiveWith: ['isEnum', 'multiline'],
    },
    {
      name: 'multilineType',
      label: 'Multiline Language / Subtype',
      type: 'select',
      defaultValue: '',
      options: WEB_GME_MULTILINE_TYPES,
      visibleWhen: [
        { field: 'type', equals: 'string' },
        { field: 'multiline', equals: true },
      ],
    },
    {
      name: 'default',
      label: 'Default Value',
      type: 'text',
      placeholder: 'Optional default value',
      visibleWhen: {
        anyOf: [
          { field: 'type', in: ['integer', 'float'] },
          [
            { field: 'type', equals: 'string' },
            { field: 'multiline', notEquals: true },
          ],
        ],
      },
    },
    {
      name: 'defaultMultiline',
      label: 'Default Value (Multiline)',
      type: 'textarea',
      placeholder: 'Enter multiline default value...',
      visibleWhen: [
        { field: 'type', equals: 'string' },
        { field: 'multiline', equals: true },
      ],
    },
    {
      name: 'defaultBoolean',
      label: 'Default Value',
      type: 'select',
      defaultValue: 'false',
      options: [
        { value: 'true', label: 'TRUE' },
        { value: 'false', label: 'FALSE' },
      ],
      visibleWhen: { field: 'type', equals: 'boolean' },
    },
    {
      name: 'regexp',
      label: 'Regular Expression',
      type: 'text',
      placeholder: 'Pattern without leading/trailing slashes',
      validateRegExp: true,
      visibleWhen: [
        { field: 'type', equals: 'string' },
        { field: 'isEnum', notEquals: true },
      ],
    },
    {
      name: 'min',
      label: 'Minimum Value (inclusive)',
      type: 'number',
      placeholder: 'minimum',
      visibleWhen: [
        { field: 'type', in: ['integer', 'float'] },
        { field: 'isEnum', notEquals: true },
      ],
    },
    {
      name: 'max',
      label: 'Maximum Value (inclusive)',
      type: 'number',
      placeholder: 'maximum',
      visibleWhen: [
        { field: 'type', in: ['integer', 'float'] },
        { field: 'isEnum', notEquals: true },
      ],
    },
    {
      name: 'enumValues',
      label: 'Enumeration Values (one per line)',
      type: 'textarea',
      placeholder: 'Enter each allowed value on its own line',
      visibleWhen: [
        { field: 'type', in: ['string', 'integer', 'float'] },
        { field: 'isEnum', equals: true },
      ],
    },
  ],
  submitLabel: 'Save Attribute',
};

const EDIT_ATTRIBUTE_FORM: ActionFormSchema = {
  ...ATTRIBUTE_DETAILS_FORM,
  dangerAction: { label: 'Delete Attribute', resultKey: 'delete' },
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

function parseNumeric(raw: unknown, type: 'integer' | 'float'): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = type === 'integer' ? Number.parseInt(String(raw), 10) : Number.parseFloat(String(raw));
  return Number.isFinite(num) ? num : undefined;
}

function splitEnumLines(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean);
  if (typeof raw !== 'string') return [];
  const parts = raw.includes('\n') ? raw.split(/\r?\n/) : raw.split(',');
  return parts.map((s) => s.trim()).filter(Boolean);
}

/**
 * Converts modal form output into a normalized WebGME `setAttributeMeta` schema object
 * matching `webgme`'s `AttributeDetailsDialog` conventions.
 */
export function buildAttributeSchemaFromForm(
  modalResult: Record<string, unknown> | null,
  fallbackType = 'string',
): Record<string, unknown> {
  const type = String(modalResult?.['type'] ?? fallbackType);
  const schema: Record<string, unknown> = { type };

  if (typeof modalResult?.['desc'] === 'string' && modalResult['desc'].trim().length > 0) {
    schema['desc'] = modalResult['desc'].trim();
  }
  if (modalResult?.['readonly'] === true) schema['readonly'] = true;
  if (modalResult?.['hidden'] === true) schema['hidden'] = true;

  const isEnum = modalResult?.['isEnum'] === true || (
    modalResult?.['isEnum'] === undefined &&
    typeof modalResult?.['enumValues'] === 'string' &&
    modalResult['enumValues'].trim().length > 0
  );

  if (type === 'integer' || type === 'float') {
    const defNum = parseNumeric(modalResult?.['default'], type);
    if (defNum !== undefined) schema['default'] = defNum;
    if (isEnum) {
      const nums = splitEnumLines(modalResult?.['enumValues'])
        .map((s) => parseNumeric(s, type))
        .filter((n): n is number => n !== undefined);
      if (nums.length > 0) schema['enum'] = nums;
    } else {
      const minNum = parseNumeric(modalResult?.['min'], type);
      const maxNum = parseNumeric(modalResult?.['max'], type);
      if (minNum !== undefined) schema['min'] = minNum;
      if (maxNum !== undefined) schema['max'] = maxNum;
    }
  } else if (type === 'boolean') {
    if (modalResult?.['defaultBoolean'] !== undefined) {
      schema['default'] = modalResult['defaultBoolean'] === true || modalResult['defaultBoolean'] === 'true';
    } else if (modalResult?.['default'] !== undefined) {
      schema['default'] = Boolean(modalResult['default']);
    }
  } else if (type === 'string') {
    if (modalResult?.['multiline'] === true) {
      schema['multiline'] = true;
      if (typeof modalResult['multilineType'] === 'string' && modalResult['multilineType'].trim()) {
        schema['multilineType'] = modalResult['multilineType'].trim();
      }
      const multiDef = modalResult['defaultMultiline'] ?? modalResult['default'];
      if (typeof multiDef === 'string' && multiDef.length > 0) {
        schema['default'] = multiDef;
      }
    } else if (modalResult?.['default'] !== undefined && modalResult['default'] !== '') {
      schema['default'] = String(modalResult['default']);
    }

    if (modalResult?.['isPassword'] === true && !isEnum && modalResult?.['multiline'] !== true) {
      schema['isPassword'] = true;
    }
    if (isEnum) {
      const vals = splitEnumLines(modalResult?.['enumValues']);
      if (vals.length > 0) schema['enum'] = vals;
    } else if (typeof modalResult?.['regexp'] === 'string' && modalResult['regexp'].trim()) {
      schema['regexp'] = modalResult['regexp'].trim();
    }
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

function isProtectedMetaNode(client: GmeClientLike, nodeId?: string): boolean {
  if (!nodeId) return false;
  const gmeNode = client.getNode(nodeId);
  return Boolean(gmeNode?.isLibraryElement?.());
}

function buildMetaActions(scope: MetaSheetScope): FlavorActionDescriptor[] {
  type Ctx = Parameters<MetaSheetScope['isReadOnly']>[0];
  const writable = (ctx: Ctx, client: GmeClientLike) => !scope.isReadOnly(ctx, client);
  const nodeWritable = (ctx: Ctx, client: GmeClientLike, target?: { nodeId?: string }) =>
    writable(ctx, client) && !isLibraryMetaNode(client, target?.nodeId);
  const ruleWritable = (ctx: Ctx, client: GmeClientLike, target?: { edgeId?: string }) => {
    const parsed = target?.edgeId ? decodeMetaEdgeId(target.edgeId) : null;
    return writable(ctx, client) && !isLibraryMetaNode(client, parsed?.srcId);
  };
  const sheetsOf = (ctx: Ctx, client: GmeClientLike) =>
    readMetaSheets(client.getNode(scope.getRootId(ctx)));

  // ---- MetaSheet (multi-diagram) selector & management ----

  const sheetSelectAction: FlavorActionDescriptor = {
    id: 'meta:sheet',
    label: 'Sheet',
    group: 'sheet',
    surfaces: ['toolbar'],
    toolbarOptions: (ctx, client) => sheetsOf(ctx, client).map((s) => ({ value: s.SetID, label: s.title })),
    toolbarValue: (ctx, client) => scope.getActiveSheetId(ctx, client),
    run({ payload, setContext }) {
      if (typeof payload === 'string' && payload) setContext({ activeTabId: payload });
    },
  };

  const addSheetAction: FlavorActionDescriptor = {
    id: 'meta:sheet-add',
    label: '+ Sheet',
    group: 'sheet',
    surfaces: ['toolbar'],
    isEnabled: writable,
    async run({ client, context, setContext, requestModal, hasModalHandler }) {
      const sheets = sheetsOf(context, client);
      const defaultTitle = `Sheet ${sheets.length + 1}`;
      const res = await requestModal({
        kind: 'add-meta-sheet',
        title: 'New MetaSheet',
        initialData: { title: defaultTitle },
        form: {
          fields: [{ name: 'title', label: 'Sheet title', type: 'text', required: true }],
          submitLabel: 'Create Sheet',
        },
      });
      if (hasModalHandler && !res) return;
      const newId = nextMetaSheetId(sheets);
      const title = typeof res?.['title'] === 'string' && res['title'].trim() ? res['title'].trim() : defaultTitle;
      scope.applyIntent({ type: 'addTab', title }, context, client);
      setContext({ activeTabId: newId });
    },
  };

  const renameSheetAction: FlavorActionDescriptor = {
    id: 'meta:sheet-rename',
    label: 'Rename Sheet...',
    group: 'sheet',
    surfaces: ['toolbar'],
    isEnabled: writable,
    async run({ client, context, requestModal }) {
      const sheetId = scope.getActiveSheetId(context, client);
      const current = sheetsOf(context, client).find((s) => s.SetID === sheetId);
      const res = await requestModal({
        kind: 'rename-meta-sheet',
        title: 'Rename MetaSheet',
        initialData: { title: current?.title ?? sheetId },
        form: {
          fields: [{ name: 'title', label: 'Sheet title', type: 'text', required: true }],
          submitLabel: 'Rename',
        },
      });
      const title = typeof res?.['title'] === 'string' ? res['title'].trim() : '';
      if (!title || title === current?.title) return;
      scope.applyIntent({ type: 'renameTab', tabId: sheetId, title }, context, client);
    },
  };

  const deleteSheetAction: FlavorActionDescriptor = {
    id: 'meta:sheet-delete',
    label: 'Delete Sheet',
    group: 'sheet',
    surfaces: ['toolbar'],
    isEnabled: (ctx, client) => writable(ctx, client) && sheetsOf(ctx, client).length > 1,
    async run({ client, context, setContext, requestModal, hasModalHandler }) {
      const sheets = sheetsOf(context, client);
      if (sheets.length <= 1) return;
      const sheetId = scope.getActiveSheetId(context, client);
      const current = sheets.find((s) => s.SetID === sheetId);
      const res = await requestModal({
        kind: 'delete-meta-sheet',
        title: `Delete MetaSheet "${current?.title ?? sheetId}"?`,
        initialData: {
          details: ['Only the sheet and its layout are removed; meta nodes and rules stay in the metamodel.'],
        },
        form: {
          fields: [{ name: 'details', label: 'Delete sheet', type: 'readonly-list' }],
          submitLabel: 'Delete Sheet',
        },
      });
      if (hasModalHandler && !res) return;
      scope.applyIntent({ type: 'deleteTab', tabId: sheetId }, context, client);
      const next = sheets.find((s) => s.SetID !== sheetId);
      if (next) setContext({ activeTabId: next.SetID });
    },
  };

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
        client.setMemberRegistry?.(rootId, newId, sheetId, 'position', pos);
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

  // ---- Attribute Actions (Full WebGME AttributeDetailsDialog Parity) ----

  const addAttributeAction: FlavorActionDescriptor = {
    id: 'add-attribute',
    label: 'Add Attribute...',
    group: 'meta-members',
    surfaces: ['svg-trigger', 'node-context'],
    form: ATTRIBUTE_DETAILS_FORM,
    isVisible: (_ctx, client, target) => !isLibraryMetaNode(client, target?.nodeId),
    isEnabled: nodeWritable,
    async run({ client, nodeId, hasModalHandler, requestModal }) {
      if (!nodeId) return;
      const modalResult = await requestModal({
        kind: 'attribute-details',
        title: 'Add Attribute',
        nodeId,
        initialData: {
          name: '',
          desc: '',
          type: 'string',
          readonly: false,
          hidden: false,
          isEnum: false,
          multiline: false,
          isPassword: false,
          multilineType: '',
          default: '',
          defaultMultiline: '',
          defaultBoolean: 'false',
          regexp: '',
          min: '',
          max: '',
          enumValues: '',
        },
        form: ATTRIBUTE_DETAILS_FORM,
      });
      if (hasModalHandler && !modalResult) return;

      const attrName =
        (typeof modalResult?.['name'] === 'string' && modalResult['name'].trim()) ||
        `attr_${Object.keys(client.getNode(nodeId)?.getOwnJsonMeta?.().attributes ?? {}).length + 1}`;
      const schema = buildAttributeSchemaFromForm(modalResult, 'string');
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
    isEnabled: nodeWritable,
    async run({ client, nodeId, svgParam, svgAction, requestModal }) {
      const attrName = svgParam ?? svgAction?.slice('edit-attribute:'.length) ?? '';
      if (!nodeId || !attrName) return;
      const cur = client.getNode(nodeId)?.getOwnJsonMeta?.().attributes?.[attrName] ?? { type: 'string' };
      const isEnum = Array.isArray(cur.enum) && cur.enum.length > 0;
      const isMultiline = cur.multiline === true;

      const modalResult = await requestModal({
        kind: 'attribute-details',
        title: `Edit Attribute '${attrName}'`,
        nodeId,
        initialData: {
          name: attrName,
          desc: cur.desc ?? '',
          type: cur.type ?? 'string',
          readonly: cur.readonly === true,
          hidden: cur.hidden === true,
          isEnum,
          multiline: isMultiline,
          isPassword: cur.isPassword === true,
          multilineType: cur.multilineType ?? '',
          default: !isMultiline && cur.default !== undefined ? String(cur.default) : '',
          defaultMultiline: isMultiline && cur.default !== undefined ? String(cur.default) : '',
          defaultBoolean: cur.default === true ? 'true' : 'false',
          regexp: cur.regexp ?? '',
          min: cur.min ?? '',
          max: cur.max ?? '',
          enumValues: isEnum ? cur.enum!.join('\n') : '',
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
            buildAttributeSchemaFromForm(modalResult, cur.type ?? 'string'),
          );
        }
      });
    },
  };

  // ---- Context-Driven Node Actions ----

  const inspectBuiltinAction: FlavorActionDescriptor = {
    id: 'meta:inspect-builtin',
    label: 'Inspect Built-in Type...',
    group: 'info',
    surfaces: ['node-context'],
    isVisible: (_ctx, client, target) => isProtectedMetaNode(client, target?.nodeId),
    resolveLabel: (_ctx, client, target) =>
      target?.nodeId && client.getNode(target.nodeId)?.getNamespace?.()
        ? 'Inspect Library Concept...'
        : 'Inspect Built-in Type...',
    async run({ client, nodeId, requestModal }) {
      if (!nodeId) return;
      const gmeNode = client.getNode(nodeId);
      const name = String(gmeNode?.getFullyQualifiedName?.() ?? gmeNode?.getAttribute('name') ?? nodeId);
      const namespace = gmeNode?.getNamespace?.() ?? '';
      const attrNames = Object.keys(gmeNode?.getOwnJsonMeta?.().attributes ?? {});
      await requestModal({
        kind: 'inspect-builtin',
        title: namespace ? `Library Concept: ${name}` : `Built-in Meta Type: ${name}`,
        initialData: {
          details: [
            `ID: ${nodeId}`,
            namespace
              ? `Library "${namespace}": read-only here. Draw rules from your own concepts to it; edit it in its origin project.`
              : 'Protected built-in / library root (cannot be renamed or deleted).',
            `Own attributes: ${attrNames.length > 0 ? attrNames.join(', ') : '(none)'}`,
          ],
        },
        form: {
          fields: [{ name: 'details', label: 'Meta Type Summary', type: 'readonly-list' }],
          submitLabel: 'Close',
        },
      });
    },
  };

  const inspectConnectionMetaAction: FlavorActionDescriptor = {
    id: 'meta:inspect-connection-rules',
    label: 'Inspect Connection Endpoints (src → dst)...',
    group: 'info',
    surfaces: ['node-context'],
    isVisible: (_ctx, client, target) => Boolean(target?.nodeId && client.getNode(target.nodeId)?.isConnection?.()),
    async run({ client, nodeId, requestModal }) {
      if (!nodeId) return;
      const gmeNode = client.getNode(nodeId);
      const pointers = gmeNode?.getOwnJsonMeta?.().pointers ?? {};
      const fmtTargets = (ptrName: string) => {
        const items = getMetaRuleItems(pointers[ptrName]);
        if (items.length === 0) return '(none)';
        return items
          .map((i) => `${String(client.getNode(i.id)?.getAttribute('name') ?? i.id)} [${formatMultiplicity(i.min, i.max)}]`)
          .join(', ');
      };
      await requestModal({
        kind: 'inspect-connection-meta',
        title: `Connection Meta Rules: ${String(gmeNode?.getAttribute('name') ?? nodeId)}`,
        initialData: {
          endpoints: [`src → ${fmtTargets('src')}`, `dst → ${fmtTargets('dst')}`],
        },
        form: {
          fields: [{ name: 'endpoints', label: 'Defined Connection Endpoints', type: 'readonly-list' }],
          submitLabel: 'Close',
        },
      });
    },
  };

  const toggleAbstractAction: FlavorActionDescriptor = {
    id: 'meta:toggle-abstract',
    label: 'Toggle Abstract',
    group: 'node',
    surfaces: ['node-context', 'svg-trigger'],
    svgClickId: 'meta-header-abstract',
    isVisible: (_ctx, client, target) => !isProtectedMetaNode(client, target?.nodeId),
    resolveLabel: (_ctx, client, target) => {
      const gmeNode = target?.nodeId ? client.getNode(target.nodeId) : null;
      const isAbs = Boolean(gmeNode?.isAbstract?.() || gmeNode?.getRegistry('isAbstract'));
      return isAbs ? 'Make Concrete' : 'Make Abstract';
    },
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
    isVisible: (_ctx, client, target) => !isProtectedMetaNode(client, target?.nodeId),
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

  const deleteMetaNodeAction: FlavorActionDescriptor = {
    id: 'meta:delete-node',
    label: 'Delete Meta Node',
    group: 'danger',
    shortcut: 'Del',
    surfaces: ['node-context'],
    isVisible: (_ctx, client, target) => !isProtectedMetaNode(client, target?.nodeId),
    isEnabled: writable,
    run({ client, context, nodeId }) {
      if (!nodeId) return;
      const rootId = scope.getRootId(context);
      const sheetId = scope.getActiveSheetId(context, client);
      withTx(client, 'Delete meta node', () => {
        if (client.delMember) client.delMember(rootId, nodeId, sheetId);
        else client.removeMember?.(rootId, nodeId, sheetId);
        client.deleteNode?.(nodeId);
      });
    },
  };

  // ---- Context-Driven Edge Actions (Cardinality, Relation Rename, Delete Rule) ----

  const editCardinalityAction: FlavorActionDescriptor = {
    id: 'meta:edit-cardinality',
    label: 'Set Cardinality...',
    group: 'edge',
    surfaces: ['edge-context', 'svg-trigger'],
    svgAction: 'edit-cardinality',
    targetKinds: ['containment', 'pointer', 'set'],
    form: CARDINALITY_FORM,
    isEnabled: ruleWritable,
    resolveLabel: (_ctx, _client, target) => {
      const parsed = target?.edgeId ? decodeMetaEdgeId(target.edgeId) : null;
      const mult = target?.edge?.labels?.dstText;
      if (parsed?.relName) {
        return mult ? `Set Cardinality [${parsed.relName}: ${mult}]...` : `Set Cardinality [${parsed.relName}]...`;
      }
      return mult ? `Set Cardinality (${mult})...` : 'Set Cardinality...';
    },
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
        const item = findMetaRuleItem(srcMeta?.children, parsed.dstId);
        curMin = item?.min;
        curMax = item?.max;
      } else if (parsed.relName) {
        const item = findMetaRuleItem(srcMeta?.pointers?.[parsed.relName], parsed.dstId);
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
    isEnabled: ruleWritable,
    resolveLabel: (_ctx, _client, target) => {
      const parsed = target?.edgeId ? decodeMetaEdgeId(target.edgeId) : null;
      return parsed?.relName ? `Rename Relation '${parsed.relName}'...` : 'Rename Relation...';
    },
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

      const item = findMetaRuleItem(
        client.getNode(parsed.srcId)?.getOwnJsonMeta?.().pointers?.[parsed.relName],
        parsed.dstId,
      );
      const min = item?.min ?? -1;
      const max = item?.max ?? (parsed.kind === 'pointer' ? 1 : -1);

      withTx(client, `Rename ${parsed.kind} to ${nextName}`, () => {
        removePointerRuleTarget(client, parsed.srcId, parsed.relName!, parsed.dstId);
        addPointerRuleTarget(client, parsed.srcId, nextName, parsed.dstId, parsed.kind as PointerRuleKind, min, max);
      });
    },
  };

  const deleteRelationAction: FlavorActionDescriptor = {
    id: 'meta:delete-relation',
    label: 'Delete Meta Rule',
    group: 'danger',
    shortcut: 'Del',
    surfaces: ['edge-context'],
    isEnabled: ruleWritable,
    run({ edgeId, dispatchIntent }) {
      if (!edgeId) return;
      dispatchIntent?.({ type: 'deleteSelection', nodeIds: [], edgeIds: [edgeId] });
    },
  };

  return [
    sheetSelectAction,
    addSheetAction,
    renameSheetAction,
    deleteSheetAction,
    ...modeActions,
    ...filterActions,
    createMetaNodeAction,
    consistencyAction,
    createPropertiesAction({ surfaces: ['node-context'] }),
    inspectBuiltinAction,
    inspectConnectionMetaAction,
    addAttributeAction,
    editAttributeAction,
    toggleAbstractAction,
    renameNodeAction,
    removeFromSheetAction,
    deleteMetaNodeAction,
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
 * - Full WebGME Attribute Details schema form (including multiline syntax language, regexp, range, enum, readonly/hidden/password)
 * - Context-driven node & edge actions (cardinality setting, relation rename, element removal)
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
    partBrowser: createMetaPartBrowserConfig(options.partBrowser),
    capabilities: {
      allowRotation: false,
      connectToConnection: false,
      allowDragCopy: false,
      editableTabs: true,
    },
  };
}

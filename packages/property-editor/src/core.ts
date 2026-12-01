import {
  hasExplicitPointerRule,
  isValidPointerTargetNode,
} from '@webgme-viz/tree';
import {
  ALL_PROPERTY_GROUPS,
  createPropertiesAction,
  type CreatePropertiesActionOptions,
  type GmeClientLike,
  type GmeNodeLike,
  type PropertyEditorConfig,
  type PropertyEditorMode,
  type PropertyGroup,
  type PropertyPointerPickerConfig,
} from '@webgme-viz/visualizer';

export {
  ALL_PROPERTY_GROUPS,
  createPropertiesAction,
  type CreatePropertiesActionOptions,
  type PropertyEditorConfig,
  type PropertyEditorMode,
  type PropertyGroup,
  type PropertyPointerPickerConfig,
};

export type PropertyValueType =
  | 'string'
  | 'integer'
  | 'float'
  | 'boolean'
  | 'asset'
  | 'color'
  | 'enum'
  | 'pointer';

/** Classic WebGME Property Editor Meta registry keys. */
export const META_REGISTRY_KEYS = [
  'isPort',
  'isAbstract',
  'validPlugins',
  'usedAddOns',
  'validVisualizers',
  'validDecorators',
] as const;

export const LINE_STYLE_OPTIONS = ['solid', 'dash', 'dot', 'dash-dot'] as const;

export const LINE_ARROW_OPTIONS = [
  'none',
  'arrow-open',
  'arrow-classic',
  'diamond-filled',
  'diamond-hollow',
  'inheritance',
  'oval',
] as const;

export const LINE_LABEL_PLACEMENT_OPTIONS = ['src', 'mid', 'dst'] as const;

export const PORT_ORIENTATION_OPTIONS = ['east-west', 'north-south', 'all'] as const;

interface RegistryKeyMeta {
  readonly key: string;
  readonly label: string;
  readonly subGroup: string;
  readonly valueType: PropertyValueType;
  readonly enumValues?: readonly string[];
  readonly desc?: string;
}

/** Classic WebGME Property Editor Preferences registry keys grouped into Basic, Color, Line, Icon. */
export const PREFERENCES_REGISTRY_SPEC: readonly RegistryKeyMeta[] = [
  { key: 'decorator', label: 'decorator', subGroup: 'Basic', valueType: 'string' },
  {
    key: 'DisplayFormat',
    label: 'DisplayFormat',
    subGroup: 'Basic',
    valueType: 'string',
    desc: 'Template for computing node display text (separate from the name attribute)',
  },
  { key: 'replaceable', label: 'replaceable', subGroup: 'Basic', valueType: 'boolean' },

  { key: 'color', label: 'color', subGroup: 'Color', valueType: 'color' },
  { key: 'borderColor', label: 'borderColor', subGroup: 'Color', valueType: 'color' },
  { key: 'textColor', label: 'textColor', subGroup: 'Color', valueType: 'color' },

  { key: 'lineStyle', label: 'lineStyle', subGroup: 'Line', valueType: 'enum', enumValues: LINE_STYLE_OPTIONS },
  {
    key: 'lineStartArrow',
    label: 'lineStartArrow',
    subGroup: 'Line',
    valueType: 'enum',
    enumValues: LINE_ARROW_OPTIONS,
  },
  {
    key: 'lineEndArrow',
    label: 'lineEndArrow',
    subGroup: 'Line',
    valueType: 'enum',
    enumValues: LINE_ARROW_OPTIONS,
  },
  { key: 'lineWidth', label: 'lineWidth', subGroup: 'Line', valueType: 'integer' },
  {
    key: 'lineLabelPlacement',
    label: 'lineLabelPlacement',
    subGroup: 'Line',
    valueType: 'enum',
    enumValues: LINE_LABEL_PLACEMENT_OPTIONS,
  },
  { key: 'lineLabelXOffset', label: 'lineLabelXOffset', subGroup: 'Line', valueType: 'integer' },
  { key: 'lineLabelYOffset', label: 'lineLabelYOffset', subGroup: 'Line', valueType: 'integer' },
  { key: 'boxDecoration', label: 'boxDecoration', subGroup: 'Line', valueType: 'string' },

  { key: 'SVGIcon', label: 'SVGIcon', subGroup: 'Icon', valueType: 'string' },
  { key: 'PortSVGIcon', label: 'PortSVGIcon', subGroup: 'Icon', valueType: 'string' },
  {
    key: 'portOrientation',
    label: 'portOrientation',
    subGroup: 'Icon',
    valueType: 'enum',
    enumValues: PORT_ORIENTATION_OPTIONS,
  },
  { key: 'TreeItemCollapsedIcon', label: 'TreeItemCollapsedIcon', subGroup: 'Icon', valueType: 'string' },
  { key: 'TreeItemExpandedIcon', label: 'TreeItemExpandedIcon', subGroup: 'Icon', valueType: 'string' },
];

export const PREFERENCES_REGISTRY_KEYS: readonly string[] = PREFERENCES_REGISTRY_SPEC.map((s) => s.key);

export interface PropertyItem {
  readonly key: string;
  readonly name: string;
  readonly group: PropertyGroup;
  readonly subGroup?: string;
  readonly value: unknown;
  readonly valueType: PropertyValueType;
  /** True when all selected nodes share the same value (false displays "<multiple values>") */
  readonly isCommon: boolean;
  /** True when none of the selected nodes have an own override (inherited from base/meta) */
  readonly isInherited: boolean;
  readonly readOnly: boolean;
  readonly desc?: string;
  readonly min?: number;
  readonly max?: number;
  readonly regexp?: string;
  readonly enumValues?: readonly (string | number)[];
  readonly multiline?: boolean;
  readonly multilineType?: string;
  readonly isPassword?: boolean;
  /** For pointer items: resolved target node's `name` attribute (if loaded) */
  readonly targetName?: string;
}

export interface PropertyNodeSummary {
  readonly id: string;
  readonly name: string;
  readonly guid?: string;
  readonly libraryGuid?: string;
  readonly metaTypeId?: string;
  readonly metaTypeName?: string;
}

export interface PropertyInspection {
  readonly nodeIds: readonly string[];
  readonly readOnly: boolean;
  readonly summary?: PropertyNodeSummary;
  readonly groups: Record<PropertyGroup, PropertyItem[]>;
}

export type InspectPropertiesOptions = PropertyEditorConfig;

/** Resolves the effective ordered list of visible Property Editor tabs from config. */
export function resolveEffectivePropertyGroups(
  config: PropertyEditorConfig = {},
): PropertyGroup[] {
  const base = config.groups && config.groups.length > 0 ? config.groups : ALL_PROPERTY_GROUPS;
  const hidden = new Set(config.hiddenGroups ?? []);
  return base.filter((g) => !hidden.has(g));
}

export interface PropertyChangeResult {
  readonly ok: boolean;
  readonly error?: string;
}

function isKeyListed(list: ReadonlySet<string>, group: PropertyGroup, name: string): boolean {
  return list.has(name) || list.has(`${group}.${name}`);
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return false;
  if (typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

function isNodeReadOnly(node: GmeNodeLike, client: GmeClientLike): boolean {
  return Boolean(
    client.isProjectReadOnly?.() ||
      client.isCommitReadOnly?.() ||
      node.isLibraryRoot?.() ||
      node.isLibraryElement?.(),
  );
}

function getAttributeMetaForNode(node: GmeNodeLike, attrName: string): Record<string, unknown> | undefined {
  const fromMethod = node.getAttributeMeta?.(attrName);
  if (fromMethod) return fromMethod;
  const fromJson = node.getJsonMeta?.().attributes?.[attrName] ?? node.getOwnJsonMeta?.().attributes?.[attrName];
  return fromJson as Record<string, unknown> | undefined;
}

function getAttributeNamesForNode(node: GmeNodeLike): string[] {
  const names = new Set<string>();
  for (const n of node.getValidAttributeNames?.() ?? []) names.add(n);
  for (const n of node.getAttributeNames?.() ?? []) names.add(n);
  for (const n of Object.keys(node.getJsonMeta?.().attributes ?? {})) names.add(n);
  for (const n of Object.keys(node.getOwnJsonMeta?.().attributes ?? {})) names.add(n);
  if (node.getAttribute('name') !== undefined) names.add('name');
  return Array.from(names).sort((a, b) => (a === 'name' ? -1 : b === 'name' ? 1 : a.localeCompare(b)));
}

function isOwnAttribute(node: GmeNodeLike, name: string): boolean {
  if (node.getOwnAttributeNames) {
    return node.getOwnAttributeNames().includes(name);
  }
  if (node.getOwnAttribute) {
    return node.getOwnAttribute(name) !== undefined;
  }
  return node.getAttribute(name) !== undefined;
}

function isOwnRegistry(node: GmeNodeLike, key: string): boolean {
  if (node.getOwnRegistryNames) {
    return node.getOwnRegistryNames().includes(key);
  }
  if (node.getOwnRegistry) {
    return node.getOwnRegistry(key) !== undefined;
  }
  return node.getRegistry(key) !== undefined;
}

function resolveAttributeValueType(meta: Record<string, unknown> | undefined, val: unknown): PropertyValueType {
  if (Array.isArray(meta?.['enum']) && meta['enum'].length > 0) return 'enum';
  const rawType = typeof meta?.['type'] === 'string' ? meta['type'] : undefined;
  if (rawType === 'integer' || rawType === 'float' || rawType === 'boolean' || rawType === 'asset') {
    return rawType;
  }
  if (rawType === 'string') return 'string';
  if (typeof val === 'boolean') return 'boolean';
  if (typeof val === 'number') return Number.isInteger(val) ? 'integer' : 'float';
  return 'string';
}

function isOwnPointer(node: GmeNodeLike, ptrName: string): boolean {
  if (node.getOwnPointerNames) {
    return node.getOwnPointerNames().includes(ptrName);
  }
  if (node.getOwnPointerId) {
    return node.getOwnPointerId(ptrName) !== undefined;
  }
  return true;
}

function getPointerNamesForNode(node: GmeNodeLike): Set<string> {
  const set = new Set<string>();
  for (const name of node.getPointerNames?.() ?? []) set.add(name);
  for (const name of node.getValidPointerNames?.() ?? []) set.add(name);
  if (node.getBaseId?.() !== null && node.getBaseId?.() !== undefined) {
    set.add('base');
  }
  return set;
}

/**
 * Determines whether a pointer is read-only (visualized only) in the Property Editor.
 *
 * By default, `'base'` is read-only (visualized only) unless `config.allowBasePointerEdit`
 * is explicitly set to `true`. Additional pointer names can be locked via
 * `config.readOnlyPointers` or `config.readOnlyKeys`.
 */
export function isPointerReadOnly(
  pointerName: string,
  config: PropertyEditorConfig = {},
  nodeReadOnly = false,
): boolean {
  if (nodeReadOnly) return true;
  if (pointerName === 'base' && config.allowBasePointerEdit !== true) return true;
  const readOnlyPointers = new Set(config.readOnlyPointers ?? []);
  if (readOnlyPointers.has(pointerName)) return true;
  const readOnlyKeys = new Set(config.readOnlyKeys ?? []);
  return isKeyListed(readOnlyKeys, 'pointers', pointerName);
}

/**
 * Inspects one or more WebGME nodes and computes the configurable 4-group Property Editor
 * model (`Attributes`, `Pointers`, `Meta`, `Preferences`), supporting tab/subgroup/key
 * blacklisting, multi-selection intersection, inherited-vs-own tracking, and read-only rules.
 */
export function inspectNodeProperties(
  client: GmeClientLike,
  nodeIds: readonly string[],
  options: InspectPropertiesOptions = {},
): PropertyInspection {
  const showHidden = options.showHidden ?? false;
  const activeGroups = new Set<PropertyGroup>(resolveEffectivePropertyGroups(options));
  const hiddenKeys = new Set(options.hiddenKeys ?? []);
  const hiddenSubGroups = new Set(options.hiddenSubGroups ?? []);
  const readOnlyKeys = new Set(options.readOnlyKeys ?? []);
  const nodes: GmeNodeLike[] = [];
  for (const id of nodeIds) {
    const n = client.getNode(id);
    if (n) nodes.push(n);
  }

  const groups: Record<PropertyGroup, PropertyItem[]> = {
    attributes: [],
    pointers: [],
    meta: [],
    preferences: [],
  };

  if (nodes.length === 0) {
    return {
      nodeIds: [],
      readOnly: Boolean(client.isProjectReadOnly?.() || client.isCommitReadOnly?.()),
      groups,
    };
  }

  const allReadOnly = nodes.some((n) => isNodeReadOnly(n, client));
  let summary: PropertyNodeSummary | undefined;
  if (nodes.length === 1) {
    const single = nodes[0]!;
    const metaTypeId = single.getMetaTypeId?.() ?? single.getBaseId?.() ?? undefined;
    const metaTypeNode = metaTypeId ? client.getNode(metaTypeId) : null;
    summary = {
      id: single.getId(),
      name: String(single.getAttribute('name') ?? single.getId()),
      guid: single.getGuid?.(),
      libraryGuid: single.isLibraryElement?.() ? (single.getLibraryGuid?.() ?? undefined) : undefined,
      metaTypeId: metaTypeId || undefined,
      metaTypeName: metaTypeNode ? String(metaTypeNode.getAttribute('name') ?? metaTypeId) : undefined,
    };
  }

  // 1. Attributes (intersection across selected nodes)
  if (activeGroups.has('attributes')) {
    const firstNames = getAttributeNamesForNode(nodes[0]!);
    const commonNames = firstNames.filter((name) =>
      nodes.every((n) => getAttributeNamesForNode(n).includes(name)),
    );

    for (const attrName of commonNames) {
      if (isKeyListed(hiddenKeys, 'attributes', attrName)) continue;
      const meta0 = getAttributeMetaForNode(nodes[0]!, attrName);
      if (!showHidden && meta0?.['hidden'] === true) continue;

      const vals = nodes.map((n) => n.getAttribute(attrName));
      const isCommon = vals.every((v) => valuesEqual(v, vals[0]));
      const anyOwn = nodes.some((n) => isOwnAttribute(n, attrName));
      const metaReadonly = meta0?.['readonly'] === true && nodes.some((n) => !n.isMetaNode?.());
      const valueType = resolveAttributeValueType(meta0, vals[0]);

      groups.attributes.push({
        key: `attributes.${attrName}`,
        name: attrName,
        group: 'attributes',
        value: isCommon ? vals[0] : undefined,
        valueType,
        isCommon,
        isInherited: !anyOwn,
        readOnly: allReadOnly || metaReadonly || isKeyListed(readOnlyKeys, 'attributes', attrName),
        desc: typeof meta0?.['desc'] === 'string' ? meta0['desc'] : undefined,
        min: typeof meta0?.['min'] === 'number' ? meta0['min'] : undefined,
        max: typeof meta0?.['max'] === 'number' ? meta0['max'] : undefined,
        regexp: typeof meta0?.['regexp'] === 'string' ? meta0['regexp'] : undefined,
        enumValues: Array.isArray(meta0?.['enum']) ? (meta0['enum'] as (string | number)[]) : undefined,
        multiline: meta0?.['multiline'] === true,
        multilineType: typeof meta0?.['multilineType'] === 'string' ? meta0['multilineType'] : undefined,
        isPassword: meta0?.['isPassword'] === true,
      });
    }
  }

  // 2. Pointers (intersection across selected nodes)
  if (activeGroups.has('pointers')) {
    const ptrSets = nodes.map((n) => getPointerNamesForNode(n));
    const firstPtrs = Array.from(ptrSets[0] ?? []).sort((a, b) =>
      a === 'base' ? -1 : b === 'base' ? 1 : a.localeCompare(b),
    );
    const commonPtrs = firstPtrs.filter((p) => ptrSets.every((s) => s.has(p)));

    for (const ptrName of commonPtrs) {
      if (isKeyListed(hiddenKeys, 'pointers', ptrName)) continue;
      const targets = nodes.map(
        (n) => n.getPointerId?.(ptrName) ?? (ptrName === 'base' ? (n.getBaseId?.() ?? null) : null),
      );
      const isCommon = targets.every((t) => t === targets[0]);
      const targetId = isCommon ? targets[0] : undefined;
      const targetNode = typeof targetId === 'string' ? client.getNode(targetId) : null;
      const targetName = targetNode ? String(targetNode.getAttribute('name') ?? targetId) : undefined;
      const anyOwn = nodes.some((n) => isOwnPointer(n, ptrName));

      groups.pointers.push({
        key: `pointers.${ptrName}`,
        name: ptrName,
        group: 'pointers',
        value: targetId ?? null,
        valueType: 'pointer',
        isCommon,
        isInherited: !anyOwn,
        readOnly: isPointerReadOnly(ptrName, options, allReadOnly),
        targetName,
      });
    }
  }

  // 3. Meta Registry Keys
  if (activeGroups.has('meta')) {
    for (const regKey of META_REGISTRY_KEYS) {
      if (isKeyListed(hiddenKeys, 'meta', regKey)) continue;
      const isBool = regKey === 'isPort' || regKey === 'isAbstract';
      const vals = nodes.map((n) => {
        const raw = n.getRegistry(regKey);
        if (isBool) {
          if (regKey === 'isAbstract' && raw === undefined) return Boolean(n.isAbstract?.());
          return Boolean(raw);
        }
        return raw ?? '';
      });
      const isCommon = vals.every((v) => valuesEqual(v, vals[0]));
      const anyOwn = nodes.some((n) => isOwnRegistry(n, regKey));

      groups.meta.push({
        key: `meta.${regKey}`,
        name: regKey,
        group: 'meta',
        value: isCommon ? vals[0] : undefined,
        valueType: isBool ? 'boolean' : 'string',
        isCommon,
        isInherited: !anyOwn,
        readOnly: allReadOnly || isKeyListed(readOnlyKeys, 'meta', regKey),
      });
    }
  }

  // 4. Preferences Registry Keys (Basic, Color, Line, Icon)
  if (activeGroups.has('preferences')) {
    for (const spec of PREFERENCES_REGISTRY_SPEC) {
      if (hiddenSubGroups.has(spec.subGroup)) continue;
      if (isKeyListed(hiddenKeys, 'preferences', spec.key)) continue;
      const vals = nodes.map((n) => {
        const raw = n.getRegistry(spec.key);
        if (spec.valueType === 'boolean') return Boolean(raw);
        return raw;
      });
      const isCommon = vals.every((v) => valuesEqual(v, vals[0]));
      const anyOwn = nodes.some((n) => isOwnRegistry(n, spec.key));

      groups.preferences.push({
        key: `preferences.${spec.key}`,
        name: spec.label,
        group: 'preferences',
        subGroup: spec.subGroup,
        value: isCommon ? vals[0] : undefined,
        valueType: spec.valueType,
        isCommon,
        isInherited: !anyOwn,
        readOnly: allReadOnly || isKeyListed(readOnlyKeys, 'preferences', spec.key),
        desc: spec.desc,
        enumValues: spec.enumValues,
      });
    }
  }

  return {
    nodeIds: nodes.map((n) => n.getId()),
    readOnly: allReadOnly,
    summary,
    groups,
  };
}

function coerceAndValidateProperty(item: PropertyItem, rawValue: unknown): {
  ok: boolean;
  value?: unknown;
  error?: string;
} {
  if (item.valueType === 'boolean') {
    return { ok: true, value: rawValue === true || rawValue === 'true' };
  }
  if (item.valueType === 'integer' || item.valueType === 'float') {
    const num =
      item.valueType === 'integer'
        ? Number.parseInt(String(rawValue), 10)
        : Number.parseFloat(String(rawValue));
    if (!Number.isFinite(num)) {
      return { ok: false, error: `${item.name} must be a valid ${item.valueType}.` };
    }
    if (item.min !== undefined && num < item.min) {
      return { ok: false, error: `${item.name} must be at least ${item.min}.` };
    }
    if (item.max !== undefined && num > item.max) {
      return { ok: false, error: `${item.name} must be at most ${item.max}.` };
    }
    return { ok: true, value: num };
  }
  if (item.valueType === 'enum' && item.enumValues && item.enumValues.length > 0) {
    const matched = item.enumValues.find((v) => String(v) === String(rawValue));
    if (matched === undefined && String(rawValue) !== '') {
      return { ok: false, error: `${item.name} must be one of the allowed values.` };
    }
    return { ok: true, value: matched ?? String(rawValue) };
  }
  if (item.valueType === 'pointer') {
    const next = rawValue === null || rawValue === undefined || String(rawValue).trim() === ''
      ? null
      : String(rawValue).trim();
    return { ok: true, value: next };
  }

  const str = rawValue === null || rawValue === undefined ? '' : String(rawValue);
  if (item.regexp && str.length > 0) {
    try {
      const re = new RegExp(item.regexp);
      if (!re.test(str)) {
        return { ok: false, error: `${item.name} does not match pattern /${item.regexp}/.` };
      }
    } catch {
      // Ignore malformed schema regexes
    }
  }
  return { ok: true, value: str };
}

/**
 * Validates, coerces, and applies a property edit across all selected `nodeIds`
 * inside a single WebGME client transaction.
 */
export function applyPropertyChange(
  client: GmeClientLike,
  nodeIds: readonly string[],
  item: PropertyItem,
  rawValue: unknown,
): PropertyChangeResult {
  if (item.readOnly || nodeIds.length === 0) {
    return { ok: false, error: `${item.name} is read-only.` };
  }

  const check = coerceAndValidateProperty(item, rawValue);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  if (item.group === 'pointers' && check.value !== null) {
    const targetId = String(check.value);
    if (
      client.getNode(targetId) &&
      hasExplicitPointerRule(client, nodeIds, item.name, targetId) &&
      !isValidPointerTargetNode(client, nodeIds, item.name, targetId)
    ) {
      return {
        ok: false,
        error: `'${targetId}' is not a valid target for pointer '${item.name}'.`,
      };
    }
  }

  const msg = `Set ${item.group}.${item.name}`;
  client.startTransaction?.(msg);
  try {
    for (const id of nodeIds) {
      if (item.group === 'attributes') {
        client.setAttribute?.(id, item.name, check.value);
      } else if (item.group === 'meta' || item.group === 'preferences') {
        client.setRegistry?.(id, item.name, check.value);
      } else if (item.group === 'pointers') {
        if (item.name === 'base') {
          if (check.value === null) {
            if (client.delBase) client.delBase(id, msg);
            else client.delPointer?.(id, 'base', msg);
          } else {
            if (client.setBase) client.setBase(id, String(check.value), msg);
            else client.setPointer?.(id, 'base', String(check.value), msg);
          }
        } else if (check.value === null) {
          client.delPointer?.(id, item.name);
        } else {
          client.setPointer?.(id, item.name, String(check.value));
        }
      }
    }
  } finally {
    client.completeTransaction?.(msg);
  }

  return { ok: true };
}

/**
 * Resets an own attribute/registry/pointer override back to its inherited value
 * across all selected `nodeIds` in a single WebGME transaction.
 */
export function resetPropertyValue(
  client: GmeClientLike,
  nodeIds: readonly string[],
  item: PropertyItem,
): PropertyChangeResult {
  if (item.readOnly || nodeIds.length === 0) {
    return { ok: false, error: `${item.name} is read-only.` };
  }

  const msg = `Reset ${item.group}.${item.name}`;
  client.startTransaction?.(msg);
  try {
    for (const id of nodeIds) {
      if (item.group === 'attributes') {
        client.delAttribute?.(id, item.name);
      } else if (item.group === 'meta' || item.group === 'preferences') {
        client.delRegistry?.(id, item.name);
      } else if (item.group === 'pointers') {
        if (item.name === 'base' && client.delBase) {
          client.delBase(id, msg);
        } else {
          client.delPointer?.(id, item.name);
        }
      }
    }
  } finally {
    client.completeTransaction?.(msg);
  }

  return { ok: true };
}

import type { GmeClientLike } from './gme-client.js';
import type {
  FlavorActionContext,
  FlavorActionDescriptor,
  FlavorActionSurface,
  ScopeContext,
} from './scope.js';

export type ActionFormFieldType =
  | 'text'
  | 'number'
  | 'select'
  | 'boolean'
  | 'textarea'
  | 'readonly-list';

export interface ActionFormFieldOption {
  readonly value: string;
  readonly label: string;
}

export interface ActionFormCondition {
  readonly field: string;
  readonly equals?: unknown;
  readonly notEquals?: unknown;
  readonly in?: readonly unknown[];
}

export type ActionFormVisibilityRule =
  | ActionFormCondition
  | readonly ActionFormCondition[]
  | { readonly anyOf: readonly ActionFormVisibilityRule[] };

export interface ActionFormField {
  readonly name: string;
  readonly label: string;
  readonly type: ActionFormFieldType;
  readonly required?: boolean;
  readonly placeholder?: string;
  readonly description?: string;
  readonly defaultValue?: unknown;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly ActionFormFieldOption[];
  /** Serializable regex string validated against trimmed string value */
  readonly pattern?: string;
  /** When true, verifies the entered string compiles as a valid JS RegExp */
  readonly validateRegExp?: boolean;
  /** Serializable conditional visibility predicate (condition, AND array, or `{ anyOf }` OR group) */
  readonly visibleWhen?: ActionFormVisibilityRule;
  /** For boolean fields: unchecks listed sibling boolean fields when toggled true */
  readonly mutuallyExclusiveWith?: readonly string[];
}

export interface ActionFormSchema {
  readonly fields: readonly ActionFormField[];
  readonly submitLabel?: string;
  readonly cancelLabel?: string;
  /** Optional destructive secondary button (e.g. Delete Attribute) returning `{ [resultKey]: true }` */
  readonly dangerAction?: {
    readonly label: string;
    readonly resultKey: string;
  };
}

export interface ActionFormValidationResult {
  readonly valid: boolean;
  readonly errors: Record<string, string>;
}

function matchesCondition(cond: ActionFormCondition, values: Record<string, unknown>): boolean {
  const val = values[cond.field];
  if (cond.equals !== undefined && val !== cond.equals) return false;
  if (cond.notEquals !== undefined && val === cond.notEquals) return false;
  if (cond.in !== undefined && !cond.in.includes(val)) return false;
  return true;
}

function matchesRule(rule: ActionFormVisibilityRule, values: Record<string, unknown>): boolean {
  if (Array.isArray(rule)) {
    return rule.every((c) => matchesCondition(c, values));
  }
  if ('anyOf' in rule) {
    return rule.anyOf.some((sub) => matchesRule(sub, values));
  }
  return matchesCondition(rule as ActionFormCondition, values);
}

/** Evaluates a field's JSON-serializable `visibleWhen` rule against current form values. */
export function isActionFormFieldVisible(
  field: ActionFormField,
  values: Record<string, unknown>,
): boolean {
  if (!field.visibleWhen) return true;
  return matchesRule(field.visibleWhen, values);
}

/**
 * Pure, JSON-schema-driven validation for pop-up action forms.
 * Evaluates `visibleWhen` before checking `required`, `min`/`max`, `pattern`, and `validateRegExp`.
 */
export function validateActionFormValues(
  schema: ActionFormSchema,
  values: Record<string, unknown>,
): ActionFormValidationResult {
  const errors: Record<string, string> = {};

  for (const field of schema.fields) {
    if (field.type === 'readonly-list') continue;
    if (!isActionFormFieldVisible(field, values)) continue;

    const raw = values[field.name];
    const str = raw === undefined || raw === null ? '' : String(raw).trim();

    if (field.required) {
      if (field.type === 'boolean') {
        if (raw !== true) errors[field.name] = `${field.label} is required.`;
      } else if (str.length === 0) {
        errors[field.name] = `${field.label} is required.`;
        continue;
      }
    }

    if (field.type === 'number' && str.length > 0) {
      const num = Number(raw);
      if (!Number.isFinite(num)) {
        errors[field.name] = `${field.label} must be a valid number.`;
      } else if (field.min !== undefined && num < field.min) {
        errors[field.name] = `${field.label} must be at least ${field.min}.`;
      } else if (field.max !== undefined && num > field.max) {
        errors[field.name] = `${field.label} must be at most ${field.max}.`;
      }
    }

    if (field.pattern && str.length > 0) {
      const regex = new RegExp(field.pattern);
      if (!regex.test(str)) {
        errors[field.name] = `${field.label} has an invalid format.`;
      }
    }

    if (field.validateRegExp && str.length > 0) {
      try {
        new RegExp(str);
      } catch {
        errors[field.name] = `${field.label} must be a valid regular expression.`;
      }
    }
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

/**
 * Serializable mutation operations for model-driven declarative actions.
 * Allows future WebGME metamodels to store actions as plain JSON/model nodes
 * and compile them directly into runnable `FlavorActionDescriptor`s.
 */
export type DeclarativeMutationOp =
  | { readonly op: 'setAttribute'; readonly attr: string; readonly valueFrom?: string; readonly value?: unknown }
  | { readonly op: 'setRegistry'; readonly reg: string; readonly valueFrom?: string; readonly value?: unknown }
  | {
      readonly op: 'toggleRegistryBool';
      readonly reg: string;
    }
  | {
      readonly op: 'setAttributeMeta';
      readonly nameFrom: string;
      readonly typeFrom: string;
      readonly defaultFrom?: string;
    }
  | { readonly op: 'deleteNode' }
  | { readonly op: 'deleteEdge' }
  | {
      readonly op: 'setContextFilter';
      readonly key: string;
      readonly toggle?: boolean;
      readonly value?: boolean;
    };

export interface DeclarativeActionSpec {
  readonly id: string;
  readonly label: string;
  readonly group?: string;
  readonly icon?: string;
  readonly shortcut?: string;
  readonly surfaces: readonly FlavorActionSurface[];
  readonly svgAction?: string;
  readonly svgActionPrefix?: string;
  readonly svgClickId?: string;
  readonly targetKinds?: readonly string[];
  readonly requiresWritable?: boolean;
  readonly modalKind?: string;
  readonly modalTitle?: string;
  readonly modalDescription?: string;
  readonly form?: ActionFormSchema;
  readonly mutations?: readonly DeclarativeMutationOp[];
}

function readInitialFormValues(
  spec: DeclarativeActionSpec,
  actionCtx: FlavorActionContext,
): Record<string, unknown> {
  const initial: Record<string, unknown> = {};
  if (!spec.form) return initial;
  const gmeNode = actionCtx.nodeId ? actionCtx.client.getNode(actionCtx.nodeId) : null;
  for (const f of spec.form.fields) {
    if (f.defaultValue !== undefined) initial[f.name] = f.defaultValue;
    if (gmeNode) {
      const attrVal = gmeNode.getAttribute(f.name);
      if (attrVal !== undefined) initial[f.name] = attrVal;
      else {
        const regVal = gmeNode.getRegistry(f.name);
        if (regVal !== undefined) initial[f.name] = regVal;
      }
    }
  }
  return initial;
}

function resolveMutationValue(
  op: { valueFrom?: string; value?: unknown },
  values: Record<string, unknown>,
): unknown {
  return op.valueFrom !== undefined ? values[op.valueFrom] : op.value;
}

function isClientReadOnly(client: GmeClientLike): boolean {
  return Boolean(client.isProjectReadOnly?.()) || Boolean(client.isCommitReadOnly?.());
}

/**
 * Compiles a JSON-serializable `DeclarativeActionSpec` (which can be authored in code
 * or stored directly inside a WebGME model) into a standard `FlavorActionDescriptor`.
 */
export function compileDeclarativeAction(spec: DeclarativeActionSpec): FlavorActionDescriptor {
  return {
    id: spec.id,
    label: spec.label,
    group: spec.group,
    icon: spec.icon,
    shortcut: spec.shortcut,
    surfaces: spec.surfaces,
    svgAction: spec.svgAction,
    svgActionPrefix: spec.svgActionPrefix,
    svgClickId: spec.svgClickId,
    targetKinds: spec.targetKinds,
    form: spec.form,
    isEnabled: spec.requiresWritable
      ? (_ctx: ScopeContext, client: GmeClientLike) => !isClientReadOnly(client)
      : undefined,
    async run(actionCtx: FlavorActionContext): Promise<void> {
      let values: Record<string, unknown> = {};
      if (spec.form) {
        const result = await actionCtx.requestModal({
          kind: spec.modalKind ?? spec.id,
          title: spec.modalTitle ?? spec.label,
          description: spec.modalDescription,
          nodeId: actionCtx.nodeId,
          edgeId: actionCtx.edgeId,
          initialData: readInitialFormValues(spec, actionCtx),
          form: spec.form,
        });
        if (!result) return;
        values = result;
      }

      const ops = spec.mutations ?? [];
      if (ops.length === 0) return;

      const { client, nodeId, edgeId, context, setContext } = actionCtx;
      const needsTx = ops.some((o) => o.op !== 'setContextFilter');
      if (needsTx) client.startTransaction?.(spec.label);
      try {
        for (const op of ops) {
          switch (op.op) {
            case 'setAttribute':
              if (nodeId) client.setAttribute?.(nodeId, op.attr, resolveMutationValue(op, values));
              break;
            case 'setRegistry':
              if (nodeId) client.setRegistry?.(nodeId, op.reg, resolveMutationValue(op, values));
              break;
            case 'toggleRegistryBool':
              if (nodeId) {
                const cur = Boolean(client.getNode(nodeId)?.getRegistry(op.reg));
                client.setRegistry?.(nodeId, op.reg, !cur);
              }
              break;
            case 'setAttributeMeta':
              if (nodeId) {
                const name = String(values[op.nameFrom] ?? '').trim();
                if (name) {
                  const schema: Record<string, unknown> = {
                    type: String(values[op.typeFrom] ?? 'string'),
                  };
                  if (op.defaultFrom && values[op.defaultFrom] !== undefined && values[op.defaultFrom] !== '') {
                    schema['default'] = values[op.defaultFrom];
                  }
                  client.setAttributeMeta?.(nodeId, name, schema);
                }
              }
              break;
            case 'deleteNode':
              if (nodeId) actionCtx.dispatchIntent?.({ type: 'deleteSelection', nodeIds: [nodeId], edgeIds: [] });
              break;
            case 'deleteEdge':
              if (edgeId) actionCtx.dispatchIntent?.({ type: 'deleteSelection', nodeIds: [], edgeIds: [edgeId] });
              break;
            case 'setContextFilter': {
              const nextVal = op.toggle ? !(context.filterState?.[op.key] !== false) : Boolean(op.value);
              setContext({
                filterState: {
                  ...(context.filterState ?? {}),
                  [op.key]: nextVal,
                },
              });
              break;
            }
          }
        }
      } finally {
        if (needsTx) client.completeTransaction?.(spec.label);
      }
    },
  };
}

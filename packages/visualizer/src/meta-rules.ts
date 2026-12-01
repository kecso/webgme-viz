/** One target of a containment / pointer / set rule, with its own multiplicity. */
export interface GmeMetaRuleItem {
  readonly id: string;
  readonly min?: number;
  readonly max?: number;
}

/**
 * A containment (`children`) or pointer/set rule of `getJsonMeta()` / `getOwnJsonMeta()`.
 *
 * The real webgme core returns PARALLEL ARRAYS: `items` lists the target paths and
 * `minItems` / `maxItems` hold the per-target multiplicities at the same indices, next to the
 * rule-level `min` / `max`. Hand-written clients and tests may instead give `items` as
 * `{ id, min, max }` objects; both shapes are accepted and normalized by `getMetaRuleItems`.
 */
export interface GmeMetaRule {
  min?: number;
  max?: number;
  items?: Array<string | GmeMetaRuleItem>;
  minItems?: number[];
  maxItems?: number[];
}

/**
 * Normalizes the targets of a meta rule to `{ id, min, max }` objects, whichever shape the
 * client produced (see `GmeMetaRule`). Missing rules yield an empty list.
 */
export function getMetaRuleItems(rule: GmeMetaRule | null | undefined): GmeMetaRuleItem[] {
  const items = rule?.items;
  if (!items) return [];
  return items.map((item, index): GmeMetaRuleItem => {
    if (typeof item !== 'string') return item;
    const min = rule.minItems?.[index];
    const max = rule.maxItems?.[index];
    return {
      id: item,
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
    };
  });
}

/** Finds the rule entry for `targetId`, e.g. to read its current cardinality. */
export function findMetaRuleItem(
  rule: GmeMetaRule | null | undefined,
  targetId: string,
): GmeMetaRuleItem | undefined {
  return getMetaRuleItems(rule).find((item) => item.id === targetId);
}

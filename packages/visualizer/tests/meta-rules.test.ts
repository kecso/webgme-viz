import { describe, expect, it } from 'vitest';
import { findMetaRuleItem, getMetaRuleItems, type GmeMetaRule } from '../src/index.js';

describe('@webgme-viz/visualizer: meta rule normalization (real core format vs object items)', () => {
  it('reads the real webgme format: parallel items / minItems / maxItems arrays', () => {
    const real: GmeMetaRule = {
      min: -1,
      max: -1,
      items: ['/S', '/r', '/x'],
      minItems: [0, 1],
      maxItems: [-1, 1],
    };
    expect(getMetaRuleItems(real)).toEqual([
      { id: '/S', min: 0, max: -1 },
      { id: '/r', min: 1, max: 1 },
      { id: '/x' },
    ]);
    expect(findMetaRuleItem(real, '/r')).toEqual({ id: '/r', min: 1, max: 1 });
    expect(findMetaRuleItem(real, '/nope')).toBeUndefined();
  });

  it('keeps accepting hand-written { id, min, max } items and mixed lists', () => {
    expect(getMetaRuleItems({ items: [{ id: '/a', min: 2, max: 3 }, '/b'], minItems: [9, 4], maxItems: [9, 5] })).toEqual([
      { id: '/a', min: 2, max: 3 },
      { id: '/b', min: 4, max: 5 },
    ]);
  });

  it('treats missing rules as empty', () => {
    expect(getMetaRuleItems(undefined)).toEqual([]);
    expect(getMetaRuleItems(null)).toEqual([]);
    expect(getMetaRuleItems({ min: 1, max: 1 })).toEqual([]);
    expect(findMetaRuleItem(undefined, '/a')).toBeUndefined();
  });
});

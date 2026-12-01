import { describe, expect, it } from 'vitest';
import type { GmeClientLike } from '@webgme-viz/visualizer';
import { addPointerRuleTarget, removePointerRuleTarget } from '../src/index.js';

type Rule = { min?: number; max?: number; items: string[]; minItems: number[]; maxItems: number[] };

/** Records calls; mirrors the real client's JSON meta (parallel arrays, rule-level limits). */
function fakeClient(pointers: Record<string, Rule>, withSetPointerMeta = true) {
  const calls: unknown[][] = [];
  const client = {
    getNode: () => ({ getOwnJsonMeta: () => ({ pointers }) }),
    setPointerMetaTarget: (...args: unknown[]) => calls.push(['target', ...args]),
    delPointerMetaTarget: (...args: unknown[]) => calls.push(['delTarget', ...args]),
    delPointerMeta: (...args: unknown[]) => calls.push(['delRule', ...args]),
    ...(withSetPointerMeta ? { setPointerMeta: (...args: unknown[]) => calls.push(['rule', ...args]) } : {}),
  } as unknown as GmeClientLike;
  return { client, calls };
}

describe('@webgme-viz/flavor-meta: pointer / set rule helpers (webgme decides pointer vs set from the rule-level max)', () => {
  it('creates a new pointer rule WITH rule-level limits (max 1 = pointer)', () => {
    const { client, calls } = fakeClient({});
    addPointerRuleTarget(client, '/a', 'owner', '/b', 'pointer');
    expect(calls).toEqual([['rule', '/a', 'owner', { min: 0, max: 1, items: [{ id: '/b', min: -1, max: 1 }] }]]);
  });

  it('creates a new set rule with unbounded rule-level limits', () => {
    const { client, calls } = fakeClient({});
    addPointerRuleTarget(client, '/a', 'peers', '/b', 'set');
    expect(calls).toEqual([['rule', '/a', 'peers', { min: -1, max: -1, items: [{ id: '/b', min: -1, max: -1 }] }]]);
  });

  it('repairs rules without rule-level limits (created by target-only calls), keeping the other targets', () => {
    const { client, calls } = fakeClient({ tap: { items: ['/x'], minItems: [0], maxItems: [1] } });
    addPointerRuleTarget(client, '/a', 'tap', '/b', 'pointer');
    expect(calls).toEqual([
      ['rule', '/a', 'tap', { min: 0, max: 1, items: [{ id: '/x', min: 0, max: 1 }, { id: '/b', min: -1, max: 1 }] }],
    ]);
  });

  it('only adds the target when the rule already has its limits, or when setPointerMeta is unavailable', () => {
    const existing = fakeClient({ owner: { min: 0, max: 1, items: ['/x'], minItems: [-1], maxItems: [1] } });
    addPointerRuleTarget(existing.client, '/a', 'owner', '/b', 'pointer', 0, 1);
    expect(existing.calls).toEqual([['target', '/a', 'owner', '/b', 0, 1]]);

    const legacy = fakeClient({}, false);
    addPointerRuleTarget(legacy.client, '/a', 'owner', '/b', 'pointer');
    expect(legacy.calls).toEqual([['target', '/a', 'owner', '/b', -1, 1]]);
  });

  it('drops the whole rule when its last target is removed', () => {
    const last = fakeClient({ owner: { min: 0, max: 1, items: ['/b'], minItems: [-1], maxItems: [1] } });
    removePointerRuleTarget(last.client, '/a', 'owner', '/b');
    expect(last.calls).toEqual([['delRule', '/a', 'owner']]);

    const several = fakeClient({ owner: { min: 0, max: 1, items: ['/b', '/c'], minItems: [-1, -1], maxItems: [1, 1] } });
    removePointerRuleTarget(several.client, '/a', 'owner', '/b');
    expect(several.calls).toEqual([['delTarget', '/a', 'owner', '/b']]);
  });
});

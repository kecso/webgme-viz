import { describe, expect, it } from 'vitest';
import type { GmeClientLike, GmeNodeLike } from '@webgme-viz/visualizer';
import { resolvePartBrowserItems } from '../src/index.js';

function meta(id: string, name: string, extra: { abstract?: boolean } = {}): GmeNodeLike {
  return {
    getId: () => id,
    getAttribute: () => name,
    getRegistry: () => undefined,
    getChildrenIds: () => [],
    isAbstract: () => Boolean(extra.abstract),
  } as unknown as GmeNodeLike;
}

describe('@webgme-viz/part-browser: valid children of the container (real client behavior)', () => {
  const metas = new Map([
    ['/Component', meta('/Component', 'Component', { abstract: true })],
    ['/Source', meta('/Source', 'Source')],
    ['/Gain', meta('/Gain', 'Gain')],
  ]);
  const calls: Array<[string | null | undefined, boolean | undefined]> = [];
  const container = {
    getId: () => '/sys',
    getAttribute: () => 'sys',
    getRegistry: () => undefined,
    getChildrenIds: () => [],
    // the deprecated direct-rule-targets list, which misses the derived types
    getValidChildrenTypes: () => ['/Component'],
    getValidAspectNames: () => ['Electrical'],
    getValidChildrenTypesDetailed: (aspect?: string | null, noFilter?: boolean) => {
      calls.push([aspect, noFilter]);
      return { '/Component': true, '/Source': true, '/Gain': false };
    },
  } as unknown as GmeNodeLike;
  const client = {
    getNode: (id: string) => (id === '/sys' ? container : (metas.get(id) ?? null)),
    getAllMetaNodes: () => [...metas.values()],
  } as unknown as GmeClientLike;

  it('lists the types derived from the rule targets and disables the saturated ones', () => {
    const items = resolvePartBrowserItems(client, { activeObjectId: '/sys', activeTabId: null });
    expect(items.map((i) => i.name)).toEqual(['Gain', 'Source']); // abstract Component hidden
    const gain = items.find((i) => i.name === 'Gain')!;
    expect(gain.disabled).toBe(true);
    expect(gain.disabledReason).toMatch(/maximum number of Gain children/);
    expect(items.find((i) => i.name === 'Source')!.disabled).toBeUndefined();
  });

  it('passes the active tab as aspect only when it is a real aspect of the container', () => {
    calls.length = 0;
    resolvePartBrowserItems(client, { activeObjectId: '/sys', activeTabId: 'Electrical' });
    resolvePartBrowserItems(client, { activeObjectId: '/sys', activeTabId: 'All' });
    expect(calls).toEqual([
      ['Electrical', true],
      [null, true],
    ]);
  });
});

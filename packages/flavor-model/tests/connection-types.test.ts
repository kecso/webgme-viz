import { describe, expect, it } from 'vitest';
import type { GmeClientLike, GmeNodeLike } from '@webgme-viz/visualizer';
import { resolveValidConnectionTypes } from '../src/index.js';

type Rule = { items: string[]; minItems: number[]; maxItems: number[] };
const rule = (...items: string[]): Rule => ({ items, minItems: items.map(() => 1), maxItems: items.map(() => 1) });

function node(id: string, extra: Partial<GmeNodeLike> & { types?: string[]; meta?: unknown; abstract?: boolean } = {}): GmeNodeLike {
  const types = extra.types ?? [id];
  return {
    getId: () => id,
    getAttribute: () => id,
    getRegistry: (k: string) => (k === 'isAbstract' ? extra.abstract === true : undefined),
    getChildrenIds: () => [],
    isTypeOf: (meta: string) => types.includes(meta),
    getJsonMeta: () => extra.meta ?? {},
    getValidChildrenTypes: extra.getValidChildrenTypes,
  } as unknown as GmeNodeLike;
}

function clientWith(nodes: GmeNodeLike[], metas: GmeNodeLike[]): GmeClientLike {
  const byId = new Map(nodes.map((n) => [n.getId(), n]));
  return {
    getNode: (id: string) => byId.get(id) ?? null,
    getAllMetaNodes: () => metas,
  } as unknown as GmeClientLike;
}

describe('@webgme-viz/flavor-model: resolveValidConnectionTypes (stock client has no getValidConnectionTypes)', () => {
  const wire = node('/Wire', { meta: { pointers: { src: rule('/Port'), dst: rule('/Port') } } });
  const abstractWire = node('/AbstractWire', { abstract: true, meta: { pointers: { src: rule('/Port'), dst: rule('/Port') } } });
  const feed = node('/Feed', { meta: { pointers: { src: rule('/Source'), dst: rule('/Port') } } });
  const plain = node('/Plain', { meta: { pointers: {} } });
  const container = node('/sys', { getValidChildrenTypes: () => ['/Wire', '/Feed', '/AbstractWire'] });
  const a = node('/sys/a', { types: ['/Port'] });
  const b = node('/sys/b', { types: ['/Port', '/Special'] });
  const source = node('/sys/s', { types: ['/Source'] });
  const client = clientWith([container, a, b, source], [wire, abstractWire, feed, plain]);

  it('derives connection types from src/dst rules (REAL parallel-array format), skipping abstract and plain types', () => {
    expect(resolveValidConnectionTypes(client, '/sys/a', '/sys/b', '/sys')).toEqual(['/Wire']);
    expect(resolveValidConnectionTypes(client, '/sys/s', '/sys/b', '/sys')).toEqual(['/Feed']);
    expect(resolveValidConnectionTypes(client, '/sys/b', '/sys/s', '/sys')).toEqual([]);
  });

  it('respects the valid children of the container', () => {
    const narrow = clientWith(
      [node('/sys', { getValidChildrenTypes: () => ['/Feed'] }), a, b, source],
      [wire, feed],
    );
    expect(resolveValidConnectionTypes(narrow, '/sys/a', '/sys/b', '/sys')).toEqual([]);
  });

  it('always trusts a client that implements getValidConnectionTypes', () => {
    const own = { ...client, getValidConnectionTypes: () => ['/Custom'] } as unknown as GmeClientLike;
    expect(resolveValidConnectionTypes(own, '/sys/a', '/sys/b', '/sys')).toEqual(['/Custom']);
  });

  it('returns nothing for unknown endpoints', () => {
    expect(resolveValidConnectionTypes(client, '/nope', '/sys/b', '/sys')).toEqual([]);
  });
});

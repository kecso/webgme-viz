import { describe, expect, it, vi } from 'vitest';
import type { SceneNode } from '@webgme-viz/diagram-core';
import {
  ModelRegistryShapeProvider,
  PresetShapeProvider,
  ServerAssetShapeProvider,
  ShapeResolver,
  createDefaultShapeResolver,
  serializeSvgVNode,
} from '@webgme-viz/svg-shapes';
import type {
  GmeClientLike,
  GmeNodeLike,
  PartBrowserItem,
  PartPreviewStructure,
} from '@webgme-viz/visualizer';
import {
  PartPreviewCache,
  createPartPreviewCache,
  renderPartPreview,
  resolvePartBrowserItems,
  wirePartBrowser,
  type PartBrowserElementLike,
} from '../src/index.js';

interface MockMetaDef {
  id: string;
  name: string;
  namespace?: string;
  isAbstract?: boolean;
  isConnection?: boolean;
  isLibraryRoot?: boolean;
  color?: string;
  borderColor?: string;
  textColor?: string;
  svgIcon?: string;
  validChildrenTypes?: string[];
}

function makeNode(def: MockMetaDef): GmeNodeLike {
  const reg: Record<string, unknown> = {
    color: def.color,
    borderColor: def.borderColor,
    textColor: def.textColor,
    SVGIcon: def.svgIcon,
  };
  return {
    getId: () => def.id,
    getParentId: () => (def.id === '' ? null : ''),
    getBaseId: () => null,
    getChildrenIds: () => [],
    getAttribute: (k) => (k === 'name' ? def.name : undefined),
    getRegistry: (k) => reg[k],
    getNamespace: () => def.namespace ?? '',
    getFullyQualifiedName: () => (def.namespace ? `${def.namespace}.${def.name}` : def.name),
    isAbstract: () => Boolean(def.isAbstract),
    isConnection: () => Boolean(def.isConnection),
    isLibraryRoot: () => Boolean(def.isLibraryRoot),
    ...(def.validChildrenTypes ? { getValidChildrenTypes: () => def.validChildrenTypes! } : {}),
  };
}

function makeClient(defs: MockMetaDef[]): GmeClientLike & { defs: Map<string, MockMetaDef> } {
  const map = new Map(defs.map((d) => [d.id, d]));
  return {
    defs: map,
    addUI: () => 't1',
    removeUI: () => {},
    updateTerritory: () => {},
    getNode: (id) => {
      const d = map.get(id);
      return d ? makeNode(d) : null;
    },
    getAllMetaNodes: () => Array.from(map.values()).map((d) => makeNode(d)),
  };
}

describe('@webgme-viz/part-browser: PartPreviewCache & META pre-warming', () => {
  it('pre-warms all META nodes after project load and serves subsequent Part Browser renders from cache', () => {
    const client = makeClient([
      { id: '', name: 'ROOT' },
      { id: '/lib', name: 'SignalLib', isLibraryRoot: true },
      { id: '/m/Gain', name: 'Gain', color: '#dcfce7', borderColor: '#14532d' },
      { id: '/m/Sink', name: 'Sink', color: '#fee2e2', borderColor: '#991b1b' },
      { id: '/m/Base', name: 'Base', isAbstract: true },
      { id: '/m/Wire', name: 'Wire', isConnection: true },
      { id: '/lib/Filter', name: 'Filter', namespace: 'SignalLib', color: '#eff6ff' },
      { id: '/model', name: 'Pipeline', validChildrenTypes: ['/m/Gain', '/m/Sink', '/lib/Filter'] },
    ]);

    const resolver = createDefaultShapeResolver({ mode: 'model-first' });
    const resolveSpy = vi.spyOn(resolver, 'resolveSync');
    const cache = createPartPreviewCache();

    // Eager warm right after project load (skips ROOT '' and library root '/lib')
    const warm = cache.warmFromClient(client, {
      resolver,
      sessionKey: 'guest+SignalFlow:master:c1',
      includeNode: (n) => n.getId() !== '' && !n.isLibraryRoot?.() && n.getId() !== '/model',
    });
    expect(warm).toEqual({ total: 5, rendered: 5, hits: 0, failed: 0 });
    expect(cache.size).toBe(5);
    expect(cache.has('/m/Gain')).toBe(true);
    expect(cache.has('/lib/Filter')).toBe(true);
    expect(cache.has('')).toBe(false);
    expect(cache.has('/lib')).toBe(false);

    const callsAfterWarm = resolveSpy.mock.calls.length;
    expect(callsAfterWarm).toBe(5);

    // Resolving items for a container hits the warmed cache with ZERO additional renders
    const items = resolvePartBrowserItems(client, { activeObjectId: '/model', activeTabId: null });
    expect(items.map((i) => i.id)).toEqual(['/m/Gain', '/m/Sink', '/lib/Filter']);

    for (const item of items) {
      const peek = cache.get(item, { resolver });
      expect(peek?.preview).not.toBeNull();
      const entry = cache.getOrRender(item, { resolver });
      expect(entry).toBe(peek);
    }
    expect(resolveSpy.mock.calls.length).toBe(callsAfterWarm);
    expect(cache.getStats()).toEqual({ size: 5, hits: 6, misses: 5, warmRuns: 1 });

    // Re-warming the same project/branch is idempotent (all hits, 0 renders)
    const warmAgain = cache.warmFromClient(client, {
      resolver,
      sessionKey: 'guest+SignalFlow:master:c1',
      includeNode: (n) => n.getId() !== '' && !n.isLibraryRoot?.() && n.getId() !== '/model',
    });
    expect(warmAgain).toEqual({ total: 5, rendered: 0, hits: 5, failed: 0 });
    expect(resolveSpy.mock.calls.length).toBe(callsAfterWarm);

    cache.resetStats();
    expect(cache.getStats()).toEqual({ size: 5, hits: 0, misses: 0, warmRuns: 0 });
    cache.dispose();
  });

  it('auto-invalidates only the edited META node when its visual properties change, keeping cache size bounded', () => {
    const client = makeClient([
      { id: '/m/Gain', name: 'Gain', color: '#dcfce7', borderColor: '#14532d' },
      { id: '/m/Sink', name: 'Sink', color: '#fee2e2', borderColor: '#991b1b' },
    ]);
    const cache = new PartPreviewCache();
    cache.warmFromClient(client);
    expect(cache.size).toBe(2);

    // Edit Gain's color in place -> automatic miss & replacement (size stays 2)
    client.defs.get('/m/Gain')!.color = '#fef08a';
    const [gain, sink] = resolvePartBrowserItems(client, { activeObjectId: null, activeTabId: null });
    expect(cache.get(gain!)).toBeUndefined();
    expect(cache.get(sink!)).toBeDefined();

    const gainSvg = cache.getMarkup(gain!);
    expect(gainSvg).toContain('#fef08a');
    expect(cache.getMarkup(gain!)).toBe(gainSvg); // second call reuses cached serialized markup
    expect(cache.size).toBe(2);

    // Also verify default warmFromClient skips root & library root and warms config.resolveItems
    const customWarm = cache.warmFromClient(client, {
      config: {
        resolveItems: () => [
          { id: '/custom/Widget', name: 'Widget', color: '#e0f2fe' },
          { id: '/custom/Widget', name: 'Widget', color: '#e0f2fe' }, // duplicate deduped
        ],
      },
    });
    expect(customWarm.total).toBe(3); // 1 custom + 2 META
    expect(cache.has('/custom/Widget')).toBe(true);
    cache.dispose();
  });

  it('keeps previews for different resolvers (e.g. Split View ModelEditor + MetaEditor) isolated without thrashing', () => {
    const item: PartBrowserItem = { id: '/m/Comp', name: 'Comp', svgIcon: 'preset:dsml' };
    const dsmlResolver = createDefaultShapeResolver({
      mode: 'model-first',
      extraPresets: {
        'preset:dsml': {
          kind: 'svg-markup',
          markup: '<svg width="50" height="50" xmlns="http://www.w3.org/2000/svg"><ellipse id="dsml-el" cx="25" cy="25" rx="20" ry="10"/></svg>',
        },
      },
    });
    const stockResolver = createDefaultShapeResolver({ mode: 'model-first' });
    const cache = new PartPreviewCache();

    const dsmlEntry = cache.getOrRender(item, { resolver: dsmlResolver });
    const stockEntry = cache.getOrRender(item, { resolver: stockResolver });
    expect(cache.size).toBe(2);
    expect(serializeSvgVNode(dsmlEntry.preview!.tree)).toContain('id="dsml-el"');
    expect(serializeSvgVNode(stockEntry.preview!.tree)).toContain('gme-default-box');

    // Switching back and forth hits both without re-rendering
    expect(cache.getOrRender(item, { resolver: dsmlResolver })).toBe(dsmlEntry);
    expect(cache.getOrRender(item, { resolver: stockResolver })).toBe(stockEntry);
    expect(cache.getStats().hits).toBe(2);

    // Invalidating by id clears across all resolvers
    cache.invalidate('/m/Comp');
    expect(cache.size).toBe(0);
    expect(cache.has('/m/Comp')).toBe(false);
    cache.dispose();
  });

  it('invalidates cached fallback previews when an async URL SVG asset finishes loading', async () => {
    let resolveFetch!: (svg: string) => void;
    const assetProvider = new ServerAssetShapeProvider({
      fetcher: () =>
        new Promise<string>((resolve) => {
          resolveFetch = resolve;
        }),
    });
    const resolver = new ShapeResolver({
      providers: [
        new ModelRegistryShapeProvider(),
        assetProvider,
        new PresetShapeProvider({}, undefined),
      ],
    });

    const item: PartBrowserItem = { id: '/m/Pump', name: 'Pump', svgIcon: '/assets/pump.svg' };
    const cache = new PartPreviewCache();

    // Before fetch resolves: falls back to default box and kicks off background fetch
    const first = cache.getOrRender(item, { resolver });
    expect(serializeSvgVNode(first.preview!.tree)).toContain('gme-default-box');

    // Asset arrives -> ShapeResolver emits onShapeLoaded -> cache bumps resolver epoch
    resolveFetch('<svg width="40" height="40" xmlns="http://www.w3.org/2000/svg"><polygon id="pump-poly" points="20,2 38,38 2,38"/></svg>');
    await new Promise((r) => setTimeout(r, 10));

    const second = cache.getOrRender(item, { resolver });
    expect(second).not.toBe(first);
    expect(serializeSvgVNode(second.preview!.tree)).toContain('id="pump-poly"');
    expect(cache.getOrRender(item, { resolver })).toBe(second); // now hot in cache
    cache.dispose();
  });

  it('handles syncSession, client swaps, LRU eviction, failed renders, and wirePartBrowser cache hooks', () => {
    const clientA = makeClient([{ id: '/m/A', name: 'A' }, { id: '/m/B', name: 'B' }, { id: '/m/C', name: 'C' }]);
    const clientB = makeClient([{ id: '/m/X', name: 'X' }]);
    const cache = new PartPreviewCache({ maxEntries: 2 });

    // LRU cap of 2 evicts oldest
    cache.getOrRender({ id: '/m/A', name: 'A' });
    cache.getOrRender({ id: '/m/B', name: 'B' });
    cache.getOrRender({ id: '/m/A', name: 'A' }); // touch A so B is oldest
    cache.getOrRender({ id: '/m/C', name: 'C' });
    expect(cache.size).toBe(2);
    expect(cache.has('/m/A')).toBe(true);
    expect(cache.has('/m/B')).toBe(false);
    expect(cache.has('/m/C')).toBe(true);

    // syncSession clears once per session change (safe when shared by multiple widgets)
    expect(cache.syncSession(clientA, 'p1:main:c1')).toBe(true);
    expect(cache.size).toBe(0);
    cache.getOrRender({ id: '/m/A', name: 'A' });
    expect(cache.syncSession(clientA, 'p1:main:c1')).toBe(false);
    expect(cache.size).toBe(1);

    // Switching client in warmFromClient clears old client's entries
    const resB = cache.warmFromClient(clientB);
    expect(resB).toEqual({ total: 1, rendered: 1, hits: 0, failed: 0 });
    expect(cache.has('/m/A')).toBe(false);
    expect(cache.has('/m/X')).toBe(true);

    // Failed renders cache null cleanly and getMarkup returns null
    const brokenResolver = { resolveSync: () => { throw new Error('boom'); } } as unknown as ShapeResolver;
    const failWarm = cache.warmFromClient(clientB, { resolver: brokenResolver });
    expect(failWarm.failed).toBe(1);
    expect(cache.getMarkup({ id: '/m/X', name: 'X' }, { resolver: brokenResolver })).toBeNull();

    // invalidate() with no args clears everything
    cache.invalidate();
    expect(cache.size).toBe(0);

    // wirePartBrowser forwards warmPreviews / invalidatePreviews (and handles optional omission)
    const warmMock = vi.fn().mockReturnValue({ total: 2, rendered: 2, hits: 0, failed: 0 });
    const invMock = vi.fn();
    const el: PartBrowserElementLike = {
      mode: 'panel',
      config: {},
      setClient: vi.fn(),
      attachVisualizer: vi.fn(),
      detachVisualizer: vi.fn(),
      openPopup: vi.fn().mockResolvedValue(null),
      close: vi.fn(),
      render: vi.fn(),
      warmPreviews: warmMock,
      invalidatePreviews: invMock,
    };
    const wired = wirePartBrowser({ element: el });
    expect(wired.warmPreviews()).toEqual({ total: 2, rendered: 2, hits: 0, failed: 0 });
    wired.invalidatePreviews('/m/X');
    expect(invMock).toHaveBeenCalledWith('/m/X');
    wired.dispose();

    const minimalEl: PartBrowserElementLike = {
      mode: 'panel',
      config: {},
      setClient: vi.fn(),
      attachVisualizer: vi.fn(),
      detachVisualizer: vi.fn(),
      openPopup: vi.fn().mockResolvedValue(null),
      close: vi.fn(),
      render: vi.fn(),
    };
    const minimalWired = wirePartBrowser({ element: minimalEl });
    expect(minimalWired.warmPreviews()).toEqual({ total: 0, rendered: 0, hits: 0, failed: 0 });
    expect(() => minimalWired.invalidatePreviews()).not.toThrow();
    minimalWired.dispose();
  });
});

describe('@webgme-viz/part-browser: extensible META node structures & prototype ports', () => {
  it('binds prototype ports to fixed SVG port slots and hides unmatched slots', () => {
    const icon = [
      '<svg width="100" height="50" xmlns="http://www.w3.org/2000/svg">',
      '<rect width="100" height="50" fill="#fff" stroke="#333"/>',
      '<g data-gme-port="in" id="slot-in"><circle cx="0" cy="25" r="4"/><text data-gme-port-label="">in</text></g>',
      '<g data-gme-port="unused-aux" id="slot-aux"><circle cx="50" cy="0" r="4"/></g>',
      '</svg>',
    ].join('');

    const structure: PartPreviewStructure = {
      ports: [{ id: '/m/Amp/in', name: 'SignalIn', portSlot: 'in' }],
    };
    const rendered = renderPartPreview(
      { id: '/m/Amp', name: 'Amp', svgIcon: icon, structure },
    )!;

    const svg = serializeSvgVNode(rendered.tree);
    expect(rendered.ports).toHaveLength(1);
    expect(svg).toContain('data-gme-port-bound-id="/m/Amp/in"');
    expect(svg).toContain('SignalIn');
    // Unmatched fixed slot is hidden
    expect(svg).toMatch(/id="slot-aux"[^>]*display="none"|display="none"[^>]*id="slot-aux"/);
  });

  it('solves dynamic prototype ports and renders non-embedded port markers on default/dynamic shapes', () => {
    const icon = [
      '<svg width="120" height="60" xmlns="http://www.w3.org/2000/svg">',
      '<rect width="120" height="60" fill="#f8fafc" stroke="#334155"/>',
      '<rect data-gme-port-area="left" data-gme-port-side="W" data-gme-port-overflow="expand" x="0" y="10" width="8" height="40" fill="none"/>',
      '</svg>',
    ].join('');

    const structure: PartPreviewStructure = {
      ports: [
        { id: '/m/Mux/p1', name: 'In1', portArea: 'left' },
        { id: '/m/Mux/p2', name: 'In2', portArea: 'left' },
      ],
    };
    const rendered = renderPartPreview(
      { id: '/m/Mux', name: 'Mux', svgIcon: icon },
      {},
      undefined,
      structure,
    )!;

    const svg = serializeSvgVNode(rendered.tree);
    expect(rendered.ports).toHaveLength(2);
    expect(svg).toContain('class="gme-preview-ports"');
    expect(svg).toContain('data-gme-preview-port="/m/Mux/p1"');
    expect(svg).toContain('data-gme-preview-port="/m/Mux/p2"');
  });

  it('passes composite META node children & data through ctx.children(), renderPreview, and cache fingerprinting', () => {
    const subChild: SceneNode = {
      id: '/m/Sub/core',
      name: 'Core',
      displayName: 'Core',
      x: 0,
      y: 0,
      w: 30,
      h: 20,
      ports: [],
    };
    const compositeSvg = [
      '<svg width="120" height="60" xmlns="http://www.w3.org/2000/svg">',
      '<rect width="120" height="60" fill="#fff" stroke="#334155"/>',
      '<g data-gme-for="c in children()"><text x="10" y="30" data-gme-text="c.name">sub</text></g>',
      '</svg>',
    ].join('');

    let version = 1;
    const client = makeClient([{ id: '/m/Sub', name: 'Subsystem', svgIcon: compositeSvg }]);
    const config = {
      resolveStructure: (): PartPreviewStructure => ({
        children: version === 1 ? [subChild] : [{ ...subChild, name: 'CoreV2', displayName: 'CoreV2' }],
        data: { revision: version },
      }),
    };
    const cache = new PartPreviewCache();

    // First render caches Core
    const svg1 = cache.getMarkup({ id: '/m/Sub', name: 'Subsystem', svgIcon: compositeSvg }, { config, client });
    expect(svg1).toContain('Core');
    expect(svg1).not.toContain('CoreV2');

    // Structure changes -> automatic cache miss & update
    version = 2;
    const svg2 = cache.getMarkup({ id: '/m/Sub', name: 'Subsystem', svgIcon: compositeSvg }, { config, client });
    expect(svg2).toContain('CoreV2');

    // Explicit structure.cacheKey and renderPreview(item, structure)
    const customRender = vi.fn(
      (it: PartBrowserItem, st?: PartPreviewStructure | null) =>
        `<svg width="40" height="20" xmlns="http://www.w3.org/2000/svg"><text>${it.name}:${st?.cacheKey ?? 'none'}</text></svg>`,
    );
    const customCfg = { renderPreview: customRender };
    const k1 = cache.getMarkup(
      { id: '/m/Sub', name: 'Subsystem', structure: { cacheKey: 'v1' } },
      { config: customCfg },
    );
    const k1Hit = cache.getMarkup(
      { id: '/m/Sub', name: 'Subsystem', structure: { cacheKey: 'v1' } },
      { config: customCfg },
    );
    const k2 = cache.getMarkup(
      { id: '/m/Sub', name: 'Subsystem', structure: { cacheKey: 'v2' } },
      { config: customCfg },
    );
    expect(k1).toContain('Subsystem:v1');
    expect(k1Hit).toBe(k1);
    expect(k2).toContain('Subsystem:v2');
    expect(customRender).toHaveBeenCalledTimes(2);

    // Circular structure data falls back safely without throwing
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const circEntry = cache.getOrRender({
      id: '/m/Circ',
      name: 'Circ',
      structure: { data: circular },
    });
    expect(circEntry.preview).not.toBeNull();
    cache.dispose();
  });
});

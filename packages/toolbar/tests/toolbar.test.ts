import { describe, expect, it, vi } from 'vitest';
import {
  WebGMEVisualizer,
  type GmeClientLike,
  type GmeNodeLike,
  type VisualizationFlavor,
} from '@webgme-viz/visualizer';
import {
  ToolbarRegistry,
  bindVisualizerToToolbar,
  createGlobalFunctionHouse,
  createMultiEditorToolbarCoordinator,
  getGlobalToolbarRegistry,
  resolveToolbarBrand,
  resolveToolbarItemDisplayMode,
  resolveToolbarItemPlacement,
  resolveToolbarItemTooltip,
  wireFooter,
  wireToolbar,
  type ToolbarElementLike,
} from '../src/index.js';

class MinimalClient implements GmeClientLike {
  addUI(): string {
    return 't1';
  }
  removeUI(): void {}
  updateTerritory(): void {}
  getNode(id: string): GmeNodeLike | null {
    return {
      getId: () => id,
      getParentId: () => null,
      getBaseId: () => null,
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? id : undefined),
      getRegistry: () => undefined,
    };
  }
}

function makeFlavor(actionId: string, labelFn: () => string, onRun: () => void, isActiveFn: () => boolean): VisualizationFlavor {
  return {
    id: `flavor-${actionId}`,
    capabilities: {
      allowRotation: false,
      connectToConnection: false,
      allowDragCopy: false,
      editableTabs: false,
    },
    scope: {
      id: `scope-${actionId}`,
      getTerritoryPatterns: (ctx) => (ctx.activeObjectId ? { [ctx.activeObjectId]: { children: 1 } } : {}),
      project: () => ({ nodes: [], edges: [] }),
      applyIntent: () => {},
    },
    actions: [
      {
        id: actionId,
        label: 'Action',
        resolveLabel: labelFn,
        surfaces: ['toolbar'],
        isActive: isActiveFn,
        isEnabled: () => true,
        run: onRun,
      },
    ],
  };
}

describe('@webgme-viz/toolbar: Registry, Function Houses, Wiring & Multi-Editor Coordinator', () => {
  it('manages active sources, priority ordering, integrator config filters, per-instance overrides, and subscriptions', () => {
    const reg = new ToolbarRegistry();
    const events = vi.fn();
    const unsub = reg.subscribe(events);

    const disposeA = reg.registerSource(
      'src:alpha',
      [
        { id: 'btn:one', kind: 'button', label: 'One', onClick: () => {} },
        { id: 'badge:info', kind: 'badge', text: 'OK' },
      ],
      { priority: 20 },
    );
    reg.registerSource(
      'src:beta',
      [
        { id: 'sw:snap', kind: 'switch', label: 'Snap', checked: true, onChange: () => {} },
        {
          id: 'dd:router',
          kind: 'dropdown',
          value: 'ovr',
          options: [{ value: 'ovr', label: 'OVR' }],
          onChange: () => {},
        },
      ],
      { priority: 10 },
    );
    reg.registerSource(
      'src:inactive',
      [{ id: 'btn:hidden', kind: 'button', label: 'Hidden', onClick: () => {} }],
      { active: false },
    );

    expect(reg.isSourceActive('src:alpha')).toBe(true);
    expect(reg.isSourceActive('src:inactive')).toBe(false);
    expect(reg.isSourceActive('src:missing')).toBe(false);
    expect(reg.getVisibleItems().map((i) => i.id)).toEqual(['sw:snap', 'dd:router', 'btn:one', 'badge:info']);

    const callsBefore = events.mock.calls.length;
    reg.setSourceActive('src:alpha', true);
    reg.setSourceActive('src:missing', true);
    expect(events.mock.calls.length).toBe(callsBefore);

    reg.setSourceActive('src:inactive', true);
    expect(reg.getVisibleItems().some((i) => i.id === 'btn:hidden')).toBe(true);

    reg.updateSource('src:inactive', [{ id: 'search:node', kind: 'search', onInput: () => {} }]);
    reg.updateSource('src:late', [{ id: 'btn:late', kind: 'button', label: 'Late', onClick: () => {} }]);
    expect(reg.getVisibleItems().some((i) => i.id === 'search:node')).toBe(true);
    expect(reg.getVisibleItems().some((i) => i.id === 'btn:late')).toBe(true);

    reg.configure({
      hiddenIds: ['btn:late'],
      hiddenSources: ['src:inactive'],
      hiddenKinds: ['badge'],
      order: ['btn:one', 'dd:router'],
    });
    expect(reg.getConfig().hiddenIds).toEqual(['btn:late']);
    expect(reg.getVisibleItems().map((i) => i.id)).toEqual(['btn:one', 'dd:router', 'sw:snap']);

    const subset = reg.getVisibleItems({
      allowedIds: ['dd:router', 'sw:snap'],
      allowedSources: ['src:beta'],
    });
    expect(subset.map((i) => i.id)).toEqual(['dd:router', 'sw:snap']);

    disposeA();
    reg.unregisterSource('src:does-not-exist');
    expect(reg.getVisibleItems().some((i) => i.id === 'btn:one')).toBe(false);

    unsub();
    const afterUnsub = events.mock.calls.length;
    reg.clear();
    expect(events.mock.calls.length).toBe(afterUnsub);
    expect(reg.getVisibleItems()).toEqual([]);
  });

  it('supports global registry, function houses, bindVisualizerToToolbar, wireToolbar, and multi-editor coordination', async () => {
    expect(() => wireToolbar()).toThrow();

    const globalReg = getGlobalToolbarRegistry();
    expect(getGlobalToolbarRegistry()).toBe(globalReg);
    globalReg.clear();

    const house = createGlobalFunctionHouse(globalReg, 'global:test', [
      { id: 'g:1', kind: 'button', label: 'Run', onClick: () => {} },
    ]);
    expect(globalReg.getVisibleItems().map((i) => i.id)).toEqual(['g:1']);
    house.update([{ id: 'g:2', kind: 'badge', text: 'Ready' }]);
    expect(globalReg.getVisibleItems().map((i) => i.id)).toEqual(['g:2']);
    house.setActive(false);
    expect(globalReg.getVisibleItems()).toEqual([]);
    house.dispose();

    const client = new MinimalClient();
    let activeFlag = false;
    const runSpy = vi.fn();
    const viz1 = new WebGMEVisualizer({
      client,
      flavor: makeFlavor(
        'act:model',
        () => (activeFlag ? 'On' : 'Off'),
        () => {
          activeFlag = !activeFlag;
          runSpy();
        },
        () => activeFlag,
      ),
      initialContext: { activeObjectId: '/root', activeTabId: null },
    });
    const viz2 = new WebGMEVisualizer({
      client,
      flavor: makeFlavor('act:meta', () => 'MetaAct', () => {}, () => false),
      initialContext: { activeObjectId: '/meta', activeTabId: null },
    });

    // Direct binding
    const binding = bindVisualizerToToolbar(viz1, globalReg);
    const btn = globalReg.getVisibleItems()[0]!;
    if (btn.kind === 'button') {
      expect(btn.label).toBe('Off');
      await btn.onClick();
    }
    expect(runSpy).toHaveBeenCalledOnce();
    const updated = globalReg.getVisibleItems()[0]!;
    if (updated.kind === 'button') expect(updated.label).toBe('On');
    binding.dispose();

    // Multi-editor coordinator switches active editor cleanly
    const coord = createMultiEditorToolbarCoordinator(globalReg);
    const unreg1 = coord.registerEditor('ed1', viz1);
    coord.registerEditor('ed1', viz1, { activate: true }); // re-register replaces cleanly
    coord.registerEditor('ed2', viz2, { activate: false });

    expect(coord.getActiveEditorId()).toBe('ed1');
    expect(globalReg.getVisibleItems().map((i) => i.id)).toEqual(['act:model']);

    coord.setActiveEditor('ed2');
    expect(coord.getActiveEditorId()).toBe('ed2');
    expect(globalReg.getVisibleItems().map((i) => i.id)).toEqual(['act:meta']);

    coord.setActiveEditor('unknown'); // ignored
    expect(coord.getActiveEditorId()).toBe('ed2');
    coord.refreshActive();

    // Unregister active falls back to remaining editor
    coord.unregisterEditor('ed2');
    coord.unregisterEditor('missing');
    expect(coord.getActiveEditorId()).toBe('ed1');
    expect(globalReg.getVisibleItems().map((i) => i.id)).toEqual(['act:model']);

    unreg1();
    expect(coord.getActiveEditorId()).toBeNull();
    coord.dispose();

    // wireToolbar connects element to registry
    const tbEl: ToolbarElementLike = {
      mode: 'inplace',
      registry: new ToolbarRegistry(),
      config: undefined,
      open: vi.fn(),
      close: vi.fn(),
      toggle: vi.fn(),
      render: vi.fn(),
    };
    const wired = wireToolbar({
      element: tbEl,
      registry: globalReg,
      mode: 'popup',
      config: { hiddenKinds: ['badge'] },
    });
    expect(tbEl.registry).toBe(globalReg);
    expect(tbEl.mode).toBe('popup');
    wired.setMode('inplace');
    wired.setConfig({});
    wired.open();
    wired.toggle();
    wired.dispose();
    expect(tbEl.close).toHaveBeenCalled();

    viz1.destroy();
    viz2.destroy();
  });

  it('maps flavor actions with toolbarOptions to dropdown items', async () => {
    const reg = new ToolbarRegistry();
    let current = 'a';
    const viz = new WebGMEVisualizer({
      client: new MinimalClient(),
      flavor: {
        ...makeFlavor('act:btn', () => 'Btn', () => {}, () => false),
        actions: [
          {
            id: 'act:sheet',
            label: 'Sheet',
            group: 'sheet',
            surfaces: ['toolbar'],
            toolbarOptions: () => [
              { value: 'a', label: 'A' },
              { value: 'b', label: 'B' },
            ],
            toolbarValue: () => current,
            run: ({ payload }) => {
              current = String(payload);
            },
          },
          { id: 'act:novalue', label: 'NoValue', surfaces: ['toolbar'], toolbarOptions: () => [], run: () => {} },
        ],
      },
      initialContext: { activeObjectId: '/root', activeTabId: null },
    });
    const binding = bindVisualizerToToolbar(viz, reg);
    const [sheet, noValue] = reg.getVisibleItems();
    expect(sheet).toMatchObject({ id: 'act:sheet', kind: 'dropdown', value: 'a', group: 'sheet', disabled: false });
    expect(noValue).toMatchObject({ kind: 'dropdown', value: '', group: 'flavor', options: [] });
    if (sheet?.kind === 'dropdown') await sheet.onChange('b');
    expect(current).toBe('b');
    expect(reg.getVisibleItems()[0]).toMatchObject({ value: 'b' });
    binding.dispose();
    viz.destroy();
  });

  it('routes status badges to footer by default, respects explicit placement overrides, and wires <gme-footer>', () => {
    expect(resolveToolbarItemPlacement({ kind: 'badge' })).toBe('footer');
    expect(resolveToolbarItemPlacement({ kind: 'button' })).toBe('toolbar');
    expect(resolveToolbarItemPlacement({ kind: 'badge', placement: 'toolbar' }, 'footer')).toBe('toolbar');
    expect(resolveToolbarItemPlacement({ kind: 'button' }, 'footer')).toBe('footer');

    const reg = new ToolbarRegistry();
    reg.registerSource('src:mixed', [
      { id: 'tb:run', kind: 'button', label: 'Run', onClick: () => {} },
      { id: 'ft:status', kind: 'badge', text: 'Online', tone: 'success' },
      { id: 'tb:pinned-badge', kind: 'badge', text: 'Beta', placement: 'toolbar' },
      { id: 'ft:fork', kind: 'button', label: 'Fork', placement: 'footer', onClick: () => {} },
    ]);
    reg.registerSource(
      'src:footer-only',
      [{ id: 'ft:note', kind: 'button', label: 'Notes', align: 'end', onClick: () => {} }],
      { placement: 'footer' },
    );
    reg.updateSource('src:footer-only', [
      { id: 'ft:note', kind: 'button', label: 'Notes (1)', align: 'end', onClick: () => {} },
    ]);

    // Default getVisibleItems() returns both placements (backwards compatible)
    expect(reg.getVisibleItems().map((i) => i.id)).toEqual([
      'ft:note',
      'tb:run',
      'ft:status',
      'tb:pinned-badge',
      'ft:fork',
    ]);

    // Toolbar surface gets toolbar items (including explicitly pinned badge)
    expect(reg.getVisibleItems({ allowedPlacements: ['toolbar'] }).map((i) => i.id)).toEqual([
      'tb:run',
      'tb:pinned-badge',
    ]);

    // Footer surface gets badges by default + footer-placed buttons
    expect(reg.getVisibleItems({ allowedPlacements: ['footer'] }).map((i) => i.id)).toEqual([
      'ft:note',
      'ft:status',
      'ft:fork',
    ]);

    // hiddenPlacements works too
    expect(reg.getVisibleItems({ hiddenPlacements: ['footer'] }).map((i) => i.id)).toEqual([
      'tb:run',
      'tb:pinned-badge',
    ]);

    // wireFooter defaults placement to 'footer' and throws outside DOM when no element is given
    expect(() => wireFooter()).toThrow();
    const footerEl: ToolbarElementLike = {
      mode: 'inplace',
      placement: 'toolbar',
      registry: new ToolbarRegistry(),
      config: undefined,
      open: vi.fn(),
      close: vi.fn(),
      toggle: vi.fn(),
      render: vi.fn(),
    };
    const wiredFooter = wireFooter({ element: footerEl, registry: reg });
    expect(footerEl.placement).toBe('footer');
    expect(footerEl.registry).toBe(reg);
    wiredFooter.setPlacement('all');
    expect(footerEl.placement).toBe('all');
    wiredFooter.dispose();
  });

  it('keeps toolbar visibility on active node, defaults action targets to active node, and allows per-action selection-or-active opt-in', async () => {
    const client = new MinimalClient();
    const defaultTargets: Array<string | undefined> = [];
    const optInTargets: Array<string | undefined> = [];
    const visibleTargets: Array<string | undefined> = [];
    const viz = new WebGMEVisualizer({
      client,
      flavor: {
        ...makeFlavor('act:default', () => 'Act', () => {}, () => false),
        actions: [
          {
            id: 'act:default',
            label: 'Default',
            resolveLabel: (_ctx, _c, target) => `Def:${target?.nodeId ?? ''}`,
            isVisible: (_ctx, _c, target) => {
              visibleTargets.push(target?.nodeId);
              return target?.nodeId === '/ctx';
            },
            surfaces: ['toolbar'],
            run: ({ nodeId }) => {
              defaultTargets.push(nodeId);
            },
          },
          {
            id: 'act:sel-opt-in',
            label: 'SelOptIn',
            toolbarTarget: 'selection-or-active',
            resolveLabel: (_ctx, _c, target) => `Sel:${target?.nodeId ?? target?.edgeId ?? ''}`,
            surfaces: ['toolbar'],
            run: ({ nodeId, edgeId }) => {
              optInTargets.push(nodeId ?? edgeId);
            },
          },
        ],
      },
      initialContext: { activeObjectId: '/ctx', activeTabId: null },
    });
    viz.engine.setScene(
      [{ id: '/ctx/n1', name: 'N1', displayName: 'N1', x: 0, y: 0, w: 10, h: 10, ports: [] }],
      [{ id: '/ctx/e1', kind: 'conn', src: { nodeId: '/ctx/n1' }, dst: { nodeId: '/ctx/n1' } }],
    );

    const reg = new ToolbarRegistry();
    const binding = bindVisualizerToToolbar(viz, reg);

    // No selection -> both actions target active node '/ctx'
    let items = reg.getVisibleItems();
    expect(items.map((i) => i.label)).toEqual(['Def:/ctx', 'Sel:/ctx']);
    for (const i of items) if (i.kind === 'button') await i.onClick();

    // Select node '/ctx/n1':
    // - act:default STAYS visible (visibility follows active node '/ctx') and STILL targets '/ctx'
    // - act:sel-opt-in switches to selected node '/ctx/n1'
    viz.engine.setSelection(['/ctx/n1'], []);
    items = reg.getVisibleItems();
    expect(items.map((i) => i.label)).toEqual(['Def:/ctx', 'Sel:/ctx/n1']);
    for (const i of items) if (i.kind === 'button') await i.onClick();

    // Select edge '/ctx/e1' -> opt-in action switches to edge
    viz.engine.setSelection([], ['/ctx/e1']);
    items = reg.getVisibleItems();
    expect(items.map((i) => i.label)).toEqual(['Def:/ctx', 'Sel:/ctx/e1']);

    expect(visibleTargets.every((id) => id === '/ctx')).toBe(true);
    expect(defaultTargets).toEqual(['/ctx', '/ctx']);
    expect(optInTargets).toEqual(['/ctx', '/ctx/n1']);
    binding.dispose();
    viz.destroy();
  });

  it('resolves icon display modes and tooltips (item > instance > global > text) and preserves icon fields', () => {
    expect(resolveToolbarItemDisplayMode({ icon: '<svg></svg>' })).toBe('text');
    expect(resolveToolbarItemDisplayMode({ icon: '<svg></svg>' }, { displayMode: 'icon-only' })).toBe('icon-only');
    expect(
      resolveToolbarItemDisplayMode(
        { icon: '<svg></svg>' },
        { displayMode: 'icon-only' },
        { displayMode: 'icon-text' },
      ),
    ).toBe('icon-text');
    expect(
      resolveToolbarItemDisplayMode(
        { icon: '<svg></svg>', displayMode: 'icon-only' },
        { displayMode: 'text' },
        { displayMode: 'icon-text' },
      ),
    ).toBe('icon-only');
    // Graceful fallback to text when icon-only item has no icon
    expect(resolveToolbarItemDisplayMode({}, { displayMode: 'icon-only' })).toBe('text');

    expect(resolveToolbarItemTooltip({ label: 'Sync', title: 'Sync Up now' }, 'icon-only')).toBe('Sync Up now');
    expect(resolveToolbarItemTooltip({ label: 'Sync' }, 'icon-only')).toBe('Sync');
    expect(resolveToolbarItemTooltip({ label: 'Sync' }, 'text')).toBeUndefined();

    const reg = new ToolbarRegistry();
    reg.configure({ displayMode: 'icon-only' });
    reg.registerSource('src:icons', [
      { id: 'btn:sync', kind: 'button', label: 'Sync Up', icon: '<svg></svg>', onClick: () => {} },
      {
        id: 'btn:proj',
        kind: 'button',
        label: 'Demo · main',
        icon: '<svg></svg>',
        displayMode: 'icon-text',
        onClick: () => {},
      },
    ]);
    const items = reg.getVisibleItems();
    expect(items[0]).toMatchObject({ id: 'btn:sync', icon: '<svg></svg>' });
    expect(items[1]).toMatchObject({ id: 'btn:proj', displayMode: 'icon-text' });
    expect(reg.getConfig().displayMode).toBe('icon-only');
  });

  it('keeps the solid button variants (a decision pair such as Finish / Abort)', () => {
    const reg = new ToolbarRegistry();
    reg.registerSource('src:decide', [
      { id: 'btn:ok', kind: 'button', label: 'Finish', variant: 'primary-solid', onClick: () => {} },
      { id: 'btn:no', kind: 'button', label: 'Abort', variant: 'danger-solid', onClick: () => {} },
    ]);
    expect(reg.getVisibleItems().map((i) => (i as { variant?: string }).variant)).toEqual(['primary-solid', 'danger-solid']);
  });

  it('resolves configurable brand logo (default WebGME, false to hide, custom logoUrl replacement)', () => {
    const def = resolveToolbarBrand();
    expect(def).not.toBeNull();
    expect(def?.text).toBe('WebGME');
    expect(def?.logoSvg).toContain('<svg');

    expect(resolveToolbarBrand({ brand: false })).toBeNull();
    expect(resolveToolbarBrand({ brand: null })).toBeNull();

    const sylvii = resolveToolbarBrand({
      brand: { logoUrl: '/sylvii-logo.svg', title: 'Sylvii', height: 26 },
    });
    expect(sylvii).toEqual({
      logoUrl: '/sylvii-logo.svg',
      title: 'Sylvii',
      height: 26,
    });
    expect(sylvii?.logoSvg).toBeUndefined();
    expect(sylvii?.text).toBeUndefined();

    // Instance config overrides global config
    expect(
      resolveToolbarBrand(
        { brand: { logoUrl: '/sylvii-logo.svg', title: 'Sylvii' } },
        { brand: false },
      ),
    ).toBeNull();
    expect(
      resolveToolbarBrand(
        { brand: false },
        { brand: { text: 'Custom', title: 'Custom App' } },
      ),
    ).toMatchObject({ text: 'Custom', title: 'Custom App', height: 22 });
  });

  it('routes multi-segment complex badges to footer while preserving segments and link targets', () => {
    const reg = new ToolbarRegistry();
    reg.registerSource('src:attrib', [
      {
        id: 'badge:attribution',
        kind: 'badge',
        text: 'Sylvii v0.1.0 | ICONS | Vanderbilt University',
        align: 'end',
        segments: [
          {
            id: 'sylvii',
            text: 'Sylvii v0.1.0',
            iconUrl: '/sylvii-icon.svg',
            href: 'https://kecso.github.io/webgme-sylvii/',
            target: '_blank',
          },
          {
            id: 'icons',
            text: 'ICONS',
            iconUrl: '/icons-logo.png',
            iconBg: '#1c1c1c',
            href: 'https://www.icons.vanderbilt.edu/',
            target: '_blank',
          },
          {
            id: 'vanderbilt',
            text: 'Vanderbilt University',
            iconUrl: '/vanderbilt-logo.svg',
            iconBg: '#1c1c1c',
            href: 'https://www.vanderbilt.edu/',
            target: '_blank',
          },
        ],
      },
    ]);

    const footerItems = reg.getVisibleItems({ allowedPlacements: ['footer'] });
    expect(footerItems).toHaveLength(1);
    const badge = footerItems[0]!;
    expect(badge.kind).toBe('badge');
    if (badge.kind === 'badge') {
      expect(badge.segments?.map((s) => s.id)).toEqual(['sylvii', 'icons', 'vanderbilt']);
      expect(badge.segments?.[1]?.iconBg).toBe('#1c1c1c');
      expect(badge.segments?.[2]?.href).toBe('https://www.vanderbilt.edu/');
    }
  });
});

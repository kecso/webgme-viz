import { describe, expect, it, vi } from 'vitest';
import {
  TERRITORY_EVENT_COMPLETE,
  TERRITORY_EVENT_LOAD,
  type GmeClientLike,
  type GmeNodeLike,
  type TerritoryEvent,
  type TerritoryPatterns,
} from '@webgme-viz/visualizer';
import {
  ClassicWebGmePanelAdapter,
  createClassicVisualizerDescriptor,
  type ClassicCanvasHostLike,
  type ClassicDropEventLike,
  type ClassicDropTargetLike,
  type ClassicGmeStateLike,
  type ClassicKeyboardListener,
  type ClassicKeyboardManagerLike,
  type ClassicToolbarLike,
} from '../src/index.js';

class MockClassicClient implements GmeClientLike {
  public deleted: string[] = [];
  public created: Array<{ parentId: string; baseId: string }> = [];
  public copied: Array<{ params: Record<string, unknown>; parentId: string }> = [];
  private callbacks = new Map<string, (e: TerritoryEvent[]) => void>();
  private nodes = new Map<string, GmeNodeLike>();

  constructor() {
    this.nodes.set('/root', {
      getId: () => '/root',
      getParentId: () => null,
      getChildrenIds: () => ['/root/n1'],
      getAttribute: (k) => (k === 'name' ? 'RootModel' : undefined),
      getRegistry: () => undefined,
    });
    this.nodes.set('/root/n1', {
      getId: () => '/root/n1',
      getParentId: () => '/root',
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? 'BlockA' : undefined),
      getRegistry: (k) => (k === 'position' ? { x: 50, y: 60 } : undefined),
    });
  }

  addUI(_ctx: unknown, cb: (events: TerritoryEvent[]) => void): string {
    this.callbacks.set('t1', cb);
    return 't1';
  }
  removeUI(): void {
    this.callbacks.clear();
  }
  updateTerritory(id: string, patterns: TerritoryPatterns): void {
    const cb = this.callbacks.get(id);
    if (!cb) return;
    const events: TerritoryEvent[] = [];
    for (const rootId of Object.keys(patterns)) {
      if (this.nodes.has(rootId)) {
        events.push({ eid: rootId, etype: TERRITORY_EVENT_LOAD });
        for (const cid of this.nodes.get(rootId)!.getChildrenIds()) {
          events.push({ eid: cid, etype: TERRITORY_EVENT_LOAD });
        }
      }
    }
    events.push({ eid: null, etype: TERRITORY_EVENT_COMPLETE });
    cb(events);
  }
  getNode(id: string): GmeNodeLike | null {
    return this.nodes.get(id) ?? null;
  }
  createNode(params: { parentId: string; baseId: string }): string {
    this.created.push(params);
    return '/root/created';
  }
  deleteNodes(ids: string[]): void {
    this.deleted.push(...ids);
  }
  copyMoreNodes(params: { parentId: string } & Record<string, unknown>): Record<string, string> {
    this.copied.push({ params, parentId: params.parentId });
    return { '/root/n1': '/root/n1_copy' };
  }
}

describe('@webgme-viz/adapter-webgme-classic', () => {
  it('bridges PanelBaseWithHeader lifecycle, WebGMEGlobal.State, Toolbar, KeyboardManager, and DropTarget', () => {
    const client = new MockClassicClient();
    const stateListeners = new Map<string, (m: unknown, v: unknown) => void>();
    const activeObjects: string[] = [];
    const activeSelections: string[][] = [];

    const state: ClassicGmeStateLike = {
      getActiveObject: () => '/root',
      getActiveAspect: () => 'All',
      registerActiveObject: (id) => activeObjects.push(id),
      registerActiveSelection: (ids) => activeSelections.push(ids),
      on: (ev, fn) => stateListeners.set(ev, fn),
      off: (ev) => stateListeners.delete(ev),
    };

    const buttons = new Map<string, () => void>();
    let searchChanged: ((o: string, n: string) => void) | undefined;
    const toolbarHandles = { shown: 0, hidden: 0, destroyed: 0 };

    const toolbar: ClassicToolbarLike = {
      addSeparator: () => ({
        show: () => toolbarHandles.shown++,
        hide: () => toolbarHandles.hidden++,
        destroy: () => toolbarHandles.destroyed++,
      }),
      addButton: (opts) => {
        buttons.set(opts.title, opts.clickFn);
        return {
          show: () => toolbarHandles.shown++,
          hide: () => toolbarHandles.hidden++,
          destroy: () => toolbarHandles.destroyed++,
        };
      },
      addTextBox: (opts) => {
        searchChanged = opts.textChangedFn;
        return {
          show: () => toolbarHandles.shown++,
          hide: () => toolbarHandles.hidden++,
          destroy: () => toolbarHandles.destroyed++,
        };
      },
    };

    let activeKbListener: ClassicKeyboardListener | null = null;
    const keyboardManager: ClassicKeyboardManagerLike = {
      setListener: (l) => {
        activeKbListener = l;
      },
      unsetListener: (l) => {
        if (activeKbListener === l) activeKbListener = null;
      },
    };

    let dropCallbacks: {
      over?: (ev: ClassicDropEventLike, info: { DRAG_ITEMS?: string[]; DRAG_EFFECTS?: string[] }) => boolean | void;
      out?: (ev: ClassicDropEventLike) => void;
      drop?: (ev: ClassicDropEventLike, info: { DRAG_ITEMS?: string[]; DRAG_EFFECTS?: string[] }) => void;
    } = {};
    const destroyDroppable = vi.fn();

    const dropTarget: ClassicDropTargetLike = {
      makeDroppable: (_el, cbs) => {
        dropCallbacks = cbs;
      },
      destroyDroppable,
    };

    const attachedChildren: unknown[] = [];
    const canvasStyle: { width?: string; height?: string } = {};
    const canvasRemoved = vi.fn();
    const shapeResolverSpy = vi.fn();
    const exportedSvgs: string[] = [];
    const titles: string[] = [];

    const mockCanvas: ClassicCanvasHostLike = {
      attachVisualizer: vi.fn(),
      setShapeResolver: shapeResolverSpy,
      exportSvg: () => '<svg></svg>',
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 600 }),
      style: canvasStyle,
      remove: canvasRemoved,
    };

    const adapter = new ClassicWebGmePanelAdapter({
      client,
      container: { appendChild: (c) => attachedChildren.push(c) },
      state,
      toolbar,
      keyboardManager,
      dropTarget,
      createCanvas: () => mockCanvas,
      onExportSvg: (s) => exportedSvgs.push(s),
      onTitleChange: (t) => titles.push(t),
    });

    expect(attachedChildren).toEqual([mockCanvas]);
    expect(shapeResolverSpy).toHaveBeenCalledTimes(1);
    expect(adapter.getActiveObjectId()).toBe('/root');

    // Panel activation / deactivation / resize / readOnly
    adapter.onActivate();
    expect(adapter.isActive()).toBe(true);
    expect(activeKbListener).toBe(adapter);
    expect(toolbarHandles.shown).toBeGreaterThan(0);

    adapter.onResize(1024, 768);
    expect(canvasStyle).toEqual({ width: '1024px', height: '768px' });

    // Toolbar controls: zoom, reset, cycle router, search, export SVG
    buttons.get('Zoom In')!();
    expect(adapter.visualizer.engine.getViewport().scale).toBeGreaterThan(1);
    buttons.get('Zoom Out')!();
    buttons.get('Reset View')!();
    expect(adapter.visualizer.engine.getViewport().scale).toBe(1);

    buttons.get('Cycle Router')!();
    buttons.get('Cycle Router')!();
    buttons.get('Cycle Router')!();

    searchChanged!('', 'BlockA');
    expect(adapter.visualizer.engine.getHighlights('search-match').has('/root/n1')).toBe(true);

    buttons.get('Export SVG')!();
    expect(exportedSvgs).toEqual(['<svg></svg>']);

    // State bridge: canvas selection pushes to WebGMEGlobal.State; state changes update context
    adapter.visualizer.engine.setSelection(['/root/n1'], []);
    expect(activeSelections.at(-1)).toEqual(['/root/n1']);

    // openNode intent routes through WebGMEGlobal.State.registerActiveObject
    adapter.visualizer.engine.dispatchIntent({ type: 'openNode', nodeId: '/root/n1' });
    expect(activeObjects).toEqual(['/root/n1']);

    stateListeners.get('change:activeAspect')?.(null, 'Electrical');
    expect(adapter.visualizer.getContext().activeTabId).toBe('Electrical');
    stateListeners.get('change:activeObject')?.(null, '/root/n1');
    expect(adapter.getActiveObjectId()).toBe('/root/n1');
    expect(titles.at(-1)).toBe('BlockA');

    // Switch back to /root for keyboard + drop tests
    adapter.selectedObjectChanged('/root');
    adapter.selectedObjectChanged('/root'); // no-op duplicate
    expect(adapter.getActiveObjectId()).toBe('/root');

    // Keyboard shortcuts: Ctrl+A, Ctrl+C, Ctrl+V, Del, Esc
    expect(adapter.onKeyDown({ combo: 'ctrl+a' })).toBe(true);
    expect(adapter.visualizer.engine.getSelection().nodeIds).toEqual(['/root/n1']);

    expect(adapter.onKeyDown({ combo: 'ctrl+c' })).toBe(true);
    expect(adapter.onKeyDown({ combo: 'ctrl+v' })).toBe(true);
    expect(client.copied.length).toBe(1);

    expect(adapter.onKeyDown({ combo: 'del' })).toBe(true);
    expect(client.deleted).toEqual(['/root/n1']);

    expect(adapter.onKeyDown({ combo: 'escape' })).toBe(true);
    expect(adapter.visualizer.engine.getSelection().nodeIds).toEqual([]);
    expect(adapter.onKeyDown({ combo: 'del' })).toBe(false); // nothing selected
    expect(adapter.onKeyDown({ combo: 'unknown' })).toBe(false);

    // Read-only disables delete/paste shortcuts
    adapter.setReadOnly(true);
    adapter.visualizer.engine.setSelection(['/root/n1'], []);
    expect(adapter.onKeyDown({ combo: 'del' })).toBe(false);
    expect(adapter.onKeyDown({ combo: 'ctrl+v' })).toBe(false);
    adapter.setReadOnly(false);

    // Classic DropTarget bridge
    const legacyDrag = { DRAG_ITEMS: ['/meta/Block'], DRAG_EFFECTS: ['DRAG_CREATE_INSTANCE'] };
    expect(dropCallbacks.over?.({ clientX: 110, clientY: 120 }, legacyDrag)).toBe(true);
    expect(dropCallbacks.over?.({ pageX: 110, pageY: 120 }, {})).toBe(false);
    dropCallbacks.out?.({});
    dropCallbacks.drop?.({ clientX: 110, clientY: 120 }, legacyDrag);
    expect(client.created).toEqual([{ parentId: '/root', baseId: '/meta/Block', position: { x: 100, y: 100 } }]);
    dropCallbacks.drop?.({ clientX: 110, clientY: 120 }, {}); // ignored invalid drag

    // Deactivate + destroy cleanup
    adapter.onDeactivate();
    expect(adapter.isActive()).toBe(false);
    expect(activeKbListener).toBeNull();
    expect(toolbarHandles.hidden).toBeGreaterThan(0);

    adapter.destroy();
    adapter.destroy(); // idempotent
    expect(adapter.onKeyDown({ combo: 'ctrl+a' })).toBe(false);
    expect(destroyDroppable).toHaveBeenCalledTimes(1);
    expect(canvasRemoved).toHaveBeenCalledTimes(1);
    expect(toolbarHandles.destroyed).toBeGreaterThan(0);
    expect(stateListeners.size).toBe(0);
  });

  it('creates Visualizers.json descriptors cleanly', () => {
    expect(
      createClassicVisualizerDescriptor({
        id: 'ModelEditorNext',
        title: 'Model Editor (SVG)',
        panel: 'panels/ModelEditorNext/ModelEditorNextPanel',
      }),
    ).toEqual({
      id: 'ModelEditorNext',
      title: 'Model Editor (SVG)',
      panel: 'panels/ModelEditorNext/ModelEditorNextPanel',
      DEBUG_ONLY: false,
    });

    expect(
      createClassicVisualizerDescriptor({
        id: 'MetaEditorNext',
        title: 'Meta Editor (SVG)',
        panel: 'panels/MetaEditorNext/MetaEditorNextPanel',
        debugOnly: true,
      }).DEBUG_ONLY,
    ).toBe(true);
  });

  it('handles minimal options (no state/toolbar/keyboard/dropTarget) and custom flavor without clipboard', () => {
    const client = new MockClassicClient();
    const minimalCanvas: ClassicCanvasHostLike = { attachVisualizer: vi.fn() };
    const adapter = new ClassicWebGmePanelAdapter({
      client,
      container: {},
      flavor: {
        id: 'custom',
        scope: {
          id: 'custom-scope',
          resolvePatterns: () => ({}),
          project: () => ({ nodes: [], edges: [] }),
          applyIntent: () => {},
        },
        capabilities: {
          allowRotation: false,
          connectToConnection: false,
          allowDragCopy: false,
          editableTabs: false,
        },
      },
      createCanvas: () => minimalCanvas,
    });

    adapter.onActivate();
    adapter.onActivate(); // idempotent
    adapter.onResize(400, 300); // canvas has no style
    adapter.selectedObjectChanged(null);
    adapter.selectedObjectChanged('/missing');
    expect(adapter.onKeyDown({ combo: 'meta+c' })).toBe(false);
    expect(adapter.onKeyDown({ combo: 'meta+v' })).toBe(false);
    adapter.onDeactivate();
    adapter.onDeactivate(); // idempotent
    adapter.destroy();
    adapter.selectedObjectChanged('/root'); // ignored after destroy
  });

  it('auto-renders FlavorActionDescriptor toolbar buttons on WebGMEGlobal.Toolbar', () => {
    const client = new MockClassicClient();
    const clicked: string[] = [];
    const toolbarBtns = new Map<string, () => void>();
    const toolbar: ClassicToolbarLike = {
      addSeparator: () => {},
      addButton: (opts) => {
        toolbarBtns.set(opts.title, opts.clickFn);
      },
    };

    const adapter = new ClassicWebGmePanelAdapter({
      client,
      container: {},
      toolbar,
      createCanvas: () => ({ attachVisualizer: vi.fn() }),
      flavor: {
        id: 'custom-dsml',
        scope: {
          id: 'dsml-scope',
          resolvePatterns: () => ({}),
          project: () => ({ nodes: [], edges: [] }),
          applyIntent: () => {},
        },
        capabilities: {
          allowRotation: true,
          connectToConnection: false,
          allowDragCopy: false,
          editableTabs: false,
        },
        actions: [
          {
            id: 'dsml:run-sim',
            label: 'Run Simulation',
            surfaces: ['toolbar'],
            run: () => {
              clicked.push('sim');
            },
          },
        ],
      },
    });

    expect(toolbarBtns.has('Run Simulation')).toBe(true);
    toolbarBtns.get('Run Simulation')!();
    expect(clicked).toEqual(['sim']);
    adapter.destroy();
  });

  it('renders dropdown flavor actions via addDropDownButton and skips them without it', async () => {
    const client = new MockClassicClient();
    const picked: unknown[] = [];
    const dropdowns: Array<{ items: ReadonlyArray<{ value: string }>; selectedValue?: string; selectFn: (v: string) => void }> = [];
    const flavor = {
      id: 'sheets',
      scope: {
        id: 's',
        resolvePatterns: () => ({}),
        project: () => ({ nodes: [], edges: [] }),
        applyIntent: () => {},
      },
      capabilities: { allowRotation: false, connectToConnection: false, allowDragCopy: false, editableTabs: true },
      actions: [
        {
          id: 'sheet',
          label: 'Sheet',
          surfaces: ['toolbar' as const],
          toolbarOptions: () => [
            { value: 'a', label: 'A' },
            { value: 'b', label: 'B' },
          ],
          toolbarValue: () => 'a',
          run: ({ payload }: { payload?: unknown }) => {
            picked.push(payload);
          },
        },
      ],
    };
    const withDropdown = new ClassicWebGmePanelAdapter({
      client,
      container: {},
      toolbar: {
        addButton: () => {},
        addDropDownButton: (opts) => {
          dropdowns.push(opts);
        },
      },
      createCanvas: () => ({ attachVisualizer: vi.fn() }),
      flavor,
    });
    expect(dropdowns).toHaveLength(1);
    expect(dropdowns[0]!.items.map((i) => i.value)).toEqual(['a', 'b']);
    expect(dropdowns[0]!.selectedValue).toBe('a');
    dropdowns[0]!.selectFn('b');
    await Promise.resolve();
    expect(picked).toEqual(['b']);
    withDropdown.destroy();

    const buttons: string[] = [];
    const without = new ClassicWebGmePanelAdapter({
      client,
      container: {},
      toolbar: { addButton: (opts) => void buttons.push(opts.title) },
      createCanvas: () => ({ attachVisualizer: vi.fn() }),
      flavor,
    });
    expect(buttons).not.toContain('Sheet');
    without.destroy();
  });
});

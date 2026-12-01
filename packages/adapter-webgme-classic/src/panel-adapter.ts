import { defineDiagramCanvasElement } from '@webgme-viz/diagram-canvas';
import { fromLegacyWebGmeDragInfo, type Point } from '@webgme-viz/diagram-core';
import { createModelEditorFlavor } from '@webgme-viz/flavor-model';
import {
  BezierRouter,
  OrthogonalManhattanRouter,
  StraightRouter,
  type IRouteEngine,
} from '@webgme-viz/routing-core';
import { ShapeResolver } from '@webgme-viz/svg-shapes';
import { WebGMEVisualizer, type VisualizationFlavor } from '@webgme-viz/visualizer';
import type {
  ClassicCanvasHostLike,
  ClassicDropEventLike,
  ClassicKeyboardListener,
  ClassicToolbarItemHandle,
  ClassicVisualizerDescriptor,
  ClassicWebGmePanelOptions,
  ClipboardCapableScope,
  LegacyWebGmeDragInfo,
} from './types.js';

function createDefaultBrowserCanvas(): ClassicCanvasHostLike {
  defineDiagramCanvasElement();
  const el = document.createElement('gme-diagram-canvas') as unknown as ClassicCanvasHostLike;
  return el;
}

/**
 * Drop-in Classic WebGME Panel Adapter bridging:
 * - `PanelBaseWithHeader` / `IActivePanel` lifecycle (`selectedObjectChanged`, `onActivate`, `onDeactivate`, `onResize`, `setReadOnly`, `destroy`)
 * - `WebGMEGlobal.State` (`activeObject`, `activeAspect`, bidirectional `activeSelection`)
 * - `WebGMEGlobal.Toolbar` (Zoom, Router switcher, Search, Export SVG)
 * - `WebGMEGlobal.KeyboardManager` (`del`/`backspace`, `ctrl+a`, `ctrl+c`/`ctrl+v`, `escape`)
 * - Classic jQuery `DropTarget` / `DragHelper` (`DRAG_ITEMS`/`DRAG_EFFECTS` -> `visualizer.evaluateDrop`/`executeDrop`)
 */
export class ClassicWebGmePanelAdapter implements ClassicKeyboardListener {
  public readonly visualizer: WebGMEVisualizer;
  public readonly canvas: ClassicCanvasHostLike;

  private readonly options: ClassicWebGmePanelOptions;
  private readonly flavor: VisualizationFlavor;
  private readonly toolbarHandles: ClassicToolbarItemHandle[] = [];
  private readonly unsubs: Array<() => void> = [];
  private active = false;
  private destroyed = false;
  private syncingSelection = false;
  private routerIndex = 0;

  private readonly stateActiveObjectListener = (_model: unknown, nodeId: unknown) => {
    if (typeof nodeId === 'string') {
      this.selectedObjectChanged(nodeId);
    }
  };

  private readonly stateActiveAspectListener = (_model: unknown, aspectName: unknown) => {
    if (typeof aspectName === 'string' || aspectName === null) {
      this.visualizer.setContext({ activeTabId: aspectName });
    }
  };

  constructor(options: ClassicWebGmePanelOptions) {
    this.options = options;
    this.flavor =
      options.flavor ??
      createModelEditorFlavor({
        onOpenNode: (nodeId) => {
          this.options.state?.registerActiveObject?.(nodeId);
        },
      });

    this.visualizer = new WebGMEVisualizer({
      client: options.client,
      flavor: this.flavor,
      initialContext: {
        activeObjectId: options.state?.getActiveObject?.() ?? null,
        activeTabId: options.state?.getActiveAspect?.() ?? null,
      },
      router: new OrthogonalManhattanRouter(),
    });

    this.canvas = (options.createCanvas ?? createDefaultBrowserCanvas)();
    if (this.flavor.shapeContributor instanceof ShapeResolver) {
      this.canvas.setShapeResolver?.(this.flavor.shapeContributor);
    }
    this.canvas.attachVisualizer(this.visualizer);
    options.container.appendChild?.(this.canvas);

    this.wireStateBridge();
    this.wireToolbar();
    this.wireDropTarget();

    this.visualizer.start();
  }

  private wireStateBridge(): void {
    const state = this.options.state;
    if (!state) return;

    state.on?.('change:activeObject', this.stateActiveObjectListener);
    state.on?.('change:activeAspect', this.stateActiveAspectListener);

    const unsubSel = this.visualizer.engine.on('selectionChange', (sel) => {
      if (this.syncingSelection) return;
      this.syncingSelection = true;
      try {
        state.registerActiveSelection?.([...sel.nodeIds, ...sel.edgeIds]);
      } finally {
        this.syncingSelection = false;
      }
    });
    this.unsubs.push(unsubSel);
  }

  private createRouterByIndex(idx: number): IRouteEngine {
    const mod = ((idx % 3) + 3) % 3;
    if (mod === 1) return new BezierRouter();
    if (mod === 2) return new StraightRouter();
    return new OrthogonalManhattanRouter();
  }

  private wireToolbar(): void {
    const tb = this.options.toolbar;
    if (!tb) return;

    const pushHandle = (h: ClassicToolbarItemHandle | void) => {
      if (h) this.toolbarHandles.push(h);
    };

    pushHandle(tb.addSeparator?.());
    pushHandle(
      tb.addButton({
        title: 'Zoom In',
        text: '+',
        clickFn: () => {
          const vp = this.visualizer.engine.getViewport();
          this.visualizer.engine.setViewport({ scale: vp.scale * 1.15 });
        },
      }),
    );
    pushHandle(
      tb.addButton({
        title: 'Zoom Out',
        text: '-',
        clickFn: () => {
          const vp = this.visualizer.engine.getViewport();
          this.visualizer.engine.setViewport({ scale: vp.scale / 1.15 });
        },
      }),
    );
    pushHandle(
      tb.addButton({
        title: 'Reset View',
        text: '100%',
        clickFn: () => {
          this.visualizer.engine.setViewport({ tx: 0, ty: 0, scale: 1 });
        },
      }),
    );
    pushHandle(
      tb.addButton({
        title: 'Cycle Router',
        text: 'Router',
        clickFn: () => {
          this.routerIndex = (this.routerIndex + 1) % 3;
          this.visualizer.setRouter(this.createRouterByIndex(this.routerIndex));
        },
      }),
    );
    pushHandle(
      tb.addButton({
        title: 'Export SVG',
        text: 'SVG',
        clickFn: () => {
          const svg = this.canvas.exportSvg?.();
          if (svg) this.options.onExportSvg?.(svg);
        },
      }),
    );
    if (tb.addTextBox) {
      pushHandle(
        tb.addTextBox({
          label: 'Search',
          placeholder: 'Find node...',
          textChangedFn: (_oldVal, newVal) => {
            this.visualizer.search(newVal);
          },
        }),
      );
    }

    // Automatically surface declarative flavor toolbar actions (e.g. MetaEditor modes/filters or custom DSML actions)
    const flavorToolbarActions = this.visualizer.getActions('toolbar');
    if (flavorToolbarActions.length > 0) {
      pushHandle(tb.addSeparator?.());
      for (const action of flavorToolbarActions) {
        if (action.toolbarOptions) {
          if (!tb.addDropDownButton) continue;
          const ctx = this.visualizer.getContext();
          const client = this.visualizer.getClient();
          pushHandle(
            tb.addDropDownButton({
              title: action.label,
              text: action.label,
              items: action.toolbarOptions(ctx, client),
              selectedValue: action.toolbarValue?.(ctx, client),
              selectFn: (value) => {
                void this.visualizer.invokeAction(action.id, { payload: value });
              },
            }),
          );
          continue;
        }
        pushHandle(
          tb.addButton({
            title: action.label,
            icon: action.icon,
            text: action.label,
            clickFn: () => {
              void this.visualizer.invokeAction(action.id);
            },
          }),
        );
      }
    }
  }

  private resolveDropWorldPoint(ev: ClassicDropEventLike): Point {
    const rect =
      this.canvas.getBoundingClientRect?.() ??
      this.options.container.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    const clientX = ev.clientX ?? ev.pageX ?? rect.left;
    const clientY = ev.clientY ?? ev.pageY ?? rect.top;
    return this.visualizer.engine.screenToWorld({
      x: clientX - rect.left,
      y: clientY - rect.top,
    });
  }

  private wireDropTarget(): void {
    const dropTarget = this.options.dropTarget;
    if (!dropTarget) return;

    dropTarget.makeDroppable(this.options.container, {
      over: (ev, dragInfo: LegacyWebGmeDragInfo) => {
        const payload = fromLegacyWebGmeDragInfo(dragInfo, 'WebGMEClassic');
        if (!payload) return false;
        const worldPos = this.resolveDropWorldPoint(ev);
        const fb = this.visualizer.evaluateDrop(payload, { kind: 'canvas', worldPos });
        return fb.accepted;
      },
      out: () => {
        this.visualizer.engine.clearExternalDropFeedback();
      },
      drop: (ev, dragInfo: LegacyWebGmeDragInfo) => {
        const payload = fromLegacyWebGmeDragInfo(dragInfo, 'WebGMEClassic');
        if (!payload) return;
        const worldPos = this.resolveDropWorldPoint(ev);
        const target = { kind: 'canvas' as const, worldPos };
        const fb = this.visualizer.evaluateDrop(payload, target);
        this.visualizer.engine.clearExternalDropFeedback();
        if (fb.actions.length > 0) {
          void this.visualizer.executeDrop(fb.actions[0]!, payload, target);
        }
      },
    });
  }

  // ---- Classic WebGME PanelBaseWithHeader / IActivePanel API ----

  selectedObjectChanged(nodeId: string | null): void {
    if (this.destroyed) return;
    if (this.visualizer.getContext().activeObjectId === nodeId) return;
    this.visualizer.setContext({ activeObjectId: nodeId });
    const title = nodeId
      ? String(this.options.client.getNode(nodeId)?.getAttribute('name') ?? nodeId)
      : '';
    this.options.onTitleChange?.(title);
  }

  onActivate(): void {
    if (this.destroyed || this.active) return;
    this.active = true;
    this.options.keyboardManager?.setListener(this);
    for (const h of this.toolbarHandles) h.show?.();
  }

  onDeactivate(): void {
    if (!this.active) return;
    this.active = false;
    this.options.keyboardManager?.unsetListener(this);
    for (const h of this.toolbarHandles) h.hide?.();
  }

  onResize(width: number, height: number): void {
    if (this.canvas.style) {
      this.canvas.style.width = `${width}px`;
      this.canvas.style.height = `${height}px`;
    }
  }

  setReadOnly(isReadOnly: boolean): void {
    this.visualizer.engine.readOnly = isReadOnly;
  }

  isActive(): boolean {
    return this.active;
  }

  getActiveObjectId(): string | null {
    return this.visualizer.getContext().activeObjectId;
  }

  onKeyDown(eventArgs: { combo: string }): boolean {
    if (this.destroyed) return false;
    const combo = eventArgs.combo.toLowerCase();
    const engine = this.visualizer.engine;
    const scope = this.flavor.scope as ClipboardCapableScope;

    if (combo === 'del' || combo === 'backspace') {
      if (engine.readOnly) return false;
      const sel = engine.getSelection();
      if (sel.nodeIds.length === 0 && sel.edgeIds.length === 0) return false;
      engine.dispatchIntent({
        type: 'deleteSelection',
        nodeIds: sel.nodeIds,
        edgeIds: sel.edgeIds,
      });
      return true;
    }

    if (combo === 'ctrl+a' || combo === 'meta+a') {
      engine.setSelection(
        engine.getNodes().map((n) => n.id),
        engine.getEdges().map((e) => e.id),
      );
      return true;
    }

    if (combo === 'ctrl+c' || combo === 'meta+c') {
      const sel = engine.getSelection();
      if (scope.copySelection) {
        scope.copySelection(sel.nodeIds, sel.edgeIds, this.visualizer.getContext());
        return true;
      }
      return false;
    }

    if (combo === 'ctrl+v' || combo === 'meta+v') {
      if (engine.readOnly || !scope.pasteSelection) return false;
      scope.pasteSelection(this.visualizer.getContext(), this.options.client);
      return true;
    }

    if (combo === 'esc' || combo === 'escape') {
      engine.cancelConnectionDraft();
      engine.clearSelection();
      return true;
    }

    return false;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.onDeactivate();
    this.options.state?.off?.('change:activeObject', this.stateActiveObjectListener);
    this.options.state?.off?.('change:activeAspect', this.stateActiveAspectListener);
    for (const u of this.unsubs) u();
    this.unsubs.length = 0;
    for (const h of this.toolbarHandles) h.destroy?.();
    this.toolbarHandles.length = 0;
    this.options.dropTarget?.destroyDroppable?.(this.options.container);
    this.visualizer.destroy();
    this.canvas.remove?.();
  }
}

/**
 * Generates a classic WebGME `Visualizers.json` descriptor entry for side-by-side
 * rollout (`ModelEditorNext` / `MetaEditorNext`) or drop-in replacement.
 */
export function createClassicVisualizerDescriptor(options: {
  id: string;
  title: string;
  panel: string;
  debugOnly?: boolean;
}): ClassicVisualizerDescriptor {
  return {
    id: options.id,
    title: options.title,
    panel: options.panel,
    DEBUG_ONLY: options.debugOnly ?? false,
  };
}

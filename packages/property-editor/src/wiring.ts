import type {
  GmeClientLike,
  ModalHostLike,
  PropertyEditorConfig,
  PropertyEditorMode,
  PropertyGroup,
  ToolbarRegistryLike,
  WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import {
  definePropertyEditorElement,
  type AttachPropertyEditorOptions,
  type GmePropertyEditorElement,
  type PropertyEditorToolbarButtonOptions,
} from './element.js';

export interface PropertyEditorElementLike {
  mode: PropertyEditorMode;
  config: PropertyEditorConfig;
  setClient(client: GmeClientLike | null): void;
  attachVisualizer(visualizer: WebGMEVisualizer, options?: AttachPropertyEditorOptions): void;
  detachVisualizer(): void;
  bindToolbarRegistry?(
    registry: ToolbarRegistryLike | null,
    options?: PropertyEditorToolbarButtonOptions,
  ): () => void;
  setNodeIds(nodeIds: readonly string[]): void;
  openForNodes(
    nodeIds: readonly string[],
    options?: { groups?: readonly PropertyGroup[]; config?: PropertyEditorConfig },
  ): Promise<void>;
  close(): void;
  render(): void;
}

export interface WirePropertyEditorOptions {
  /** Existing `<gme-property-editor>` element; if omitted in a browser, one is created and appended to `container` (or `document.body`). */
  element?: PropertyEditorElementLike;
  /** Optional container used when auto-creating the element */
  container?: { appendChild(node: unknown): unknown };
  mode?: PropertyEditorMode;
  config?: PropertyEditorConfig;
  client?: GmeClientLike;
  visualizer?: WebGMEVisualizer;
  /** One or more `<gme-diagram-canvas>` (or `ModalHostLike`) editor instances to handle `'property-editor'` modal requests for. */
  canvases?: readonly ModalHostLike[];
  followSelection?: boolean;
  fallbackToActiveObject?: boolean;
  /** Called in `panel` mode when a canvas triggers `Properties...` so the host can reveal/focus the docked panel. */
  onFocusPanel?: (nodeIds: readonly string[]) => void;
  toolbarRegistry?: ToolbarRegistryLike;
  toolbarButton?: PropertyEditorToolbarButtonOptions;
}

export interface WiredPropertyEditor {
  readonly element: PropertyEditorElementLike;
  setMode(mode: PropertyEditorMode): void;
  setConfig(config: PropertyEditorConfig): void;
  setVisualizer(visualizer: WebGMEVisualizer): void;
  attachCanvas(canvas: ModalHostLike): () => void;
  openPopup(
    nodeIds: readonly string[],
    options?: { groups?: readonly PropertyGroup[]; config?: PropertyEditorConfig },
  ): Promise<void>;
  refresh(): void;
  dispose(): void;
}

/**
 * Self-contained wiring helper for `@webgme-viz/property-editor`.
 * Connects `<gme-property-editor>` to one or more editors (`<gme-diagram-canvas>`
 * or `WebGMEVisualizer`), handling both docked `panel` and `popup` modes.
 */
export function wirePropertyEditor(options: WirePropertyEditorOptions = {}): WiredPropertyEditor {
  let element = options.element;
  if (!element) {
    if (typeof document === 'undefined') {
      throw new Error('wirePropertyEditor requires an `element` when running outside a DOM environment.');
    }
    definePropertyEditorElement();
    const el = document.createElement('gme-property-editor') as GmePropertyEditorElement;
    (options.container ?? document.body).appendChild(el);
    element = el;
  }

  let mode: PropertyEditorMode = options.mode ?? 'popup';
  let activeVisualizer: WebGMEVisualizer | null = options.visualizer ?? null;
  element.mode = mode;
  if (options.config) {
    element.config = options.config;
  }
  if (options.client) {
    element.setClient(options.client);
  }

  const bindVisualizer = (viz: WebGMEVisualizer) => {
    activeVisualizer = viz;
    element!.attachVisualizer(viz, {
      followSelection: options.followSelection ?? mode === 'panel',
      fallbackToActiveObject: options.fallbackToActiveObject ?? mode === 'panel',
    });
  };

  if (activeVisualizer) {
    bindVisualizer(activeVisualizer);
  }

  const canvasUnsubs: Array<() => void> = [];
  const unbindToolbar = options.toolbarRegistry
    ? element.bindToolbarRegistry?.(options.toolbarRegistry, options.toolbarButton) ?? null
    : null;

  const attachCanvas = (canvas: ModalHostLike): (() => void) => {
    const unsub = canvas.registerModalHandler('property-editor', async (req, meta) => {
      const rawIds = req.initialData?.['nodeIds'];
      const nodeIds = Array.isArray(rawIds)
        ? rawIds.map(String)
        : [req.nodeId ?? req.edgeId].filter((x): x is string => Boolean(x));
      const groups = Array.isArray(req.initialData?.['groups'])
        ? (req.initialData['groups'] as PropertyGroup[])
        : undefined;

      const hostViz = meta.host?.getVisualizer?.() ?? canvas.getVisualizer?.() ?? activeVisualizer;
      if (hostViz && hostViz !== activeVisualizer) {
        bindVisualizer(hostViz);
      }

      if (mode === 'panel') {
        element!.setNodeIds(nodeIds);
        options.onFocusPanel?.(nodeIds);
        return null;
      }

      if (hostViz) {
        element!.attachVisualizer(hostViz, {
          followSelection: false,
          fallbackToActiveObject: false,
        });
      }
      await element!.openForNodes(nodeIds, { groups });
      return null;
    });
    canvasUnsubs.push(unsub);
    return () => {
      unsub();
      const idx = canvasUnsubs.indexOf(unsub);
      if (idx >= 0) canvasUnsubs.splice(idx, 1);
    };
  };

  for (const canvas of options.canvases ?? []) {
    attachCanvas(canvas);
  }

  return {
    element,
    setMode(nextMode) {
      mode = nextMode;
      element!.mode = nextMode;
      if (activeVisualizer) {
        bindVisualizer(activeVisualizer);
      }
    },
    setConfig(config) {
      element!.config = config;
    },
    setVisualizer(viz) {
      bindVisualizer(viz);
    },
    attachCanvas,
    openPopup(nodeIds, popupOpts) {
      return element!.openForNodes(nodeIds, popupOpts);
    },
    refresh() {
      element!.render();
    },
    dispose() {
      unbindToolbar?.();
      for (const u of [...canvasUnsubs]) u();
      canvasUnsubs.length = 0;
      element!.close();
      element!.detachVisualizer();
    },
  };
}

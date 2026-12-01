import type { Point } from '@webgme-viz/diagram-core';
import type {
  PartBrowserConfig,
  PartBrowserItem,
  PartBrowserMode,
  GmeClientLike,
  ModalHostLike,
  WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import { definePartBrowserElement, type GmePartBrowserElement } from './element.js';
import type { WarmPartPreviewResult } from './preview-cache.js';

export interface PartBrowserElementLike {
  mode: PartBrowserMode;
  config: PartBrowserConfig;
  setClient(client: GmeClientLike | null): void;
  attachVisualizer(visualizer: WebGMEVisualizer): void;
  detachVisualizer(): void;
  openPopup(options?: { worldPos?: Point }): Promise<PartBrowserItem | null>;
  close(selected?: PartBrowserItem | null): void;
  render(): void;
  warmPreviews?(): WarmPartPreviewResult;
  invalidatePreviews?(id?: string): void;
}

export interface WirePartBrowserOptions {
  /** Existing `<gme-part-browser>` element; if omitted in a browser, one is created and appended to `container` (or `document.body`). */
  element?: PartBrowserElementLike;
  container?: { appendChild(node: unknown): unknown };
  mode?: PartBrowserMode;
  config?: PartBrowserConfig;
  client?: GmeClientLike;
  visualizer?: WebGMEVisualizer;
  /** One or more `<gme-diagram-canvas>` (or `ModalHostLike`) editor instances to handle `'part-browser'` modal requests for. */
  canvases?: readonly ModalHostLike[];
  /** Called in `panel` mode when a canvas triggers `+ Part Browser...` so the host can focus the docked widget. */
  onFocusPanel?: (worldPos?: Point) => void;
}

export interface WiredPartBrowser {
  readonly element: PartBrowserElementLike;
  setMode(mode: PartBrowserMode): void;
  setConfig(config: PartBrowserConfig): void;
  setVisualizer(visualizer: WebGMEVisualizer): void;
  attachCanvas(canvas: ModalHostLike): () => void;
  openPopup(options?: { worldPos?: Point }): Promise<PartBrowserItem | null>;
  refresh(): void;
  warmPreviews(): WarmPartPreviewResult;
  invalidatePreviews(id?: string): void;
  dispose(): void;
}

/**
 * Self-contained wiring helper for `@webgme-viz/part-browser`.
 * Connects `<gme-part-browser>` to one or more editors (`<gme-diagram-canvas>`
 * or `WebGMEVisualizer`), supporting docked `panel` and `popup` modes.
 */
export function wirePartBrowser(options: WirePartBrowserOptions = {}): WiredPartBrowser {
  let element = options.element;
  if (!element) {
    if (typeof document === 'undefined') {
      throw new Error('wirePartBrowser requires an `element` when running outside a DOM environment.');
    }
    definePartBrowserElement();
    const el = document.createElement('gme-part-browser') as GmePartBrowserElement;
    (options.container ?? document.body).appendChild(el);
    element = el;
  }

  let mode: PartBrowserMode = options.mode ?? 'panel';
  let activeVisualizer: WebGMEVisualizer | null = options.visualizer ?? null;
  element.mode = mode;
  if (options.config) {
    element.config = options.config;
  }
  if (options.client) {
    element.setClient(options.client);
  }
  if (activeVisualizer) {
    element.attachVisualizer(activeVisualizer);
  }

  const canvasUnsubs: Array<() => void> = [];

  const attachCanvas = (canvas: ModalHostLike): (() => void) => {
    const unsub = canvas.registerModalHandler('part-browser', async (_req, meta) => {
      const hostViz = meta.host?.getVisualizer?.() ?? canvas.getVisualizer?.() ?? activeVisualizer;
      if (hostViz && hostViz !== activeVisualizer) {
        activeVisualizer = hostViz;
        element!.attachVisualizer(hostViz);
      }

      if (mode === 'panel') {
        options.onFocusPanel?.(meta.worldPos);
        return null;
      }

      const selected = await element!.openPopup({ worldPos: meta.worldPos });
      return selected ? { itemId: selected.id, item: selected } : null;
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
    },
    setConfig(config) {
      element!.config = config;
    },
    setVisualizer(viz) {
      activeVisualizer = viz;
      element!.attachVisualizer(viz);
    },
    attachCanvas,
    openPopup(popupOpts) {
      return element!.openPopup(popupOpts);
    },
    refresh() {
      element!.render();
    },
    warmPreviews() {
      return element!.warmPreviews?.() ?? { total: 0, rendered: 0, hits: 0, failed: 0 };
    },
    invalidatePreviews(id) {
      element!.invalidatePreviews?.(id);
    },
    dispose() {
      for (const u of [...canvasUnsubs]) u();
      canvasUnsubs.length = 0;
      element!.close(null);
      element!.detachVisualizer();
    },
  };
}

import type {
  GmeClientLike,
  ToolbarRegistryLike,
  WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import type { ObjectBrowserConfig, ObjectBrowserMode } from './core.js';
import { defineObjectBrowserElement, type GmeObjectBrowserElement } from './element.js';

export interface ObjectBrowserElementLike {
  mode: ObjectBrowserMode;
  config: ObjectBrowserConfig;
  setClient(client: GmeClientLike | null): void;
  attachVisualizer(visualizer: WebGMEVisualizer): void;
  detachVisualizer(): void;
  openPopup(): void;
  close(): void;
  render(): void;
  addEventListener?(type: string, listener: (ev: Event) => void): void;
  removeEventListener?(type: string, listener: (ev: Event) => void): void;
}

export interface ObjectBrowserToolbarButtonOptions {
  readonly sourceId?: string;
  readonly id?: string;
  readonly label?: string;
  readonly title?: string;
  readonly group?: string;
  readonly priority?: number;
}

export interface WireObjectBrowserOptions {
  element?: ObjectBrowserElementLike;
  container?: { appendChild(node: unknown): unknown };
  mode?: ObjectBrowserMode;
  config?: ObjectBrowserConfig;
  client?: GmeClientLike;
  visualizer?: WebGMEVisualizer;
  /** Optional central toolbar registry: when provided, registers a button to open/focus the Project Map. */
  toolbarRegistry?: ToolbarRegistryLike;
  toolbarButton?: ObjectBrowserToolbarButtonOptions;
  onOpenNode?: (nodeId: string) => void;
  onSelectNode?: (nodeId: string) => void;
  onFocusPanel?: () => void;
}

export interface WiredObjectBrowser {
  readonly element: ObjectBrowserElementLike;
  setMode(mode: ObjectBrowserMode): void;
  setConfig(config: ObjectBrowserConfig): void;
  setVisualizer(visualizer: WebGMEVisualizer): void;
  openPopup(): void;
  close(): void;
  refresh(): void;
  dispose(): void;
}

/**
 * Self-contained wiring helper for `@webgme-viz/object-browser`.
 * Connects `<gme-object-browser>` to a `GmeClientLike` / `WebGMEVisualizer`,
 * forwards open/select callbacks, and optionally registers its own toolbar button
 * in any `ToolbarRegistryLike` without hard-depending on `@webgme-viz/toolbar`.
 */
export function wireObjectBrowser(options: WireObjectBrowserOptions = {}): WiredObjectBrowser {
  let element = options.element;
  if (!element) {
    if (typeof document === 'undefined') {
      throw new Error('wireObjectBrowser requires an `element` when running outside a DOM environment.');
    }
    defineObjectBrowserElement();
    const el = document.createElement('gme-object-browser') as GmeObjectBrowserElement;
    (options.container ?? document.body).appendChild(el);
    element = el;
  }

  let mode: ObjectBrowserMode = options.mode ?? 'popup';
  element.mode = mode;
  if (options.config) element.config = options.config;
  if (options.client) element.setClient(options.client);
  if (options.visualizer) element.attachVisualizer(options.visualizer);

  const openHandler = (ev: Event) => {
    const detail = (ev as CustomEvent<{ nodeId?: string }>).detail;
    if (typeof detail?.nodeId === 'string') options.onOpenNode?.(detail.nodeId);
  };
  const selectHandler = (ev: Event) => {
    const detail = (ev as CustomEvent<{ nodeId?: string }>).detail;
    if (typeof detail?.nodeId === 'string') options.onSelectNode?.(detail.nodeId);
  };

  if (options.onOpenNode && element.addEventListener) {
    element.addEventListener('gme-object-open', openHandler);
  }
  if (options.onSelectNode && element.addEventListener) {
    element.addEventListener('gme-object-select', selectHandler);
  }

  let unregisterToolbar: (() => void) | null = null;
  if (options.toolbarRegistry) {
    const btn = options.toolbarButton ?? {};
    unregisterToolbar = options.toolbarRegistry.registerSource(
      btn.sourceId ?? 'component:object-browser',
      [
        {
          id: btn.id ?? 'global:project-map',
          kind: 'button',
          label: btn.label ?? 'Project Map',
          title: btn.title ?? 'Open Object Browser / Project Map',
          group: btn.group ?? 'navigation',
          onClick: () => {
            if (mode === 'popup') {
              element!.openPopup();
            } else {
              options.onFocusPanel?.();
            }
          },
        },
      ],
      { priority: btn.priority ?? 10 },
    );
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
      element!.attachVisualizer(viz);
    },
    openPopup() {
      element!.openPopup();
    },
    close() {
      element!.close();
    },
    refresh() {
      element!.render();
    },
    dispose() {
      unregisterToolbar?.();
      unregisterToolbar = null;
      if (options.onOpenNode && element!.removeEventListener) {
        element!.removeEventListener('gme-object-open', openHandler);
      }
      if (options.onSelectNode && element!.removeEventListener) {
        element!.removeEventListener('gme-object-select', selectHandler);
      }
      element!.close();
      element!.detachVisualizer();
    },
  };
}

import type {
  GmeClientLike,
  ToolbarRegistryLike,
  WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import type { TreeFlavor, TreeMode } from './core.js';
import {
  defineTreeElement,
  type GmeTreeElement,
  type TreePickerOptions,
  type TreePickResult,
} from './element.js';
import { resolveTreeFlavor, type BuiltinTreeFlavorId } from './flavors/index.js';

export interface TreeElementLike<TConfig = Record<string, unknown>> {
  mode: TreeMode;
  flavor: BuiltinTreeFlavorId | TreeFlavor<TConfig, any> | string;
  config: TConfig;
  setClient(client: GmeClientLike | null): void;
  attachVisualizer(visualizer: WebGMEVisualizer): void;
  detachVisualizer(): void;
  openPopup(): void;
  openPicker?(options?: TreePickerOptions<TConfig>): Promise<TreePickResult>;
  close(): void;
  render(): void;
  addEventListener?(type: string, listener: (ev: Event) => void): void;
  removeEventListener?(type: string, listener: (ev: Event) => void): void;
}

export interface TreeToolbarButtonOptions {
  readonly sourceId?: string;
  readonly id?: string;
  readonly label?: string;
  readonly title?: string;
  readonly group?: string;
  readonly priority?: number;
}

export interface WireTreeOptions<TConfig = Record<string, unknown>> {
  element?: TreeElementLike<TConfig>;
  container?: { appendChild(node: unknown): unknown };
  mode?: TreeMode;
  flavor?: BuiltinTreeFlavorId | TreeFlavor<TConfig, any>;
  config?: TConfig;
  client?: GmeClientLike;
  visualizer?: WebGMEVisualizer;
  toolbarRegistry?: ToolbarRegistryLike;
  toolbarButton?: TreeToolbarButtonOptions;
  onOpenNode?: (nodeId: string) => void;
  onSelectNode?: (nodeId: string) => void;
  onPickNode?: (nodeId: string | null) => void;
  onFocusPanel?: () => void;
}

export interface WiredTree<TConfig = Record<string, unknown>> {
  readonly element: TreeElementLike<TConfig>;
  setMode(mode: TreeMode): void;
  setFlavor(flavor: BuiltinTreeFlavorId | TreeFlavor<TConfig, any>): void;
  setConfig(config: TConfig): void;
  setVisualizer(visualizer: WebGMEVisualizer): void;
  openPopup(): void;
  openPicker(options?: TreePickerOptions<TConfig>): Promise<TreePickResult>;
  close(): void;
  refresh(): void;
  dispose(): void;
}

/**
 * Self-contained wiring helper for `@webgme-viz/tree`.
 * Connects `<gme-tree>` (in any flavor: `'object-browser'`, `'inheritance-browser'`,
 * `'pointer-target'`, or custom `TreeFlavor`) to a client/visualizer, event callbacks,
 * and optional central `ToolbarRegistryLike`.
 */
export function wireTree<TConfig = Record<string, unknown>>(
  options: WireTreeOptions<TConfig> = {},
): WiredTree<TConfig> {
  let element = options.element;
  if (!element) {
    if (typeof document === 'undefined') {
      throw new Error('wireTree requires an `element` when running outside a DOM environment.');
    }
    defineTreeElement();
    const el = document.createElement('gme-tree') as unknown as GmeTreeElement<any, any>;
    (options.container ?? document.body).appendChild(el);
    element = el as unknown as TreeElementLike<TConfig>;
  }

  let mode: TreeMode = options.mode ?? 'panel';
  element.mode = mode;

  const resolvedFlavor = options.flavor ? resolveTreeFlavor(options.flavor) : resolveTreeFlavor('object-browser');
  if (options.flavor) element.flavor = options.flavor;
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
  const pickHandler = (ev: Event) => {
    const detail = (ev as CustomEvent<{ nodeId?: string | null }>).detail;
    if (detail && ('nodeId' in detail)) {
      options.onPickNode?.(detail.nodeId ?? null);
    }
  };

  if (options.onOpenNode && element.addEventListener) {
    element.addEventListener('gme-tree-open', openHandler);
  }
  if (options.onSelectNode && element.addEventListener) {
    element.addEventListener('gme-tree-select', selectHandler);
  }
  if (options.onPickNode && element.addEventListener) {
    element.addEventListener('gme-tree-pick', pickHandler);
  }

  let unregisterToolbar: (() => void) | null = null;
  if (options.toolbarRegistry) {
    const defaults = resolvedFlavor.toolbarButton;
    const btn = options.toolbarButton ?? {};
    const label = btn.label ?? defaults?.label ?? resolvedFlavor.title;
    unregisterToolbar = options.toolbarRegistry.registerSource(
      btn.sourceId ?? defaults?.sourceId ?? `component:tree:${resolvedFlavor.id}`,
      [
        {
          id: btn.id ?? defaults?.id ?? `global:tree:${resolvedFlavor.id}`,
          kind: 'button',
          label,
          title: btn.title ?? defaults?.title ?? `Open ${label}`,
          group: btn.group ?? defaults?.group ?? 'navigation',
          onClick: () => {
            if (mode === 'popup') {
              element!.openPopup();
            } else {
              options.onFocusPanel?.();
            }
          },
        },
      ],
      { priority: btn.priority ?? defaults?.priority ?? 18 },
    );
  }

  return {
    element,
    setMode(nextMode) {
      mode = nextMode;
      element!.mode = nextMode;
    },
    setFlavor(nextFlavor) {
      element!.flavor = nextFlavor;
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
    openPicker(pickerOpts) {
      if (element!.openPicker) {
        return element!.openPicker(pickerOpts);
      }
      return Promise.resolve({ confirmed: false, nodeId: null });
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
        element!.removeEventListener('gme-tree-open', openHandler);
      }
      if (options.onSelectNode && element!.removeEventListener) {
        element!.removeEventListener('gme-tree-select', selectHandler);
      }
      if (options.onPickNode && element!.removeEventListener) {
        element!.removeEventListener('gme-tree-pick', pickHandler);
      }
      element!.close();
      element!.detachVisualizer();
    },
  };
}

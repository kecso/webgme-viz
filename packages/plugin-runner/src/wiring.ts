import type {
  GmeClientLike,
  ToolbarRegistryLike,
  WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import type {
  PluginRunnerConfig,
  PluginRunnerMode,
  PluginRunnerTab,
  PluginServiceLike,
} from './core.js';
import { definePluginRunnerElement, type GmePluginRunnerElement } from './element.js';

export interface PluginRunnerElementLike {
  mode: PluginRunnerMode;
  config: PluginRunnerConfig;
  service: PluginServiceLike | null;
  setClient(client: GmeClientLike | null): void;
  attachVisualizer(visualizer: WebGMEVisualizer): void;
  detachVisualizer(): void;
  bindToolbarRegistry(registry: ToolbarRegistryLike | null): void;
  open(tab?: PluginRunnerTab, pluginId?: string): void;
  close(): void;
  render(): void;
}

export interface WirePluginRunnerOptions {
  element?: PluginRunnerElementLike;
  container?: { appendChild(node: unknown): unknown };
  mode?: PluginRunnerMode;
  config?: PluginRunnerConfig;
  client?: GmeClientLike;
  visualizer?: WebGMEVisualizer;
  service?: PluginServiceLike;
  toolbarRegistry?: ToolbarRegistryLike;
}

export interface WiredPluginRunner {
  readonly element: PluginRunnerElementLike;
  setMode(mode: PluginRunnerMode): void;
  setConfig(config: PluginRunnerConfig): void;
  setService(service: PluginServiceLike | null): void;
  setVisualizer(visualizer: WebGMEVisualizer): void;
  open(tab?: PluginRunnerTab, pluginId?: string): void;
  close(): void;
  dispose(): void;
}

/**
 * Self-contained imperative wiring helper for `@webgme-viz/plugin-runner`.
 * Connects `<gme-plugin-runner>` to a visualizer/client and optional `ToolbarRegistryLike`
 * without requiring `<gme-app>`.
 */
export function wirePluginRunner(options: WirePluginRunnerOptions = {}): WiredPluginRunner {
  let element = options.element;
  if (!element) {
    if (typeof document === 'undefined') {
      throw new Error('wirePluginRunner requires an `element` when running outside a DOM environment.');
    }
    definePluginRunnerElement();
    const el = document.createElement('gme-plugin-runner') as GmePluginRunnerElement;
    el.setAttribute('auto-wire', 'false');
    (options.container ?? document.body).appendChild(el);
    element = el;
  }

  element.mode = options.mode ?? 'popup';
  if (options.config) element.config = options.config;
  if (options.service) element.service = options.service;
  if (options.client) element.setClient(options.client);
  if (options.visualizer) element.attachVisualizer(options.visualizer);
  if (options.toolbarRegistry) element.bindToolbarRegistry(options.toolbarRegistry);

  return {
    element,
    setMode(mode) {
      element!.mode = mode;
    },
    setConfig(config) {
      element!.config = config;
    },
    setService(service) {
      element!.service = service;
    },
    setVisualizer(viz) {
      element!.attachVisualizer(viz);
    },
    open(tab, pluginId) {
      element!.open(tab, pluginId);
    },
    close() {
      element!.close();
    },
    dispose() {
      element!.close();
      element!.bindToolbarRegistry(null);
      element!.detachVisualizer();
    },
  };
}

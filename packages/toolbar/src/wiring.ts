import type { WebGMEVisualizer } from '@webgme-viz/visualizer';
import {
  bindVisualizerToToolbar,
  getGlobalToolbarRegistry,
  type ToolbarConfig,
  type ToolbarMode,
  type ToolbarRegistry,
} from './core.js';
import { defineToolbarElement, type GmeToolbarElement } from './element.js';

export interface ToolbarElementLike {
  mode: ToolbarMode;
  registry: ToolbarRegistry;
  config: ToolbarConfig | undefined;
  open(): void;
  close(): void;
  toggle(): void;
  render(): void;
}

export interface WireToolbarOptions {
  element?: ToolbarElementLike;
  container?: { appendChild(node: unknown): unknown };
  registry?: ToolbarRegistry;
  mode?: ToolbarMode;
  config?: ToolbarConfig;
}

export interface WiredToolbar {
  readonly element: ToolbarElementLike;
  readonly registry: ToolbarRegistry;
  setMode(mode: ToolbarMode): void;
  setConfig(config: ToolbarConfig | undefined): void;
  open(): void;
  close(): void;
  toggle(): void;
  dispose(): void;
}

/**
 * Self-contained wiring helper for `@webgme-viz/toolbar`.
 * Connects `<gme-toolbar>` to a central `ToolbarRegistry` (defaults to
 * `getGlobalToolbarRegistry()`) in `inplace` or `popup` mode.
 */
export function wireToolbar(options: WireToolbarOptions = {}): WiredToolbar {
  let element = options.element;
  if (!element) {
    if (typeof document === 'undefined') {
      throw new Error('wireToolbar requires an `element` when running outside a DOM environment.');
    }
    defineToolbarElement();
    const el = document.createElement('gme-toolbar') as GmeToolbarElement;
    (options.container ?? document.body).appendChild(el);
    element = el;
  }

  const registry = options.registry ?? getGlobalToolbarRegistry();
  element.mode = options.mode ?? 'inplace';
  if (options.config) {
    element.config = options.config;
  }
  element.registry = registry;

  return {
    element,
    registry,
    setMode(mode) {
      element!.mode = mode;
    },
    setConfig(config) {
      element!.config = config;
    },
    open() {
      element!.open();
    },
    close() {
      element!.close();
    },
    toggle() {
      element!.toggle();
    },
    dispose() {
      element!.close();
    },
  };
}

export interface RegisterEditorOptions {
  readonly priority?: number;
  readonly activate?: boolean;
}

export interface MultiEditorToolbarCoordinator {
  registerEditor(
    editorId: string,
    visualizer: WebGMEVisualizer,
    options?: RegisterEditorOptions,
  ): () => void;
  unregisterEditor(editorId: string): void;
  setActiveEditor(editorId: string | null): void;
  getActiveEditorId(): string | null;
  refreshActive(): void;
  dispose(): void;
}

/**
 * Coordinates multiple concurrent diagram editors (`<gme-diagram-canvas>` /
 * `WebGMEVisualizer`) sharing a single central `ToolbarRegistry`.
 * Only the currently active/focused editor's flavor actions are surfaced on the
 * toolbar, while global function houses remain continuously available.
 */
export function createMultiEditorToolbarCoordinator(
  registry: ToolbarRegistry = getGlobalToolbarRegistry(),
): MultiEditorToolbarCoordinator {
  const entries = new Map<
    string,
    { sourceId: string; binding: { refresh: () => void; dispose: () => void } }
  >();
  let activeEditorId: string | null = null;

  const applyActiveState = () => {
    for (const [id, entry] of entries) {
      registry.setSourceActive(entry.sourceId, id === activeEditorId);
    }
  };

  return {
    registerEditor(editorId, visualizer, options = {}) {
      if (entries.has(editorId)) {
        entries.get(editorId)!.binding.dispose();
        entries.delete(editorId);
      }
      const sourceId = `editor:${editorId}`;
      const shouldActivate = options.activate ?? activeEditorId === null;
      const binding = bindVisualizerToToolbar(visualizer, registry, sourceId, {
        priority: options.priority ?? 20,
        active: shouldActivate,
      });
      entries.set(editorId, { sourceId, binding });
      if (shouldActivate) {
        activeEditorId = editorId;
        applyActiveState();
      }
      return () => {
        const entry = entries.get(editorId);
        if (!entry) return;
        entry.binding.dispose();
        entries.delete(editorId);
        if (activeEditorId === editorId) {
          activeEditorId = entries.keys().next().value ?? null;
          applyActiveState();
        }
      };
    },
    unregisterEditor(editorId) {
      const entry = entries.get(editorId);
      if (!entry) return;
      entry.binding.dispose();
      entries.delete(editorId);
      if (activeEditorId === editorId) {
        activeEditorId = entries.keys().next().value ?? null;
        applyActiveState();
      }
    },
    setActiveEditor(editorId) {
      if (editorId !== null && !entries.has(editorId)) return;
      activeEditorId = editorId;
      applyActiveState();
      if (activeEditorId) {
        entries.get(activeEditorId)?.binding.refresh();
      }
    },
    getActiveEditorId() {
      return activeEditorId;
    },
    refreshActive() {
      if (activeEditorId) {
        entries.get(activeEditorId)?.binding.refresh();
      }
    },
    dispose() {
      for (const entry of entries.values()) {
        entry.binding.dispose();
      }
      entries.clear();
      activeEditorId = null;
    },
  };
}

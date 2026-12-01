import type { GmeClientLike, ToolbarRegistryLike } from '@webgme-viz/visualizer';
import type { LibraryManagerConfig, LibraryManagerMode, LibraryOrigin, LibraryServiceLike } from './core.js';
import type { LibraryManagerController, LibraryManagerEvent } from './controller.js';
import { defineLibraryManagerElement, type GmeLibraryManagerElement } from './element.js';

export interface LibraryManagerElementLike {
  mode: LibraryManagerMode;
  config: LibraryManagerConfig;
  readonly controller: LibraryManagerController;
  setService(service: LibraryServiceLike | null): void;
  setClient(client: GmeClientLike | null): void;
  openPopup(): void;
  close(): void;
  viewLibrary(name: string): void;
  render(): void;
  addEventListener?(type: string, listener: (ev: Event) => void): void;
  removeEventListener?(type: string, listener: (ev: Event) => void): void;
}

export interface LibraryManagerToolbarButtonOptions {
  readonly sourceId?: string;
  readonly id?: string;
  /** Static label; defaults to `Libraries (<count>)` */
  readonly label?: string;
  readonly title?: string;
  readonly group?: string;
  readonly priority?: number;
}

export interface WireLibraryManagerOptions {
  element?: LibraryManagerElementLike;
  container?: { appendChild(node: unknown): unknown };
  mode?: LibraryManagerMode;
  config?: LibraryManagerConfig;
  /** Explicit service; otherwise derived from `client` via `createClientLibraryService` */
  service?: LibraryServiceLike;
  /** Client used by the read-only metamodel viewer (and for the default service) */
  client?: GmeClientLike;
  toolbarRegistry?: ToolbarRegistryLike;
  toolbarButton?: LibraryManagerToolbarButtonOptions;
  onChange?: (event: LibraryManagerEvent) => void;
  onFollowOrigin?: (name: string, origin: LibraryOrigin) => void;
  onFocusPanel?: () => void;
}

export interface WiredLibraryManager {
  readonly element: LibraryManagerElementLike;
  readonly controller: LibraryManagerController;
  setMode(mode: LibraryManagerMode): void;
  setConfig(config: LibraryManagerConfig): void;
  setService(service: LibraryServiceLike | null): void;
  setClient(client: GmeClientLike | null): void;
  openPopup(): void;
  viewLibrary(name: string): void;
  close(): void;
  dispose(): void;
}

/**
 * Self-contained wiring helper for `@webgme-viz/library-manager` (outside
 * `<gme-app>`, e.g. inside the classic WebGME UI). Connects
 * `<gme-library-manager>` to a client or service, forwards change / follow
 * callbacks and optionally registers a live `Libraries (n)` toolbar button.
 */
export function wireLibraryManager(options: WireLibraryManagerOptions = {}): WiredLibraryManager {
  let element = options.element;
  if (!element) {
    if (typeof document === 'undefined') {
      throw new Error('wireLibraryManager requires an `element` when running outside a DOM environment.');
    }
    defineLibraryManagerElement();
    const el = document.createElement('gme-library-manager') as GmeLibraryManagerElement;
    el.setAttribute('auto-wire', 'false');
    (options.container ?? document.body).appendChild(el);
    element = el;
  }
  const target = element;
  const controller = target.controller;

  let mode: LibraryManagerMode = options.mode ?? 'popup';
  target.mode = mode;
  if (options.config) target.config = options.config;
  if (options.client) target.setClient(options.client);
  if (options.service) target.setService(options.service);

  const unsubs: Array<() => void> = [];
  if (options.onChange) unsubs.push(controller.onEvent(options.onChange));

  const followHandler = (ev: Event) => {
    const detail = (ev as CustomEvent<{ name?: string; origin?: LibraryOrigin }>).detail;
    if (detail?.name && detail.origin) options.onFollowOrigin?.(detail.name, detail.origin);
  };
  if (options.onFollowOrigin && target.addEventListener) {
    target.addEventListener('gme-library-follow', followHandler);
  }

  let unregisterToolbar: (() => void) | null = null;
  if (options.toolbarRegistry) {
    const reg = options.toolbarRegistry;
    const btn = options.toolbarButton ?? {};
    let lastLabel = '';
    const register = () => {
      const label = btn.label ?? `Libraries (${controller.getState().libraries.length})`;
      if (label === lastLabel) return;
      lastLabel = label;
      unregisterToolbar = reg.registerSource(
        btn.sourceId ?? 'component:library-manager',
        [
          {
            id: btn.id ?? 'global:libraries',
            kind: 'button',
            label,
            title: btn.title ?? 'Manage project libraries (add, update, rename, remove, view metamodel)',
            group: btn.group ?? 'project',
            onClick: () => {
              if (mode === 'popup') target.openPopup();
              else options.onFocusPanel?.();
            },
          },
        ],
        { priority: btn.priority ?? 6 },
      );
    };
    register();
    unsubs.push(controller.subscribe(() => register()));
  }

  return {
    element: target,
    controller,
    setMode(next) {
      mode = next;
      target.mode = next;
    },
    setConfig(config) {
      target.config = config;
    },
    setService(service) {
      target.setService(service);
    },
    setClient(client) {
      target.setClient(client);
    },
    openPopup() {
      target.openPopup();
    },
    viewLibrary(name) {
      target.viewLibrary(name);
    },
    close() {
      target.close();
    },
    dispose() {
      for (const u of unsubs) u();
      unsubs.length = 0;
      unregisterToolbar?.();
      unregisterToolbar = null;
      if (options.onFollowOrigin && target.removeEventListener) {
        target.removeEventListener('gme-library-follow', followHandler);
      }
      target.close();
    },
  };
}

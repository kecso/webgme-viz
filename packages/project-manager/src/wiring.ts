import type {
  GmeClientLike,
  GmeWorkspaceStore,
  ToolbarDisplayMode,
  ToolbarRegistryLike,
} from '@webgme-viz/visualizer';
import {
  buildProjectToolbarItems,
  type BuildProjectToolbarButtonConfig,
  type ProjectManagerConfig,
  type ProjectManagerMode,
  type ProjectManagerTab,
  type ProjectServiceLike,
  type ProjectSession,
} from './core.js';
import type { ProjectManagerController, ProjectManagerEvent } from './controller.js';
import { defineProjectManagerElement, type GmeProjectManagerElement } from './element.js';

export interface ProjectManagerElementLike {
  mode: ProjectManagerMode;
  config: ProjectManagerConfig;
  tab: ProjectManagerTab;
  readonly controller: ProjectManagerController;
  setService(service: ProjectServiceLike | null): void;
  setClient(client: GmeClientLike | null): void;
  openPopup(tab?: ProjectManagerTab): void;
  close(): void;
  render(): void;
  refresh(): Promise<void>;
  addEventListener?(type: string, listener: (ev: Event) => void): void;
  removeEventListener?(type: string, listener: (ev: Event) => void): void;
}

export interface ProjectManagerToolbarButtonOptions extends BuildProjectToolbarButtonConfig {
  readonly sourceId?: string;
  readonly id?: string;
  /** Static label; defaults to the open `project · branch` (or "Projects") */
  readonly label?: string;
  readonly icon?: string;
  readonly displayMode?: ToolbarDisplayMode;
  readonly title?: string;
  readonly group?: string;
  readonly priority?: number;
}

export interface WireProjectManagerOptions {
  element?: ProjectManagerElementLike;
  container?: { appendChild(node: unknown): unknown };
  mode?: ProjectManagerMode;
  config?: ProjectManagerConfig;
  /** Explicit service; otherwise derived from `client` via `createClientProjectService` */
  service?: ProjectServiceLike;
  client?: GmeClientLike;
  /** Keeps `workspace.setSession()` in sync with opened projects / branches / commits */
  workspace?: GmeWorkspaceStore;
  /** Registers a toolbar button that opens the popup (or calls `onFocusPanel` in panel mode) */
  toolbarRegistry?: ToolbarRegistryLike;
  toolbarButton?: ProjectManagerToolbarButtonOptions;
  /** Optional Sync Up quick action button contributed alongside the Project Manager button. */
  syncUpButton?: boolean | BuildProjectToolbarButtonConfig;
  /** Optional Close Project quick action button contributed alongside the Project Manager button. */
  closeButton?: boolean | BuildProjectToolbarButtonConfig;
  /** Render default icons on toolbar items when true (default `false` unless quick actions enabled). */
  showToolbarIcons?: boolean;
  onOpen?: (session: ProjectSession & { source: 'user' | 'service' }) => void;
  onChange?: (event: Exclude<ProjectManagerEvent, { type: 'session' }>) => void;
  onFocusPanel?: () => void;
}

export interface WiredProjectManager {
  readonly element: ProjectManagerElementLike;
  readonly controller: ProjectManagerController;
  setMode(mode: ProjectManagerMode): void;
  setConfig(config: ProjectManagerConfig): void;
  setService(service: ProjectServiceLike | null): void;
  setClient(client: GmeClientLike | null): void;
  openPopup(tab?: ProjectManagerTab): void;
  close(): void;
  refresh(): Promise<void>;
  dispose(): void;
}

const CHANGE_EVENTS = [
  'gme-project-change',
  'gme-ref-change',
  'gme-merge-complete',
  'gme-project-export',
  'gme-project-sync',
];

/**
 * Self-contained wiring helper for `@webgme-viz/project-manager`, for use
 * without `<gme-app>` (e.g. inside the classic WebGME UI). Connects
 * `<gme-project-manager>` to a service or client, mirrors sessions into an
 * optional workspace store, forwards open/change callbacks, and optionally
 * registers its own toolbar button in any `ToolbarRegistryLike`.
 */
export function wireProjectManager(options: WireProjectManagerOptions = {}): WiredProjectManager {
  let element = options.element;
  if (!element) {
    if (typeof document === 'undefined') {
      throw new Error('wireProjectManager requires an `element` when running outside a DOM environment.');
    }
    defineProjectManagerElement();
    const el = document.createElement('gme-project-manager') as GmeProjectManagerElement;
    el.setAttribute('auto-wire', 'false');
    (options.container ?? document.body).appendChild(el);
    element = el;
  }
  const target = element;
  const controller = target.controller;

  let mode: ProjectManagerMode = options.mode ?? 'popup';
  target.mode = mode;
  if (options.config) {
    target.config = options.config;
    controller.setConfig(options.config);
  }
  if (options.service) target.setService(options.service);
  else if (options.client) target.setClient(options.client);

  const unsubs: Array<() => void> = [];
  unsubs.push(
    controller.onEvent((ev) => {
      if (ev.type !== 'session') return;
      options.workspace?.setSession({
        projectId: ev.session.projectId,
        branchName: ev.session.branchName,
        commitHash: ev.session.commitHash,
        readOnly: ev.session.readOnly,
      });
      options.onOpen?.({ ...ev.session, source: ev.source });
    }),
  );

  const changeHandler = (ev: Event) => {
    const detail = (ev as CustomEvent<Exclude<ProjectManagerEvent, { type: 'session' }>>).detail;
    if (detail) options.onChange?.(detail);
  };
  if (options.onChange && target.addEventListener) {
    for (const type of CHANGE_EVENTS) target.addEventListener(type, changeHandler);
  }

  let unregisterToolbar: (() => void) | null = null;
  if (options.toolbarRegistry) {
    const reg = options.toolbarRegistry;
    const btn = options.toolbarButton ?? {};
    let lastSignature = '';
    const register = () => {
      const s = controller.getState();
      const cfg = controller.getConfig();
      const quick = cfg.toolbarQuickActions;
      const syncUpButton = options.syncUpButton ?? quick?.syncUp;
      const closeButton = options.closeButton ?? quick?.closeProject;
      const showIcons = options.showToolbarIcons ?? quick?.showIcons;
      const { items, signature } = buildProjectToolbarItems({
        session: s.session,
        userId: s.userId,
        busy: s.busy,
        canCloseProject: s.capabilities.closeProject,
        hasSyncProvider: Boolean(cfg.syncProvider),
        syncStatus: s.syncStatus,
        toolbarButton: btn,
        syncUpButton,
        closeButton,
        showIcons,
        onOpenManager: () => {
          if (mode === 'popup') target.openPopup();
          else options.onFocusPanel?.();
        },
        onSyncUp: () => void controller.runSync('sync-up'),
        onCloseProject: () => void controller.closeProject(),
      });
      if (signature === lastSignature) return;
      lastSignature = signature;
      unregisterToolbar = reg.registerSource(
        btn.sourceId ?? 'component:project-manager',
        items,
        { priority: btn.priority ?? 5 },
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
      controller.setConfig(config);
    },
    setService(service) {
      target.setService(service);
    },
    setClient(client) {
      target.setClient(client);
    },
    openPopup(tab) {
      target.openPopup(tab);
    },
    close() {
      target.close();
    },
    refresh() {
      return target.refresh();
    },
    dispose() {
      for (const u of unsubs) u();
      unsubs.length = 0;
      unregisterToolbar?.();
      unregisterToolbar = null;
      if (options.onChange && target.removeEventListener) {
        for (const type of CHANGE_EVENTS) target.removeEventListener(type, changeHandler);
      }
      target.close();
    },
  };
}

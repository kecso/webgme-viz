import type { HighlightChannel } from '@webgme-viz/diagram-core';
export type { HighlightChannel };
import type {
  ModalHostLike,
  RegisteredModalHandler,
  ToolbarRegistryLike,
} from './component-contracts.js';
import { createContextKey } from './context.js';
import type {
  GmeBranchStatus,
  GmeClientLike,
  GmeNetworkStatus,
  GmeNotification,
  GmeNotificationSeverity,
} from './gme-client.js';
import type { WebGMEVisualizer } from './visualizer.js';

export type GmeConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface GmeWorkspaceState {
  readonly status: GmeConnectionStatus;
  readonly projectId: string | null;
  readonly branchName: string | null;
  /** Commit being viewed read-only (classic `selectCommit`), or the branch head when known */
  readonly commitHash: string | null;
  readonly activeObjectId: string | null;
  readonly activeEditorId: string | null;
  readonly selectionNodeIds: readonly string[];
  readonly selectionEdgeIds: readonly string[];
  readonly hoveredNodeId: string | null;
  readonly readOnly: boolean;
  /** True when an external coordinator (such as `@webgme-viz/merge-workbench`) locks model edits globally. */
  readonly protectedMode: boolean;
  /** Temporary border/semantic highlight overrides keyed by node/edge ID (e.g. hover cascade previews). */
  readonly transientHighlights: Readonly<Record<string, HighlightChannel>>;
  /** Monotonically incremented whenever a coordinator requests cross-editor reprojection. */
  readonly reprojectRevision: number;
  readonly errorMessage?: string;
  /** Live `webgme-engine` socket state (`CONNECTED`, `DISCONNECTED`, `RECONNECTED`, ...) */
  readonly networkStatus: GmeNetworkStatus | null;
  /** Live `webgme-engine` branch sync state (`SYNC`, `AHEAD_SYNC`, `AHEAD_NOT_SYNC`, `PULLING`, `MERGING`, `ERROR`) */
  readonly branchStatus: GmeBranchStatus | null;
  /** Pending outgoing local commits reported by `BRANCH_STATUS_CHANGED` */
  readonly commitQueueLength: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly userId: string | null;
  /** Opt-in hover auto-focus mode across connected components (`<gme-app auto-focus="hover">`). */
  readonly autoFocusOnHover: boolean;
  /** Bounded list of recent session/client notifications (newest last) */
  readonly notifications: readonly GmeNotification[];
}

const MODAL_OPEN_SELECTOR =
  'dialog[open], .settings-overlay.open, .merge-overlay.open, ' +
  '.pm-backdrop.open, .np-backdrop.open, .pb-backdrop.open, .gme-modal-backdrop.open, .tr-backdrop.open';

function findDeepActiveElement(doc: Document): Element | null {
  let active: Element | null = doc.activeElement;
  while (active && active.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function isVisibleModalElement(el: Element): boolean {
  let cur: Node | null = el;
  while (cur) {
    if (typeof Element !== 'undefined' && cur instanceof Element) {
      if (cur.hasAttribute('hidden')) return false;
      if (typeof getComputedStyle === 'function') {
        const cs = getComputedStyle(cur);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      }
    }
    cur =
      cur.parentNode ??
      (typeof ShadowRoot !== 'undefined' && cur instanceof ShadowRoot ? cur.host : null);
  }
  return true;
}

function hasOpenModalInTree(root: Document | ShadowRoot): boolean {
  for (const el of Array.from(root.querySelectorAll(MODAL_OPEN_SELECTOR))) {
    if (isVisibleModalElement(el)) return true;
  }
  for (const el of Array.from(root.querySelectorAll('[aria-modal="true"]'))) {
    if (isVisibleModalElement(el)) return true;
  }
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (el.shadowRoot && hasOpenModalInTree(el.shadowRoot)) return true;
  }
  return false;
}

/**
 * Guard for opt-in `pointerenter` auto-focus across `@webgme-viz` panels:
 * refuses to steal focus when `host` already holds focus, a modal dialog is open,
 * or the user is actively typing in an `<input>`, `<select>`, `[contenteditable]`,
 * or non-Monaco `<textarea>`.
 */
export function canAutoFocusOnHover(host: HTMLElement | null | undefined): boolean {
  if (!host || typeof document === 'undefined') return false;
  const doc = host.ownerDocument ?? document;
  const deepActive = findDeepActiveElement(doc);
  if (deepActive) {
    let cur: Node | null = deepActive;
    while (cur) {
      if (cur === host) return false;
      cur = cur.parentNode ?? (typeof ShadowRoot !== 'undefined' && cur instanceof ShadowRoot ? cur.host : null);
    }
    if (typeof Element !== 'undefined' && deepActive instanceof Element) {
      if (deepActive.closest('[aria-modal="true"], dialog[open]')) return false;
      const tag = deepActive.tagName;
      const inMonacoFind = Boolean(deepActive.closest?.('.find-widget'));
      const isMonacoSurface =
        !inMonacoFind &&
        ((tag === 'TEXTAREA' && deepActive.classList.contains('inputarea')) ||
          deepActive.classList.contains('native-edit-context') ||
          deepActive.classList.contains('ime-text-area'));
      const isEditableInput =
        !isMonacoSurface &&
        (tag === 'INPUT' ||
          tag === 'SELECT' ||
          tag === 'TEXTAREA' ||
          (deepActive as HTMLElement).isContentEditable);
      if (isEditableInput) return false;
    }
  }
  if (hasOpenModalInTree(doc)) return false;
  return true;
}

export interface GmeNotificationInput {
  readonly message: string;
  readonly severity?: GmeNotificationSeverity;
  readonly source?: string;
  readonly details?: Record<string, unknown>;
}

export interface WorkspaceEditorSelection {
  readonly nodeIds: readonly string[];
  readonly edgeIds?: readonly string[];
}

export interface WorkspaceEditorLike {
  readonly kind?: string;
  getClient?(): GmeClientLike | null;
  getActiveObjectId?(): string | null;
  setActiveObject?(nodeId: string | null): void;
  getSelection(): WorkspaceEditorSelection;
  setSelection?(nodeIds: readonly string[], edgeIds?: readonly string[]): void;
  onSelectionChange(listener: (selection: WorkspaceEditorSelection) => void): () => void;
  revealNode?(nodeId: string): void;
  setHoveredNode?(nodeId: string | null): void;
  reproject?(): void;
  setProtectedMode?(active: boolean): void;
  setTransientHighlights?(highlights: Readonly<Record<string, HighlightChannel>>): void;
}

function isWebGmeVisualizer(
  candidate: WebGMEVisualizer | WorkspaceEditorLike,
): candidate is WebGMEVisualizer {
  const v = candidate as Partial<WebGMEVisualizer>;
  return Boolean(v && typeof v.setContext === 'function' && v.engine !== undefined);
}

export interface GmeWorkspaceEditorEntry {
  readonly editorId: string;
  readonly visualizer?: WebGMEVisualizer;
  readonly editor?: WorkspaceEditorLike;
  readonly canvas?: ModalHostLike;
}

export interface GmeClientConnectOptions {
  readonly serverUrl?: string;
  readonly projectId?: string | null;
  readonly branchName?: string | null;
}

export interface GmeClientConnectionResult {
  readonly client: GmeClientLike;
  readonly projectId?: string | null;
  readonly branchName?: string | null;
  readonly disconnect?: () => Promise<void> | void;
}

export interface GmeClientConnector {
  connect(options: GmeClientConnectOptions): Promise<GmeClientConnectionResult>;
}

export interface GmeWorkspaceToolbarBridge {
  registerEditor(
    editorId: string,
    visualizer: WebGMEVisualizer,
    options?: { readonly activate?: boolean },
  ): () => void;
  setActiveEditor(editorId: string | null): void;
  dispose?(): void;
}

export type GmeWorkspaceListener = (
  state: GmeWorkspaceState,
  workspace: GmeWorkspaceStore,
) => void;

const MAX_NOTIFICATIONS = 50;

/**
 * Headless reactive Workspace Store owned by `<gme-app>` (and usable directly
 * in tests or non-DOM frameworks). Replaces classic `WebGMEGlobal.State` and
 * `ActivePanel` with a DOM-scoped, multi-app-safe coordinator:
 *
 * - Owns the `GmeClientLike` reference and optional connector lifecycle
 * - Tracks live client network/branch sync status, undo/redo availability, and notifications
 * - Tracks multiple concurrent diagram editors & active editor focus
 * - Propagates registered component modal handlers (`property-editor`,
 *   `part-browser`, etc.) across every editor canvas in the workspace
 * - Exposes a scoped `ToolbarRegistryLike` for `<gme-toolbar>`, `<gme-footer>`, and contributors
 */
export class GmeWorkspaceStore {
  private client: GmeClientLike | null = null;
  private activeDisconnect: (() => Promise<void> | void) | null = null;
  private toolbarRegistry: ToolbarRegistryLike | null = null;
  private toolbarBridge: GmeWorkspaceToolbarBridge | null = null;
  private notificationSeq = 0;

  private readonly editors = new Map<
    string,
    {
      entry: GmeWorkspaceEditorEntry;
      unsubSelection: () => void;
      unsubToolbar?: () => void;
      modalUnsubs: Map<string, () => void>;
    }
  >();
  private readonly modalHandlers = new Map<string, RegisteredModalHandler>();
  private readonly listeners = new Set<GmeWorkspaceListener>();

  private state: GmeWorkspaceState = {
    status: 'disconnected',
    projectId: null,
    branchName: null,
    commitHash: null,
    activeObjectId: null,
    activeEditorId: null,
    selectionNodeIds: [],
    selectionEdgeIds: [],
    hoveredNodeId: null,
    readOnly: false,
    protectedMode: false,
    transientHighlights: {},
    reprojectRevision: 0,
    networkStatus: null,
    branchStatus: null,
    commitQueueLength: 0,
    canUndo: false,
    canRedo: false,
    userId: null,
    autoFocusOnHover: false,
    notifications: [],
  };

  getState(): GmeWorkspaceState {
    return this.state;
  }

  getClient(): GmeClientLike | null {
    return this.client;
  }

  setClient(
    client: GmeClientLike | null,
    meta: { projectId?: string | null; branchName?: string | null } = {},
  ): void {
    this.client = client;
    this.updateState({
      status: client ? 'connected' : 'disconnected',
      projectId: meta.projectId !== undefined ? meta.projectId : this.state.projectId,
      branchName: meta.branchName !== undefined ? meta.branchName : this.state.branchName,
      readOnly:
        this.state.protectedMode ||
        Boolean(client?.isProjectReadOnly?.() || client?.isCommitReadOnly?.()),
      errorMessage: undefined,
      ...(client
        ? {}
        : {
            networkStatus: null,
            branchStatus: null,
            commitQueueLength: 0,
            canUndo: false,
            canRedo: false,
            userId: null,
          }),
    });
  }

  /**
   * Updates live client telemetry (network/branch status, undo/redo, userId, connection status)
   * without replacing the client reference.
   */
  setClientStatus(
    patch: Partial<
      Pick<
        GmeWorkspaceState,
        | 'status'
        | 'errorMessage'
        | 'networkStatus'
        | 'branchStatus'
        | 'commitQueueLength'
        | 'canUndo'
        | 'canRedo'
        | 'userId'
        | 'readOnly'
      >
    >,
  ): void {
    const nextPatch =
      patch.readOnly !== undefined && this.state.protectedMode
        ? { ...patch, readOnly: true }
        : patch;
    this.updateState(nextPatch);
  }

  /** Appends a notification to the bounded workspace queue and returns the created record. */
  pushNotification(input: GmeNotificationInput): GmeNotification {
    const note: GmeNotification = {
      id: `note-${++this.notificationSeq}`,
      message: input.message,
      severity: input.severity ?? 'info',
      timestamp: Date.now(),
      read: false,
      source: input.source,
      details: input.details,
    };
    const next = [...this.state.notifications, note];
    if (next.length > MAX_NOTIFICATIONS) {
      next.splice(0, next.length - MAX_NOTIFICATIONS);
    }
    this.updateState({ notifications: next });
    return note;
  }

  dismissNotification(id: string): void {
    const next = this.state.notifications.filter((n) => n.id !== id);
    if (next.length === this.state.notifications.length) return;
    this.updateState({ notifications: next });
  }

  markNotificationsRead(): void {
    if (!this.state.notifications.some((n) => !n.read)) return;
    this.updateState({
      notifications: this.state.notifications.map((n) => (n.read ? n : { ...n, read: true })),
    });
  }

  clearNotifications(): void {
    if (this.state.notifications.length === 0) return;
    this.updateState({ notifications: [] });
  }

  /** Enables or disables opt-in hover auto-focus across workspace panels. */
  setAutoFocusOnHover(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.state.autoFocusOnHover === next) return;
    this.updateState({ autoFocusOnHover: next });
  }

  /** Executes `client.undo` on the active branch when supported and available. */
  async undo(): Promise<void> {
    const branch = this.state.branchName ?? this.client?.getActiveBranchName?.() ?? null;
    if (!this.client?.undo || !branch || !this.state.canUndo || this.state.readOnly) return;
    await new Promise<void>((resolve, reject) => {
      this.client!.undo!(branch, (err) => {
        if (err) reject(err instanceof Error ? err : new Error(String(err)));
        else resolve();
      });
    });
  }

  /** Executes `client.redo` on the active branch when supported and available. */
  async redo(): Promise<void> {
    const branch = this.state.branchName ?? this.client?.getActiveBranchName?.() ?? null;
    if (!this.client?.redo || !branch || !this.state.canRedo || this.state.readOnly) return;
    await new Promise<void>((resolve, reject) => {
      this.client!.redo!(branch, (err) => {
        if (err) reject(err instanceof Error ? err : new Error(String(err)));
        else resolve();
      });
    });
  }

  /**
   * Executes `client.forkCurrentBranch` (classic recovery when `branchStatus === 'AHEAD_NOT_SYNC'`).
   * Resolves with the created fork branch name when provided by the client.
   */
  async forkCurrentBranch(
    newName?: string | null,
    commitHash?: string | null,
  ): Promise<string | undefined> {
    if (!this.client?.forkCurrentBranch) return undefined;
    const targetHash = commitHash !== undefined ? commitHash : this.state.commitHash;
    return new Promise<string | undefined>((resolve, reject) => {
      this.client!.forkCurrentBranch!(newName ?? null, targetHash, (err, forkName) => {
        if (err) reject(err instanceof Error ? err : new Error(String(err)));
        else resolve(forkName);
      });
    });
  }

  /**
   * Updates the open project / branch / commit of the current session without
   * replacing the client (e.g. after an in-place `selectProject`, `selectBranch`
   * or read-only `selectCommit` on a live WebGME client). `readOnly` is
   * recomputed from the client unless given explicitly.
   */
  setSession(session: {
    projectId?: string | null;
    branchName?: string | null;
    commitHash?: string | null;
    readOnly?: boolean;
  }): void {
    const patch: { -readonly [K in keyof GmeWorkspaceState]?: GmeWorkspaceState[K] } = {};
    if (session.projectId !== undefined) patch.projectId = session.projectId;
    if (session.branchName !== undefined) patch.branchName = session.branchName;
    if (session.commitHash !== undefined) patch.commitHash = session.commitHash;
    patch.readOnly =
      this.state.protectedMode ||
      (session.readOnly ??
        Boolean(this.client?.isProjectReadOnly?.() || this.client?.isCommitReadOnly?.()));
    this.updateState(patch);
  }

  async connect(
    connector: GmeClientConnector,
    options: GmeClientConnectOptions = {},
  ): Promise<void> {
    await this.disconnect();
    this.updateState({
      status: 'connecting',
      projectId: options.projectId ?? this.state.projectId,
      branchName: options.branchName ?? this.state.branchName,
      commitHash: null,
      errorMessage: undefined,
    });
    try {
      const res = await connector.connect(options);
      this.activeDisconnect = res.disconnect ?? null;
      this.setClient(res.client, {
        projectId: res.projectId ?? options.projectId ?? null,
        branchName: res.branchName ?? options.branchName ?? null,
      });
    } catch (err) {
      this.client = null;
      this.updateState({
        status: 'error',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    const fn = this.activeDisconnect;
    this.activeDisconnect = null;
    if (fn) {
      await fn();
    }
    if (this.client !== null || this.state.status !== 'disconnected') {
      this.client = null;
      this.updateState({
        status: 'disconnected',
        hoveredNodeId: null,
        readOnly: false,
        protectedMode: false,
        transientHighlights: {},
        errorMessage: undefined,
        networkStatus: null,
        branchStatus: null,
        commitQueueLength: 0,
        canUndo: false,
        canRedo: false,
        userId: null,
      });
    }
  }

  getToolbarRegistry(): ToolbarRegistryLike | null {
    return this.toolbarRegistry;
  }

  setToolbarRegistry(
    registry: ToolbarRegistryLike | null,
    bridge?: GmeWorkspaceToolbarBridge | null,
  ): void {
    this.toolbarBridge?.dispose?.();
    this.toolbarRegistry = registry;
    this.toolbarBridge = bridge ?? null;
    if (this.toolbarBridge) {
      for (const [id, rec] of this.editors) {
        if (!rec.entry.visualizer) continue;
        rec.unsubToolbar = this.toolbarBridge.registerEditor(id, rec.entry.visualizer, {
          activate: id === this.state.activeEditorId,
        });
      }
    }
    this.emit();
  }

  registerEditor(
    editorId: string,
    editor: WebGMEVisualizer | WorkspaceEditorLike,
    options: { canvas?: ModalHostLike; activate?: boolean } = {},
  ): () => void {
    if (this.editors.has(editorId)) {
      this.unregisterEditor(editorId);
    }

    const isViz = isWebGmeVisualizer(editor);
    const entry: GmeWorkspaceEditorEntry = isViz
      ? {
          editorId,
          visualizer: editor,
          canvas: options.canvas,
        }
      : {
          editorId,
          editor,
          canvas: options.canvas,
        };

    const modalUnsubs = new Map<string, () => void>();
    if (options.canvas) {
      for (const [kind, handler] of this.modalHandlers) {
        modalUnsubs.set(kind, options.canvas.registerModalHandler(kind, handler));
      }
    }

    const shouldActivate = options.activate ?? this.state.activeEditorId === null;
    const unsubToolbar = isViz
      ? this.toolbarBridge?.registerEditor(editorId, editor, {
          activate: shouldActivate,
        })
      : undefined;

    const unsubSelection = isViz
      ? editor.engine.on('selectionChange', () => {
          if (this.state.activeEditorId !== editorId) return;
          const sel = editor.engine.getSelection();
          this.updateState({
            selectionNodeIds: [...sel.nodeIds],
            selectionEdgeIds: [...sel.edgeIds],
          });
        })
      : editor.onSelectionChange((sel) => {
          if (this.state.activeEditorId !== editorId) return;
          this.updateState({
            selectionNodeIds: [...sel.nodeIds],
            selectionEdgeIds: [...(sel.edgeIds ?? [])],
          });
        });

    this.editors.set(editorId, { entry, unsubSelection, unsubToolbar, modalUnsubs });

    if (this.state.protectedMode) {
      entry.visualizer?.setProtectedMode(true);
      entry.editor?.setProtectedMode?.(true);
    }
    if (Object.keys(this.state.transientHighlights).length > 0) {
      entry.visualizer?.setTransientHighlights(this.state.transientHighlights);
      entry.editor?.setTransientHighlights?.(this.state.transientHighlights);
    }

    // Adopt client from editor if workspace does not have one yet
    if (!this.client) {
      this.client = isViz ? editor.getClient() : (editor.getClient?.() ?? null);
    }

    if (shouldActivate) {
      this.setActiveEditor(editorId);
    } else {
      this.emit();
    }

    return () => this.unregisterEditor(editorId);
  }

  unregisterEditor(editorId: string): void {
    const rec = this.editors.get(editorId);
    if (!rec) return;
    rec.unsubSelection();
    rec.unsubToolbar?.();
    for (const u of rec.modalUnsubs.values()) u();
    rec.modalUnsubs.clear();
    this.editors.delete(editorId);

    if (this.state.activeEditorId === editorId) {
      const nextId = this.editors.keys().next().value ?? null;
      this.setActiveEditor(nextId);
    } else {
      this.emit();
    }
  }

  setActiveEditor(editorId: string | null): void {
    if (editorId !== null && !this.editors.has(editorId)) return;
    const rec = editorId ? this.editors.get(editorId) : undefined;
    const sel = rec?.entry.visualizer
      ? rec.entry.visualizer.engine.getSelection()
      : rec?.entry.editor
        ? rec.entry.editor.getSelection()
        : { nodeIds: [], edgeIds: [] };
    const activeObjectId = rec?.entry.visualizer
      ? rec.entry.visualizer.getContext().activeObjectId
      : rec?.entry.editor?.getActiveObjectId
        ? rec.entry.editor.getActiveObjectId()
        : this.state.activeObjectId;

    this.toolbarBridge?.setActiveEditor(rec?.entry.visualizer ? editorId : null);
    this.updateState({
      activeEditorId: editorId,
      activeObjectId,
      selectionNodeIds: [...sel.nodeIds],
      selectionEdgeIds: [...(sel.edgeIds ?? [])],
      status: this.client ? 'connected' : this.state.status,
      readOnly:
        this.state.protectedMode ||
        Boolean(this.client?.isProjectReadOnly?.() || this.client?.isCommitReadOnly?.()),
    });
  }

  getActiveEditor(): GmeWorkspaceEditorEntry | null {
    if (!this.state.activeEditorId) return null;
    return this.editors.get(this.state.activeEditorId)?.entry ?? null;
  }

  getEditors(): GmeWorkspaceEditorEntry[] {
    return Array.from(this.editors.values()).map((r) => r.entry);
  }

  setActiveObject(nodeId: string | null, opts: { editorId?: string } = {}): void {
    const targetId = opts.editorId ?? this.state.activeEditorId;
    const rec = targetId ? this.editors.get(targetId) : undefined;
    if (rec?.entry.visualizer) {
      rec.entry.visualizer.setContext({ activeObjectId: nodeId });
    } else if (rec?.entry.editor?.setActiveObject) {
      rec.entry.editor.setActiveObject(nodeId);
    }
    this.updateState({ activeObjectId: nodeId });
  }

  setSelection(nodeIds: readonly string[], edgeIds: readonly string[] = []): void {
    const active = this.getActiveEditor();
    if (active?.visualizer) {
      active.visualizer.engine.setSelection([...nodeIds], [...edgeIds]);
      // Mirror what the engine actually accepted (unknown ids are dropped).
      const sel = active.visualizer.engine.getSelection();
      this.updateState({
        selectionNodeIds: [...sel.nodeIds],
        selectionEdgeIds: [...sel.edgeIds],
      });
      return;
    }
    if (active?.editor?.setSelection) {
      active.editor.setSelection([...nodeIds], [...edgeIds]);
      const sel = active.editor.getSelection();
      this.updateState({
        selectionNodeIds: [...sel.nodeIds],
        selectionEdgeIds: [...(sel.edgeIds ?? [])],
      });
      return;
    }
    this.updateState({
      selectionNodeIds: [...nodeIds],
      selectionEdgeIds: [...edgeIds],
    });
  }

  /**
   * Coordinates cross-editor reveal (e.g. clicking a node on canvas reveals its
   * source span in a text editor or sequence participant).
   */
  revealNode(nodeId: string, opts: { editorId?: string; excludeEditorId?: string } = {}): void {
    if (opts.editorId) {
      const rec = this.editors.get(opts.editorId);
      if (rec?.entry.editor?.revealNode) {
        rec.entry.editor.revealNode(nodeId);
      } else if (rec?.entry.visualizer) {
        rec.entry.visualizer.engine.setSelection([nodeId], []);
      }
      return;
    }

    for (const [id, rec] of this.editors) {
      if (opts.excludeEditorId && id === opts.excludeEditorId) continue;
      if (rec.entry.editor?.revealNode) {
        rec.entry.editor.revealNode(nodeId);
      } else if (rec.entry.visualizer) {
        rec.entry.visualizer.engine.setSelection([nodeId], []);
      }
    }
  }

  /** Broadcasts a transient hovered-node highlight across all workspace editors. */
  setHoveredNode(nodeId: string | null): void {
    if (this.state.hoveredNodeId === nodeId) return;
    for (const rec of this.editors.values()) {
      rec.entry.editor?.setHoveredNode?.(nodeId);
    }
    this.updateState({ hoveredNodeId: nodeId });
  }

  /**
   * Globally locks or unlocks edits across all workspace components (even those not directly
   * controlled by an external coordinator such as `@webgme-viz/merge-workbench`).
   */
  setProtectedMode(active: boolean): void {
    if (this.state.protectedMode === active) return;
    for (const rec of this.editors.values()) {
      rec.entry.visualizer?.setProtectedMode(active);
      rec.entry.editor?.setProtectedMode?.(active);
    }
    this.updateState({
      protectedMode: active,
      readOnly:
        active ||
        Boolean(this.client?.isProjectReadOnly?.() || this.client?.isCommitReadOnly?.()),
    });
  }

  /**
   * Publishes temporary node/edge border highlights (e.g. conflict focus or cascade preview)
   * to every registered editor and subscriber.
   */
  setTransientHighlights(highlights: Readonly<Record<string, HighlightChannel>>): void {
    const copy: Record<string, HighlightChannel> = { ...highlights };
    for (const rec of this.editors.values()) {
      rec.entry.visualizer?.setTransientHighlights(copy);
      rec.entry.editor?.setTransientHighlights?.(copy);
    }
    this.updateState({ transientHighlights: copy });
  }

  clearTransientHighlights(): void {
    if (Object.keys(this.state.transientHighlights).length === 0) return;
    this.setTransientHighlights({});
  }

  /** Triggers reprojection across all registered editors and notifies workspace subscribers. */
  requestReproject(): void {
    for (const rec of this.editors.values()) {
      rec.entry.visualizer?.reproject();
      rec.entry.editor?.reproject?.();
    }
    this.updateState({ reprojectRevision: this.state.reprojectRevision + 1 });
  }

  /**
   * Registers a modal handler (e.g. `'property-editor'` or `'part-browser'`)
   * across every editor canvas currently in this workspace AND any editor canvas
   * mounted later.
   */
  registerModalHandler(kind: string, handler: RegisteredModalHandler): () => void {
    this.modalHandlers.set(kind, handler);
    for (const rec of this.editors.values()) {
      if (!rec.entry.canvas) continue;
      rec.modalUnsubs.get(kind)?.();
      rec.modalUnsubs.set(kind, rec.entry.canvas.registerModalHandler(kind, handler));
    }
    return () => {
      if (this.modalHandlers.get(kind) === handler) {
        this.modalHandlers.delete(kind);
        for (const rec of this.editors.values()) {
          rec.modalUnsubs.get(kind)?.();
          rec.modalUnsubs.delete(kind);
        }
      }
    };
  }

  subscribe(listener: GmeWorkspaceListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    for (const id of [...this.editors.keys()]) {
      this.unregisterEditor(id);
    }
    this.modalHandlers.clear();
    this.toolbarBridge?.dispose?.();
    this.toolbarBridge = null;
    this.listeners.clear();
  }

  private updateState(patch: Partial<GmeWorkspaceState>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) {
      l(this.state, this);
    }
  }
}

/** W3C Context key providing the nearest ancestor `GmeWorkspaceStore` (`<gme-app>`). */
export const GME_WORKSPACE_CONTEXT = createContextKey<GmeWorkspaceStore>('webgme-viz:workspace');

/** W3C Context key providing the nearest ancestor `GmeClientLike | null`. */
export const GME_CLIENT_CONTEXT = createContextKey<GmeClientLike | null>('webgme-viz:client');

/** W3C Context key providing the nearest ancestor `ToolbarRegistryLike | null`. */
export const GME_TOOLBAR_REGISTRY_CONTEXT = createContextKey<ToolbarRegistryLike | null>(
  'webgme-viz:toolbar-registry',
);

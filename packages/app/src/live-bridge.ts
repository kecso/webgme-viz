import {
  FOOTER_NOTIFICATIONS_ITEM_ID,
  type ToolbarBadgeTone,
  type ToolbarItemDescriptor,
  type ToolbarRegistry,
} from '@webgme-viz/toolbar';
import {
  WEBGME_CLIENT_EVENTS,
  type GmeBranchStatus,
  type GmeClientLike,
  type GmeNetworkStatus,
  type GmeNotificationInput,
  type GmeNotificationSeverity,
  type GmeWorkspaceState,
  type GmeWorkspaceStore,
} from '@webgme-viz/visualizer';

const ERROR_NETWORK_STATES = new Set<string>([
  'CONNECTION_ERROR',
  'INCOMPATIBLE_CONNECTION',
  'JWT_EXPIRED',
  'UNCAUGHT_EXCEPTION',
]);

function normalizeSeverity(raw: unknown): GmeNotificationSeverity {
  const s = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (s === 'error' || s === 'danger') return 'error';
  if (s === 'warn' || s === 'warning') return 'warning';
  if (s === 'success') return 'success';
  return 'info';
}

/** Normalizes a WebGME `NOTIFICATION` event payload (string or object) into a `GmeNotificationInput`. */
export function normalizeNotificationPayload(raw: unknown): GmeNotificationInput | null {
  if (typeof raw === 'string') {
    const msg = raw.trim();
    return msg ? { message: msg, severity: 'info', source: 'client' } : null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawMsg = obj['message'] ?? obj['msg'] ?? obj['text'];
  if (typeof rawMsg !== 'string' || !rawMsg.trim()) return null;
  return {
    message: rawMsg.trim(),
    severity: normalizeSeverity(obj['severity'] ?? obj['type']),
    source: typeof obj['source'] === 'string' ? obj['source'] : 'client',
    details: obj,
  };
}

function readUndoRedo(client: GmeClientLike, branchName: string | null): { canUndo: boolean; canRedo: boolean } {
  if (!branchName) return { canUndo: false, canRedo: false };
  return {
    canUndo: Boolean(client.canUndo?.(branchName)),
    canRedo: Boolean(client.canRedo?.(branchName)),
  };
}

/**
 * Subscribes a `GmeWorkspaceStore` to a live `webgme-engine` `Client`'s events
 * (`NETWORK_STATUS_CHANGED`, `BRANCH_STATUS_CHANGED`, `PROJECT_OPENED`, `PROJECT_CLOSED`,
 * `BRANCH_OPENED`, `BRANCH_CLOSED`, `BRANCH_CHANGED`, `NEW_COMMIT_STATE`,
 * `UNDO_AVAILABLE`, `REDO_AVAILABLE`, and `NOTIFICATION`).
 *
 * Safe to call on mock/minimal clients that do not implement `addEventListener`.
 */
export function attachLiveClientBridge(
  client: GmeClientLike,
  workspace: GmeWorkspaceStore,
): () => void {
  // Initial synchronous snapshot from live client getters when present
  const activeProject = client.getActiveProjectId?.();
  const activeBranch = client.getActiveBranchName?.();
  const activeCommit = client.getActiveCommitHash?.();
  const curState = workspace.getState();

  const initialBranch = activeBranch !== undefined ? activeBranch : curState.branchName;
  if (activeProject !== undefined || activeBranch !== undefined || activeCommit !== undefined) {
    workspace.setSession({
      projectId: activeProject !== undefined ? activeProject : curState.projectId,
      branchName: initialBranch,
      commitHash: activeCommit !== undefined ? activeCommit : curState.commitHash,
    });
  }

  const netStatus = client.getNetworkStatus?.() ?? null;
  const brStatus = client.getBranchStatus?.() ?? null;
  const userId = client.getUserId?.() ?? null;
  const undoRedo = readUndoRedo(client, initialBranch);
  if (netStatus !== null || brStatus !== null || userId !== null || undoRedo.canUndo || undoRedo.canRedo) {
    workspace.setClientStatus({
      networkStatus: netStatus,
      branchStatus: brStatus,
      userId,
      canUndo: undoRedo.canUndo,
      canRedo: undoRedo.canRedo,
    });
  }

  if (typeof client.addEventListener !== 'function') {
    return () => {};
  }

  const listeners: Array<[string, (c: unknown, data: unknown) => void]> = [];
  const on = (event: string, fn: (data: unknown) => void) => {
    const handler = (_c: unknown, data: unknown) => fn(data);
    client.addEventListener!(event, handler);
    listeners.push([event, handler]);
  };

  on(WEBGME_CLIENT_EVENTS.NETWORK_STATUS_CHANGED, (data) => {
    const next = typeof data === 'string' ? (data as GmeNetworkStatus) : null;
    if (!next) return;
    if (next === 'CONNECTED' || next === 'RECONNECTED') {
      workspace.setClientStatus({
        networkStatus: next,
        status: 'connected',
        errorMessage: undefined,
      });
      if (next === 'RECONNECTED') {
        workspace.pushNotification({
          message: 'Reconnected to WebGME server.',
          severity: 'success',
          source: 'network',
        });
      }
    } else if (next === 'DISCONNECTED') {
      workspace.setClientStatus({
        networkStatus: next,
        status: 'disconnected',
      });
      workspace.pushNotification({
        message: 'Disconnected from WebGME server.',
        severity: 'warning',
        source: 'network',
      });
    } else if (next === 'JWT_ABOUT_TO_EXPIRE') {
      workspace.setClientStatus({ networkStatus: next });
      workspace.pushNotification({
        message: 'Session token is about to expire.',
        severity: 'warning',
        source: 'network',
      });
    } else if (ERROR_NETWORK_STATES.has(next)) {
      workspace.setClientStatus({
        networkStatus: next,
        status: 'error',
        errorMessage: next,
      });
      workspace.pushNotification({
        message: `Connection error: ${next}`,
        severity: 'error',
        source: 'network',
      });
    } else {
      workspace.setClientStatus({ networkStatus: next });
    }
  });

  on(WEBGME_CLIENT_EVENTS.BRANCH_STATUS_CHANGED, (data) => {
    let status: GmeBranchStatus | null = null;
    let commitQueueLength = 0;
    if (typeof data === 'string') {
      status = data as GmeBranchStatus;
    } else if (data && typeof data === 'object') {
      const obj = data as { status?: unknown; commitQueue?: unknown };
      status = typeof obj.status === 'string' ? (obj.status as GmeBranchStatus) : null;
      commitQueueLength = Array.isArray(obj.commitQueue) ? obj.commitQueue.length : 0;
    }

    const prevStatus = workspace.getState().branchStatus;
    workspace.setClientStatus({
      branchStatus: status,
      commitQueueLength,
    });

    if (status === 'AHEAD_NOT_SYNC' && prevStatus !== 'AHEAD_NOT_SYNC') {
      workspace.pushNotification({
        message: 'Local branch is out of sync with server (AHEAD_NOT_SYNC). Fork branch to keep local changes.',
        severity: 'warning',
        source: 'branch',
      });
    } else if (status === 'ERROR' && prevStatus !== 'ERROR') {
      workspace.pushNotification({
        message: 'Branch synchronization error.',
        severity: 'error',
        source: 'branch',
      });
    }
  });

  on(WEBGME_CLIENT_EVENTS.PROJECT_OPENED, (data) => {
    const projectId = typeof data === 'string' ? data : (client.getActiveProjectId?.() ?? null);
    workspace.setSession({
      projectId,
      branchName: client.getActiveBranchName?.() ?? workspace.getState().branchName,
      commitHash: client.getActiveCommitHash?.() ?? null,
    });
  });

  on(WEBGME_CLIENT_EVENTS.PROJECT_CLOSED, () => {
    workspace.setSession({
      projectId: null,
      branchName: null,
      commitHash: null,
      readOnly: false,
    });
    workspace.setClientStatus({
      branchStatus: null,
      commitQueueLength: 0,
      canUndo: false,
      canRedo: false,
    });
  });

  const handleBranchUpdate = (data: unknown) => {
    const branchName = typeof data === 'string' ? data : (data === null ? null : client.getActiveBranchName?.() ?? null);
    const commitHash = client.getActiveCommitHash?.() ?? workspace.getState().commitHash;
    workspace.setSession({ branchName, commitHash });
    const ur = readUndoRedo(client, branchName);
    workspace.setClientStatus({
      branchStatus: branchName ? (client.getBranchStatus?.() ?? workspace.getState().branchStatus) : null,
      canUndo: ur.canUndo,
      canRedo: ur.canRedo,
    });
  };

  on(WEBGME_CLIENT_EVENTS.BRANCH_OPENED, handleBranchUpdate);
  on(WEBGME_CLIENT_EVENTS.BRANCH_CHANGED, handleBranchUpdate);

  on(WEBGME_CLIENT_EVENTS.BRANCH_CLOSED, () => {
    workspace.setSession({ branchName: null });
    workspace.setClientStatus({
      branchStatus: null,
      commitQueueLength: 0,
      canUndo: false,
      canRedo: false,
    });
  });

  on(WEBGME_CLIENT_EVENTS.NEW_COMMIT_STATE, (data) => {
    const obj = data && typeof data === 'object' ? (data as { commitHash?: unknown; branchName?: unknown }) : null;
    const commitHash =
      typeof obj?.commitHash === 'string'
        ? obj.commitHash
        : (client.getActiveCommitHash?.() ?? workspace.getState().commitHash);
    const branchName =
      typeof obj?.branchName === 'string' ? obj.branchName : workspace.getState().branchName;
    workspace.setSession({ commitHash, branchName });
    const ur = readUndoRedo(client, branchName);
    workspace.setClientStatus({ canUndo: ur.canUndo, canRedo: ur.canRedo });
  });

  on(WEBGME_CLIENT_EVENTS.UNDO_AVAILABLE, (data) => {
    workspace.setClientStatus({ canUndo: Boolean(data) });
  });

  on(WEBGME_CLIENT_EVENTS.REDO_AVAILABLE, (data) => {
    workspace.setClientStatus({ canRedo: Boolean(data) });
  });

  on(WEBGME_CLIENT_EVENTS.NOTIFICATION, (data) => {
    const note = normalizeNotificationPayload(data);
    if (note) workspace.pushNotification(note);
  });

  return () => {
    if (typeof client.removeEventListener === 'function') {
      for (const [ev, handler] of listeners) {
        client.removeEventListener(ev, handler);
      }
    }
    listeners.length = 0;
  };
}

export interface FormattedStatusBadge {
  readonly text: string;
  readonly tone: ToolbarBadgeTone;
  readonly title: string;
}

/** Maps workspace connection & live `networkStatus` into a footer status badge descriptor. */
export function formatNetworkBadge(state: GmeWorkspaceState): FormattedStatusBadge {
  const net = state.networkStatus;
  if (net === 'CONNECTED') {
    return { text: 'Online', tone: 'success', title: 'Connected to WebGME server' };
  }
  if (net === 'RECONNECTED') {
    return { text: 'Reconnected', tone: 'success', title: 'Reconnected to WebGME server' };
  }
  if (net === 'DISCONNECTED') {
    return { text: 'Offline', tone: 'warning', title: 'Disconnected from WebGME server' };
  }
  if (net === 'JWT_ABOUT_TO_EXPIRE') {
    return { text: 'Session expiring', tone: 'warning', title: 'Authentication token is about to expire' };
  }
  if (net && ERROR_NETWORK_STATES.has(net)) {
    return { text: net, tone: 'danger', title: `Connection error: ${net}` };
  }
  if (net) {
    return { text: net, tone: 'info', title: `Network status: ${net}` };
  }

  // Static / mock client fallback
  if (state.status === 'connected') {
    return { text: 'Connected', tone: 'success', title: 'WebGME client connected' };
  }
  if (state.status === 'connecting') {
    return { text: 'Connecting...', tone: 'info', title: 'Connecting to WebGME server' };
  }
  if (state.status === 'error') {
    return {
      text: state.errorMessage ? `Error: ${state.errorMessage}` : 'Connection error',
      tone: 'danger',
      title: state.errorMessage ?? 'Connection error',
    };
  }
  return { text: 'Disconnected', tone: 'neutral', title: 'No active WebGME connection' };
}

/** Maps live `branchStatus` and `commitQueueLength` into a footer badge descriptor, or `null` when absent. */
export function formatBranchBadge(state: GmeWorkspaceState): FormattedStatusBadge | null {
  const br = state.branchStatus;
  if (!br) return null;
  if (br === 'SYNC') {
    return { text: 'Synced', tone: 'success', title: 'Branch is synchronized with server' };
  }
  if (br === 'AHEAD_SYNC') {
    const q = state.commitQueueLength;
    return {
      text: q > 0 ? `Saving (${q})` : 'Saving...',
      tone: 'info',
      title: 'Sending local commits to server',
    };
  }
  if (br === 'AHEAD_NOT_SYNC') {
    return {
      text: 'Out of sync',
      tone: 'warning',
      title: 'Local commits diverged from server (AHEAD_NOT_SYNC) — fork branch to preserve changes',
    };
  }
  if (br === 'PULLING') {
    return { text: 'Pulling...', tone: 'info', title: 'Pulling remote changes from server' };
  }
  if (br === 'MERGING') {
    return { text: 'Merging...', tone: 'info', title: 'Merging branch changes' };
  }
  if (br === 'ERROR') {
    return { text: 'Branch error', tone: 'danger', title: 'Branch synchronization error' };
  }
  return { text: br, tone: 'neutral', title: `Branch status: ${br}` };
}

export interface WorkspaceStatusHouseOptions {
  /** Register Undo/Redo buttons in the toolbar when supported by the client (default `true`) */
  readonly includeUndoRedo?: boolean;
  /** Register live connection, branch, session, read-only, and notification items in the footer (default `true`) */
  readonly includeStatusBadges?: boolean;
  /** Optional custom fork-branch handler when `AHEAD_NOT_SYNC` Fork Branch button is clicked */
  readonly onForkBranch?: (workspace: GmeWorkspaceStore) => void | Promise<void>;
}

/**
 * Registers two global function houses on a `ToolbarRegistry` driven by `GmeWorkspaceStore`:
 * - `'gme:undo-redo'` (placement `'toolbar'`): Undo & Redo buttons when the client supports them.
 * - `'gme:live-status'` (placement `'footer'`): Network badge, Branch sync badge, Fork Branch
 *   recovery button (`AHEAD_NOT_SYNC`), Read-only badge, Session/User badge, and Notifications trigger.
 *
 * Every item remains individually filterable/reorderable via `ToolbarConfig` (`app.toolbarConfig`).
 */
export function attachWorkspaceStatusHouse(
  workspace: GmeWorkspaceStore,
  registry: ToolbarRegistry,
  options: WorkspaceStatusHouseOptions = {},
): () => void {
  const includeUndoRedo = options.includeUndoRedo ?? true;
  const includeStatusBadges = options.includeStatusBadges ?? true;

  const buildUndoRedoItems = (state: GmeWorkspaceState): ToolbarItemDescriptor[] => {
    const client = workspace.getClient();
    if (!client?.undo && !client?.redo) return [];
    const items: ToolbarItemDescriptor[] = [];
    if (client.undo) {
      items.push({
        id: 'gme:undo',
        kind: 'button',
        label: 'Undo',
        title: 'Undo last change (Ctrl+Z)',
        group: 'history',
        placement: 'toolbar',
        disabled: !state.canUndo || state.readOnly,
        onClick: async () => {
          try {
            await workspace.undo();
          } catch (err) {
            workspace.pushNotification({
              message: `Undo failed: ${err instanceof Error ? err.message : String(err)}`,
              severity: 'error',
              source: 'history',
            });
          }
        },
      });
    }
    if (client.redo) {
      items.push({
        id: 'gme:redo',
        kind: 'button',
        label: 'Redo',
        title: 'Redo change (Ctrl+Y)',
        group: 'history',
        placement: 'toolbar',
        disabled: !state.canRedo || state.readOnly,
        onClick: async () => {
          try {
            await workspace.redo();
          } catch (err) {
            workspace.pushNotification({
              message: `Redo failed: ${err instanceof Error ? err.message : String(err)}`,
              severity: 'error',
              source: 'history',
            });
          }
        },
      });
    }
    return items;
  };

  const buildFooterItems = (state: GmeWorkspaceState): ToolbarItemDescriptor[] => {
    const items: ToolbarItemDescriptor[] = [];
    const client = workspace.getClient();

    const net = formatNetworkBadge(state);
    items.push({
      id: 'gme:status-network',
      kind: 'badge',
      group: 'connection',
      text: net.text,
      tone: net.tone,
      title: net.title,
    });

    const br = formatBranchBadge(state);
    if (br) {
      items.push({
        id: 'gme:status-branch',
        kind: 'badge',
        group: 'connection',
        text: br.text,
        tone: br.tone,
        title: br.title,
      });
    }

    if (state.branchStatus === 'AHEAD_NOT_SYNC' && client?.forkCurrentBranch) {
      items.push({
        id: 'gme:action-fork-branch',
        kind: 'button',
        placement: 'footer',
        group: 'connection',
        variant: 'primary',
        label: 'Fork Branch',
        title: 'Fork local commits into a new branch to preserve changes',
        onClick: async () => {
          try {
            if (options.onForkBranch) {
              await options.onForkBranch(workspace);
              return;
            }
            const forkName = await workspace.forkCurrentBranch();
            // The local commits are on the fork: the work goes on there.
            const opened = Boolean(forkName && client.selectBranch);
            if (opened) {
              await new Promise<void>((resolve, reject) => {
                client.selectBranch!(forkName!, null, (err) =>
                  err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(),
                );
              });
            }
            workspace.pushNotification({
              message: opened
                ? `Forked branch '${forkName}' and opened it.`
                : forkName
                  ? `Forked branch '${forkName}'.`
                  : 'Forked current branch.',
              severity: 'success',
              source: 'branch',
            });
          } catch (err) {
            workspace.pushNotification({
              message: `Fork branch failed: ${err instanceof Error ? err.message : String(err)}`,
              severity: 'error',
              source: 'branch',
            });
          }
        },
      });
    }

    if (state.readOnly) {
      items.push({
        id: 'gme:status-readonly',
        kind: 'badge',
        group: 'session',
        text: 'Read-only',
        tone: 'warning',
        title: 'Project or commit is read-only',
      });
    }

    if (state.projectId) {
      const ref = state.branchName
        ? `@${state.branchName}`
        : state.commitHash
          ? `#${state.commitHash.replace(/^#/, '').slice(0, 7)}`
          : '';
      const userSuffix = state.userId ? ` · ${state.userId}` : '';
      items.push({
        id: 'gme:status-session',
        kind: 'badge',
        group: 'session',
        text: `${state.projectId}${ref}${userSuffix}`,
        tone: 'neutral',
        title: state.commitHash ? `Commit: ${state.commitHash}` : `Project: ${state.projectId}`,
      });
    }

    if (state.notifications.length > 0) {
      const unread = state.notifications.filter((n) => !n.read).length;
      const latest = state.notifications[state.notifications.length - 1]!;
      const preview = latest.message.length > 44 ? `${latest.message.slice(0, 41)}...` : latest.message;
      items.push({
        id: FOOTER_NOTIFICATIONS_ITEM_ID,
        kind: 'button',
        placement: 'footer',
        align: 'end',
        group: 'notifications',
        label: unread > 0 ? preview : 'Notifications',
        badgeText: String(unread > 0 ? unread : state.notifications.length),
        variant: unread > 0 && latest.severity === 'error' ? 'danger' : 'default',
        title: `${state.notifications.length} notification(s) — click to inspect`,
        onClick: () => {
          workspace.markNotificationsRead();
        },
      });
    }

    return items;
  };

  const unsubs: Array<() => void> = [];
  const initState = workspace.getState();

  if (includeUndoRedo) {
    unsubs.push(
      registry.registerSource('gme:undo-redo', buildUndoRedoItems(initState), {
        priority: 15,
        placement: 'toolbar',
      }),
    );
  }
  if (includeStatusBadges) {
    unsubs.push(
      registry.registerSource('gme:live-status', buildFooterItems(initState), {
        priority: 10,
        placement: 'footer',
      }),
    );
  }

  unsubs.push(
    workspace.subscribe((st) => {
      if (includeUndoRedo) {
        registry.updateSource('gme:undo-redo', buildUndoRedoItems(st));
      }
      if (includeStatusBadges) {
        registry.updateSource('gme:live-status', buildFooterItems(st));
      }
    }),
  );

  return () => {
    for (const u of unsubs) u();
    unsubs.length = 0;
  };
}

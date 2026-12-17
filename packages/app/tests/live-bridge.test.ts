import { describe, expect, it, vi } from 'vitest';
import { FOOTER_NOTIFICATIONS_ITEM_ID, ToolbarRegistry } from '@webgme-viz/toolbar';
import {
  GmeWorkspaceStore,
  WEBGME_CLIENT_EVENTS,
  type GmeClientLike,
  type GmeNodeLike,
} from '@webgme-viz/visualizer';
import {
  attachLiveClientBridge,
  attachWorkspaceStatusHouse,
  formatBranchBadge,
  formatNetworkBadge,
  normalizeNotificationPayload,
} from '../src/index.js';

class MockLiveClient implements GmeClientLike {
  public projectId: string | null = 'guest+Demo';
  public branchName: string | null = 'master';
  public commitHash: string | null = '#abc123456789';
  public networkStatus: string | null = 'CONNECTED';
  public branchStatus: string | null = 'SYNC';
  public userId: string | null = 'guest';
  public readOnly = false;
  public undoAvailable = false;
  public redoAvailable = false;
  public undoError: unknown = null;
  public redoError: unknown = null;
  public forkError: unknown = null;
  public forkResult = 'master_fork';
  public readonly undoCalls: string[] = [];
  public readonly redoCalls: string[] = [];
  public readonly forkCalls: Array<[string | null | undefined, string | null | undefined]> = [];

  private readonly listeners = new Map<string, Set<(c: unknown, d: unknown) => void>>();

  addUI(): string {
    return 't1';
  }
  removeUI(): void {}
  updateTerritory(): void {}
  getNode(id: string): GmeNodeLike | null {
    return {
      getId: () => id,
      getParentId: () => null,
      getBaseId: () => null,
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? id : undefined),
      getRegistry: () => undefined,
    };
  }
  isProjectReadOnly(): boolean {
    return this.readOnly;
  }
  getActiveProjectId(): string | null {
    return this.projectId;
  }
  getActiveBranchName(): string | null {
    return this.branchName;
  }
  getActiveCommitHash(): string | null {
    return this.commitHash;
  }
  getNetworkStatus(): string | null {
    return this.networkStatus;
  }
  getBranchStatus(): string | null {
    return this.branchStatus;
  }
  getUserId(): string | null {
    return this.userId;
  }
  canUndo(): boolean {
    return this.undoAvailable;
  }
  canRedo(): boolean {
    return this.redoAvailable;
  }
  undo(branchName: string, cb?: (err: unknown) => void): void {
    this.undoCalls.push(branchName);
    cb?.(this.undoError);
  }
  redo(branchName: string, cb?: (err: unknown) => void): void {
    this.redoCalls.push(branchName);
    cb?.(this.redoError);
  }
  forkCurrentBranch(
    newName: string | null | undefined,
    commitHash: string | null | undefined,
    cb?: (err: unknown, forkName?: string) => void,
  ): void {
    this.forkCalls.push([newName, commitHash]);
    cb?.(this.forkError, this.forkError ? undefined : this.forkResult);
  }
  addEventListener(event: string, handler: (c: unknown, d: unknown) => void): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
  }
  removeEventListener(event: string, handler: (c: unknown, d: unknown) => void): void {
    this.listeners.get(event)?.delete(handler);
  }
  emit(event: string, data: unknown): void {
    for (const h of this.listeners.get(event) ?? []) {
      h(this, data);
    }
  }
  listenerCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
}

describe('@webgme-viz/app: live client bridge, notifications & footer status house', () => {
  it('normalizes WebGME notification payloads', () => {
    expect(normalizeNotificationPayload('Hello')).toEqual({
      message: 'Hello',
      severity: 'info',
      source: 'client',
    });
    expect(normalizeNotificationPayload('   ')).toBeNull();
    expect(normalizeNotificationPayload(null)).toBeNull();
    expect(normalizeNotificationPayload({ message: '' })).toBeNull();
    expect(normalizeNotificationPayload({ msg: 'Saved', severity: 'success', source: 'plugin' })).toMatchObject({
      message: 'Saved',
      severity: 'success',
      source: 'plugin',
    });
    expect(normalizeNotificationPayload({ text: 'Careful', type: 'warn' })).toMatchObject({
      message: 'Careful',
      severity: 'warning',
    });
    expect(normalizeNotificationPayload({ message: 'Failed', severity: 'danger' })).toMatchObject({
      message: 'Failed',
      severity: 'error',
    });
  });

  it('bridges all live webgme-engine client events into GmeWorkspaceStore and cleans up on dispose', async () => {
    const ws = new GmeWorkspaceStore();
    const client = new MockLiveClient();
    ws.setClient(client);

    // Safe no-op on a bare client without addEventListener
    const bareClient: GmeClientLike = {
      addUI: () => 't',
      removeUI: () => {},
      updateTerritory: () => {},
      getNode: () => null,
    };
    const bareDispose = attachLiveClientBridge(bareClient, new GmeWorkspaceStore());
    expect(() => bareDispose()).not.toThrow();

    const stop = attachLiveClientBridge(client, ws);
    expect(client.listenerCount()).toBeGreaterThan(0);
    expect(ws.getState()).toMatchObject({
      projectId: 'guest+Demo',
      branchName: 'master',
      commitHash: '#abc123456789',
      networkStatus: 'CONNECTED',
      branchStatus: 'SYNC',
      userId: 'guest',
      canUndo: false,
      canRedo: false,
    });

    // Network transitions
    client.emit(WEBGME_CLIENT_EVENTS.NETWORK_STATUS_CHANGED, null); // ignored
    client.emit(WEBGME_CLIENT_EVENTS.NETWORK_STATUS_CHANGED, 'DISCONNECTED');
    expect(ws.getState()).toMatchObject({ status: 'disconnected', networkStatus: 'DISCONNECTED' });

    client.emit(WEBGME_CLIENT_EVENTS.NETWORK_STATUS_CHANGED, 'RECONNECTED');
    expect(ws.getState()).toMatchObject({ status: 'connected', networkStatus: 'RECONNECTED' });
    expect(ws.getState().notifications.at(-1)?.severity).toBe('success');

    client.emit(WEBGME_CLIENT_EVENTS.NETWORK_STATUS_CHANGED, 'JWT_ABOUT_TO_EXPIRE');
    expect(ws.getState().networkStatus).toBe('JWT_ABOUT_TO_EXPIRE');

    client.emit(WEBGME_CLIENT_EVENTS.NETWORK_STATUS_CHANGED, 'CONNECTION_ERROR');
    expect(ws.getState()).toMatchObject({ status: 'error', errorMessage: 'CONNECTION_ERROR' });

    client.emit(WEBGME_CLIENT_EVENTS.NETWORK_STATUS_CHANGED, 'RECONNECTING');
    expect(ws.getState().networkStatus).toBe('RECONNECTING');

    client.emit(WEBGME_CLIENT_EVENTS.NETWORK_STATUS_CHANGED, 'CONNECTED');
    expect(ws.getState().status).toBe('connected');

    // Branch status transitions (object & string payloads)
    client.emit(WEBGME_CLIENT_EVENTS.BRANCH_STATUS_CHANGED, { status: 'AHEAD_SYNC', commitQueue: [{}, {}] });
    expect(ws.getState()).toMatchObject({ branchStatus: 'AHEAD_SYNC', commitQueueLength: 2 });

    client.emit(WEBGME_CLIENT_EVENTS.BRANCH_STATUS_CHANGED, { status: 'AHEAD_NOT_SYNC' });
    const notesAfterFork = ws.getState().notifications.length;
    client.emit(WEBGME_CLIENT_EVENTS.BRANCH_STATUS_CHANGED, { status: 'AHEAD_NOT_SYNC' }); // duplicate does not spam
    expect(ws.getState().notifications.length).toBe(notesAfterFork);

    client.emit(WEBGME_CLIENT_EVENTS.BRANCH_STATUS_CHANGED, 'ERROR');
    expect(ws.getState().branchStatus).toBe('ERROR');
    client.emit(WEBGME_CLIENT_EVENTS.BRANCH_STATUS_CHANGED, { status: null });
    expect(ws.getState().branchStatus).toBeNull();

    // Undo / redo availability & execution
    client.emit(WEBGME_CLIENT_EVENTS.UNDO_AVAILABLE, true);
    client.emit(WEBGME_CLIENT_EVENTS.REDO_AVAILABLE, true);
    expect(ws.getState()).toMatchObject({ canUndo: true, canRedo: true });

    await ws.undo();
    await ws.redo();
    expect(client.undoCalls).toEqual(['master']);
    expect(client.redoCalls).toEqual(['master']);

    const forkName = await ws.forkCurrentBranch('my_fork');
    expect(forkName).toBe('my_fork' ? 'master_fork' : undefined);
    expect(client.forkCalls[0]).toEqual(['my_fork', '#abc123456789']);

    // Error propagation on undo/redo/fork
    client.undoError = 'undo failed';
    await expect(ws.undo()).rejects.toThrow('undo failed');
    client.undoError = null;
    client.redoError = new Error('redo failed');
    await expect(ws.redo()).rejects.toThrow('redo failed');
    client.redoError = null;
    client.forkError = 'fork failed';
    await expect(ws.forkCurrentBranch()).rejects.toThrow('fork failed');
    client.forkError = null;

    // Project / branch / commit events
    client.commitHash = '#def999';
    client.undoAvailable = true;
    client.emit(WEBGME_CLIENT_EVENTS.NEW_COMMIT_STATE, { commitHash: '#def999', branchName: 'dev' });
    expect(ws.getState()).toMatchObject({ commitHash: '#def999', branchName: 'dev', canUndo: true });
    client.emit(WEBGME_CLIENT_EVENTS.NEW_COMMIT_STATE, null); // falls back to getter

    client.emit(WEBGME_CLIENT_EVENTS.BRANCH_OPENED, 'feature');
    expect(ws.getState().branchName).toBe('feature');
    client.emit(WEBGME_CLIENT_EVENTS.BRANCH_CHANGED, null);
    expect(ws.getState().branchName).toBeNull();
    client.emit(WEBGME_CLIENT_EVENTS.BRANCH_CHANGED, {}); // falls back to client getter
    client.emit(WEBGME_CLIENT_EVENTS.BRANCH_CLOSED, 'feature');
    expect(ws.getState().branchName).toBeNull();

    client.emit(WEBGME_CLIENT_EVENTS.PROJECT_OPENED, 'guest+Other');
    expect(ws.getState().projectId).toBe('guest+Other');
    client.emit(WEBGME_CLIENT_EVENTS.PROJECT_OPENED, {});
    client.emit(WEBGME_CLIENT_EVENTS.PROJECT_CLOSED, 'guest+Other');
    expect(ws.getState()).toMatchObject({ projectId: null, branchName: null, commitHash: null });

    // Client notification event
    client.emit(WEBGME_CLIENT_EVENTS.NOTIFICATION, { message: 'Plugin finished', severity: 'success' });
    expect(ws.getState().notifications.at(-1)?.message).toBe('Plugin finished');
    client.emit(WEBGME_CLIENT_EVENTS.NOTIFICATION, ''); // ignored

    // Notification queue cap (50), dismiss, markRead, clear
    for (let i = 0; i < 60; i++) {
      ws.pushNotification({ message: `msg-${i}` });
    }
    expect(ws.getState().notifications.length).toBe(50);
    const firstId = ws.getState().notifications[0]!.id;
    ws.dismissNotification(firstId);
    ws.dismissNotification('missing-id');
    expect(ws.getState().notifications.length).toBe(49);
    ws.markNotificationsRead();
    ws.markNotificationsRead(); // idempotent
    expect(ws.getState().notifications.every((n) => n.read)).toBe(true);
    ws.clearNotifications();
    ws.clearNotifications(); // idempotent
    expect(ws.getState().notifications).toEqual([]);

    stop();
    expect(client.listenerCount()).toBe(0);

    // Guards when no client/branch/capability
    ws.setClient(null);
    await expect(ws.undo()).resolves.toBeUndefined();
    await expect(ws.redo()).resolves.toBeUndefined();
    await expect(ws.forkCurrentBranch()).resolves.toBeUndefined();
  });

  it('formats all network and branch status badges cleanly', () => {
    const base = new GmeWorkspaceStore().getState();
    expect(formatNetworkBadge(base)).toMatchObject({ text: 'Disconnected', tone: 'neutral' });
    expect(formatNetworkBadge({ ...base, status: 'connecting' })).toMatchObject({ tone: 'info' });
    expect(formatNetworkBadge({ ...base, status: 'connected' })).toMatchObject({ text: 'Connected', tone: 'success' });
    expect(formatNetworkBadge({ ...base, status: 'error', errorMessage: 'timeout' })).toMatchObject({
      text: 'Error: timeout',
      tone: 'danger',
    });
    expect(formatNetworkBadge({ ...base, status: 'error' })).toMatchObject({
      text: 'Connection error',
      tone: 'danger',
    });
    expect(formatNetworkBadge({ ...base, networkStatus: 'CONNECTED' })).toMatchObject({ text: 'Online', tone: 'success' });
    expect(formatNetworkBadge({ ...base, networkStatus: 'RECONNECTED' })).toMatchObject({ text: 'Reconnected', tone: 'success' });
    expect(formatNetworkBadge({ ...base, networkStatus: 'DISCONNECTED' })).toMatchObject({ text: 'Offline', tone: 'warning' });
    expect(formatNetworkBadge({ ...base, networkStatus: 'JWT_ABOUT_TO_EXPIRE' })).toMatchObject({ tone: 'warning' });
    expect(formatNetworkBadge({ ...base, networkStatus: 'JWT_EXPIRED' })).toMatchObject({ tone: 'danger' });
    expect(formatNetworkBadge({ ...base, networkStatus: 'CUSTOM_NET' })).toMatchObject({ text: 'CUSTOM_NET', tone: 'info' });

    expect(formatBranchBadge(base)).toBeNull();
    expect(formatBranchBadge({ ...base, branchStatus: 'SYNC' })).toMatchObject({ text: 'Synced', tone: 'success' });
    expect(formatBranchBadge({ ...base, branchStatus: 'AHEAD_SYNC', commitQueueLength: 3 })).toMatchObject({
      text: 'Saving (3)',
      tone: 'info',
    });
    expect(formatBranchBadge({ ...base, branchStatus: 'AHEAD_SYNC', commitQueueLength: 0 })).toMatchObject({
      text: 'Saving...',
      tone: 'info',
    });
    expect(formatBranchBadge({ ...base, branchStatus: 'AHEAD_NOT_SYNC' })).toMatchObject({
      text: 'Out of sync',
      tone: 'warning',
    });
    expect(formatBranchBadge({ ...base, branchStatus: 'PULLING' })).toMatchObject({ text: 'Pulling...', tone: 'info' });
    expect(formatBranchBadge({ ...base, branchStatus: 'MERGING' })).toMatchObject({ text: 'Merging...', tone: 'info' });
    expect(formatBranchBadge({ ...base, branchStatus: 'ERROR' })).toMatchObject({ text: 'Branch error', tone: 'danger' });
    expect(formatBranchBadge({ ...base, branchStatus: 'OTHER' })).toMatchObject({ text: 'OTHER', tone: 'neutral' });
  });

  it('publishes undo/redo on toolbar and live status/fork/notifications on footer via attachWorkspaceStatusHouse', async () => {
    const ws = new GmeWorkspaceStore();
    const reg = new ToolbarRegistry();
    const client = new MockLiveClient();
    ws.setClient(client);
    const stopBridge = attachLiveClientBridge(client, ws);
    const stopHouse = attachWorkspaceStatusHouse(ws, reg);

    // Toolbar gets Undo / Redo; Footer gets status badges!
    const toolbarItems = reg.getVisibleItems({ allowedPlacements: ['toolbar'] });
    const footerItems = reg.getVisibleItems({ allowedPlacements: ['footer'] });
    expect(toolbarItems.map((i) => i.id)).toEqual(['gme:undo', 'gme:redo']);
    expect(toolbarItems.every((i) => i.disabled)).toBe(true);
    expect(footerItems.map((i) => i.id)).toEqual([
      'gme:status-network',
      'gme:status-branch',
      'gme:status-session',
    ]);

    // Enable undo/redo and invoke button callbacks (success & error notification)
    client.emit(WEBGME_CLIENT_EVENTS.UNDO_AVAILABLE, true);
    client.emit(WEBGME_CLIENT_EVENTS.REDO_AVAILABLE, true);
    const [undoBtn, redoBtn] = reg.getVisibleItems({ allowedPlacements: ['toolbar'] });
    if (undoBtn?.kind === 'button') await undoBtn.onClick();
    if (redoBtn?.kind === 'button') await redoBtn.onClick();
    expect(client.undoCalls).toEqual(['master']);
    expect(client.redoCalls).toEqual(['master']);

    client.undoError = new Error('undo boom');
    if (undoBtn?.kind === 'button') await undoBtn.onClick();
    client.undoError = null;
    client.redoError = 'redo boom';
    if (redoBtn?.kind === 'button') await redoBtn.onClick();
    client.redoError = null;

    // AHEAD_NOT_SYNC reveals Fork Branch recovery button in the footer
    client.emit(WEBGME_CLIENT_EVENTS.BRANCH_STATUS_CHANGED, { status: 'AHEAD_NOT_SYNC' });
    const forkBtn = reg
      .getVisibleItems({ allowedPlacements: ['footer'] })
      .find((i) => i.id === 'gme:action-fork-branch');
    expect(forkBtn?.kind).toBe('button');
    if (forkBtn?.kind === 'button') await forkBtn.onClick();
    expect(ws.getState().notifications.at(-1)?.message).toContain("master_fork");

    // A client that can open a branch is moved to the fork: the local commits are there.
    const selected: string[] = [];
    (client as unknown as { selectBranch?: unknown }).selectBranch = (
      name: string,
      _handler: unknown,
      cb?: (err: unknown) => void,
    ) => {
      selected.push(name);
      cb?.(null);
    };
    const forkAndOpen = reg
      .getVisibleItems({ allowedPlacements: ['footer'] })
      .find((i) => i.id === 'gme:action-fork-branch');
    if (forkAndOpen?.kind === 'button') await forkAndOpen.onClick();
    expect(selected).toEqual(['master_fork']);
    expect(ws.getState().notifications.at(-1)?.message).toBe("Forked branch 'master_fork' and opened it.");
    delete (client as unknown as { selectBranch?: unknown }).selectBranch;

    // Fork returning undefined name & fork failure notification
    client.forkResult = '';
    if (forkBtn?.kind === 'button') await forkBtn.onClick();
    client.forkError = 'cannot fork';
    if (forkBtn?.kind === 'button') await forkBtn.onClick();
    client.forkError = null;

    // Read-only badge + commit-only session badge + long error notification truncation
    client.readOnly = true;
    ws.setSession({ branchName: null, commitHash: '#1234567890' });
    ws.pushNotification({
      message: 'A very long critical error message that exceeds forty-four characters easily',
      severity: 'error',
    });
    const footerNow = reg.getVisibleItems({ allowedPlacements: ['footer'] });
    expect(footerNow.some((i) => i.id === 'gme:status-readonly')).toBe(true);
    expect(footerNow.find((i) => i.id === 'gme:status-session')).toMatchObject({
      text: 'guest+Demo#1234567 · guest',
    });
    const noteBtn = footerNow.find((i) => i.id === FOOTER_NOTIFICATIONS_ITEM_ID);
    expect(noteBtn).toMatchObject({ kind: 'button', align: 'end', variant: 'danger' });
    if (noteBtn?.kind === 'button') await noteBtn.onClick();
    expect(ws.getState().notifications.every((n) => n.read)).toBe(true);

    // Custom onForkBranch callback + opt-out flags
    stopHouse();
    const customFork = vi.fn();
    const stopCustom = attachWorkspaceStatusHouse(ws, reg, {
      includeUndoRedo: false,
      onForkBranch: customFork,
    });
    expect(reg.getVisibleItems({ allowedPlacements: ['toolbar'] })).toEqual([]);
    const customForkBtn = reg
      .getVisibleItems({ allowedPlacements: ['footer'] })
      .find((i) => i.id === 'gme:action-fork-branch');
    if (customForkBtn?.kind === 'button') await customForkBtn.onClick();
    expect(customFork).toHaveBeenCalledWith(ws);

    stopCustom();
    stopBridge();
  });
});

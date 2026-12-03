import { describe, expect, it, vi } from 'vitest';
import {
  GmeWorkspaceStore,
  type GmeClientLike,
  type ToolbarButtonItemLike,
  type ToolbarRegistryLike,
} from '@webgme-viz/visualizer';
import { createStaticClientConnector } from '@webgme-viz/app';
import {
  InMemoryProjectService,
  ProjectManagerController,
  wireProjectManager,
  type ProjectManagerElementLike,
} from '../src/index.js';

function fakeElement() {
  const controller = new ProjectManagerController();
  const listeners = new Map<string, (ev: Event) => void>();
  const el: ProjectManagerElementLike = {
    mode: 'popup',
    config: {},
    tab: 'projects',
    controller,
    setService: (s) => controller.setService(s),
    setClient: vi.fn(),
    openPopup: vi.fn(),
    close: vi.fn(),
    render: vi.fn(),
    refresh: () => controller.refresh(),
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
  };
  return { el, controller, listeners };
}

function client(readOnly = false): GmeClientLike {
  return {
    addUI: () => 't',
    removeUI: () => {},
    updateTerritory: () => {},
    getNode: () => null,
    isCommitReadOnly: () => readOnly,
  };
}

describe('@webgme-viz/project-manager: wiring & workspace session', () => {
  it('wireProjectManager wires service, workspace session, callbacks and a live toolbar label', async () => {
    expect(() => wireProjectManager()).toThrow(/element/);
    const { el, controller, listeners } = fakeElement();
    const svc = new InMemoryProjectService({ projects: [{ name: 'Demo' }] });
    const ws = new GmeWorkspaceStore();
    ws.setClient(client());

    const items: ToolbarButtonItemLike[][] = [];
    const unregister = vi.fn();
    const registry: ToolbarRegistryLike = {
      registerSource: (_src, list) => {
        items.push([...list]);
        return unregister;
      },
    };
    const onOpen = vi.fn();
    const onChange = vi.fn();
    const onFocusPanel = vi.fn();
    const wired = wireProjectManager({
      element: el,
      mode: 'popup',
      config: { pageSize: 10 },
      service: svc,
      workspace: ws,
      toolbarRegistry: registry,
      onOpen,
      onChange,
      onFocusPanel,
    });
    expect(wired.controller).toBe(controller);
    expect(el.config).toEqual({ pageSize: 10 });
    expect(items.at(-1)?.[0]).toMatchObject({ id: 'global:project-manager', label: 'Projects', group: 'project' });

    items.at(-1)![0]!.onClick();
    expect(el.openPopup).toHaveBeenCalledTimes(1);
    wired.setMode('panel');
    expect(el.mode).toBe('panel');
    items.at(-1)![0]!.onClick();
    expect(onFocusPanel).toHaveBeenCalledTimes(1);

    await wired.refresh();
    await controller.openProject('guest+Demo');
    expect(ws.getState()).toMatchObject({ projectId: 'guest+Demo', branchName: 'master', readOnly: false });
    expect(ws.getState().commitHash).toMatch(/^#/);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'guest+Demo', source: 'user' }));
    expect(items.at(-1)?.[0]?.label).toBe('Demo · master');
    const count = items.length;
    controller.clearMessages();
    expect(items.length).toBe(count);

    const head = ws.getState().commitHash!;
    await controller.viewCommit(head);
    expect(ws.getState()).toMatchObject({ branchName: null, commitHash: head, readOnly: true });
    expect(items.at(-1)?.[0]?.label).toBe(`Demo @ ${head.slice(1, 8)}`);

    listeners.get('gme-ref-change')?.({ detail: { type: 'ref', change: 'tag-created' } } as unknown as Event);
    listeners.get('gme-project-change')?.({ detail: undefined } as unknown as Event);
    expect(onChange).toHaveBeenCalledTimes(1);

    wired.setConfig({ hiddenTabs: ['history'] });
    expect(el.config).toEqual({ hiddenTabs: ['history'] });
    const other = new InMemoryProjectService();
    wired.setService(other);
    expect(controller.getService()).toBe(other);
    const c = client();
    wired.setClient(c);
    expect(el.setClient).toHaveBeenCalledWith(c);
    wired.openPopup('history');
    expect(el.openPopup).toHaveBeenLastCalledWith('history');
    wired.close();
    wired.dispose();
    expect(unregister).toHaveBeenCalled();
    expect(listeners.size).toBe(0);
    expect(el.close).toHaveBeenCalled();
  });

  it('supports static toolbar labels, client-only wiring and no-workspace usage', () => {
    const { el } = fakeElement();
    const items: ToolbarButtonItemLike[] = [];
    const c = client();
    const wired = wireProjectManager({
      element: el,
      client: c,
      toolbarRegistry: { registerSource: (_s, list) => (items.push(...list), () => {}) },
      toolbarButton: { label: 'Repo', id: 'x:pm', group: 'g', title: 't', priority: 1, sourceId: 'src' },
    });
    expect(el.setClient).toHaveBeenCalledWith(c);
    expect(items[0]).toMatchObject({ id: 'x:pm', label: 'Repo', group: 'g', title: 't' });
    wired.setMode('panel');
    items[0]!.onClick();
    wired.dispose();
  });

  it('GmeWorkspaceStore.setSession tracks project/branch/commit and recomputes read-only from the client', async () => {
    const ws = new GmeWorkspaceStore();
    const states: unknown[] = [];
    ws.subscribe((s) => states.push(s));
    expect(ws.getState().commitHash).toBeNull();
    ws.setSession({ projectId: 'p', branchName: 'b', commitHash: '#1' });
    expect(ws.getState()).toMatchObject({ projectId: 'p', branchName: 'b', commitHash: '#1', readOnly: false });
    ws.setClient(client(true));
    ws.setSession({ branchName: null });
    expect(ws.getState()).toMatchObject({ projectId: 'p', branchName: null, commitHash: '#1', readOnly: true });
    ws.setSession({ readOnly: false });
    expect(ws.getState().readOnly).toBe(false);
    await ws.connect(createStaticClientConnector(client()), { projectId: 'q', branchName: 'master' });
    expect(ws.getState()).toMatchObject({ projectId: 'q', branchName: 'master', commitHash: null });
    expect(states.length).toBeGreaterThan(3);
  });

  it('contributes optional syncUp and closeProject quick actions with icons and updates with syncStatus', async () => {
    const { el, controller, listeners } = fakeElement();
    const svc = new InMemoryProjectService({ projects: [{ name: 'Drone' }] });
    const batches: ToolbarButtonItemLike[][] = [];
    const syncMock = vi.fn(async () => ({
      ok: true,
      message: 'Synced up',
      status: { state: 'synced' as const, summary: 'Up to date', canSyncUp: true },
    }));
    const wired = wireProjectManager({
      element: el,
      service: svc,
      config: {
        syncProvider: {
          getStatus: async () => ({ state: 'ahead', summary: '2 edits', badgeText: '2', canSyncUp: true }),
          sync: syncMock,
        },
      },
      toolbarRegistry: {
        registerSource: (_src, list) => {
          batches.push([...list]);
          return () => {};
        },
      },
      showToolbarIcons: true,
      syncUpButton: true,
      closeButton: true,
    });

    // Initially no project open -> Sync Up & Close disabled
    expect(batches.at(-1)?.map((i) => i.id)).toEqual(['global:project-manager', 'project:sync-up', 'project:close']);
    expect(batches.at(-1)?.[0]?.displayMode).toBe('icon-text');
    expect(batches.at(-1)?.[1]).toMatchObject({ displayMode: 'icon-only', disabled: true });
    expect(batches.at(-1)?.[2]).toMatchObject({ displayMode: 'icon-only', disabled: true });

    await controller.openProject('guest+Drone');
    await Promise.resolve();
    await Promise.resolve();
    const openBatch = batches.at(-1)!;
    expect(openBatch[1]).toMatchObject({ id: 'project:sync-up', disabled: false, badgeText: '2' });
    expect(openBatch[2]).toMatchObject({ id: 'project:close', disabled: false });

    await openBatch[1]!.onClick();
    await Promise.resolve();
    expect(syncMock).toHaveBeenCalledTimes(1);
    expect(batches.at(-1)?.[1]?.badgeText).toBeUndefined();

    listeners.get('gme-project-sync')?.({ detail: { type: 'sync' } } as unknown as Event);

    await batches.at(-1)![2]!.onClick();
    await Promise.resolve();
    expect(controller.getState().session.projectId).toBeNull();
    wired.dispose();
  });
});

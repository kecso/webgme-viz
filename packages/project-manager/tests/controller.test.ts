import { describe, expect, it, vi } from 'vitest';
import {
  InMemoryProjectService,
  ProjectManagerController,
  type MergeConflictItem,
  type ProjectManagerEvent,
  type ProjectServiceLike,
} from '../src/index.js';

const NOW = Date.parse('2026-06-01T12:00:00Z');
const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(opts: { conflicts?: boolean; pageSize?: number } = {}) {
  const conflict: MergeConflictItem = {
    theirs: { path: '/1/attr/name', value: 'a' },
    mine: { path: '/1/attr/name', value: 'b' },
    other: { path: '/1/attr/name', value: 'orig' },
    selected: 'theirs',
  };
  const svc = new InMemoryProjectService({
    userId: 'guest',
    orgs: ['acme'],
    now: () => NOW,
    mergeConflicts: (_p, mine) => (opts.conflicts && mine === 'dev' ? [conflict] : []),
    projects: [
      {
        name: 'Demo',
        commits: [{ message: 'c1' }, { message: 'c2' }, { message: 'c3' }, { message: 'c4' }, { message: 'c5' }],
        branches: [{ name: 'dev', fromIndex: 1, commits: [{ message: 'd1' }] }],
        tags: [{ name: 'v1', index: 0 }],
      },
      { name: 'Other' },
      { owner: 'acme', name: 'Shared', rights: { write: false, delete: false } },
    ],
  });
  const ctl = new ProjectManagerController({ service: svc, config: { pageSize: opts.pageSize ?? 100 }, now: () => NOW + 1 });
  const events: ProjectManagerEvent[] = [];
  ctl.onEvent((e) => events.push(e));
  return { svc, ctl, events };
}

describe('@webgme-viz/project-manager: ProjectManagerController', () => {
  it('lists projects, focuses one, loads refs and paginated history (all commits and per branch)', async () => {
    const { ctl } = setup({ pageSize: 2 });
    expect(ctl.getState().capabilities.createProject).toBe(true);
    expect(ctl.getState().userId).toBe('guest');
    const seen: number[] = [];
    const unsub = ctl.subscribe((s) => seen.push(s.projects.length));
    await ctl.refresh();
    expect(ctl.getState().projectsLoaded).toBe(true);
    expect(ctl.getState().projects.map((p) => p.id)).toEqual(['guest+Demo', 'guest+Other', 'acme+Shared']);
    expect(seen.length).toBeGreaterThan(0);
    unsub();

    ctl.focusProject('guest+Demo');
    await flush();
    const s = ctl.getState();
    expect(s.branches.map((b) => b.name)).toEqual(['master', 'dev']);
    expect(s.tags.map((t) => t.name)).toEqual(['v1']);
    expect(s.history).toMatchObject({ start: null, hasMore: true, loading: false });
    expect(s.history.commits.map((c) => c.message)).toEqual(['d1', 'c5']);
    await ctl.loadMoreHistory();
    expect(ctl.getState().history.commits.map((c) => c.message)).toEqual(['d1', 'c5', 'c4', 'c3']);
    await ctl.loadMoreHistory();
    await ctl.loadMoreHistory();
    expect(ctl.getState().history.commits).toHaveLength(6);
    expect(ctl.getState().history.hasMore).toBe(false);
    await ctl.loadMoreHistory();

    await ctl.loadHistory('dev');
    expect(ctl.getState().history.commits.map((c) => c.message)).toEqual(['d1', 'c2']);
    await ctl.loadMoreHistory();
    expect(ctl.getState().history.commits.map((c) => c.message)).toEqual(['d1', 'c2', 'c1']);
    expect(ctl.getState().history.hasMore).toBe(false);

    expect(ctl.can('createBranch')).toBe(true);
    expect(ctl.can('createBranch', 'acme+Shared')).toBe(false);
    expect(ctl.getProject('nope')).toBeNull();
    expect(ctl.getRights(null)).toBeNull();
    ctl.setConfig({ hiddenActions: ['createBranch'] });
    expect(ctl.can('createBranch')).toBe(false);
    expect(ctl.getConfig().hiddenActions).toEqual(['createBranch']);
  });

  it('opens projects, branches, commits and tags and emits session events', async () => {
    const { ctl, events, svc } = setup();
    await ctl.refreshProjects();
    expect(await ctl.openProject('guest+Demo')).toBe(true);
    expect(ctl.getState().session).toMatchObject({ projectId: 'guest+Demo', branchName: 'master', readOnly: false });
    expect(ctl.getState().focusedProjectId).toBe('guest+Demo');
    await flush();
    expect(await ctl.openBranch('dev')).toBe(true);
    expect(ctl.getState().session.branchName).toBe('dev');
    const v1 = ctl.getState().tags[0]!;
    expect(await ctl.openTag('v1')).toBe(true);
    expect(ctl.getState().session).toEqual({ projectId: 'guest+Demo', branchName: null, commitHash: v1.commitHash, readOnly: true });
    expect(await ctl.openTag('missing')).toBe(false);
    expect(ctl.getState().error).toMatch(/not found/);

    ctl.focusProject('guest+Other');
    await flush();
    expect(await ctl.openBranch('master')).toBe(true);
    expect(ctl.getState().session.projectId).toBe('guest+Other');
    ctl.focusProject('guest+Demo');
    await flush();
    const head = ctl.getState().branches[0]!.commitHash;
    expect(await ctl.viewCommit(head)).toBe(true);
    expect(ctl.getState().session).toMatchObject({ projectId: 'guest+Demo', commitHash: head, readOnly: true });
    expect(await ctl.viewCommit('#bogus')).toBe(false);

    expect(await ctl.openProject('acme+Shared')).toBe(true);
    expect(ctl.getState().session.readOnly).toBe(true);
    expect(await ctl.closeProject()).toBe(true);
    expect(ctl.getState().session.projectId).toBeNull();

    const sessionEvents = events.filter((e) => e.type === 'session');
    expect(sessionEvents.length).toBeGreaterThan(5);
    expect(sessionEvents.every((e) => e.type === 'session' && e.source === 'user')).toBe(true);

    await ctl.openProject('guest+Demo', 'master');
    svc.commit('guest+Demo', 'master', 'remote');
    expect(events.at(-1)).toMatchObject({ type: 'session', source: 'service' });
    ctl.clearMessages();
    expect(ctl.getState().error).toBeNull();
  });

  it('falls back to computed sessions for services without getSession', async () => {
    const base = new InMemoryProjectService({ now: () => NOW, projects: [{ name: 'A', branches: [{ name: 'dev' }] }] });
    const svc: ProjectServiceLike = {
      listProjects: () => base.listProjects(),
      getBranches: (id) => base.getBranches(id),
      getHistory: (id, s, n) => base.getHistory(id, s, n),
      getCommits: (id, b, n) => base.getCommits(id, b, n),
      selectProject: vi.fn(async () => {}),
      selectCommit: vi.fn(async () => {}),
      closeProject: vi.fn(async () => {}),
      deleteProject: vi.fn(async () => {}),
    };
    const ctl = new ProjectManagerController({ service: svc });
    const events: ProjectManagerEvent[] = [];
    ctl.onEvent((e) => events.push(e));
    await ctl.refreshProjects();
    await ctl.openProject('guest+A');
    expect(ctl.getState().session).toMatchObject({ projectId: 'guest+A', branchName: 'master', readOnly: false });
    expect(events[0]).toMatchObject({ type: 'session', source: 'user' });
    await flush();
    await ctl.openBranch('dev');
    expect(svc.selectProject).toHaveBeenLastCalledWith('guest+A', 'dev');
    expect(ctl.getState().session.branchName).toBe('dev');
    await ctl.viewCommit('#abc');
    expect(ctl.getState().session).toEqual({ projectId: 'guest+A', branchName: null, commitHash: '#abc', readOnly: true });
    await ctl.openProject('guest+Unlisted', 'x');
    expect(ctl.getState().session).toMatchObject({ projectId: 'guest+Unlisted', branchName: 'x', commitHash: null });
    await ctl.openProject('guest+Unlisted2');
    expect(ctl.getState().session.branchName).toBeNull();
    ctl.focusProject('guest+A');
    await ctl.viewCommit('#def');
    expect(svc.selectProject).toHaveBeenLastCalledWith('guest+A', null);
    await ctl.deleteProject('guest+A');
    expect(svc.closeProject).toHaveBeenCalled();
    expect(ctl.getState().session.projectId).toBeNull();
    expect(await ctl.closeProject()).toBe(true);
  });

  it('creates projects with validation and opens them; deletes the open project', async () => {
    const { ctl, events } = setup();
    await ctl.refreshProjects();
    await ctl.loadCreateOptions();
    expect(ctl.getState().owners).toEqual(['guest', 'acme']);
    expect(ctl.getState().seeds.map((s) => s.name)).toEqual(['EmptyProject']);
    expect(ctl.getAvailableSeeds().filter((s) => s.type === 'db')).toHaveLength(4);

    expect(await ctl.createProject({ projectName: 'bad name', source: { kind: 'blank' } })).toBeUndefined();
    expect(ctl.getState().error).toMatch(/letters/);
    expect(await ctl.createProject({ projectName: 'Demo', source: { kind: 'blank' } })).toBeUndefined();
    expect(ctl.getState().error).toMatch(/already exists/);
    const id = await ctl.createProject({ projectName: 'Fresh', source: { kind: 'blank' } });
    expect(id).toBe('guest+Fresh');
    expect(ctl.getState().session.projectId).toBe('guest+Fresh');
    expect(ctl.getState().projects.some((p) => p.id === 'guest+Fresh')).toBe(true);
    expect(events).toContainEqual({ type: 'project', change: 'created', projectId: 'guest+Fresh' });
    expect(await ctl.createProject({ projectName: 'Quiet', source: { kind: 'blank' } }, { open: false })).toBe('guest+Quiet');
    expect(ctl.getState().session.projectId).toBe('guest+Fresh');
    expect(await ctl.createProject({ projectName: 'Bad', source: { kind: 'seed', seed: { type: 'file', name: 'Nope' } } })).toBeUndefined();
    expect(ctl.getState().error).toMatch(/Unknown seed/);
    ctl.setConfig({ allowDuplication: false });
    expect(await ctl.createProject({ projectName: 'Dup', source: { kind: 'duplicate', projectId: 'guest+Demo' } })).toBeUndefined();
    expect(ctl.getState().error).toMatch(/disabled/);

    expect(await ctl.deleteProject('guest+Fresh')).toBe(true);
    expect(ctl.getState().session.projectId).toBeNull();
    expect(ctl.getState().projects.some((p) => p.id === 'guest+Fresh')).toBe(false);
    expect(await ctl.deleteProject('acme+Shared')).toBe(false);
    expect(ctl.getState().error).toMatch(/Not authorized/);
  });

  it('applies ProjectInfoDialog edits in order (transfer, rename, info) and follows the open project', async () => {
    const { ctl, events } = setup();
    await ctl.refreshProjects();
    await ctl.openProject('guest+Demo', 'dev');
    expect(await ctl.updateProject('guest+Demo', { name: 'Demo' })).toBe('guest+Demo');
    expect(await ctl.updateProject('missing', { name: 'x' })).toBeUndefined();
    expect(await ctl.updateProject('guest+Demo', { name: 'bad name' })).toBeUndefined();
    expect(ctl.getState().error).toMatch(/letters/);
    const newId = await ctl.updateProject('guest+Demo', { ownerId: 'acme', name: 'Robot', kind: 'Bot', description: 'Robot model' });
    expect(newId).toBe('acme+Robot');
    expect(ctl.getState().session).toMatchObject({ projectId: 'acme+Robot', branchName: 'dev' });
    expect(ctl.getState().focusedProjectId).toBe('acme+Robot');
    expect(ctl.getProject('acme+Robot')!.info).toMatchObject({ kind: 'Bot', description: 'Robot model' });
    expect(events).toContainEqual({ type: 'project', change: 'updated', projectId: 'guest+Demo', newProjectId: 'acme+Robot' });
    expect(await ctl.updateProject('acme+Robot', { description: 'changed' })).toBe('acme+Robot');
  });

  it('reports unsupported project edits and reselects renamed projects on services without live sessions', async () => {
    const base = new InMemoryProjectService({ now: () => NOW, projects: [{ name: 'A' }] });
    const minimal: ProjectServiceLike = {
      listProjects: () => base.listProjects(),
      getBranches: (id) => base.getBranches(id),
      getHistory: (id, s, n) => base.getHistory(id, s, n),
      getCommits: (id, b, n) => base.getCommits(id, b, n),
    };
    const ctl = new ProjectManagerController({ service: minimal });
    await ctl.refreshProjects();
    expect(await ctl.updateProject('guest+A', { ownerId: 'x' })).toBeUndefined();
    expect(ctl.getState().error).toMatch(/Transferring/);
    expect(await ctl.updateProject('guest+A', { name: 'B' })).toBeUndefined();
    expect(ctl.getState().error).toMatch(/Renaming/);
    expect(await ctl.updateProject('guest+A', { kind: 'k' })).toBeUndefined();
    expect(ctl.getState().error).toMatch(/Editing/);
    expect(await ctl.openProject('guest+A')).toBe(false);
    expect(await ctl.openBranch('master')).toBe(false);
    expect(await ctl.viewCommit('#x')).toBe(false);
    expect(await ctl.createProject({ projectName: 'X', source: { kind: 'blank' } })).toBeUndefined();
    expect(await ctl.deleteProject('guest+A')).toBe(false);
    expect(await ctl.exportProject({})).toBeUndefined();
    expect(await ctl.createBranch('b', '#x')).toBe(false);
    expect(await ctl.deleteBranch('b')).toBe(false);
    expect(await ctl.renameBranch('a', 'b')).toBe(false);
    expect(await ctl.resetBranch('a', '#x')).toBe(false);
    expect(await ctl.createTag('t', '#x')).toBe(false);
    expect(await ctl.deleteTag('t')).toBe(false);
    expect(await ctl.squashCommits('#x', 'master')).toBe(false);
    expect(await ctl.mergeBranch('a', 'b')).toBeNull();
    expect(await ctl.resolveMerge()).toBeNull();
    expect(await ctl.closeProject()).toBe(true);

    const selectProject = vi.fn(async () => {});
    const renaming: ProjectServiceLike = {
      ...minimal,
      selectProject,
      renameProject: async () => 'guest+Renamed',
    };
    const ctl2 = new ProjectManagerController({ service: renaming });
    await ctl2.refreshProjects();
    await ctl2.openProject('guest+A');
    expect(await ctl2.updateProject('guest+A', { name: 'Renamed' })).toBe('guest+Renamed');
    expect(selectProject).toHaveBeenLastCalledWith('guest+Renamed', 'master');
    expect(ctl2.getState().session.projectId).toBe('guest+Renamed');

    const noRead = new ProjectManagerController({
      service: { ...minimal, selectProject, listProjects: async () => [{ ...(await base.listProjects())[0]!, rights: { read: false, write: false, delete: false } }] },
    });
    await noRead.refreshProjects();
    expect(await noRead.openProject('guest+A')).toBe(false);
    expect(noRead.getState().error).toMatch(/read access/);
  });

  it('creates, renames (create+delete), resets and deletes branches; manages tags and squash', async () => {
    const { ctl, events, svc } = setup();
    await ctl.refreshProjects();
    await ctl.openProject('guest+Demo', 'dev');
    await flush();
    const master = ctl.getState().branches.find((b) => b.name === 'master')!;
    const c1 = ctl.getState().tags[0]!.commitHash;

    expect(await ctl.createBranch('bad-name', master.commitHash)).toBe(false);
    expect(await ctl.createBranch('dev', master.commitHash)).toBe(false);
    expect(await ctl.createBranch(' feature ', c1)).toBe(true);
    expect(ctl.getState().branches.map((b) => b.name)).toContain('feature');

    expect(await ctl.deleteBranch('dev')).toBe(false);
    expect(ctl.getState().error).toMatch(/open branch/);
    expect(await ctl.deleteBranch('ghost')).toBe(false);

    await ctl.loadHistory('dev');
    expect(await ctl.renameBranch('dev', 'develop')).toBe(true);
    expect(ctl.getState().session.branchName).toBe('develop');
    expect(ctl.getState().branches.map((b) => b.name)).toEqual(['master', 'develop', 'feature']);
    expect(ctl.getState().history.start).toBe('develop');
    expect(await ctl.renameBranch('feature', 'feature2')).toBe(true);
    expect(await ctl.renameBranch('ghost', 'x')).toBe(false);
    expect(await ctl.renameBranch('feature2', 'master')).toBe(false);

    expect(await ctl.resetBranch('master', c1)).toBe(true);
    expect(ctl.getState().branches.find((b) => b.name === 'master')!.commitHash).toBe(c1);
    expect(await ctl.resetBranch('master', c1)).toBe(true);
    expect(await ctl.resetBranch('ghost', c1)).toBe(false);
    expect(await ctl.resetBranch('master', master.commitHash)).toBe(true);

    await ctl.loadHistory('feature2');
    expect(await ctl.deleteBranch('feature2')).toBe(true);
    expect(ctl.getState().history.start).toBeNull();

    expect(await ctl.createTag('v2', master.commitHash)).toBe(true);
    expect(await ctl.createTag('v2', master.commitHash)).toBe(false);
    expect(await ctl.deleteTag('v2')).toBe(true);
    expect(await ctl.deleteTag('v2')).toBe(false);

    expect(await ctl.squashCommits(c1, 'master', 'squashed')).toBe(true);
    const masterHistory = await svc.getHistory('guest+Demo', 'master', 10);
    expect(masterHistory.map((c) => c.message)).toEqual(['squashed', 'c1']);

    const changes = events.filter((e) => e.type === 'ref').map((e) => (e.type === 'ref' ? e.change : ''));
    expect(changes).toEqual([
      'branch-created',
      'branch-renamed',
      'branch-renamed',
      'branch-reset',
      'branch-reset',
      'branch-deleted',
      'tag-created',
      'tag-deleted',
      'squashed',
    ]);
  });

  it('reports forked squashes and service errors without throwing', async () => {
    const base = new InMemoryProjectService({ now: () => NOW, projects: [{ name: 'A', commits: [{ message: 'a' }, { message: 'b' }] }] });
    const svc = Object.assign(Object.create(base) as InMemoryProjectService, {
      squashCommits: async () => ({ status: 'FORKED', hash: '#abcdef123' }),
      listProjects: async () => {
        throw new Error('db down');
      },
    });
    const ctl = new ProjectManagerController({ service: svc });
    ctl.focusProject('guest+A');
    await flush();
    expect(await ctl.squashCommits('#x', 'master')).toBe(true);
    expect(ctl.getState().notice).toMatch(/forked/);
    await ctl.refreshProjects();
    expect(ctl.getState().error).toBe('db down');
    ctl.clearMessages();
    ctl.clearMessages();
  });

  it('merges branches, handles conflicts with selection rotation, resolves and dismisses', async () => {
    const { ctl, events } = setup({ conflicts: true });
    await ctl.refreshProjects();
    expect(await ctl.mergeBranch('dev')).toBeNull();
    expect(ctl.getState().error).toMatch(/No project/);
    ctl.focusProject('guest+Demo', { load: false });
    expect(await ctl.mergeBranch('dev')).toBeNull();
    expect(ctl.getState().error).toMatch(/Open a branch/);
    await ctl.openProject('guest+Demo', 'master');
    await flush();
    expect(await ctl.mergeBranch('master')).toBeNull();
    expect(ctl.getState().error).toMatch(/itself/);

    const m = await ctl.mergeBranch('dev');
    expect(m?.status).toBe('conflict');
    expect(m?.result?.conflict?.items).toHaveLength(1);
    ctl.cycleMergeSelection(0);
    expect(ctl.getState().merge?.result?.conflict?.items[0]?.selected).toBe('mine');
    ctl.cycleMergeSelection(0);
    expect(ctl.getState().merge?.result?.conflict?.items[0]?.selected).toBe('other');
    ctl.setMergeSelection(0, 'mine');
    ctl.setMergeSelection(5, 'mine');
    ctl.cycleMergeSelection(5);
    const resolved = await ctl.resolveMerge();
    expect(resolved?.status).toBe('merged');
    expect(resolved?.result?.finalCommitHash).toBeDefined();
    expect(events.some((e) => e.type === 'merge')).toBe(true);
    expect(ctl.getState().history.commits[0]?.message).toMatch(/resolved: mine/);
    ctl.dismissMerge();
    expect(ctl.getState().merge).toBeNull();
    ctl.dismissMerge();

    await ctl.createBranch('feat', ctl.getState().branches[0]!.commitHash);
    const ff = await ctl.mergeBranch('feat');
    expect(ff?.status).toBe('merged');

    const err = await ctl.mergeBranch('ghost');
    expect(err?.status).toBe('error');
    expect(err?.error).toMatch(/Unknown branch/);
  });

  it('marks resolve failures and ignores selections without conflicts', async () => {
    const base = new InMemoryProjectService({ now: () => NOW, projects: [{ name: 'A' }] });
    const item: MergeConflictItem = { theirs: { path: 'p', value: 1 }, mine: { path: 'p', value: 2 }, selected: 'theirs' };
    const svc = Object.assign(Object.create(base) as InMemoryProjectService, {
      merge: async () => ({ conflict: { items: [item] } }),
      resolveMerge: async () => {
        throw new Error('resolve failed');
      },
    });
    const ctl = new ProjectManagerController({ service: svc });
    await ctl.refreshProjects();
    await ctl.openProject('guest+A');
    ctl.setMergeSelection(0, 'mine');
    await ctl.mergeBranch('other');
    ctl.setMergeSelection(0, 'other');
    expect(ctl.getState().merge?.result?.conflict?.items[0]?.selected).toBe('theirs');
    const res = await ctl.resolveMerge();
    expect(res?.status).toBe('conflict');
    expect(res?.error).toBe('resolve failed');
  });

  it('exports, follows service watchers, swaps and disposes services', async () => {
    const { ctl, svc, events } = setup();
    await ctl.refreshProjects();
    await ctl.openProject('guest+Demo');
    await flush();
    const res = await ctl.exportProject({ branchName: 'master', withAssets: true });
    expect(res?.fileName).toBe('Demo_master.webgmex');
    expect(ctl.getState().notice).toMatch(/Exported/);
    expect(events.some((e) => e.type === 'export')).toBe(true);

    await svc.createProject({ projectName: 'External', source: { kind: 'blank' } });
    await flush();
    expect(ctl.getState().projects.some((p) => p.id === 'guest+External')).toBe(true);
    svc.commit('guest+Demo', 'master', 'from another user', 'bob');
    await flush();
    expect(ctl.getState().history.commits[0]?.message).toBe('from another user');
    expect(ctl.getState().session.commitHash).toBe(ctl.getState().branches[0]!.commitHash);
    ctl.focusProject('guest+Other');
    svc.commit('guest+Demo', 'master', 'ignored');
    await flush();
    expect(ctl.getState().focusedProjectId).toBe('guest+Other');

    const other = new InMemoryProjectService({ projects: [{ name: 'Z' }] });
    await other.selectProject('guest+Z', null);
    ctl.setService(other);
    ctl.setService(other);
    expect(ctl.getState().session.projectId).toBe('guest+Z');
    expect(ctl.getState().focusedProjectId).toBe('guest+Z');
    expect(ctl.getService()).toBe(other);
    ctl.setService(null);
    expect(ctl.getState().capabilities.openProject).toBe(false);
    await ctl.refresh();
    await ctl.refreshRefs();
    await ctl.loadHistory();
    await ctl.loadCreateOptions();
    expect(await ctl.closeProject()).toBe(false);
    ctl.dispose();
  });

  it('loads create options with defaults for minimal services and ignores stale history', async () => {
    const base = new InMemoryProjectService({ now: () => NOW, projects: [{ name: 'A' }] });
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const svc: ProjectServiceLike = {
      getUserId: () => 'me',
      listProjects: () => base.listProjects(),
      getBranches: (id) => base.getBranches(id),
      getHistory: (id, s, n) => base.getHistory(id, s, n),
      getCommits: async (id, b, n) => {
        await gate;
        return base.getCommits(id, b, n);
      },
    };
    const ctl = new ProjectManagerController({ service: svc });
    await ctl.loadCreateOptions();
    expect(ctl.getState().owners).toEqual(['me']);
    expect(ctl.getState().seeds).toEqual([]);
    ctl.focusProject('guest+A', { load: false });
    const pending = ctl.loadHistory(null);
    await ctl.loadHistory('master');
    release();
    await pending;
    expect(ctl.getState().history.start).toBe('master');

    const anon = new ProjectManagerController({ service: { ...svc, getUserId: undefined } });
    await anon.loadCreateOptions();
    expect(anon.getState().owners).toEqual([]);
  });

  it('delegates merge conflicts when onMergeConflict returns true and falls back to inline state when it returns false', async () => {
    const { ctl, events } = setup({ conflicts: true });
    await ctl.openProject('guest+Demo');
    await flush();

    // Return false -> inline conflict state populated as before
    ctl.setOnMergeConflict(() => false);
    const resInline = await ctl.mergeBranch('dev');
    expect(resInline?.status).toBe('conflict');
    expect(ctl.getState().merge).not.toBeNull();

    // Return true -> delegates and leaves inline modal closed
    ctl.setOnMergeConflict(async (ctx) => {
      expect(ctx.projectId).toBe('guest+Demo');
      expect(ctx.mine).toBe('dev');
      return true;
    });
    const resDelegated = await ctl.mergeBranch('dev');
    expect(resDelegated).toBeNull();
    expect(ctl.getState().merge).toBeNull();
    expect(events.some((e) => e.type === 'merge-conflict-delegated')).toBe(true);
  });

  it('hands the merge to config.mergeHandler when it returns true, else runs the service merge', async () => {
    const { ctl, events } = setup({});
    await ctl.openProject('guest+Demo');
    await flush();

    const seen: unknown[] = [];
    ctl.setConfig({
      mergeHandler: (ctx) => {
        seen.push(ctx);
        return true;
      },
    });
    expect(await ctl.mergeBranch('dev')).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ projectId: 'guest+Demo', from: 'dev' });
    expect(ctl.getState().merge).toBeNull();
    expect(events.some((e) => e.type === 'merge')).toBe(false);

    ctl.setConfig({ mergeHandler: () => false });
    const res = await ctl.mergeBranch('dev');
    expect(res?.status).toBe('merged');
  });

  it('runs beforeOpenProject preflight with proceed, cancel, promptChoice, redirect and openBranch', async () => {
    const svc = new InMemoryProjectService({
      now: () => NOW,
      projects: [{ name: 'Demo', branches: [{ name: 'dev' }] }],
    });
    const ctl = new ProjectManagerController({ service: svc });
    await ctl.refresh();

    // 1. Cancel via choice prompt
    ctl.setPromptChoice(async (req) => {
      expect(req.options).toHaveLength(2);
      expect(ctl.getState().busy).toBeNull();
      return null;
    });
    ctl.setConfig({
      beforeOpenProject: async ({ promptChoice }) => {
        const picked = await promptChoice({
          title: 'Sync check',
          message: 'Remote moved ahead',
          options: [
            { id: 'branch', label: 'Start branch' },
            { id: 'catchup', label: 'Catch up' },
          ],
        });
        return picked ? { action: 'proceed' } : { action: 'cancel', notice: 'Open cancelled.' };
      },
    });
    expect(await ctl.openProject('guest+Demo')).toBe(false);
    expect(ctl.getState().session.projectId).toBeNull();
    expect(ctl.getState().notice).toBe('Open cancelled.');

    // 2. Redirect branch + refresh + notice
    ctl.setConfig({
      beforeOpenProject: () => ({
        action: 'proceed',
        branchName: 'dev',
        refresh: true,
        notice: 'Switched to dev after sync.',
      }),
    });
    expect(await ctl.openProject('guest+Demo')).toBe(true);
    expect(ctl.getState().session).toMatchObject({ projectId: 'guest+Demo', branchName: 'dev' });
    expect(ctl.getState().notice).toBe('Switched to dev after sync.');

    // 3. String 'cancel' inside openBranch keeps open session intact
    ctl.setConfig({
      beforeOpenProject: () => 'cancel',
    });
    expect(await ctl.openBranch('master')).toBe(false);
    expect(ctl.getState().session.branchName).toBe('dev');

    // 4. Error in beforeOpenProject fails cleanly without throwing
    ctl.setConfig({
      beforeOpenProject: () => {
        throw new Error('Remote unreachable');
      },
    });
    expect(await ctl.openProject('guest+Demo')).toBe(false);
    expect(ctl.getState().error).toBe('Remote unreachable');
    ctl.dispose();
  });

  it('supports createFlavor validation and custom create handlers with or without service.createProject', async () => {
    const customSpy = vi.fn(async () => 'guest+CustomRepo');
    const svc = new InMemoryProjectService({ now: () => NOW });
    // Strip service.createProject to verify createFlavor.create works standalone
    const minimalSvc: ProjectServiceLike = {
      getUserId: () => svc.getUserId(),
      listProjects: () => svc.listProjects(),
      getBranches: (id) => svc.getBranches(id),
      getHistory: (id, s, n) => svc.getHistory(id, s, n),
      getCommits: (id, b, n) => svc.getCommits(id, b, n),
      selectProject: (id, b) => svc.selectProject(id, b),
    };
    const ctl = new ProjectManagerController({
      service: minimalSvc,
      config: {
        createFlavor: {
          id: 'repo-folder',
          label: 'From Repo',
          render: () => {},
          validate: (v) => (!v['folder'] ? 'Folder is required.' : null),
          create: async (req) => {
            await svc.createProject(req);
            return customSpy();
          },
        },
      },
    });
    expect(ctl.can('createProject', null)).toBe(true);
    expect(
      await ctl.createProject({
        projectName: 'CustomRepo',
        source: { kind: 'custom', flavorId: 'repo-folder', payload: {} },
      }),
    ).toBeUndefined();
    expect(ctl.getState().error).toBe('Folder is required.');

    const createdId = await ctl.createProject({
      projectName: 'CustomRepo',
      source: { kind: 'custom', flavorId: 'repo-folder', payload: { folder: 'models/drone' } },
    });
    expect(createdId).toBe('guest+CustomRepo');
    expect(customSpy).toHaveBeenCalledOnce();
    expect(ctl.getState().session.projectId).toBe('guest+CustomRepo');
    ctl.dispose();
  });

  it('tracks syncProvider status on open/close, pushes live updates, and runs manual sync actions', async () => {
    const svc = new InMemoryProjectService({ now: () => NOW, projects: [{ name: 'Demo' }] });
    let emitStatus: ((s: { state: 'synced' | 'ahead' | 'error'; summary: string } | null) => void) | null = null;
    let shouldFailGet = false;
    let nextOk = true;
    const syncCalls: Array<string | undefined> = [];
    const ctl = new ProjectManagerController({
      service: svc,
      config: {
        syncProvider: {
          getStatus: async (s) => {
            if (shouldFailGet) throw new Error('Status offline');
            return { state: 'synced', summary: `${s.branchName} clean` };
          },
          sync: async (_s, actionId) => {
            syncCalls.push(actionId);
            if (!nextOk) return { ok: false, message: 'Remote ahead; aborting push.' };
            return { ok: true, message: 'Pushed 1 commit.', refresh: true };
          },
          onStatusChange: (cb) => {
            emitStatus = cb;
            return () => {
              emitStatus = null;
            };
          },
        },
      },
    });

    // No open project -> runSync fails cleanly
    expect(await ctl.runSync('sync-up')).toBeNull();
    expect(ctl.getState().error).toBe('No project selected.');

    await ctl.openProject('guest+Demo');
    await flush();
    expect(ctl.getState().syncStatus).toEqual({ state: 'synced', summary: 'master clean' });

    emitStatus?.({ state: 'ahead', summary: '2 local changes' });
    expect(ctl.getState().syncStatus).toEqual({ state: 'ahead', summary: '2 local changes' });

    const okRes = await ctl.runSync('sync-up');
    expect(okRes?.ok).toBe(true);
    expect(syncCalls).toEqual(['sync-up']);
    expect(ctl.getState().notice).toBe('Pushed 1 commit.');

    nextOk = false;
    const failRes = await ctl.runSync('sync-up');
    expect(failRes?.ok).toBe(false);
    expect(ctl.getState().error).toBe('Remote ahead; aborting push.');

    shouldFailGet = true;
    await ctl.refreshSyncStatus();
    expect(ctl.getState().syncStatus).toEqual({ state: 'error', summary: 'Status offline' });

    await ctl.closeProject();
    expect(ctl.getState().syncStatus).toBeNull();

    // Missing syncProvider
    ctl.setConfig({});
    expect(emitStatus).toBeNull();
    await ctl.openProject('guest+Demo');
    expect(await ctl.runSync()).toBeNull();
    expect(ctl.getState().error).toBe('No sync provider configured.');
    ctl.dispose();
  });
});

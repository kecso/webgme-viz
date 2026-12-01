import { describe, expect, it } from 'vitest';
import { InMemoryProjectService, type ProjectListEvent, type ProjectRefEvent } from '../src/index.js';

const NOW = Date.parse('2026-06-01T12:00:00Z');

function demo() {
  let t = NOW;
  const svc = new InMemoryProjectService({
    userId: 'guest',
    orgs: ['acme'],
    seeds: ['EmptyProject', 'SysML'],
    now: () => (t += 1000),
    projects: [
      {
        name: 'Demo',
        info: { kind: 'Robot' },
        commits: [{ message: 'init' }, { message: 'two' }, { message: 'three' }],
        branches: [
          { name: 'dev', fromIndex: 0, commits: [{ message: 'dev work', user: 'alice' }] },
          { name: 'empty' },
        ],
        tags: [{ name: 'v1', index: 1 }, { name: 'bogus', index: 99 }],
      },
      { owner: 'acme', name: 'Lib', rights: { write: false, delete: false } },
    ],
  });
  return svc;
}

describe('@webgme-viz/project-manager: InMemoryProjectService', () => {
  it('seeds projects with a commit DAG, branches and tags and walks history', async () => {
    const svc = demo();
    expect(svc.getUserId()).toBe('guest');
    expect(await svc.listOwners()).toEqual(['guest', 'acme']);
    expect((await svc.listSeeds()).map((s) => s.name)).toEqual(['EmptyProject', 'SysML']);
    const projects = await svc.listProjects();
    expect(projects.map((p) => p.id)).toEqual(['guest+Demo', 'acme+Lib']);
    expect(projects[1]!.rights).toEqual({ read: true, write: false, delete: false });
    const branches = await svc.getBranches('guest+Demo');
    expect(branches.map((b) => b.name)).toEqual(['master', 'dev', 'empty']);
    expect(await svc.getTags('guest+Demo')).toHaveLength(1);

    const master = await svc.getHistory('guest+Demo', 'master', 10);
    expect(master.map((c) => c.message)).toEqual(['three', 'two', 'init']);
    const both = await svc.getHistory('guest+Demo', ['master', 'dev', master[0]!.id, '#missing'], 10);
    expect(both.map((c) => c.message)).toEqual(['dev work', 'three', 'two', 'init']);
    expect(both[0]!.updaters).toEqual(['alice']);
    expect(await svc.getHistory('guest+Demo', 'master', 2)).toHaveLength(2);

    const all = await svc.getCommits('guest+Demo', NOW * 2, 10);
    expect(all).toHaveLength(4);
    expect(await svc.getCommits('guest+Demo', all[1]!.id, 2)).toEqual(all.slice(1, 3));
    expect(await svc.getCommits('guest+Demo', '#nope', 2)).toEqual([]);
    await expect(svc.getBranches('guest+Missing')).rejects.toThrow(/does not exist/);
  });

  it('opens projects, branches and read-only commits and notifies session listeners', async () => {
    const svc = demo();
    const sessions: unknown[] = [];
    const off = svc.onSessionChange((s) => sessions.push(s));
    await expect(svc.selectBranch('master')).rejects.toThrow(/No project/);
    await svc.selectProject('guest+Demo', null);
    expect(svc.getSession()).toMatchObject({ projectId: 'guest+Demo', branchName: 'master', readOnly: false });
    await svc.selectBranch('dev');
    expect(svc.getSession().branchName).toBe('dev');
    await expect(svc.selectProject('guest+Demo', 'nope')).rejects.toThrow(/does not exist/);
    const [c] = await svc.getHistory('guest+Demo', 'master', 1);
    await svc.selectCommit(c!.id);
    expect(svc.getSession()).toEqual({ projectId: 'guest+Demo', branchName: null, commitHash: c!.id, readOnly: true });
    await expect(svc.selectCommit('#nope')).rejects.toThrow(/not found/);
    await svc.selectProject('acme+Lib', null);
    expect(svc.getSession().readOnly).toBe(true);
    await svc.closeProject();
    expect(svc.getSession().projectId).toBeNull();
    off();
    expect(sessions.length).toBe(5);
  });

  it('creates projects from blank, seeds, snapshots, duplicates and packages', async () => {
    const svc = demo();
    const events: ProjectListEvent[] = [];
    const unwatch = svc.watchProjects((e) => events.push(e));
    expect(await svc.createProject({ projectName: 'Blank', source: { kind: 'blank' }, projectKind: 'K' })).toBe('guest+Blank');
    expect((await svc.getHistory('guest+Blank', 'master', 5))[0]!.message).toBe('Initial commit');
    await svc.createProject({ projectName: 'Seeded', ownerId: 'acme', source: { kind: 'seed', seed: { type: 'file', name: 'SysML' } } });
    expect((await svc.getHistory('acme+Seeded', 'master', 5))[0]!.message).toBe('Seeded from SysML');
    await expect(svc.createProject({ projectName: 'X', source: { kind: 'seed', seed: { type: 'file', name: 'Nope' } } })).rejects.toThrow(/Unknown seed/);
    const [head] = await svc.getHistory('guest+Demo', 'dev', 1);
    await svc.createProject({ projectName: 'Snap', source: { kind: 'seed', seed: { type: 'db', name: 'guest+Demo', commitHash: head!.id } } });
    expect((await svc.getHistory('guest+Snap', 'master', 5))[0]!.message).toMatch(/^Seeded from guest\+Demo/);
    await svc.createProject({ projectName: 'Snap2', source: { kind: 'seed', seed: { type: 'db', name: 'guest+Demo', branchName: 'dev' } } });
    await expect(
      svc.createProject({ projectName: 'Snap3', source: { kind: 'seed', seed: { type: 'db', name: 'guest+Demo', branchName: 'zzz' } } }),
    ).rejects.toThrow(/Seed commit/);
    await svc.createProject({ projectName: 'Copy', source: { kind: 'duplicate', projectId: 'guest+Demo' } });
    expect((await svc.getBranches('guest+Copy')).map((b) => b.name)).toEqual(['master', 'dev', 'empty']);
    expect((await svc.listProjects()).find((p) => p.id === 'guest+Copy')!.info.kind).toBe('Robot');
    await svc.createProject({ projectName: 'Imp', source: { kind: 'package', blobHash: 'abcdef0123456789' } });
    expect((await svc.getHistory('guest+Imp', 'master', 1))[0]!.message).toBe('Imported package abcdef01');
    await expect(svc.createProject({ projectName: 'Demo', source: { kind: 'blank' } })).rejects.toThrow(/already exists/);
    expect(events.filter((e) => e.type === 'PROJECT_CREATED')).toHaveLength(6);
    unwatch();
  });

  it('deletes, renames, transfers and edits project info with rights enforcement', async () => {
    const svc = demo();
    await svc.selectProject('guest+Demo', 'master');
    const renamed = await svc.renameProject('guest+Demo', 'Robot');
    expect(renamed).toBe('guest+Robot');
    expect(svc.getSession().projectId).toBe('guest+Robot');
    expect(await svc.renameProject('guest+Robot', 'Robot')).toBe('guest+Robot');
    expect(await svc.transferProject('guest+Robot', 'acme')).toBe('acme+Robot');
    await expect(svc.transferProject('acme+Lib', 'guest')).rejects.toThrow(/Not authorized/);
    await svc.createProject({ projectName: 'Lib', ownerId: 'acme', source: { kind: 'blank' } }).catch(() => undefined);
    await expect(svc.renameProject('acme+Robot', 'Lib')).rejects.toThrow(/already exists/);
    await svc.updateProjectInfo('acme+Robot', { description: 'desc' });
    expect((await svc.listProjects()).find((p) => p.id === 'acme+Robot')!.info).toMatchObject({ kind: 'Robot', description: 'desc', modifier: 'guest' });
    await expect(svc.updateProjectInfo('acme+Lib', { kind: 'x' })).rejects.toThrow(/Not authorized/);
    await expect(svc.deleteProject('acme+Lib')).rejects.toThrow(/Not authorized/);
    await svc.deleteProject('acme+Robot');
    expect(svc.getSession().projectId).toBeNull();
    expect((await svc.listProjects()).map((p) => p.id)).toEqual(['acme+Lib']);
  });

  it('manages branches, tags, squash and branch resets with hash checks and watchers', async () => {
    const svc = demo();
    const refs: ProjectRefEvent[] = [];
    const unwatch = svc.watchProject('guest+Demo', (e) => refs.push(e));
    svc.watchProject('guest+Demo', () => {})();
    const [three, two, init] = await svc.getHistory('guest+Demo', 'master', 3);
    await svc.selectProject('guest+Demo', 'master');

    await svc.createBranch('guest+Demo', 'feature', two!.id);
    await expect(svc.createBranch('guest+Demo', 'feature', two!.id)).rejects.toThrow(/already exists/);
    await expect(svc.createBranch('guest+Demo', 'x', '#nope')).rejects.toThrow(/not found/);
    await expect(svc.createBranch('acme+Lib', 'x', '#nope')).rejects.toThrow(/Not authorized/);
    await expect(svc.deleteBranch('guest+Demo', 'feature', '#stale')).rejects.toThrow(/hash mismatch/);
    await expect(svc.deleteBranch('guest+Demo', 'ghost', '#x')).rejects.toThrow(/does not exist/);
    await svc.deleteBranch('guest+Demo', 'feature', two!.id);

    await svc.setBranchHash('guest+Demo', 'master', init!.id, three!.id);
    expect(svc.getSession().commitHash).toBe(init!.id);
    await expect(svc.setBranchHash('guest+Demo', 'master', two!.id, three!.id)).rejects.toThrow(/hash mismatch/);
    await expect(svc.setBranchHash('guest+Demo', 'ghost', two!.id, three!.id)).rejects.toThrow(/does not exist/);
    await expect(svc.setBranchHash('guest+Demo', 'master', '#nope', init!.id)).rejects.toThrow(/not found/);
    await svc.setBranchHash('guest+Demo', 'master', three!.id, init!.id);

    await svc.createTag('guest+Demo', 'v2', three!.id);
    await expect(svc.createTag('guest+Demo', 'v2', three!.id)).rejects.toThrow(/already exists/);
    await expect(svc.createTag('guest+Demo', 'v3', '#nope')).rejects.toThrow(/not found/);
    await svc.deleteTag('guest+Demo', 'v2');
    await expect(svc.deleteTag('guest+Demo', 'v2')).rejects.toThrow(/does not exist/);

    const sq = await svc.squashCommits('guest+Demo', init!.id, 'master', null);
    expect(sq.status).toBe('SYNCED');
    const after = await svc.getHistory('guest+Demo', 'master', 5);
    expect(after.map((c) => c.message)).toEqual(['three\ntwo', 'init']);
    await expect(svc.squashCommits('guest+Demo', after[0]!.id, 'master', 'm')).rejects.toThrow(/Nothing to squash/);
    await expect(svc.squashCommits('guest+Demo', init!.id, 'ghost', 'm')).rejects.toThrow(/does not exist/);

    const hash = svc.commit('guest+Demo', 'master', 'remote change', 'bob');
    expect(svc.getSession().commitHash).toBe(hash);
    expect(() => svc.commit('guest+Demo', 'ghost', 'x')).toThrow(/does not exist/);

    await svc.deleteBranch('guest+Demo', 'master', hash);
    expect(svc.getSession()).toMatchObject({ branchName: null, readOnly: true });
    expect(refs.map((e) => e.type)).toEqual([
      'BRANCH_CREATED',
      'BRANCH_DELETED',
      'BRANCH_HASH_UPDATED',
      'BRANCH_HASH_UPDATED',
      'TAG_CREATED',
      'TAG_DELETED',
      'BRANCH_HASH_UPDATED',
      'BRANCH_HASH_UPDATED',
      'BRANCH_DELETED',
    ]);
    unwatch();
  });

  it('merges by fast-forward, merge commit, or simulated conflicts with resolve', async () => {
    let conflicts = true;
    const svc = new InMemoryProjectService({
      now: () => NOW,
      projects: [
        {
          name: 'M',
          commits: [{ message: 'a' }, { message: 'b' }],
          branches: [
            { name: 'behind', fromIndex: 0 },
            { name: 'ahead', fromIndex: 1, commits: [{ message: 'c' }] },
            { name: 'side', fromIndex: 0, commits: [{ message: 's' }] },
          ],
        },
      ],
      mergeConflicts: (_p, mine) =>
        conflicts && mine === 'side'
          ? [{ theirs: { path: '/1/attr/name', value: 'x' }, mine: { path: '/1/attr/name', value: 'y' }, selected: 'theirs' }]
          : [],
    });
    const id = 'guest+M';
    const upToDate = await svc.merge(id, 'behind', 'master');
    expect(upToDate.finalCommitHash).toBe(upToDate.theirCommitHash);
    const ff = await svc.merge(id, 'ahead', 'master');
    expect(ff.finalCommitHash).toBe(ff.myCommitHash);
    const conflicted = await svc.merge(id, 'side', 'master');
    expect(conflicted.conflict?.items).toHaveLength(1);
    expect(conflicted.finalCommitHash).toBeUndefined();
    expect(conflicted.baseCommitHash).toBeDefined();
    const resolved = await svc.resolveMerge({ ...conflicted, conflict: { items: [{ ...conflicted.conflict!.items[0]!, selected: 'mine' }] } });
    const [mergeCommit] = await svc.getHistory(id, 'master', 1);
    expect(mergeCommit!.id).toBe(resolved.finalCommitHash);
    expect(mergeCommit!.parents).toHaveLength(2);
    expect(mergeCommit!.message).toMatch(/resolved: mine/);

    conflicts = false;
    svc.commit(id, 'side', 'more');
    const merged = await svc.merge(id, 'side', 'master');
    expect(merged.updatedBranch).toBe('master');
    await expect(svc.merge(id, 'ghost', 'master')).rejects.toThrow(/Unknown branch/);
    await expect(svc.merge(id, 'side', 'ghost')).rejects.toThrow(/does not exist/);
    await svc.selectProject(id, 'master');
    const r2 = await svc.resolveMerge({ myCommitHash: merged.myCommitHash, targetBranchName: 'master' });
    expect(r2.finalCommitHash).toBeDefined();
    await expect(svc.resolveMerge({ projectId: id, myCommitHash: '#x', targetBranchName: 'ghost' })).rejects.toThrow(/does not exist/);
  });

  it('exports projects as downloadable payloads', async () => {
    const svc = demo();
    const plain = await svc.exportProject({ projectId: 'guest+Demo', branchName: 'master' });
    expect(plain.fileName).toBe('Demo_master.webgmex');
    expect(plain.downloadUrl).toMatch(/^data:application\/json/);
    const [c] = await svc.getHistory('guest+Demo', 'master', 1);
    const withHistory = await svc.exportProject({ projectId: 'guest+Demo', commitHash: c!.id, withHistory: true, withAssets: true });
    expect(withHistory.fileName).toBe(`Demo_${c!.id.slice(1, 8)}.webgmex`);
    expect(decodeURIComponent(withHistory.downloadUrl!)).toContain('"withAssets":true');
    const fallback = await svc.exportProject({ projectId: 'guest+Demo', withHistory: true });
    expect(fallback.fileName).toBe('Demo_.webgmex');
  });
});

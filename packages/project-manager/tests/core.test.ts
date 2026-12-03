import { describe, expect, it } from 'vitest';
import {
  EMPTY_SESSION,
  PM_ICON_CLOSE,
  PM_ICON_PROJECTS,
  PM_ICON_SYNC_UP,
  buildProjectId,
  buildProjectToolbarItems,
  deriveSnapshotSeeds,
  errorMessage,
  filterProjects,
  formatProjectDisplayName,
  formatRelativeTime,
  getCommitRefLabels,
  getServiceCapabilities,
  isActionAvailable,
  layoutCommitGraph,
  mergeHasConflicts,
  nextMergeSelection,
  parseProjectId,
  refsFromRecord,
  resolveVisibleTabs,
  shortHash,
  sortProjects,
  sortRefs,
  validateProjectName,
  validateRefName,
  InMemoryProjectService,
  type CommitSummary,
  type MergeConflictItem,
  type ProjectSummary,
} from '../src/index.js';

function project(id: string, over: Partial<ProjectSummary> = {}): ProjectSummary {
  const { owner, name } = parseProjectId(id);
  return {
    id,
    owner,
    name,
    rights: { read: true, write: true, delete: true },
    info: {},
    branches: { master: '#m' },
    ...over,
  };
}

function commit(id: string, parents: string[] = [], time = 0): CommitSummary {
  return { id, rootHash: `#r${id}`, parents, updaters: ['u'], time, message: id };
}

describe('@webgme-viz/project-manager: core helpers', () => {
  it('builds, parses and formats project ids like webgme StorageUtil', () => {
    expect(buildProjectId('guest', 'Demo')).toBe('guest+Demo');
    expect(parseProjectId('org+My+Proj')).toEqual({ owner: 'org', name: 'My+Proj' });
    expect(parseProjectId('noOwner')).toEqual({ owner: '', name: 'noOwner' });
    expect(formatProjectDisplayName('guest+Demo', 'guest')).toBe('Demo');
    expect(formatProjectDisplayName('org+Demo', 'guest')).toBe('org / Demo');
    expect(formatProjectDisplayName('Demo')).toBe('Demo');
    expect(shortHash('#abcdef123456')).toBe('abcdef1');
    expect(shortHash('#abcdef123456', 3)).toBe('abc');
    expect(shortHash(null)).toBe('');
  });

  it('validates project, branch and tag names with webgme regexps', () => {
    expect(validateProjectName('')).toMatch(/required/);
    expect(validateProjectName('bad name')).toMatch(/letters/);
    expect(validateProjectName('_hidden')).toMatch(/may not start/);
    expect(validateProjectName('Demo', { ownerId: 'guest', existingIds: ['guest+Demo'] })).toMatch(/exists/);
    expect(validateProjectName('Demo', { ownerId: 'org', existingIds: ['guest+Demo'] })).toBeNull();
    expect(validateProjectName(' Demo_2 ')).toBeNull();
    expect(validateRefName('')).toBe('Branch name is required.');
    expect(validateRefName('a-b', [], 'Tag')).toMatch(/^Tag name may only/);
    expect(validateRefName('dev', ['dev'])).toMatch(/already exists/);
    expect(validateRefName('v1_0', ['dev'], 'Tag')).toBeNull();
  });

  it('filters and sorts project lists like classic ProjectsDialog', () => {
    const list = [
      project('guest+beta', { info: { kind: 'Robot', modifiedAt: '2026-01-02T00:00:00Z', createdAt: '2026-01-01T00:00:00Z', viewedAt: '2026-01-05T00:00:00Z' } }),
      project('org+Alpha', { rights: { read: true, write: false, delete: false }, info: { description: 'Shared library', modifiedAt: '2026-01-03T00:00:00Z' } }),
      project('org+hidden', { rights: { read: false, write: false, delete: false } }),
      project('guest+Gamma', { info: { kind: 'Avionics', createdAt: 'not-a-date' } }),
    ];
    expect(filterProjects(list).map((p) => p.id)).toEqual(['guest+beta', 'org+Alpha', 'guest+Gamma']);
    expect(filterProjects(list, { hideUnreadable: false })).toHaveLength(4);
    expect(filterProjects(list, { filter: 'writable' }).map((p) => p.id)).toEqual(['guest+beta', 'guest+Gamma']);
    expect(filterProjects(list, { filter: 'readOnly', hideUnreadable: false }).map((p) => p.id)).toEqual(['org+Alpha']);
    expect(filterProjects(list, { filter: 'owned', userId: 'org', hideUnreadable: false }).map((p) => p.id)).toEqual([
      'org+Alpha',
      'org+hidden',
    ]);
    expect(filterProjects(list, { query: 'robot' }).map((p) => p.id)).toEqual(['guest+beta']);
    expect(filterProjects(list, { query: 'library' }).map((p) => p.id)).toEqual(['org+Alpha']);
    expect(filterProjects(list, { query: 'GAMMA' }).map((p) => p.id)).toEqual(['guest+Gamma']);

    expect(sortProjects(list).map((p) => p.id)).toEqual(['guest+beta', 'guest+Gamma', 'org+Alpha', 'org+hidden']);
    expect(sortProjects(list, 'rights', true)[0]?.id).toBe('org+hidden');
    expect(sortProjects(list, 'name').map((p) => p.name)).toEqual(['Alpha', 'beta', 'Gamma', 'hidden']);
    expect(sortProjects(list, 'owner').map((p) => p.owner)).toEqual(['guest', 'guest', 'org', 'org']);
    expect(sortProjects(list, 'kind').map((p) => p.id)).toEqual(['org+Alpha', 'org+hidden', 'guest+Gamma', 'guest+beta']);
    expect(sortProjects(list, 'modified').map((p) => p.id).slice(0, 2)).toEqual(['org+Alpha', 'guest+beta']);
    expect(sortProjects(list, 'viewed')[0]?.id).toBe('guest+beta');
    expect(sortProjects(list, 'created')[0]?.id).toBe('guest+beta');
  });

  it('sorts refs master-first and derives db snapshot seeds per branch', () => {
    expect(sortRefs([{ name: 'zeta' }, { name: 'Alpha' }, { name: 'master' }]).map((r) => r.name)).toEqual([
      'master',
      'Alpha',
      'zeta',
    ]);
    expect(sortRefs([{ name: 'b' }, { name: 'master' }]).map((r) => r.name)).toEqual(['master', 'b']);
    expect(refsFromRecord(undefined)).toEqual([]);
    expect(refsFromRecord({ dev: '#d', master: '#m' })).toEqual([
      { name: 'master', commitHash: '#m' },
      { name: 'dev', commitHash: '#d' },
    ]);
    const seeds = deriveSnapshotSeeds(
      [
        project('guest+A', { branches: { master: '#aaaaaaaaaaaa', dev: '#bbbbbbbbbbbb' } }),
        project('org+B', { rights: { read: false, write: false, delete: false } }),
      ],
      'guest',
    );
    expect(seeds).toEqual([
      { type: 'db', name: 'guest+A', branchName: 'master', commitHash: '#aaaaaaaaaaaa', label: 'A (master aaaaaaaa)' },
      { type: 'db', name: 'guest+A', branchName: 'dev', commitHash: '#bbbbbbbbbbbb', label: 'A (dev bbbbbbbb)' },
    ]);
  });

  it('lays out commit graphs in swim lanes (ProjectRepositoryWidget algorithm)', () => {
    // newest first: m3 (master head, merge) <- m2, f2 ; f2 <- f1 <- m1 ; m2 <- m1 ; m1 <- (unloaded root)
    const commits = [
      commit('f9', ['f2']),
      commit('m3', ['m2', 'f2']),
      commit('m2', ['m1']),
      commit('f2', ['f1']),
      commit('f1', ['m1']),
      commit('m1', ['root-not-loaded']),
    ];
    const layout = layoutCommitGraph(commits, { mainBranch: { name: 'master', commitHash: 'm3' } });
    const laneOf = (id: string) => layout.rows.find((r) => r.commit.id === id)!.lane;
    expect(laneOf('m3')).toBe(0);
    expect(laneOf('f9')).toBe(1);
    expect(laneOf('m2')).toBe(0);
    expect(laneOf('f2')).toBe(1);
    expect(laneOf('f1')).toBe(1);
    expect(laneOf('m1')).toBe(0);
    expect(layout.laneCount).toBe(2);
    expect(layout.edges).toContainEqual({ fromIndex: 1, toIndex: 3, fromLane: 0, toLane: 1 });
    expect(layout.edges).toContainEqual({ fromIndex: 5, toIndex: null, fromLane: 0, toLane: 0 });

    const noMain = layoutCommitGraph([commit('b', ['a']), commit('c', ['a']), commit('a')]);
    expect(noMain.rows.map((r) => r.lane)).toEqual([0, 1, 0]);
    expect(noMain.edges.filter((e) => e.toIndex === null)).toHaveLength(0);
    expect(layoutCommitGraph([]).laneCount).toBe(0);
  });

  it('decorates commits with refs and rotates merge selections like MergeDialog', () => {
    expect(
      getCommitRefLabels('#1', [{ name: 'master', commitHash: '#1' }, { name: 'dev', commitHash: '#2' }], [
        { name: 'v1', commitHash: '#1' },
      ]),
    ).toEqual({ branches: ['master'], tags: ['v1'] });
    const item: MergeConflictItem = {
      theirs: { path: '/a/attr/name', value: 'x' },
      mine: { path: '/a/attr/name', value: 'y' },
      selected: 'theirs',
    };
    expect(nextMergeSelection(item)).toBe('mine');
    expect(nextMergeSelection({ ...item, selected: 'mine' })).toBe('theirs');
    expect(nextMergeSelection({ ...item, selected: 'mine', other: { path: 'p', value: 1 } })).toBe('other');
    expect(nextMergeSelection({ ...item, selected: 'other' })).toBe('theirs');
    expect(mergeHasConflicts(null)).toBe(false);
    expect(mergeHasConflicts({ conflict: { items: [] } })).toBe(false);
    expect(mergeHasConflicts({ conflict: { items: [item] } })).toBe(true);
  });

  it('formats relative times, error messages and visible tabs', () => {
    const now = Date.parse('2026-06-01T12:00:00Z');
    expect(formatRelativeTime(now - 5_000, now)).toBe('just now');
    expect(formatRelativeTime(now + 5_000, now)).toBe('just now');
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(formatRelativeTime(now - 3 * 3600_000, now)).toBe('3 h ago');
    expect(formatRelativeTime(now - 3 * 86400_000, now)).toBe('3 d ago');
    expect(formatRelativeTime(Date.parse('2026-01-15T00:00:00Z'), now)).toBe('2026-01-15');
    expect(formatRelativeTime(Date.now() - 1000)).toBe('just now');
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('plain')).toBe('plain');
    expect(errorMessage({ message: 'obj' })).toBe('obj');
    expect(errorMessage(42)).toBe('42');
    expect(resolveVisibleTabs()).toEqual(['projects', 'branches', 'history']);
    expect(resolveVisibleTabs({ tabs: ['history', 'projects'] })).toEqual(['projects', 'history']);
    expect(resolveVisibleTabs({ tabs: [], hiddenTabs: ['branches'] })).toEqual(['projects', 'history']);
  });

  it('derives capabilities from implemented service methods and gates actions by config and rights', () => {
    const none = getServiceCapabilities(null);
    expect(Object.values(none).every((v) => v === false)).toBe(true);
    const caps = getServiceCapabilities(new InMemoryProjectService());
    expect(caps.openProject && caps.renameBranch && caps.mergeBranch && caps.tags && caps.seeds && caps.watch).toBe(true);
    const ro = { read: true, write: false, delete: false };
    expect(isActionAvailable('createBranch', { capabilities: caps })).toBe(true);
    expect(isActionAvailable('createBranch', { capabilities: caps, rights: ro })).toBe(false);
    expect(isActionAvailable('deleteProject', { capabilities: caps, rights: { read: true, write: true, delete: false } })).toBe(false);
    expect(isActionAvailable('viewCommit', { capabilities: caps, rights: ro })).toBe(true);
    expect(isActionAvailable('openProject', { capabilities: caps, rights: { read: false, write: false, delete: false } })).toBe(false);
    expect(isActionAvailable('createProject', { capabilities: caps, rights: ro })).toBe(true);
    expect(isActionAvailable('squashCommits', { capabilities: caps, config: { hiddenActions: ['squashCommits'] } })).toBe(false);
    expect(isActionAvailable('createProject', { capabilities: none })).toBe(false);
    expect(caps.closeProject).toBe(true);
    expect(none.closeProject).toBe(false);
    expect(
      isActionAvailable('createProject', {
        capabilities: none,
        config: {
          createFlavor: {
            id: 'git',
            label: 'Git',
            render: () => {},
            create: async () => 'guest+New',
          },
        },
      }),
    ).toBe(true);
  });

  it('builds project manager, sync-up and close toolbar items with icons and change signatures', () => {
    const noop = () => {};
    const closed = buildProjectToolbarItems({
      session: EMPTY_SESSION,
      userId: 'alice',
      busy: null,
      canCloseProject: true,
      hasSyncProvider: true,
      syncStatus: null,
      syncUpButton: true,
      closeButton: true,
      showIcons: true,
      onOpenManager: noop,
      onSyncUp: noop,
      onCloseProject: noop,
    });
    expect(closed.items).toHaveLength(3);
    expect(closed.items[0]).toMatchObject({
      id: 'global:project-manager',
      label: 'Projects',
      icon: PM_ICON_PROJECTS,
      displayMode: 'icon-text',
    });
    expect(closed.items[1]).toMatchObject({
      id: 'project:sync-up',
      icon: PM_ICON_SYNC_UP,
      displayMode: 'icon-only',
      disabled: true,
    });
    expect(closed.items[2]).toMatchObject({
      id: 'project:close',
      icon: PM_ICON_CLOSE,
      displayMode: 'icon-only',
      disabled: true,
    });

    const open = buildProjectToolbarItems({
      session: { projectId: 'alice+Drone', branchName: 'main', commitHash: '#1234567', readOnly: false },
      userId: 'alice',
      busy: null,
      canCloseProject: true,
      hasSyncProvider: true,
      syncStatus: { state: 'ahead', summary: '1 local commit', badgeText: '1', canSyncUp: true },
      syncUpButton: true,
      closeButton: true,
      showIcons: true,
      onOpenManager: noop,
      onSyncUp: noop,
      onCloseProject: noop,
    });
    expect(open.signature).not.toBe(closed.signature);
    expect(open.items[0]?.label).toBe('Drone · main');
    expect(open.items[1]).toMatchObject({
      id: 'project:sync-up',
      disabled: false,
      badgeText: '1',
      title: 'Sync Up: commit and push to bound remote (1 local commit)',
    });
    expect(open.items[2]).toMatchObject({ id: 'project:close', disabled: false });
  });
});

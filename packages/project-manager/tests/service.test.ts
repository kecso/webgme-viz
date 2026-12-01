import { describe, expect, it, vi } from 'vitest';
import {
  createClientProjectService,
  getServiceCapabilities,
  isWebGmeStorageClient,
  normalizeCommitObject,
  normalizeProjectRecord,
  type WebGmeStorageClientLike,
  type WebGmeStorageEventHandler,
} from '../src/index.js';

type Cb = (err: unknown, result?: unknown) => void;

/** Callback-style fake of the classic webgme-engine browser Client storage API. */
function makeClassicClient(overrides: Partial<WebGmeStorageClientLike> = {}) {
  const calls: Array<[string, ...unknown[]]> = [];
  const listeners = new Map<string, Set<(c: unknown, d: unknown) => void>>();
  let dbWatcher: WebGmeStorageEventHandler | null = null;
  let projectWatcher: WebGmeStorageEventHandler | null = null;
  const state = { projectId: 'guest+Demo' as string | null, branch: 'master' as string | null, commit: '#c2' };
  const ok = (name: string, result?: unknown) =>
    (...args: unknown[]) => {
      calls.push([name, ...args.slice(0, -1)]);
      (args[args.length - 1] as Cb)(null, result);
    };
  const client: WebGmeStorageClientLike = {
    getUserId: () => 'guest',
    getActiveProjectId: () => state.projectId,
    getActiveBranchName: () => state.branch,
    getActiveCommitHash: () => state.commit,
    isProjectReadOnly: () => false,
    isCommitReadOnly: () => state.branch === null,
    getProjectObject: () => ({
      projectId: 'guest+Demo',
      setBranchHash: ok('project.setBranchHash'),
    }),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeEventListener: (ev, fn) => listeners.get(ev)?.delete(fn),
    getProjects: ok('getProjects', [
      {
        _id: 'guest+Demo',
        owner: 'guest',
        name: 'Demo',
        rights: { read: true, write: true, delete: true },
        info: { kind: 'Robot', createdAt: '2026-01-01T00:00:00Z', viewer: 42 },
        branches: { master: '#c2' },
      },
      { _id: 'org+Lib' },
    ]),
    getBranches: ok('getBranches', { dev: '#c1', master: '#c2' }),
    getTags: ok('getTags', { v1: '#c1' }),
    getHistory: ok('getHistory', [
      { _id: '#c2', root: '#r2', parents: ['#c1'], updater: ['guest'], time: 2, message: 'two' },
      { _id: '#c1', parents: [''], updater: 'admin', time: 1 },
    ]),
    getCommits: ok('getCommits', [{ _id: '#c2' }]),
    selectProject: ok('selectProject'),
    selectBranch: ok('selectBranch'),
    selectCommit: ok('selectCommit'),
    closeProject: ok('closeProject'),
    seedProject: ok('seedProject', { projectId: 'guest+New' }),
    duplicateProject: ok('duplicateProject', 'guest+Copy'),
    importProjectFromFile: ok('importProjectFromFile', { projectId: 'guest+Imported' }),
    deleteProject: ok('deleteProject'),
    renameProject: ok('renameProject', 'guest+Renamed'),
    transferProject: ok('transferProject', ''),
    exportProjectToFile: ok('exportProjectToFile', { fileName: 'Demo.webgmex', hash: 'abc' }),
    createBranch: ok('createBranch'),
    deleteBranch: ok('deleteBranch'),
    createTag: ok('createTag'),
    deleteTag: ok('deleteTag'),
    squashCommits: ok('squashCommits', { status: 'SYNCED', hash: '#sq' }),
    autoMerge: ok('autoMerge', { finalCommitHash: '#mg' }),
    resolve: ok('resolve', { finalCommitHash: '#rs' }),
    watchDatabase: (h) => {
      dbWatcher = h;
    },
    unwatchDatabase: () => {
      dbWatcher = null;
    },
    watchProject: (_id, h) => {
      projectWatcher = h;
    },
    unwatchProject: () => {
      projectWatcher = null;
    },
    ...overrides,
  };
  return {
    client,
    calls,
    state,
    fire: (ev: string) => listeners.get(ev)?.forEach((fn) => fn(client, null)),
    dbEvent: (data: Record<string, unknown>) => dbWatcher?.(null, data),
    projectEvent: (data: Record<string, unknown>) => projectWatcher?.(null, data),
    watching: () => ({ db: dbWatcher !== null, project: projectWatcher !== null }),
  };
}

function okResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body };
}

describe('@webgme-viz/project-manager: classic WebGME client adapter', () => {
  it('normalizes raw project records and commit objects', () => {
    expect(normalizeProjectRecord({ _id: 'org+Lib' })).toEqual({
      id: 'org+Lib',
      owner: 'org',
      name: 'Lib',
      rights: { read: true, write: false, delete: false },
      info: {
        kind: undefined,
        description: undefined,
        createdAt: undefined,
        modifiedAt: undefined,
        viewedAt: undefined,
        creator: undefined,
        modifier: undefined,
        viewer: undefined,
      },
      branches: {},
    });
    expect(normalizeCommitObject({ _id: '#x', updater: 'a' }).updaters).toEqual(['a']);
    expect(normalizeCommitObject({ _id: '#x' })).toEqual({
      id: '#x',
      rootHash: '',
      parents: [],
      updaters: [],
      time: 0,
      message: '',
    });
    expect(isWebGmeStorageClient({ getProjects: () => {} })).toBe(true);
    expect(isWebGmeStorageClient({})).toBe(false);
    expect(isWebGmeStorageClient(null)).toBe(false);
  });

  it('maps listing, session, selection and event APIs onto promises', async () => {
    const fake = makeClassicClient();
    const svc = createClientProjectService(fake.client, { restBaseUrl: false });
    const projects = await svc.listProjects();
    expect(projects.map((p) => p.id)).toEqual(['guest+Demo', 'org+Lib']);
    expect(projects[0]!.info.kind).toBe('Robot');
    expect(projects[0]!.info.viewer).toBeUndefined();
    expect(fake.calls[0]).toEqual(['getProjects', { rights: true, info: true, branches: true }]);
    expect((await svc.getBranches('guest+Demo')).map((b) => b.name)).toEqual(['master', 'dev']);
    expect(await svc.getTags!('guest+Demo')).toEqual([{ name: 'v1', commitHash: '#c1' }]);
    const history = await svc.getHistory('guest+Demo', 'master', 10);
    expect(history[1]).toMatchObject({ id: '#c1', parents: [], updaters: ['admin'] });
    expect(await svc.getCommits('guest+Demo', 99, 5)).toHaveLength(1);
    expect(svc.getUserId!()).toBe('guest');
    expect(svc.getSession!()).toEqual({ projectId: 'guest+Demo', branchName: 'master', commitHash: '#c2', readOnly: false });

    await svc.selectProject!('guest+Demo', null);
    await svc.selectBranch!('dev');
    await svc.selectCommit!('#c1');
    await svc.closeProject!();
    expect(fake.calls.slice(-4).map((c) => c[0])).toEqual(['selectProject', 'selectBranch', 'selectCommit', 'closeProject']);
    expect(fake.calls.find((c) => c[0] === 'selectBranch')).toEqual(['selectBranch', 'dev', null]);

    const sessions: unknown[] = [];
    const off = svc.onSessionChange!((s) => sessions.push(s));
    fake.state.branch = null;
    fake.fire('BRANCH_CHANGED');
    expect(sessions[0]).toMatchObject({ branchName: null, readOnly: true });
    off();
    fake.fire('PROJECT_OPENED');
    expect(sessions).toHaveLength(1);
    fake.state.projectId = null;
    expect(svc.getSession!()).toEqual({ projectId: null, branchName: null, commitHash: null, readOnly: false });

    const projectEvents: unknown[] = [];
    const unwatchDb = svc.watchProjects!((e) => projectEvents.push(e));
    fake.dbEvent({ etype: 'PROJECT_CREATED', projectId: 'guest+X' });
    fake.dbEvent({ etype: 'SOMETHING_ELSE' });
    expect(projectEvents).toEqual([{ type: 'PROJECT_CREATED', projectId: 'guest+X' }]);
    unwatchDb();
    const refEvents: unknown[] = [];
    const unwatchProject = svc.watchProject!('guest+Demo', (e) => refEvents.push(e));
    fake.projectEvent({ etype: 'BRANCH_HASH_UPDATED', branchName: 'master', newHash: '#c3', oldHash: '#c2' });
    fake.projectEvent({ etype: 'BRANCH_CREATED', projectId: 'guest+Demo', branchName: 5 });
    fake.projectEvent({ etype: 'IGNORED' });
    expect(refEvents).toEqual([
      { type: 'BRANCH_HASH_UPDATED', projectId: 'guest+Demo', branchName: 'master', tagName: undefined, newHash: '#c3', oldHash: '#c2' },
      { type: 'BRANCH_CREATED', projectId: 'guest+Demo', branchName: undefined, tagName: undefined, newHash: undefined, oldHash: undefined },
    ]);
    unwatchProject();
    expect(fake.watching()).toEqual({ db: false, project: false });
  });

  it('creates projects from blank, seeds, duplicates and packages with webgme parameters', async () => {
    const fake = makeClassicClient();
    const svc = createClientProjectService(fake.client, { restBaseUrl: false, blankSeedName: 'Blank' });
    expect(await svc.createProject!({ projectName: 'New', source: { kind: 'blank' }, projectKind: 'Robot' })).toBe('guest+New');
    expect(fake.calls.at(-1)).toEqual([
      'seedProject',
      { type: 'file', projectName: 'New', seedName: 'Blank', seedBranch: 'master', seedCommit: null, ownerId: 'guest', kind: 'Robot' },
    ]);
    await svc.createProject!({
      projectName: 'Snap',
      ownerId: 'org',
      source: { kind: 'seed', seed: { type: 'db', name: 'guest+Demo', branchName: 'dev', commitHash: '#c1' } },
    });
    expect(fake.calls.at(-1)?.[1]).toMatchObject({ type: 'db', seedName: 'guest+Demo', seedBranch: 'dev', seedCommit: '#c1', ownerId: 'org' });
    expect(await svc.createProject!({ projectName: 'Copy', source: { kind: 'duplicate', projectId: 'guest+Demo' } })).toBe('guest+Copy');
    expect(fake.calls.at(-1)).toEqual(['duplicateProject', 'guest+Demo', 'Copy', 'guest']);
    expect(await svc.createProject!({ projectName: 'Imp', source: { kind: 'package', blobHash: 'b'.repeat(40), withHistory: true } })).toBe(
      'guest+Imported',
    );
    expect(fake.calls.at(-1)).toEqual(['importProjectFromFile', 'Imp', 'master', 'b'.repeat(40), 'guest', '', true]);

    const strId = makeClassicClient({ importProjectFromFile: (_n, _b, _h, _o, _u, _w, cb) => cb(null, 'guest+Str') });
    expect(
      await createClientProjectService(strId.client, { restBaseUrl: false }).createProject!({
        projectName: 'Str',
        source: { kind: 'package', blobHash: 'x' },
      }),
    ).toBe('guest+Str');

    const noId = makeClassicClient({ seedProject: (_p, cb) => cb(null, {}) });
    await expect(
      createClientProjectService(noId.client, { restBaseUrl: false }).createProject!({ projectName: 'X', source: { kind: 'blank' } }),
    ).rejects.toThrow(/project id/);

    const onlySeed = createClientProjectService(
      { getProjects: () => {}, seedProject: (_p, cb) => cb(null, { projectId: 'p' }) },
      { restBaseUrl: false },
    );
    await expect(onlySeed.createProject!({ projectName: 'D', source: { kind: 'duplicate', projectId: 'p' } })).rejects.toThrow(/Duplicating/);
    await expect(onlySeed.createProject!({ projectName: 'P', source: { kind: 'package', blobHash: 'h' } })).rejects.toThrow(/Importing/);
    const onlyDup = createClientProjectService({ duplicateProject: (_a, _b, _c, cb) => cb(null, 'x') }, { restBaseUrl: false });
    await expect(onlyDup.createProject!({ projectName: 'B', source: { kind: 'blank' } })).rejects.toThrow(/Seeding/);
  });

  it('maps project, ref, squash, merge and export operations and surfaces callback errors', async () => {
    const fake = makeClassicClient();
    const svc = createClientProjectService(fake.client, { restBaseUrl: false });
    await svc.deleteProject!('guest+Demo');
    expect(await svc.renameProject!('guest+Demo', 'Renamed')).toBe('guest+Renamed');
    expect(await svc.transferProject!('guest+Demo', 'org')).toBe('guest+Demo');
    await svc.createBranch!('guest+Demo', 'b', '#c1');
    await svc.deleteBranch!('guest+Demo', 'b', '#c1');
    await svc.createTag!('guest+Demo', 't', '#c1');
    await svc.deleteTag!('guest+Demo', 't');
    await svc.setBranchHash!('guest+Demo', 'master', '#c1', '#c2');
    expect(fake.calls.at(-1)).toEqual(['project.setBranchHash', 'master', '#c1', '#c2']);
    await expect(svc.setBranchHash!('org+Other', 'master', '#a', '#b')).rejects.toThrow(/project to be open/);
    expect(await svc.squashCommits!('guest+Demo', '#c1', 'master', null)).toEqual({ status: 'SYNCED', hash: '#sq' });
    expect(await svc.merge!('guest+Demo', 'dev', 'master')).toEqual({ finalCommitHash: '#mg' });
    expect(await svc.resolveMerge!({ finalCommitHash: '#x' })).toEqual({ finalCommitHash: '#rs' });
    expect(await svc.exportProject!({ projectId: 'guest+Demo', branchName: 'master', withAssets: true })).toEqual({
      fileName: 'Demo.webgmex',
      hash: 'abc',
      downloadUrl: 'rest/blob/download/abc',
    });
    expect(fake.calls.at(-1)).toEqual(['exportProjectToFile', 'guest+Demo', 'master', null, true, false]);
    expect(svc.updateProjectInfo).toBeUndefined();

    const empty = makeClassicClient({
      squashCommits: (_a, _b, _c, _d, cb) => cb(null),
      exportProjectToFile: (_a, _b, _c, _d, _e, cb) => cb(null, {}),
      renameProject: (_a, _b, cb) => cb(null, ''),
    });
    const svc2 = createClientProjectService(empty.client, { restBaseUrl: false, blobDownloadUrl: (h) => `/blob/${h}` });
    expect(await svc2.squashCommits!('p', 'c', 'b', 'm')).toEqual({});
    expect(await svc2.exportProject!({ projectId: 'p', commitHash: '#c' })).toEqual({ fileName: undefined, hash: undefined, downloadUrl: undefined });
    expect(await svc2.renameProject!('p', 'n')).toBe('p');

    const failing = makeClassicClient({ deleteBranch: (_a, _b, _c, cb) => cb('hash mismatch'), deleteTag: (_a, _b, cb) => cb(new Error('nope')) });
    const svc3 = createClientProjectService(failing.client, { restBaseUrl: false });
    await expect(svc3.deleteBranch!('p', 'b', '#x')).rejects.toThrow('hash mismatch');
    await expect(svc3.deleteTag!('p', 't')).rejects.toThrow('nope');
  });

  it('uses the webgme REST API for project info, seeds, owners and out-of-project branch reset', async () => {
    const fetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (url === 'srv/api/seeds') return okResponse(['EmptyProject', 'SysML']);
      if (url === 'srv/api/user') return okResponse({ _id: 'guest', orgs: ['acme'] });
      if (init?.method === 'PATCH') return okResponse(null, url.includes('fail') ? 500 : 204);
      return okResponse(null, 404);
    });
    const fake = makeClassicClient({ getProjectObject: () => null });
    const svc = createClientProjectService(fake.client, { restBaseUrl: 'srv/api/', fetch });
    expect(await svc.listSeeds!()).toEqual([
      { type: 'file', name: 'EmptyProject', label: 'EmptyProject' },
      { type: 'file', name: 'SysML', label: 'SysML' },
    ]);
    expect(await svc.listOwners!()).toEqual(['guest', 'acme']);
    await svc.updateProjectInfo!('guest+Demo', { kind: 'K', description: 'D' });
    expect(fetch).toHaveBeenCalledWith('srv/api/projects/guest/Demo', expect.objectContaining({ method: 'PATCH', body: '{"kind":"K","description":"D"}' }));
    await svc.setBranchHash!('org+Lib', 'dev', '#new', '#old');
    expect(fetch).toHaveBeenLastCalledWith(
      'srv/api/projects/org/Lib/branches/dev',
      expect.objectContaining({ body: '{"oldHash":"#old","newHash":"#new"}' }),
    );
    await expect(svc.updateProjectInfo!('guest+fail', {})).rejects.toThrow(/status 500/);

    const broken = vi.fn(async () => {
      throw new Error('offline');
    });
    const svc2 = createClientProjectService(makeClassicClient().client, { fetch: broken });
    expect(await svc2.listSeeds!()).toEqual([]);
    expect(await svc2.listOwners!()).toEqual(['guest']);
    const weird = createClientProjectService(makeClassicClient().client, { fetch: async () => okResponse({ notAnArray: true }) });
    expect(await weird.listSeeds!()).toEqual([]);
    expect(await weird.listOwners!()).toEqual(['guest']);

    const configured = createClientProjectService(makeClassicClient({ getUserId: () => null }).client, {
      restBaseUrl: false,
      seeds: ['A'],
      owners: ['x', 'y'],
    });
    expect((await configured.listSeeds!()).map((s) => s.name)).toEqual(['A']);
    expect(await configured.listOwners!()).toEqual(['x', 'y']);
    const anon = createClientProjectService(makeClassicClient({ getUserId: () => null }).client, { restBaseUrl: false });
    expect(await anon.listOwners!()).toEqual([]);
    expect(anon.listSeeds).toBeUndefined();
  });

  it('omits unsupported operations so capabilities reflect the client', async () => {
    const minimal = createClientProjectService({ getUserId: () => undefined }, { restBaseUrl: false });
    expect(await minimal.listProjects()).toEqual([]);
    expect(await minimal.getBranches('p')).toEqual([]);
    expect(await minimal.getHistory('p', 'master', 1)).toEqual([]);
    expect(await minimal.getCommits('p', 1, 1)).toEqual([]);
    expect(minimal.getUserId!()).toBeNull();
    expect(minimal.getSession!()).toEqual({ projectId: null, branchName: null, commitHash: null, readOnly: false });
    const caps = getServiceCapabilities(minimal);
    expect(caps.openProject || caps.createProject || caps.tags || caps.watch || caps.resetBranch).toBe(false);

    const nullish = createClientProjectService(
      {
        getProjects: (_o, cb) => cb(null, undefined),
        getHistory: (_a, _b, _c, cb) => cb(null, undefined),
        getCommits: (_a, _b, _c, cb) => cb(null, undefined),
        getTags: (_a, cb) => cb(null, undefined),
        getActiveProjectId: () => 'p',
      },
      { restBaseUrl: false },
    );
    expect(await nullish.listProjects()).toEqual([]);
    expect(await nullish.getHistory('p', 'm', 1)).toEqual([]);
    expect(await nullish.getCommits('p', 1, 1)).toEqual([]);
    expect(await nullish.getTags!('p')).toEqual([]);
    expect(nullish.getSession!()).toEqual({ projectId: 'p', branchName: null, commitHash: null, readOnly: false });
  });
});

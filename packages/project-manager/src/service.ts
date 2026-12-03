import type { GmeClientLike } from '@webgme-viz/visualizer';
import {
  EMPTY_SESSION,
  parseProjectId,
  refsFromRecord,
  sortRefs,
  type CommitSummary,
  type CreateProjectRequest,
  type ExportProjectRequest,
  type ExportResult,
  type MergeResult,
  type ProjectListEvent,
  type ProjectRefEvent,
  type ProjectServiceLike,
  type ProjectSession,
  type ProjectSummary,
  type SeedDescriptor,
  type SquashResult,
  type TagSummary,
} from './core.js';

type Cb<T = unknown> = (err: unknown, result?: T) => void;

/** Raw project record returned by classic `client.getProjects({ rights, info, branches })`. */
export interface WebGmeProjectRecord {
  readonly _id: string;
  readonly owner?: string;
  readonly name?: string;
  readonly rights?: { read?: boolean; write?: boolean; delete?: boolean };
  readonly info?: Record<string, unknown>;
  readonly branches?: Record<string, string>;
}

/** Raw commit object (`getHistory` / `getCommits`). */
export interface WebGmeCommitObject {
  readonly _id: string;
  readonly root?: string;
  readonly parents?: readonly string[];
  readonly updater?: readonly string[] | string;
  readonly time?: number;
  readonly message?: string;
}

export type WebGmeStorageEventHandler = (storage: unknown, data: Record<string, unknown>) => void;

/**
 * Structural subset of the classic `webgme-engine` browser `Client` storage API
 * (`client.js` + `gmeServerRequests.js`). Every method is optional; the adapter
 * only exposes what the given client implements.
 */
export interface WebGmeStorageClientLike extends Partial<GmeClientLike> {
  getUserId?(): string | null | undefined;
  getActiveProjectId?(): string | null;
  getActiveBranchName?(): string | null;
  getActiveCommitHash?(): string | null;
  getProjectObject?(): {
    readonly projectId?: string;
    setBranchHash?(branchName: string, newHash: string, oldHash: string, cb: Cb): void;
  } | null;
  addEventListener?(event: string, handler: (client: unknown, data: unknown) => void): void;
  removeEventListener?(event: string, handler: (client: unknown, data: unknown) => void): void;

  getProjects?(options: Record<string, unknown>, cb: Cb<WebGmeProjectRecord[]>): void;
  getBranches?(projectId: string, cb: Cb<Record<string, string>>): void;
  getTags?(projectId: string, cb: Cb<Record<string, string>>): void;
  getHistory?(projectId: string, start: string | readonly string[], count: number, cb: Cb<WebGmeCommitObject[]>): void;
  getCommits?(projectId: string, before: number | string, count: number, cb: Cb<WebGmeCommitObject[]>): void;

  selectProject?(projectId: string, branchName: string | null | undefined, cb: Cb): void;
  selectBranch?(branchName: string, handler: unknown, cb: Cb): void;
  selectCommit?(commitHash: string, cb: Cb): void;
  closeProject?(cb: Cb): void;

  seedProject?(parameters: Record<string, unknown>, cb: Cb<{ projectId?: string } | string>): void;
  duplicateProject?(projectId: string, projectName: string, ownerId: string | undefined, cb: Cb<string>): void;
  importProjectFromFile?(
    projectName: string,
    branchName: string,
    blobHash: string,
    ownerId: string | undefined,
    url: string,
    withHistory: boolean,
    cb: Cb<string | { projectId?: string }>,
  ): void;
  deleteProject?(projectId: string, cb: Cb): void;
  renameProject?(projectId: string, newName: string, cb: Cb<string>): void;
  transferProject?(projectId: string, newOwnerId: string, cb: Cb<string>): void;
  exportProjectToFile?(
    projectId: string,
    branchName: string | null | undefined,
    commitHash: string | null | undefined,
    withAssets: boolean,
    withHistory: boolean,
    cb: Cb<{ fileName?: string; hash?: string }>,
  ): void;

  createBranch?(projectId: string, branchName: string, newHash: string, cb: Cb): void;
  deleteBranch?(projectId: string, branchName: string, oldHash: string, cb: Cb): void;
  createTag?(projectId: string, tagName: string, commitHash: string, cb: Cb): void;
  deleteTag?(projectId: string, tagName: string, cb: Cb): void;
  squashCommits?(projectId: string, fromCommit: string, toCommitOrBranch: string, msg: string | null, cb: Cb<SquashResult>): void;

  autoMerge?(projectId: string, mine: string, theirs: string, cb: Cb<MergeResult>): void;
  resolve?(mergeResult: MergeResult, cb: Cb<MergeResult>): void;

  watchDatabase?(handler: WebGmeStorageEventHandler, cb?: Cb): void;
  unwatchDatabase?(handler: WebGmeStorageEventHandler, cb?: Cb): void;
  watchProject?(projectId: string, handler: WebGmeStorageEventHandler, cb?: Cb): void;
  unwatchProject?(projectId: string, handler: WebGmeStorageEventHandler, cb?: Cb): void;
}

type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; credentials?: 'include' | 'same-origin' },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface ClientProjectServiceOptions {
  /**
   * Base URL of the webgme REST router (default `'api'`), used for project info
   * PATCH, branch-hash reset outside the open project, `GET seeds` and `GET user`
   * (owners/orgs). Pass `false` to disable REST entirely.
   */
  readonly restBaseUrl?: string | false;
  /** Custom fetch (default `globalThis.fetch`) */
  readonly fetch?: FetchLike;
  /** File seed names; overrides `GET <rest>/seeds` */
  readonly seeds?: readonly string[];
  /** File seed used for "blank" projects (default `'EmptyProject'`, webgme's default seed) */
  readonly blankSeedName?: string;
  /** Owner ids (user + orgs); overrides `GET <rest>/user` */
  readonly owners?: readonly string[];
  /** Builds the download URL of an exported blob (default `rest/blob/download/<hash>`) */
  readonly blobDownloadUrl?: (hash: string) => string;
}

function call<T>(invoke: (cb: Cb<T>) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    invoke((err, result) => {
      if (err) reject(err instanceof Error ? err : new Error(String(err)));
      else resolve(result as T);
    });
  });
}

export function normalizeProjectRecord(record: WebGmeProjectRecord): ProjectSummary {
  const parsed = parseProjectId(record._id);
  const info = (record.info ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof info[k] === 'string' ? (info[k] as string) : undefined);
  return {
    id: record._id,
    owner: record.owner ?? parsed.owner,
    name: record.name ?? parsed.name,
    rights: {
      read: record.rights?.read ?? true,
      write: record.rights?.write ?? false,
      delete: record.rights?.delete ?? false,
    },
    info: {
      kind: str('kind'),
      description: str('description'),
      createdAt: str('createdAt'),
      modifiedAt: str('modifiedAt'),
      viewedAt: str('viewedAt'),
      creator: str('creator'),
      modifier: str('modifier'),
      viewer: str('viewer'),
    },
    branches: { ...(record.branches ?? {}) },
  };
}

export function normalizeCommitObject(raw: WebGmeCommitObject): CommitSummary {
  const updater = raw.updater;
  return {
    id: raw._id,
    rootHash: raw.root ?? '',
    parents: [...(raw.parents ?? [])].filter((p) => Boolean(p)),
    updaters: Array.isArray(updater) ? [...updater] : updater ? [String(updater)] : [],
    time: raw.time ?? 0,
    message: raw.message ?? '',
  };
}

const SESSION_EVENTS = ['PROJECT_OPENED', 'PROJECT_CLOSED', 'BRANCH_CHANGED'] as const;
const REF_EVENTS = new Set([
  'BRANCH_CREATED',
  'BRANCH_DELETED',
  'BRANCH_HASH_UPDATED',
  'TAG_CREATED',
  'TAG_DELETED',
]);

/**
 * Adapts a classic `webgme-engine` browser `Client` (or anything structurally
 * compatible) to the promise-based `ProjectServiceLike` used by
 * `<gme-project-manager>`. Methods missing on the client are omitted so the UI
 * hides the matching actions.
 */
export function createClientProjectService(
  client: WebGmeStorageClientLike,
  options: ClientProjectServiceOptions = {},
): ProjectServiceLike {
  const c = client;
  const rest = options.restBaseUrl === false ? null : (options.restBaseUrl ?? 'api').replace(/\/$/, '');
  const fetchFn: FetchLike | undefined =
    options.fetch ?? (globalThis as { fetch?: FetchLike }).fetch?.bind(globalThis);
  const restEnabled = Boolean(rest !== null && fetchFn);
  const blobUrl = options.blobDownloadUrl ?? ((hash: string) => `rest/blob/download/${hash}`);

  const request = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const res = await fetchFn!(`${rest}/${path}`, {
      method,
      credentials: 'include',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`${method} ${path} failed with status ${res.status}`);
    return res.status === 204 ? null : res.json().catch(() => null);
  };
  const projectPath = (projectId: string) => {
    const { owner, name } = parseProjectId(projectId);
    return `projects/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  };

  const getSession = (): ProjectSession => {
    const projectId = c.getActiveProjectId?.() ?? null;
    if (!projectId) return EMPTY_SESSION;
    return {
      projectId,
      branchName: c.getActiveBranchName?.() ?? null,
      commitHash: c.getActiveCommitHash?.() ?? null,
      readOnly: Boolean(c.isProjectReadOnly?.() || c.isCommitReadOnly?.()),
    };
  };

  const service: ProjectServiceLike = {
    async listProjects() {
      if (!c.getProjects) return [];
      const list = await call<WebGmeProjectRecord[]>((cb) =>
        c.getProjects!({ rights: true, info: true, branches: true }, cb),
      );
      return (list ?? []).map(normalizeProjectRecord);
    },
    async getBranches(projectId) {
      if (!c.getBranches) return [];
      return refsFromRecord(await call<Record<string, string>>((cb) => c.getBranches!(projectId, cb)));
    },
    async getHistory(projectId, start, count) {
      if (!c.getHistory) return [];
      const list = await call<WebGmeCommitObject[]>((cb) => c.getHistory!(projectId, start, count, cb));
      return (list ?? []).map(normalizeCommitObject);
    },
    async getCommits(projectId, before, count) {
      if (!c.getCommits) return [];
      const list = await call<WebGmeCommitObject[]>((cb) => c.getCommits!(projectId, before, count, cb));
      return (list ?? []).map(normalizeCommitObject);
    },
    getUserId: () => c.getUserId?.() ?? null,
    getSession,
  };

  if (c.getTags) {
    service.getTags = async (projectId) =>
      sortRefs(
        Object.entries(await call<Record<string, string>>((cb) => c.getTags!(projectId, cb)) ?? {}).map(
          ([name, commitHash]): TagSummary => ({ name, commitHash }),
        ),
      );
  }

  if (c.addEventListener) {
    service.onSessionChange = (listener) => {
      const handler = () => listener(getSession());
      for (const ev of SESSION_EVENTS) c.addEventListener!(ev, handler);
      return () => {
        for (const ev of SESSION_EVENTS) c.removeEventListener?.(ev, handler);
      };
    };
  }

  if (c.selectProject) {
    service.selectProject = (projectId, branchName) =>
      call((cb) => c.selectProject!(projectId, branchName, cb)).then(() => undefined);
  }
  if (c.selectBranch) {
    service.selectBranch = (branchName) =>
      call((cb) => c.selectBranch!(branchName, null, cb)).then(() => undefined);
  }
  if (c.selectCommit) {
    service.selectCommit = (hash) => call((cb) => c.selectCommit!(hash, cb)).then(() => undefined);
  }
  if (c.closeProject) {
    service.closeProject = () => call((cb) => c.closeProject!(cb)).then(() => undefined);
  }

  if (options.seeds || restEnabled) {
    service.listSeeds = async () => {
      let names: readonly string[] = options.seeds ?? [];
      if (!options.seeds) {
        try {
          const res = await request('GET', 'seeds');
          names = Array.isArray(res) ? res.map(String) : [];
        } catch {
          names = [];
        }
      }
      return names.map((name): SeedDescriptor => ({ type: 'file', name, label: name }));
    };
  }

  service.listOwners = async () => {
    const userId = c.getUserId?.() ?? null;
    if (options.owners) return [...options.owners];
    if (restEnabled) {
      try {
        const user = (await request('GET', 'user')) as { _id?: string; orgs?: string[] } | null;
        if (user?._id) return [user._id, ...(user.orgs ?? [])];
      } catch {
        // fall back to the client's user id
      }
    }
    return userId ? [userId] : [];
  };

  if (c.seedProject || c.duplicateProject || c.importProjectFromFile) {
    service.createProject = async (req: CreateProjectRequest) => {
      const ownerId = req.ownerId ?? c.getUserId?.() ?? undefined;
      const src = req.source;
      const extractId = (res: unknown): string => {
        if (typeof res === 'string') return res;
        const id = (res as { projectId?: string } | null)?.projectId;
        if (!id) throw new Error('Server did not return the new project id.');
        return id;
      };
      if (src.kind === 'duplicate') {
        if (!c.duplicateProject) throw new Error('Duplicating projects is not supported by this client.');
        return extractId(
          await call<string>((cb) => c.duplicateProject!(src.projectId, req.projectName, ownerId, cb)),
        );
      }
      if (src.kind === 'package') {
        if (!c.importProjectFromFile) throw new Error('Importing project packages is not supported by this client.');
        return extractId(
          await call((cb) =>
            c.importProjectFromFile!(
              req.projectName,
              'master',
              src.blobHash,
              ownerId,
              '',
              src.withHistory === true,
              cb,
            ),
          ),
        );
      }
      if (src.kind === 'custom') {
        throw new Error(
          'Custom project source requires createFlavor.create or a custom ProjectServiceLike.createProject implementation.',
        );
      }
      if (!c.seedProject) throw new Error('Seeding projects is not supported by this client.');
      const seed =
        src.kind === 'seed'
          ? src.seed
          : ({ type: 'file', name: options.blankSeedName ?? 'EmptyProject' } satisfies SeedDescriptor);
      const params: Record<string, unknown> = {
        type: seed.type,
        projectName: req.projectName,
        seedName: seed.name,
        seedBranch: seed.branchName ?? 'master',
        seedCommit: seed.commitHash ?? null,
        ownerId,
      };
      if (req.projectKind) params['kind'] = req.projectKind;
      return extractId(await call((cb) => c.seedProject!(params, cb)));
    };
  }

  if (c.deleteProject) {
    service.deleteProject = (id) => call((cb) => c.deleteProject!(id, cb)).then(() => undefined);
  }
  if (c.renameProject) {
    service.renameProject = async (id, newName) =>
      (await call<string>((cb) => c.renameProject!(id, newName, cb))) || id;
  }
  if (c.transferProject) {
    service.transferProject = async (id, newOwner) =>
      (await call<string>((cb) => c.transferProject!(id, newOwner, cb))) || id;
  }
  if (restEnabled) {
    service.updateProjectInfo = async (id, info) => {
      await request('PATCH', projectPath(id), info);
    };
  }
  if (c.exportProjectToFile) {
    service.exportProject = async (req: ExportProjectRequest): Promise<ExportResult> => {
      const res = await call<{ fileName?: string; hash?: string }>((cb) =>
        c.exportProjectToFile!(
          req.projectId,
          req.branchName ?? null,
          req.commitHash ?? null,
          req.withAssets === true,
          req.withHistory === true,
          cb,
        ),
      );
      return {
        fileName: res?.fileName,
        hash: res?.hash,
        downloadUrl: res?.hash ? blobUrl(res.hash) : undefined,
      };
    };
  }

  if (c.createBranch) {
    service.createBranch = (id, name, hash) =>
      call((cb) => c.createBranch!(id, name, hash, cb)).then(() => undefined);
  }
  if (c.deleteBranch) {
    service.deleteBranch = (id, name, oldHash) =>
      call((cb) => c.deleteBranch!(id, name, oldHash, cb)).then(() => undefined);
  }
  if (c.getProjectObject || restEnabled) {
    service.setBranchHash = async (id, name, newHash, oldHash) => {
      const project = c.getProjectObject?.();
      if (project?.setBranchHash && (project.projectId === undefined || project.projectId === id)) {
        await call((cb) => project.setBranchHash!(name, newHash, oldHash, cb));
        return;
      }
      if (!restEnabled) throw new Error('Resetting a branch requires the project to be open.');
      await request('PATCH', `${projectPath(id)}/branches/${encodeURIComponent(name)}`, {
        oldHash,
        newHash,
      });
    };
  }
  if (c.createTag) {
    service.createTag = (id, name, hash) =>
      call((cb) => c.createTag!(id, name, hash, cb)).then(() => undefined);
  }
  if (c.deleteTag) {
    service.deleteTag = (id, name) => call((cb) => c.deleteTag!(id, name, cb)).then(() => undefined);
  }
  if (c.squashCommits) {
    service.squashCommits = async (id, from, branch, msg) =>
      (await call<SquashResult>((cb) => c.squashCommits!(id, from, branch, msg, cb))) ?? {};
  }
  if (c.autoMerge) {
    service.merge = (id, mine, theirs) => call<MergeResult>((cb) => c.autoMerge!(id, mine, theirs, cb));
  }
  if (c.resolve) {
    service.resolveMerge = (result) => call<MergeResult>((cb) => c.resolve!(result, cb));
  }

  if (c.watchDatabase) {
    service.watchProjects = (handler) => {
      const h: WebGmeStorageEventHandler = (_s, data) => {
        const type = String(data?.['etype'] ?? '');
        if (type === 'PROJECT_CREATED' || type === 'PROJECT_DELETED') {
          handler({ type, projectId: String(data['projectId'] ?? '') } satisfies ProjectListEvent);
        }
      };
      c.watchDatabase!(h);
      return () => c.unwatchDatabase?.(h);
    };
  }
  if (c.watchProject) {
    service.watchProject = (projectId, handler) => {
      const h: WebGmeStorageEventHandler = (_s, data) => {
        const type = String(data?.['etype'] ?? '');
        if (!REF_EVENTS.has(type)) return;
        const str = (k: string) => (typeof data[k] === 'string' ? (data[k] as string) : undefined);
        handler({
          type: type as ProjectRefEvent['type'],
          projectId: str('projectId') ?? projectId,
          branchName: str('branchName'),
          tagName: str('tagName'),
          newHash: str('newHash'),
          oldHash: str('oldHash'),
        });
      };
      c.watchProject!(projectId, h);
      return () => c.unwatchProject?.(projectId, h);
    };
  }

  return service;
}

/** True when the client exposes the classic storage API (`getProjects`). */
export function isWebGmeStorageClient(client: unknown): client is WebGmeStorageClientLike {
  return Boolean(client && typeof (client as WebGmeStorageClientLike).getProjects === 'function');
}

import {
  EMPTY_SESSION,
  buildProjectId,
  parseProjectId,
  sortRefs,
  type BranchSummary,
  type CommitSummary,
  type CreateProjectRequest,
  type ExportProjectRequest,
  type ExportResult,
  type MergeConflictItem,
  type MergeResult,
  type ProjectInfoData,
  type ProjectListEvent,
  type ProjectRefEvent,
  type ProjectRights,
  type ProjectServiceLike,
  type ProjectSession,
  type ProjectSummary,
  type SeedDescriptor,
  type SquashResult,
  type TagSummary,
} from './core.js';

interface StoredProject {
  owner: string;
  name: string;
  rights: ProjectRights;
  info: ProjectInfoData;
  branches: Map<string, string>;
  tags: Map<string, string>;
  commits: Map<string, CommitSummary>;
}

export interface InMemoryCommitSpec {
  readonly message: string;
  readonly user?: string;
  /** Minutes since the previous commit (default `10`) */
  readonly gapMinutes?: number;
}

export interface InMemoryProjectSpec {
  readonly owner?: string;
  readonly name: string;
  readonly rights?: Partial<ProjectRights>;
  readonly info?: ProjectInfoData;
  /** Linear commits on `master` (oldest first); defaults to a single initial commit */
  readonly commits?: readonly InMemoryCommitSpec[];
  /** Extra branches forked from master `commits[fromIndex]`, each with its own commits */
  readonly branches?: ReadonlyArray<{
    readonly name: string;
    readonly fromIndex?: number;
    readonly commits?: readonly InMemoryCommitSpec[];
  }>;
  /** Tags on master `commits[index]` */
  readonly tags?: ReadonlyArray<{ readonly name: string; readonly index: number }>;
}

export interface InMemoryProjectServiceOptions {
  readonly userId?: string;
  readonly orgs?: readonly string[];
  readonly seeds?: readonly string[];
  readonly projects?: readonly InMemoryProjectSpec[];
  /** Clock used for commit/audit timestamps (default `Date.now`) */
  readonly now?: () => number;
  /** Return conflicts to simulate a non-trivial merge (default: no conflicts) */
  readonly mergeConflicts?: (projectId: string, mine: string, theirs: string) => MergeConflictItem[];
}

/**
 * Fully in-memory `ProjectServiceLike` with a real commit DAG, branches, tags,
 * rights, seeding, merge (with optional simulated conflicts), squash and
 * watchers. Intended for demos, prototyping and tests — not a persistence layer.
 */
export class InMemoryProjectService implements ProjectServiceLike {
  private readonly projects = new Map<string, StoredProject>();
  private readonly userId: string;
  private readonly orgs: readonly string[];
  private readonly seeds: readonly string[];
  private readonly now: () => number;
  private readonly mergeConflicts?: InMemoryProjectServiceOptions['mergeConflicts'];
  private session: ProjectSession = EMPTY_SESSION;
  private hashSeed = 0x2f6b1d;
  private clock: number;
  private readonly sessionListeners = new Set<(s: ProjectSession) => void>();
  private readonly projectWatchers = new Set<(e: ProjectListEvent) => void>();
  private readonly refWatchers = new Map<string, Set<(e: ProjectRefEvent) => void>>();

  constructor(options: InMemoryProjectServiceOptions = {}) {
    this.userId = options.userId ?? 'guest';
    this.orgs = options.orgs ?? [];
    this.seeds = options.seeds ?? ['EmptyProject'];
    this.now = options.now ?? (() => Date.now());
    this.mergeConflicts = options.mergeConflicts;
    this.clock = this.now() - 30 * 24 * 3600 * 1000;
    for (const spec of options.projects ?? []) this.addProject(spec);
  }

  /** Seeds a project from a declarative spec; returns its id. */
  addProject(spec: InMemoryProjectSpec): string {
    const owner = spec.owner ?? this.userId;
    const id = buildProjectId(owner, spec.name);
    const stamp = new Date(this.clock).toISOString();
    const project: StoredProject = {
      owner,
      name: spec.name,
      rights: { read: true, write: true, delete: true, ...spec.rights },
      info: { createdAt: stamp, modifiedAt: stamp, viewedAt: stamp, creator: owner, ...spec.info },
      branches: new Map(),
      tags: new Map(),
      commits: new Map(),
    };
    this.projects.set(id, project);
    const masterSpecs = spec.commits && spec.commits.length > 0 ? spec.commits : [{ message: 'Initial commit' }];
    const masterHashes: string[] = [];
    let head: string | null = null;
    for (const cs of masterSpecs) {
      head = this.addCommit(project, head ? [head] : [], cs);
      masterHashes.push(head);
    }
    project.branches.set('master', head!);
    for (const b of spec.branches ?? []) {
      let bHead = masterHashes[Math.min(b.fromIndex ?? masterHashes.length - 1, masterHashes.length - 1)]!;
      for (const cs of b.commits ?? []) bHead = this.addCommit(project, [bHead], cs);
      project.branches.set(b.name, bHead);
    }
    for (const t of spec.tags ?? []) {
      const hash = masterHashes[t.index];
      if (hash) project.tags.set(t.name, hash);
    }
    return id;
  }

  /** Appends a commit to a branch (simulates another user's save); returns the new hash. */
  commit(projectId: string, branchName: string, message: string, user?: string): string {
    const p = this.require(projectId);
    const oldHash = p.branches.get(branchName);
    if (!oldHash) throw new Error(`Branch "${branchName}" does not exist.`);
    const hash = this.addCommit(p, [oldHash], { message, user, gapMinutes: 0 });
    this.moveBranch(projectId, p, branchName, hash, oldHash);
    return hash;
  }

  getUserId(): string {
    return this.userId;
  }

  getSession(): ProjectSession {
    return this.session;
  }

  onSessionChange(listener: (session: ProjectSession) => void): () => void {
    this.sessionListeners.add(listener);
    return () => {
      this.sessionListeners.delete(listener);
    };
  }

  async listProjects(): Promise<ProjectSummary[]> {
    return Array.from(this.projects.entries()).map(([id, p]) => this.summarize(id, p));
  }

  async listSeeds(): Promise<SeedDescriptor[]> {
    return this.seeds.map((name) => ({ type: 'file', name, label: name }));
  }

  async listOwners(): Promise<string[]> {
    return [this.userId, ...this.orgs];
  }

  async getBranches(projectId: string): Promise<BranchSummary[]> {
    const p = this.require(projectId);
    return sortRefs(Array.from(p.branches, ([name, commitHash]) => ({ name, commitHash })));
  }

  async getTags(projectId: string): Promise<TagSummary[]> {
    const p = this.require(projectId);
    return sortRefs(Array.from(p.tags, ([name, commitHash]) => ({ name, commitHash })));
  }

  async getHistory(projectId: string, start: string | readonly string[], count: number): Promise<CommitSummary[]> {
    const p = this.require(projectId);
    const starts = (Array.isArray(start) ? start : [start]) as readonly string[];
    const seen = new Set<string>();
    const frontier: CommitSummary[] = [];
    for (const s of starts) {
      const hash = p.branches.get(s) ?? s;
      const c = p.commits.get(hash);
      if (c && !seen.has(c.id)) {
        seen.add(c.id);
        frontier.push(c);
      }
    }
    const out: CommitSummary[] = [];
    while (frontier.length > 0 && out.length < count) {
      frontier.sort((a, b) => b.time - a.time);
      const next = frontier.shift()!;
      out.push(next);
      for (const parentId of next.parents) {
        const parent = p.commits.get(parentId);
        if (parent && !seen.has(parentId)) {
          seen.add(parentId);
          frontier.push(parent);
        }
      }
    }
    return out;
  }

  async getCommits(projectId: string, before: number | string, count: number): Promise<CommitSummary[]> {
    const p = this.require(projectId);
    const all = Array.from(p.commits.values()).sort((a, b) => b.time - a.time);
    if (typeof before === 'string') {
      const idx = all.findIndex((c) => c.id === before);
      return idx === -1 ? [] : all.slice(idx, idx + count);
    }
    return all.filter((c) => c.time < before).slice(0, count);
  }

  async selectProject(projectId: string, branchName: string | null): Promise<void> {
    const p = this.require(projectId);
    const branch = branchName ?? (p.branches.has('master') ? 'master' : (p.branches.keys().next().value ?? null));
    if (branch !== null && !p.branches.has(branch)) throw new Error(`Branch "${branch}" does not exist.`);
    p.info = { ...p.info, viewedAt: new Date(this.now()).toISOString(), viewer: this.userId };
    this.setSession({
      projectId,
      branchName: branch,
      commitHash: branch ? p.branches.get(branch)! : null,
      readOnly: !p.rights.write,
    });
  }

  async selectBranch(branchName: string): Promise<void> {
    const projectId = this.requireActive();
    await this.selectProject(projectId, branchName);
  }

  async selectCommit(commitHash: string): Promise<void> {
    const projectId = this.requireActive();
    const p = this.require(projectId);
    if (!p.commits.has(commitHash)) throw new Error(`Commit ${commitHash} not found.`);
    this.setSession({ projectId, branchName: null, commitHash, readOnly: true });
  }

  async closeProject(): Promise<void> {
    this.setSession(EMPTY_SESSION);
  }

  async createProject(req: CreateProjectRequest): Promise<string> {
    const owner = req.ownerId ?? this.userId;
    const id = buildProjectId(owner, req.projectName);
    if (this.projects.has(id)) throw new Error(`Project ${id} already exists.`);
    const src = req.source;
    let sourceProject: StoredProject | null = null;
    let sourceHash: string | null = null;
    let message = 'Initial commit';
    if (src.kind === 'duplicate') {
      sourceProject = this.require(src.projectId);
    } else if (src.kind === 'seed' && src.seed.type === 'db') {
      const seedProject = this.require(src.seed.name);
      sourceHash = src.seed.commitHash ?? seedProject.branches.get(src.seed.branchName ?? 'master') ?? null;
      if (!sourceHash || !seedProject.commits.has(sourceHash)) throw new Error('Seed commit not found.');
      message = `Seeded from ${src.seed.name} ${sourceHash.slice(0, 8)}`;
    } else if (src.kind === 'seed') {
      if (!this.seeds.includes(src.seed.name)) throw new Error(`Unknown seed "${src.seed.name}".`);
      message = `Seeded from ${src.seed.name}`;
    } else if (src.kind === 'package') {
      message = `Imported package ${src.blobHash.slice(0, 8)}`;
    } else if (src.kind === 'custom') {
      message = `Initial commit (${src.flavorId})`;
    }

    const stamp = new Date(this.now()).toISOString();
    const project: StoredProject = {
      owner,
      name: req.projectName,
      rights: { read: true, write: true, delete: true },
      info: {
        kind: req.projectKind,
        createdAt: stamp,
        modifiedAt: stamp,
        viewedAt: stamp,
        creator: this.userId,
      },
      branches: new Map(),
      tags: new Map(),
      commits: new Map(),
    };
    if (sourceProject) {
      project.info = { ...project.info, kind: req.projectKind ?? sourceProject.info.kind };
      project.commits = new Map(sourceProject.commits);
      project.branches = new Map(sourceProject.branches);
      project.tags = new Map(sourceProject.tags);
    } else {
      project.branches.set('master', this.addCommit(project, [], { message, gapMinutes: 0 }));
    }
    this.projects.set(id, project);
    this.emitProjects({ type: 'PROJECT_CREATED', projectId: id });
    return id;
  }

  async deleteProject(projectId: string): Promise<void> {
    const p = this.require(projectId);
    if (!p.rights.delete) throw new Error('Not authorized to delete project.');
    this.projects.delete(projectId);
    if (this.session.projectId === projectId) this.setSession(EMPTY_SESSION);
    this.emitProjects({ type: 'PROJECT_DELETED', projectId });
  }

  async renameProject(projectId: string, newName: string): Promise<string> {
    return this.moveProject(projectId, parseProjectId(projectId).owner, newName);
  }

  async transferProject(projectId: string, newOwnerId: string): Promise<string> {
    return this.moveProject(projectId, newOwnerId, parseProjectId(projectId).name);
  }

  async updateProjectInfo(projectId: string, info: { kind?: string; description?: string }): Promise<void> {
    const p = this.require(projectId);
    if (!p.rights.write) throw new Error('Not authorized to modify project.');
    p.info = { ...p.info, ...info, modifiedAt: new Date(this.now()).toISOString(), modifier: this.userId };
  }

  async exportProject(req: ExportProjectRequest): Promise<ExportResult> {
    const p = this.require(req.projectId);
    const commitHash = req.commitHash ?? (req.branchName ? p.branches.get(req.branchName) : undefined);
    const history = req.withHistory
      ? await this.getHistory(req.projectId, commitHash ?? 'master', Number.MAX_SAFE_INTEGER)
      : [];
    const payload = {
      projectId: req.projectId,
      branchName: req.branchName ?? null,
      commitHash: commitHash ?? null,
      withAssets: Boolean(req.withAssets),
      commits: history.map((c) => ({ id: c.id, message: c.message })),
    };
    const fileName = `${p.name}_${req.branchName ?? (commitHash ?? '').slice(1, 8)}.webgmex`;
    return {
      fileName,
      hash: this.nextHash().slice(1),
      downloadUrl: `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(payload))}`,
    };
  }

  async createBranch(projectId: string, branchName: string, commitHash: string): Promise<void> {
    const p = this.requireWritable(projectId);
    if (p.branches.has(branchName)) throw new Error(`Branch "${branchName}" already exists.`);
    if (!p.commits.has(commitHash)) throw new Error(`Commit ${commitHash} not found.`);
    p.branches.set(branchName, commitHash);
    this.emitRefs(projectId, { type: 'BRANCH_CREATED', projectId, branchName, newHash: commitHash, oldHash: '' });
  }

  async deleteBranch(projectId: string, branchName: string, oldHash: string): Promise<void> {
    const p = this.requireWritable(projectId);
    const current = p.branches.get(branchName);
    if (!current) throw new Error(`Branch "${branchName}" does not exist.`);
    if (current !== oldHash) throw new Error('Branch has moved since it was listed (hash mismatch).');
    p.branches.delete(branchName);
    if (this.session.projectId === projectId && this.session.branchName === branchName) {
      this.setSession({ ...this.session, branchName: null, readOnly: true });
    }
    this.emitRefs(projectId, { type: 'BRANCH_DELETED', projectId, branchName, newHash: '', oldHash });
  }

  async setBranchHash(projectId: string, branchName: string, newHash: string, oldHash: string): Promise<void> {
    const p = this.requireWritable(projectId);
    const current = p.branches.get(branchName);
    if (!current) throw new Error(`Branch "${branchName}" does not exist.`);
    if (current !== oldHash) throw new Error('Branch has moved since it was listed (hash mismatch).');
    if (!p.commits.has(newHash)) throw new Error(`Commit ${newHash} not found.`);
    this.moveBranch(projectId, p, branchName, newHash, oldHash);
  }

  async createTag(projectId: string, tagName: string, commitHash: string): Promise<void> {
    const p = this.requireWritable(projectId);
    if (p.tags.has(tagName)) throw new Error(`Tag "${tagName}" already exists.`);
    if (!p.commits.has(commitHash)) throw new Error(`Commit ${commitHash} not found.`);
    p.tags.set(tagName, commitHash);
    this.emitRefs(projectId, { type: 'TAG_CREATED', projectId, tagName, newHash: commitHash });
  }

  async deleteTag(projectId: string, tagName: string): Promise<void> {
    const p = this.requireWritable(projectId);
    if (!p.tags.delete(tagName)) throw new Error(`Tag "${tagName}" does not exist.`);
    this.emitRefs(projectId, { type: 'TAG_DELETED', projectId, tagName });
  }

  async squashCommits(
    projectId: string,
    fromCommit: string,
    branchName: string,
    message: string | null,
  ): Promise<SquashResult> {
    const p = this.requireWritable(projectId);
    const head = p.branches.get(branchName);
    if (!head) throw new Error(`Branch "${branchName}" does not exist.`);
    const history = await this.getHistory(projectId, branchName, Number.MAX_SAFE_INTEGER);
    const idx = history.findIndex((c) => c.id === fromCommit);
    if (idx <= 0) throw new Error('Nothing to squash above the selected commit.');
    const squashed = history.slice(0, idx);
    const hash = this.addCommit(p, [fromCommit], {
      message: message ?? squashed.map((c) => c.message).join('\n'),
      gapMinutes: 0,
    });
    this.moveBranch(projectId, p, branchName, hash, head);
    return { status: 'SYNCED', hash };
  }

  async merge(projectId: string, mine: string, theirs: string): Promise<MergeResult> {
    const p = this.requireWritable(projectId);
    const myHash = p.branches.get(mine) ?? mine;
    const theirHash = p.branches.get(theirs);
    if (!p.commits.has(myHash)) throw new Error(`Unknown branch or commit "${mine}".`);
    if (!theirHash) throw new Error(`Target branch "${theirs}" does not exist.`);
    const base: MergeResult = {
      projectId,
      myCommitHash: myHash,
      theirCommitHash: theirHash,
      baseCommitHash: this.commonAncestor(p, myHash, theirHash) ?? undefined,
      targetBranchName: theirs,
    };
    if (this.isAncestor(p, myHash, theirHash)) {
      return { ...base, finalCommitHash: theirHash, updatedBranch: theirs };
    }
    if (this.isAncestor(p, theirHash, myHash)) {
      this.moveBranch(projectId, p, theirs, myHash, theirHash);
      return { ...base, finalCommitHash: myHash, updatedBranch: theirs };
    }
    const conflicts = this.mergeConflicts?.(projectId, mine, theirs) ?? [];
    if (conflicts.length > 0) {
      return { ...base, conflict: { items: conflicts.map((c) => ({ ...c })) } };
    }
    return this.finishMerge(projectId, p, base, `Merge ${mine} into ${theirs}`);
  }

  async resolveMerge(result: MergeResult): Promise<MergeResult> {
    const projectId = result.projectId ?? this.requireActive();
    const p = this.requireWritable(projectId);
    const choices = (result.conflict?.items ?? []).map((i) => i.selected).join(',');
    return this.finishMerge(
      projectId,
      p,
      { ...result, conflict: undefined },
      `Merge ${result.myCommitHash?.slice(0, 8)} into ${result.targetBranchName} (resolved: ${choices || 'none'})`,
    );
  }

  watchProjects(handler: (event: ProjectListEvent) => void): () => void {
    this.projectWatchers.add(handler);
    return () => {
      this.projectWatchers.delete(handler);
    };
  }

  watchProject(projectId: string, handler: (event: ProjectRefEvent) => void): () => void {
    let set = this.refWatchers.get(projectId);
    if (!set) {
      set = new Set();
      this.refWatchers.set(projectId, set);
    }
    set.add(handler);
    return () => {
      set!.delete(handler);
    };
  }

  private finishMerge(projectId: string, p: StoredProject, base: MergeResult, message: string): MergeResult {
    const target = base.targetBranchName!;
    const head = p.branches.get(target);
    if (!head) throw new Error(`Target branch "${target}" does not exist.`);
    const hash = this.addCommit(p, [head, base.myCommitHash!], { message, gapMinutes: 0 });
    this.moveBranch(projectId, p, target, hash, head);
    return { ...base, finalCommitHash: hash, updatedBranch: target };
  }

  private moveProject(projectId: string, owner: string, name: string): string {
    const p = this.require(projectId);
    if (!p.rights.delete) throw new Error('Not authorized to move project.');
    const newId = buildProjectId(owner, name);
    if (newId === projectId) return projectId;
    if (this.projects.has(newId)) throw new Error(`Project ${newId} already exists.`);
    this.projects.delete(projectId);
    p.owner = owner;
    p.name = name;
    this.projects.set(newId, p);
    this.emitProjects({ type: 'PROJECT_DELETED', projectId });
    this.emitProjects({ type: 'PROJECT_CREATED', projectId: newId });
    if (this.session.projectId === projectId) this.setSession({ ...this.session, projectId: newId });
    return newId;
  }

  private moveBranch(projectId: string, p: StoredProject, branchName: string, newHash: string, oldHash: string): void {
    p.branches.set(branchName, newHash);
    p.info = { ...p.info, modifiedAt: new Date(this.now()).toISOString(), modifier: this.userId };
    if (this.session.projectId === projectId && this.session.branchName === branchName) {
      this.setSession({ ...this.session, commitHash: newHash });
    }
    this.emitRefs(projectId, { type: 'BRANCH_HASH_UPDATED', projectId, branchName, newHash, oldHash });
  }

  private isAncestor(p: StoredProject, ancestor: string, of: string): boolean {
    const stack = [of];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (id === ancestor) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(p.commits.get(id)?.parents ?? []));
    }
    return false;
  }

  private commonAncestor(p: StoredProject, a: string, b: string): string | null {
    const ancestorsOfA = new Set<string>();
    const stack = [a];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (ancestorsOfA.has(id)) continue;
      ancestorsOfA.add(id);
      stack.push(...(p.commits.get(id)?.parents ?? []));
    }
    const queue = [b];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (ancestorsOfA.has(id)) return id;
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...(p.commits.get(id)?.parents ?? []));
    }
    return null;
  }

  private addCommit(p: StoredProject, parents: string[], spec: InMemoryCommitSpec): string {
    this.clock =
      spec.gapMinutes === 0
        ? Math.max(this.clock + 1, this.now())
        : this.clock + (spec.gapMinutes ?? 10) * 60_000;
    const id = this.nextHash();
    p.commits.set(id, {
      id,
      rootHash: this.nextHash(),
      parents: [...parents],
      updaters: [spec.user ?? this.userId],
      time: this.clock,
      message: spec.message,
    });
    return id;
  }

  private nextHash(): string {
    let out = '#';
    while (out.length < 41) {
      this.hashSeed = (Math.imul(this.hashSeed, 1103515245) + 12345) >>> 0;
      out += (this.hashSeed >>> 8).toString(16).padStart(6, '0');
    }
    return out.slice(0, 41);
  }

  private summarize(id: string, p: StoredProject): ProjectSummary {
    return {
      id,
      owner: p.owner,
      name: p.name,
      rights: { ...p.rights },
      info: { ...p.info },
      branches: Object.fromEntries(p.branches),
    };
  }

  private setSession(session: ProjectSession): void {
    this.session = session;
    for (const l of this.sessionListeners) l(session);
  }

  private emitProjects(event: ProjectListEvent): void {
    for (const h of this.projectWatchers) h(event);
  }

  private emitRefs(projectId: string, event: ProjectRefEvent): void {
    for (const h of this.refWatchers.get(projectId) ?? []) h(event);
  }

  private require(projectId: string): StoredProject {
    const p = this.projects.get(projectId);
    if (!p) throw new Error(`Project ${projectId} does not exist.`);
    return p;
  }

  private requireWritable(projectId: string): StoredProject {
    const p = this.require(projectId);
    if (!p.rights.write) throw new Error('Not authorized to modify project.');
    return p;
  }

  private requireActive(): string {
    if (!this.session.projectId) throw new Error('No project is open.');
    return this.session.projectId;
  }
}

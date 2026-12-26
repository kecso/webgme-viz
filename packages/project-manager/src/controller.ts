import {
  EMPTY_SESSION,
  deriveSnapshotSeeds,
  errorMessage,
  getServiceCapabilities,
  isActionAvailable,
  mergeHasConflicts,
  nextMergeSelection,
  shortHash,
  validateProjectName,
  validateRefName,
  type BranchSummary,
  type CommitSummary,
  type CreateProjectRequest,
  type ExportProjectRequest,
  type ExportResult,
  type MergeResult,
  type MergeSelection,
  type PreOpenPromptRequest,
  type PreOpenPromptResult,
  type ProjectManagerActionId,
  type ProjectManagerConfig,
  type ProjectRights,
  type ProjectServiceCapabilities,
  type ProjectServiceLike,
  type ProjectSession,
  type ProjectSummary,
  type ProjectSyncResult,
  type ProjectSyncStatus,
  type SeedDescriptor,
  type TagSummary,
  type UpdateProjectRequest,
} from './core.js';

export interface ProjectHistoryState {
  /** Branch whose history is shown (`getHistory`), or `null` for all commits (`getCommits`) */
  readonly start: string | null;
  readonly commits: readonly CommitSummary[];
  readonly hasMore: boolean;
  readonly loading: boolean;
}

export type ProjectMergeStatus = 'running' | 'conflict' | 'merged' | 'error';

export interface ProjectMergeState {
  /** Branch (or commit) being merged in */
  readonly mine: string;
  /** Target branch */
  readonly theirs: string;
  readonly status: ProjectMergeStatus;
  readonly result: MergeResult | null;
  readonly error?: string;
}

export interface ProjectManagerState {
  readonly capabilities: ProjectServiceCapabilities;
  readonly userId: string | null;
  readonly session: ProjectSession;
  readonly projects: readonly ProjectSummary[];
  readonly projectsLoaded: boolean;
  readonly seeds: readonly SeedDescriptor[];
  readonly owners: readonly string[];
  /** Project whose branches, tags and history are shown (defaults to the open project) */
  readonly focusedProjectId: string | null;
  readonly branches: readonly BranchSummary[];
  readonly tags: readonly TagSummary[];
  readonly history: ProjectHistoryState;
  readonly merge: ProjectMergeState | null;
  readonly syncStatus: ProjectSyncStatus | null;
  /** Label of the running user operation, if any */
  readonly busy: string | null;
  readonly error: string | null;
  readonly notice: string | null;
}

export type ProjectRefChange =
  | 'branch-created'
  | 'branch-deleted'
  | 'branch-renamed'
  | 'branch-reset'
  | 'tag-created'
  | 'tag-deleted'
  | 'squashed';

export type ProjectManagerEvent =
  | { readonly type: 'session'; readonly session: ProjectSession; readonly source: 'user' | 'service' }
  | {
      readonly type: 'project';
      readonly change: 'created' | 'deleted' | 'updated';
      readonly projectId: string;
      readonly newProjectId?: string;
    }
  | {
      readonly type: 'ref';
      readonly change: ProjectRefChange;
      readonly projectId: string;
      readonly name: string;
      readonly commitHash?: string;
      readonly newName?: string;
    }
  | { readonly type: 'merge'; readonly projectId: string; readonly result: MergeResult }
  | {
      readonly type: 'merge-conflict-delegated';
      readonly projectId: string;
      readonly mine: string;
      readonly theirs: string;
      readonly result: MergeResult;
    }
  | { readonly type: 'export'; readonly projectId: string; readonly result: ExportResult }
  | { readonly type: 'sync'; readonly projectId: string; readonly actionId?: string; readonly result: ProjectSyncResult };

export type PromptChoiceDelegate = (request: PreOpenPromptRequest) => Promise<PreOpenPromptResult | null>;

export interface MergeConflictDelegateContext {
  readonly projectId: string;
  readonly mine: string;
  readonly theirs: string;
  readonly result: MergeResult;
}

export type MergeConflictDelegate = (
  ctx: MergeConflictDelegateContext,
) => boolean | void | Promise<boolean | void>;

export interface ProjectManagerControllerOptions {
  readonly service?: ProjectServiceLike | null;
  readonly config?: ProjectManagerConfig;
  /** Clock used for "all commits" history queries (default `Date.now`) */
  readonly now?: () => number;
  /** Optional delegate invoked on merge conflicts; return `true` to suppress the built-in flat conflict modal. */
  readonly onMergeConflict?: MergeConflictDelegate;
}

const EMPTY_HISTORY: ProjectHistoryState = { start: null, commits: [], hasMore: false, loading: false };

function sameSession(a: ProjectSession, b: ProjectSession): boolean {
  return (
    a.projectId === b.projectId &&
    a.branchName === b.branchName &&
    a.commitHash === b.commitHash &&
    a.readOnly === b.readOnly
  );
}

/**
 * Headless, framework-agnostic state machine behind `<gme-project-manager>`.
 * Mirrors the classic WebGME ProjectsDialog, CreateProjectDialog,
 * ProjectInfoDialog, BranchesDialog, ProjectRepositoryWidget and MergeDialog
 * flows on top of any `ProjectServiceLike`.
 *
 * Operations never throw: failures are reported through `state.error` and the
 * method resolves to `undefined` / `false`.
 */
export class ProjectManagerController {
  private service: ProjectServiceLike | null = null;
  private config: ProjectManagerConfig;
  private readonly now: () => number;
  private onMergeConflict: MergeConflictDelegate | null = null;
  private promptChoiceDelegate: PromptChoiceDelegate | null = null;
  private state: ProjectManagerState;
  private readonly listeners = new Set<(state: ProjectManagerState) => void>();
  private readonly eventListeners = new Set<(event: ProjectManagerEvent) => void>();
  private serviceUnsubs: Array<() => void> = [];
  private unwatchFocused: (() => void) | null = null;
  private unsubSyncProvider: (() => void) | null = null;
  private historyToken = 0;
  private syncToken = 0;
  private busyToken = 0;
  private userOps = 0;

  constructor(options: ProjectManagerControllerOptions = {}) {
    this.config = options.config ?? {};
    this.now = options.now ?? (() => Date.now());
    this.onMergeConflict = options.onMergeConflict ?? null;
    this.state = this.initialState(null);
    if (options.service) this.setService(options.service);
    this.bindSyncProvider();
  }

  setOnMergeConflict(delegate: MergeConflictDelegate | null): void {
    this.onMergeConflict = delegate;
  }

  setPromptChoice(delegate: PromptChoiceDelegate | null): void {
    this.promptChoiceDelegate = delegate;
  }

  getState(): ProjectManagerState {
    return this.state;
  }

  getService(): ProjectServiceLike | null {
    return this.service;
  }

  getConfig(): ProjectManagerConfig {
    return this.config;
  }

  setConfig(config: ProjectManagerConfig): void {
    this.config = { ...config };
    this.bindSyncProvider();
    this.emit();
  }

  subscribe(listener: (state: ProjectManagerState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onEvent(listener: (event: ProjectManagerEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  setService(service: ProjectServiceLike | null): void {
    if (service === this.service) return;
    this.teardownService();
    this.service = service;
    this.state = this.initialState(service);
    if (service?.onSessionChange) {
      this.serviceUnsubs.push(service.onSessionChange((s) => this.applySession(s, 'service')));
    }
    if (service?.watchProjects) {
      this.serviceUnsubs.push(service.watchProjects(() => void this.refreshProjects()));
    }
    if (this.state.session.projectId) {
      this.focusProject(this.state.session.projectId, { load: false });
    }
    this.emit();
  }

  dispose(): void {
    this.unsubSyncProvider?.();
    this.unsubSyncProvider = null;
    this.syncToken += 1;
    this.teardownService();
    this.service = null;
    this.listeners.clear();
    this.eventListeners.clear();
  }

  getProject(projectId: string | null | undefined): ProjectSummary | null {
    if (!projectId) return null;
    return this.state.projects.find((p) => p.id === projectId) ?? null;
  }

  getRights(projectId: string | null | undefined): ProjectRights | null {
    return this.getProject(projectId)?.rights ?? null;
  }

  /** Service capability ∧ integrator config ∧ project rights (focused project by default). */
  can(action: ProjectManagerActionId, projectId: string | null = this.state.focusedProjectId): boolean {
    return isActionAvailable(action, {
      capabilities: this.state.capabilities,
      config: this.config,
      rights: this.getRights(projectId),
    });
  }

  /** File seeds from the service plus `db` snapshot seeds of every readable project branch. */
  getAvailableSeeds(): SeedDescriptor[] {
    return [...this.state.seeds, ...deriveSnapshotSeeds(this.state.projects, this.state.userId)];
  }

  clearMessages(): void {
    if (this.state.error || this.state.notice) this.patch({ error: null, notice: null });
  }

  async refresh(): Promise<void> {
    await this.refreshProjects();
    if (this.state.focusedProjectId) {
      await Promise.all([this.refreshRefs(), this.loadHistory(this.state.history.start)]);
    }
  }

  async refreshProjects(): Promise<void> {
    const svc = this.service;
    if (!svc) return;
    await this.run(null, async () => {
      const projects = await svc.listProjects();
      if (svc !== this.service) return;
      this.patch({ projects, projectsLoaded: true });
    });
  }

  async loadCreateOptions(): Promise<void> {
    const svc = this.service;
    if (!svc) return;
    await this.run(null, async () => {
      const [seeds, owners] = await Promise.all([
        svc.listSeeds ? svc.listSeeds() : Promise.resolve([] as SeedDescriptor[]),
        svc.listOwners
          ? svc.listOwners()
          : Promise.resolve(this.state.userId ? [this.state.userId] : ([] as string[])),
      ]);
      this.patch({ seeds, owners });
    });
  }

  /** Shows branches/tags/history of `projectId` without opening it (classic BranchesDialog of a listed project). */
  focusProject(projectId: string | null, options: { load?: boolean } = {}): void {
    if (projectId !== this.state.focusedProjectId) {
      this.unwatchFocused?.();
      this.unwatchFocused = null;
      this.historyToken += 1;
      this.patch({
        focusedProjectId: projectId,
        branches: [],
        tags: [],
        history: EMPTY_HISTORY,
        merge: null,
      });
      if (projectId && this.service?.watchProject) {
        const svc = this.service;
        this.unwatchFocused = svc.watchProject!(projectId, (ev) => {
          if (this.state.focusedProjectId !== projectId) return;
          void this.refreshRefs();
          if (ev.type === 'BRANCH_HASH_UPDATED' || ev.type === 'BRANCH_DELETED') {
            void this.loadHistory(this.state.history.start);
          }
        });
      }
    }
    if (projectId && options.load !== false) {
      void this.refreshRefs();
      void this.loadHistory(this.state.history.start);
    }
  }

  async refreshRefs(): Promise<void> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId;
    if (!svc || !projectId) return;
    await this.run(null, async () => {
      const [branches, tags] = await Promise.all([
        svc.getBranches(projectId),
        svc.getTags ? svc.getTags(projectId) : Promise.resolve([] as TagSummary[]),
      ]);
      if (this.state.focusedProjectId !== projectId) return;
      this.patch({ branches, tags });
    });
  }

  async loadHistory(start: string | null = this.state.history.start): Promise<void> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId;
    if (!svc || !projectId) return;
    const token = ++this.historyToken;
    const pageSize = this.pageSize();
    this.patch({ history: { start, commits: [], hasMore: false, loading: true } });
    await this.run(null, async () => {
      try {
        const commits = start
          ? await svc.getHistory(projectId, start, pageSize)
          : await svc.getCommits(projectId, this.now() + 1, pageSize);
        if (token !== this.historyToken) return;
        this.patch({ history: { start, commits, hasMore: commits.length >= pageSize, loading: false } });
      } finally {
        if (token === this.historyToken && this.state.history.loading) {
          this.patch({ history: { ...this.state.history, loading: false } });
        }
      }
    });
  }

  async loadMoreHistory(): Promise<void> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId;
    const h = this.state.history;
    if (!svc || !projectId || !h.hasMore || h.loading) return;
    const token = ++this.historyToken;
    const pageSize = this.pageSize();
    this.patch({ history: { ...h, loading: true } });
    await this.run(null, async () => {
      try {
        let commits: CommitSummary[];
        let fetched: number;
        if (h.start) {
          commits = await svc.getHistory(projectId, h.start, h.commits.length + pageSize);
          fetched = commits.length - h.commits.length;
        } else {
          const last = h.commits[h.commits.length - 1];
          const page = await svc.getCommits(projectId, last ? last.id : this.now() + 1, pageSize + 1);
          const known = new Set(h.commits.map((c) => c.id));
          const fresh = page.filter((c) => !known.has(c.id));
          commits = [...h.commits, ...fresh];
          fetched = fresh.length;
        }
        if (token !== this.historyToken) return;
        this.patch({ history: { start: h.start, commits, hasMore: fetched >= pageSize, loading: false } });
      } finally {
        if (token === this.historyToken && this.state.history.loading) {
          this.patch({ history: { ...this.state.history, loading: false } });
        }
      }
    });
  }

  async openProject(projectId: string, branchName: string | null = null): Promise<boolean> {
    const svc = this.service;
    if (!svc?.selectProject) return this.fail('Opening projects is not supported by this service.');
    const project = this.getProject(projectId);
    if (project && !project.rights.read) return this.fail('You do not have read access to this project.');
    let finalProjectId = projectId;
    const ok = await this.run('Opening project…', async () => {
      const next = await this.runBeforeOpen(projectId, branchName);
      if (!next) return false;
      finalProjectId = next.projectId;
      const targetProject = this.getProject(finalProjectId) ?? project;
      await svc.selectProject!(finalProjectId, next.branchName);
      const branch = next.branchName ?? (targetProject?.branches['master'] ? 'master' : null);
      this.applySession(
        svc.getSession?.() ?? {
          projectId: finalProjectId,
          branchName: branch,
          commitHash: branch ? (targetProject?.branches[branch] ?? null) : null,
          readOnly: targetProject ? !targetProject.rights.write : false,
        },
        'user',
      );
      if (next.notice) this.patch({ notice: next.notice });
      return true;
    });
    if (ok && this.state.focusedProjectId !== finalProjectId) this.focusProject(finalProjectId);
    return Boolean(ok);
  }

  /** Opens a branch of the focused project (switching projects in place when needed). */
  async openBranch(branchName: string): Promise<boolean> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId ?? this.state.session.projectId;
    if (!svc || !projectId) return this.fail('No project selected.');
    if (this.state.session.projectId !== projectId || !svc.selectBranch) {
      return this.openProject(projectId, branchName);
    }
    const ok = await this.run(`Opening branch ${branchName}…`, async () => {
      const next = await this.runBeforeOpen(projectId, branchName);
      if (!next) return false;
      const targetId = next.projectId;
      const targetBranch = next.branchName ?? branchName;
      if (targetId !== projectId) {
        if (!svc.selectProject) throw new Error('Opening projects is not supported by this service.');
        await svc.selectProject(targetId, targetBranch);
      } else {
        await svc.selectBranch!(targetBranch);
      }
      const branch = this.state.branches.find((b) => b.name === targetBranch);
      const rights = this.getRights(targetId);
      this.applySession(
        svc.getSession?.() ?? {
          projectId: targetId,
          branchName: targetBranch,
          commitHash: branch?.commitHash ?? null,
          readOnly: rights ? !rights.write : false,
        },
        'user',
      );
      if (next.notice) this.patch({ notice: next.notice });
      return true;
    });
    return Boolean(ok);
  }

  /** Opens a commit read-only (classic `selectCommit`, also used for tags). */
  async viewCommit(commitHash: string): Promise<boolean> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId ?? this.state.session.projectId;
    if (!svc?.selectCommit) return this.fail('Viewing commits is not supported by this service.');
    if (!projectId) return this.fail('No project selected.');
    const ok = await this.run(`Opening commit ${shortHash(commitHash)}…`, async () => {
      if (this.state.session.projectId !== projectId) {
        if (!svc.selectProject) throw new Error('Opening projects is not supported by this service.');
        await svc.selectProject(projectId, null);
      }
      await svc.selectCommit!(commitHash);
      this.applySession(
        svc.getSession?.() ?? { projectId, branchName: null, commitHash, readOnly: true },
        'user',
      );
      return true;
    });
    return Boolean(ok);
  }

  async openTag(tagName: string): Promise<boolean> {
    const tag = this.state.tags.find((t) => t.name === tagName);
    if (!tag) return this.fail(`Tag "${tagName}" not found.`);
    return this.viewCommit(tag.commitHash);
  }

  async closeProject(): Promise<boolean> {
    const svc = this.service;
    if (!svc) return false;
    const ok = await this.run('Closing project…', async () => {
      await svc.closeProject?.();
      this.applySession(svc.getSession?.() ?? EMPTY_SESSION, 'user');
      return true;
    });
    return Boolean(ok);
  }

  async createProject(
    request: CreateProjectRequest,
    options: { open?: boolean } = {},
  ): Promise<string | undefined> {
    const svc = this.service;
    const flavor =
      request.source.kind === 'custom' && this.config.createFlavor?.id === request.source.flavorId
        ? this.config.createFlavor
        : undefined;
    const createFn =
      flavor?.create ?? (svc?.createProject ? (req: CreateProjectRequest) => svc.createProject!(req) : undefined);
    if (!createFn) {
      this.fail('Creating projects is not supported by this service.');
      return undefined;
    }
    const ownerId = request.ownerId ?? this.state.userId ?? undefined;
    const invalid = validateProjectName(request.projectName, {
      ownerId,
      existingIds: this.state.projects.map((p) => p.id),
    });
    if (invalid) {
      this.fail(invalid);
      return undefined;
    }
    if (request.source.kind === 'duplicate' && this.config.allowDuplication === false) {
      this.fail('Duplicating projects is disabled.');
      return undefined;
    }
    if (request.source.kind === 'custom' && flavor?.validate) {
      const flavorInvalid = flavor.validate(request.source.payload);
      if (flavorInvalid) {
        this.fail(flavorInvalid);
        return undefined;
      }
    }
    const projectId = await this.run('Creating project…', async () => {
      const id = await createFn({ ...request, projectName: request.projectName.trim(), ownerId });
      this.emitEvent({ type: 'project', change: 'created', projectId: id });
      return id;
    });
    if (!projectId) return undefined;
    await this.refreshProjects();
    if (options.open !== false && svc?.selectProject) await this.openProject(projectId);
    return projectId;
  }

  async deleteProject(projectId: string): Promise<boolean> {
    const svc = this.service;
    if (!svc?.deleteProject) return this.fail('Deleting projects is not supported by this service.');
    const wasActive = this.state.session.projectId === projectId;
    const ok = await this.run('Deleting project…', async () => {
      await svc.deleteProject!(projectId);
      if (wasActive) {
        if (!svc.getSession || svc.getSession().projectId === projectId) await svc.closeProject?.();
        const after = svc.getSession?.();
        this.applySession(after && after.projectId !== projectId ? after : EMPTY_SESSION, 'user');
      }
      if (this.state.focusedProjectId === projectId) this.focusProject(this.state.session.projectId);
      this.emitEvent({ type: 'project', change: 'deleted', projectId });
      return true;
    });
    if (ok) await this.refreshProjects();
    return Boolean(ok);
  }

  /**
   * Applies ProjectInfoDialog-style edits in the classic order: transfer owner,
   * then rename, then patch kind/description. Re-selects the open project when
   * its id changed. Resolves to the (possibly new) project id.
   */
  async updateProject(projectId: string, changes: UpdateProjectRequest): Promise<string | undefined> {
    const svc = this.service;
    const original = this.getProject(projectId);
    if (!svc || !original) {
      this.fail('Project not found.');
      return undefined;
    }
    const ownerChanged = changes.ownerId !== undefined && changes.ownerId !== original.owner;
    const nameChanged = changes.name !== undefined && changes.name.trim() !== original.name;
    const kindChanged = changes.kind !== undefined && changes.kind !== (original.info.kind ?? '');
    const descChanged =
      changes.description !== undefined && changes.description !== (original.info.description ?? '');
    const infoChanged = kindChanged || descChanged;
    if (!ownerChanged && !nameChanged && !infoChanged) return projectId;

    if (ownerChanged && !svc.transferProject) {
      this.fail('Transferring projects is not supported by this service.');
      return undefined;
    }
    if (nameChanged) {
      if (!svc.renameProject) {
        this.fail('Renaming projects is not supported by this service.');
        return undefined;
      }
      const invalid = validateProjectName(changes.name!, {
        ownerId: changes.ownerId ?? original.owner,
        existingIds: this.state.projects.map((p) => p.id).filter((id) => id !== projectId),
      });
      if (invalid) {
        this.fail(invalid);
        return undefined;
      }
    }
    if (infoChanged && !svc.updateProjectInfo) {
      this.fail('Editing project info is not supported by this service.');
      return undefined;
    }

    const newId = await this.run('Saving project…', async () => {
      let id = projectId;
      if (ownerChanged) id = await svc.transferProject!(id, changes.ownerId!);
      if (nameChanged) id = await svc.renameProject!(id, changes.name!.trim());
      if (infoChanged) {
        await svc.updateProjectInfo!(id, {
          kind: changes.kind ?? original.info.kind ?? '',
          description: changes.description ?? original.info.description ?? '',
        });
      }
      if (id !== projectId && this.state.session.projectId === projectId) {
        const live = svc.getSession?.();
        if (live?.projectId !== id && svc.selectProject) {
          await svc.selectProject(id, this.state.session.branchName);
        }
        this.applySession(svc.getSession?.() ?? { ...this.state.session, projectId: id }, 'user');
      }
      if (this.state.focusedProjectId === projectId && id !== projectId) this.focusProject(id);
      this.emitEvent({ type: 'project', change: 'updated', projectId, newProjectId: id });
      return id;
    });
    if (newId) await this.refreshProjects();
    return newId;
  }

  async exportProject(request: Omit<ExportProjectRequest, 'projectId'> & { projectId?: string }): Promise<ExportResult | undefined> {
    const svc = this.service;
    const projectId = request.projectId ?? this.state.focusedProjectId ?? this.state.session.projectId;
    if (!svc?.exportProject || !projectId) {
      this.fail('Exporting projects is not supported by this service.');
      return undefined;
    }
    return this.run('Exporting project…', async () => {
      const result = await svc.exportProject!({ ...request, projectId });
      this.emitEvent({ type: 'export', projectId, result });
      this.patch({ notice: `Exported ${result.fileName ?? 'project'}.` });
      return result;
    });
  }

  async createBranch(branchName: string, commitHash: string): Promise<boolean> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId;
    if (!svc?.createBranch || !projectId) return this.fail('Creating branches is not supported.');
    const invalid = validateRefName(branchName, this.state.branches.map((b) => b.name), 'Branch');
    if (invalid) return this.fail(invalid);
    const name = branchName.trim();
    const ok = await this.run(`Creating branch ${name}…`, async () => {
      await svc.createBranch!(projectId, name, commitHash);
      this.emitEvent({ type: 'ref', change: 'branch-created', projectId, name, commitHash });
      return true;
    });
    if (ok) await this.afterRefChange();
    return Boolean(ok);
  }

  async deleteBranch(branchName: string): Promise<boolean> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId;
    const branch = this.state.branches.find((b) => b.name === branchName);
    if (!svc?.deleteBranch || !projectId) return this.fail('Deleting branches is not supported.');
    if (!branch) return this.fail(`Branch "${branchName}" not found.`);
    if (this.isOpenBranch(projectId, branchName)) {
      return this.fail('Cannot delete the open branch. Switch to another branch first.');
    }
    const ok = await this.run(`Deleting branch ${branchName}…`, async () => {
      await svc.deleteBranch!(projectId, branchName, branch.commitHash);
      this.emitEvent({ type: 'ref', change: 'branch-deleted', projectId, name: branchName, commitHash: branch.commitHash });
      return true;
    });
    if (ok) await this.afterRefChange(this.state.history.start === branchName ? null : undefined);
    return Boolean(ok);
  }

  /**
   * WebGME has no native branch rename; this creates `newName` at the same
   * commit, switches to it when `oldName` is open, then deletes `oldName`.
   */
  async renameBranch(oldName: string, newName: string): Promise<boolean> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId;
    const branch = this.state.branches.find((b) => b.name === oldName);
    if (!svc?.createBranch || !svc.deleteBranch || !projectId) {
      return this.fail('Renaming branches is not supported.');
    }
    if (!branch) return this.fail(`Branch "${oldName}" not found.`);
    const invalid = validateRefName(newName, this.state.branches.map((b) => b.name), 'Branch');
    if (invalid) return this.fail(invalid);
    const name = newName.trim();
    const wasOpen = this.isOpenBranch(projectId, oldName);
    const ok = await this.run(`Renaming branch ${oldName} → ${name}…`, async () => {
      await svc.createBranch!(projectId, name, branch.commitHash);
      if (wasOpen) {
        if (svc.selectBranch) await svc.selectBranch(name);
        else if (svc.selectProject) await svc.selectProject(projectId, name);
        this.applySession(
          svc.getSession?.() ?? { ...this.state.session, branchName: name, commitHash: branch.commitHash },
          'user',
        );
      }
      await svc.deleteBranch!(projectId, oldName, branch.commitHash);
      this.emitEvent({ type: 'ref', change: 'branch-renamed', projectId, name: oldName, newName: name, commitHash: branch.commitHash });
      return true;
    });
    if (ok) await this.afterRefChange(this.state.history.start === oldName ? name : undefined);
    return Boolean(ok);
  }

  /** Moves a branch head to `commitHash` (`setBranchHash`), e.g. to revert a branch to an earlier commit. */
  async resetBranch(branchName: string, commitHash: string): Promise<boolean> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId;
    const branch = this.state.branches.find((b) => b.name === branchName);
    if (!svc?.setBranchHash || !projectId) return this.fail('Resetting branches is not supported.');
    if (!branch) return this.fail(`Branch "${branchName}" not found.`);
    if (branch.commitHash === commitHash) return true;
    const ok = await this.run(`Resetting ${branchName} to ${shortHash(commitHash)}…`, async () => {
      await svc.setBranchHash!(projectId, branchName, commitHash, branch.commitHash);
      this.emitEvent({ type: 'ref', change: 'branch-reset', projectId, name: branchName, commitHash });
      return true;
    });
    if (ok) await this.afterRefChange();
    return Boolean(ok);
  }

  async createTag(tagName: string, commitHash: string): Promise<boolean> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId;
    if (!svc?.createTag || !projectId) return this.fail('Creating tags is not supported.');
    const invalid = validateRefName(tagName, this.state.tags.map((t) => t.name), 'Tag');
    if (invalid) return this.fail(invalid);
    const name = tagName.trim();
    const ok = await this.run(`Creating tag ${name}…`, async () => {
      await svc.createTag!(projectId, name, commitHash);
      this.emitEvent({ type: 'ref', change: 'tag-created', projectId, name, commitHash });
      return true;
    });
    if (ok) await this.refreshRefs();
    return Boolean(ok);
  }

  async deleteTag(tagName: string): Promise<boolean> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId;
    if (!svc?.deleteTag || !projectId) return this.fail('Deleting tags is not supported.');
    const ok = await this.run(`Deleting tag ${tagName}…`, async () => {
      await svc.deleteTag!(projectId, tagName);
      this.emitEvent({ type: 'ref', change: 'tag-deleted', projectId, name: tagName });
      return true;
    });
    if (ok) await this.refreshRefs();
    return Boolean(ok);
  }

  /** Squashes every commit of `branchName` above `fromCommit` (exclusive) into one. */
  async squashCommits(fromCommit: string, branchName: string, message: string | null = null): Promise<boolean> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId;
    if (!svc?.squashCommits || !projectId) return this.fail('Squashing commits is not supported.');
    const ok = await this.run(`Squashing ${branchName}…`, async () => {
      const result = await svc.squashCommits!(projectId, fromCommit, branchName, message || null);
      if (result.status && result.status !== 'SYNCED') {
        this.patch({
          notice: `Branch "${branchName}" moved concurrently; squashed commit ${shortHash(result.hash)} was forked.`,
        });
      }
      this.emitEvent({ type: 'ref', change: 'squashed', projectId, name: branchName, commitHash: result.hash });
      return true;
    });
    if (ok) await this.afterRefChange();
    return Boolean(ok);
  }

  /**
   * Merges `mine` (branch or commit) into `theirs` (default: the open branch),
   * like the classic "Merge into current branch" navigator action.
   */
  async mergeBranch(mine: string, theirs: string | null = this.state.session.branchName): Promise<ProjectMergeState | null> {
    const svc = this.service;
    const projectId = this.state.focusedProjectId ?? this.state.session.projectId;
    if (!svc?.merge) {
      this.fail('Merging is not supported by this service.');
      return null;
    }
    if (!projectId) {
      this.fail('No project selected.');
      return null;
    }
    if (!theirs) {
      this.fail('Open a branch to merge into first.');
      return null;
    }
    if (mine === theirs) {
      this.fail('Cannot merge a branch into itself.');
      return null;
    }
    const handler = this.config.mergeHandler;
    if (handler && (await handler({ projectId, from: mine, into: theirs })) === true) return null;
    this.patch({ merge: { mine, theirs, status: 'running', result: null } });
    const result = await this.run(`Merging ${mine} into ${theirs}…`, () => svc.merge!(projectId, mine, theirs));
    if (!result) {
      this.patch({ merge: { mine, theirs, status: 'error', result: null, error: this.state.error ?? 'Merge failed.' } });
      return this.state.merge;
    }
    const conflict = mergeHasConflicts(result);
    const cloned: MergeResult = conflict
      ? { ...result, conflict: { ...result.conflict!, items: result.conflict!.items.map((i) => ({ ...i })) } }
      : result;
    if (conflict && this.onMergeConflict) {
      const handled = await this.onMergeConflict({ projectId, mine, theirs, result: cloned });
      if (handled === true) {
        this.patch({ merge: null });
        this.emitEvent({ type: 'merge-conflict-delegated', projectId, mine, theirs, result: cloned });
        return null;
      }
    }
    this.patch({ merge: { mine, theirs, status: conflict ? 'conflict' : 'merged', result: cloned } });
    if (!conflict) {
      this.emitEvent({ type: 'merge', projectId, result });
      await this.afterRefChange();
    }
    return this.state.merge;
  }

  setMergeSelection(index: number, selection: MergeSelection): void {
    const m = this.state.merge;
    const items = m?.result?.conflict?.items;
    const item = items?.[index];
    if (!m || !items || !item) return;
    if (selection === 'other' && !item.other) return;
    const nextItems = items.map((it, i) => (i === index ? { ...it, selected: selection } : it));
    this.patch({
      merge: { ...m, result: { ...m.result!, conflict: { ...m.result!.conflict!, items: nextItems } } },
    });
  }

  cycleMergeSelection(index: number): void {
    const item = this.state.merge?.result?.conflict?.items[index];
    if (item) this.setMergeSelection(index, nextMergeSelection(item));
  }

  async resolveMerge(): Promise<ProjectMergeState | null> {
    const svc = this.service;
    const m = this.state.merge;
    const projectId = this.state.focusedProjectId ?? this.state.session.projectId;
    if (!svc?.resolveMerge || !m?.result || !projectId) {
      this.fail('Resolving merges is not supported by this service.');
      return null;
    }
    const result = await this.run('Applying merge resolution…', () => svc.resolveMerge!(m.result!));
    if (!result) {
      this.patch({ merge: { ...m, status: 'conflict', error: this.state.error ?? 'Resolve failed.' } });
      return this.state.merge;
    }
    this.patch({ merge: { ...m, status: 'merged', result, error: undefined } });
    this.emitEvent({ type: 'merge', projectId, result });
    await this.afterRefChange();
    return this.state.merge;
  }

  dismissMerge(): void {
    if (this.state.merge) this.patch({ merge: null });
  }

  async refreshSyncStatus(): Promise<ProjectSyncStatus | null> {
    const provider = this.config.syncProvider;
    const session = this.state.session;
    if (!provider || !session.projectId) {
      if (this.state.syncStatus !== null) this.patch({ syncStatus: null });
      return null;
    }
    const token = ++this.syncToken;
    try {
      const status = await provider.getStatus(session);
      if (token !== this.syncToken || this.state.session.projectId !== session.projectId) {
        return this.state.syncStatus;
      }
      this.patch({ syncStatus: status });
      return status;
    } catch (err) {
      if (token !== this.syncToken || this.state.session.projectId !== session.projectId) {
        return this.state.syncStatus;
      }
      const errStatus: ProjectSyncStatus = { state: 'error', summary: errorMessage(err) };
      this.patch({ syncStatus: errStatus });
      return errStatus;
    }
  }

  async runSync(actionId?: string): Promise<ProjectSyncResult | null> {
    const provider = this.config.syncProvider;
    const session = this.state.session;
    if (!provider) {
      this.fail('No sync provider configured.');
      return null;
    }
    if (!session.projectId) {
      this.fail('No project selected.');
      return null;
    }
    const res = await this.run('Syncing…', async () => {
      const result = await provider.sync(session, actionId);
      if (result.status !== undefined) {
        this.patch({ syncStatus: result.status });
      } else {
        await this.refreshSyncStatus();
      }
      this.emitEvent({ type: 'sync', projectId: session.projectId!, actionId, result });
      if (result.refresh) {
        await this.afterRefChange();
      }
      if (!result.ok) {
        this.patch({ error: result.message ?? 'Sync failed.', notice: null });
      } else if (result.message) {
        this.patch({ notice: result.message });
      }
      return result;
    });
    return res ?? null;
  }

  private isOpenBranch(projectId: string, branchName: string): boolean {
    return this.state.session.projectId === projectId && this.state.session.branchName === branchName;
  }

  private async afterRefChange(historyStart?: string | null): Promise<void> {
    await Promise.all([
      this.refreshRefs(),
      this.loadHistory(historyStart === undefined ? this.state.history.start : historyStart),
      this.refreshProjects(),
    ]);
  }

  private applySession(session: ProjectSession, source: 'user' | 'service'): void {
    if (sameSession(session, this.state.session)) return;
    this.patch({ session, ...(session.projectId ? {} : { syncStatus: null }) });
    // Live services report the switch themselves while the user's operation is still running.
    this.emitEvent({ type: 'session', session, source: this.userOps > 0 ? 'user' : source });
    if (session.projectId && !this.state.focusedProjectId) this.focusProject(session.projectId);
    if (session.projectId) void this.refreshSyncStatus();
    else this.syncToken += 1;
  }

  private bindSyncProvider(): void {
    this.unsubSyncProvider?.();
    this.unsubSyncProvider = null;
    const provider = this.config.syncProvider;
    if (provider?.onStatusChange) {
      this.unsubSyncProvider = provider.onStatusChange((status) => {
        if (this.state.session.projectId) this.patch({ syncStatus: status });
      });
    }
    if (this.state.session.projectId) {
      void this.refreshSyncStatus();
    } else if (this.state.syncStatus !== null) {
      this.patch({ syncStatus: null });
    }
  }

  private async runBeforeOpen(
    projectId: string,
    branchName: string | null,
  ): Promise<{ projectId: string; branchName: string | null; notice?: string } | null> {
    const hook = this.config.beforeOpenProject;
    if (!hook) return { projectId, branchName };
    const prevBusy = this.state.busy;
    const promptChoice = async (req: PreOpenPromptRequest): Promise<PreOpenPromptResult | null> => {
      const handler = this.config.promptChoice ?? this.promptChoiceDelegate;
      if (!handler) return null;
      this.patch({ busy: null });
      try {
        return await handler(req);
      } finally {
        if (prevBusy) this.patch({ busy: prevBusy });
      }
    };
    const decision = await hook({
      projectId,
      project: this.getProject(projectId),
      branchName,
      promptChoice,
    });
    if (decision === 'cancel') return null;
    if (decision && typeof decision === 'object') {
      if (decision.action === 'cancel') {
        if (decision.notice) this.patch({ notice: decision.notice });
        return null;
      }
      if (decision.refresh) {
        await this.refreshProjects();
        const targetId = decision.projectId ?? projectId;
        if (this.state.focusedProjectId === targetId) await this.refreshRefs();
      }
      return {
        projectId: decision.projectId ?? projectId,
        branchName: decision.branchName !== undefined ? decision.branchName : branchName,
        notice: decision.notice,
      };
    }
    return { projectId, branchName };
  }

  private pageSize(): number {
    return Math.max(1, Math.floor(this.config.pageSize ?? 100));
  }

  private async run<T>(label: string | null, fn: () => Promise<T>): Promise<T | undefined> {
    const token = label ? ++this.busyToken : 0;
    if (label) {
      this.userOps += 1;
      this.patch({ busy: label, error: null, notice: null });
    }
    try {
      return await fn();
    } catch (err) {
      this.patch({ error: errorMessage(err) });
      return undefined;
    } finally {
      if (label) {
        this.userOps -= 1;
        if (token === this.busyToken) this.patch({ busy: null });
      }
    }
  }

  private fail(message: string): false {
    this.patch({ error: message, notice: null });
    return false;
  }

  private initialState(service: ProjectServiceLike | null): ProjectManagerState {
    const userId = service?.getUserId?.() ?? null;
    return {
      capabilities: getServiceCapabilities(service),
      userId,
      session: service?.getSession?.() ?? EMPTY_SESSION,
      projects: [],
      projectsLoaded: false,
      seeds: [],
      owners: userId ? [userId] : [],
      focusedProjectId: null,
      branches: [],
      tags: [],
      history: EMPTY_HISTORY,
      merge: null,
      syncStatus: null,
      busy: null,
      error: null,
      notice: null,
    };
  }

  private teardownService(): void {
    for (const u of this.serviceUnsubs) u();
    this.serviceUnsubs = [];
    this.unwatchFocused?.();
    this.unwatchFocused = null;
    this.historyToken += 1;
  }

  private patch(patch: Partial<ProjectManagerState>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l(this.state);
  }

  private emitEvent(event: ProjectManagerEvent): void {
    for (const l of this.eventListeners) l(event);
  }
}

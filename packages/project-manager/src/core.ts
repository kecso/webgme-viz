import type { ToolbarButtonItemLike, ToolbarDisplayMode } from '@webgme-viz/visualizer';

export type ProjectManagerMode = 'panel' | 'popup';

export type ProjectManagerTab = 'projects' | 'branches' | 'history';

export const ALL_PROJECT_MANAGER_TABS: readonly ProjectManagerTab[] = [
  'projects',
  'branches',
  'history',
] as const;

/** Every user-facing operation; used for capability detection and integrator blacklisting. */
export type ProjectManagerActionId =
  | 'openProject'
  | 'createProject'
  | 'deleteProject'
  | 'renameProject'
  | 'transferProject'
  | 'editProjectInfo'
  | 'exportProject'
  | 'openBranch'
  | 'createBranch'
  | 'deleteBranch'
  | 'renameBranch'
  | 'resetBranch'
  | 'mergeBranch'
  | 'createTag'
  | 'deleteTag'
  | 'viewCommit'
  | 'squashCommits';

export const ALL_PROJECT_MANAGER_ACTIONS: readonly ProjectManagerActionId[] = [
  'openProject',
  'createProject',
  'deleteProject',
  'renameProject',
  'transferProject',
  'editProjectInfo',
  'exportProject',
  'openBranch',
  'createBranch',
  'deleteBranch',
  'renameBranch',
  'resetBranch',
  'mergeBranch',
  'createTag',
  'deleteTag',
  'viewCommit',
  'squashCommits',
] as const;

/** WebGME `CONSTANTS.STORAGE.PROJECT_ID_SEP` */
export const PROJECT_ID_SEPARATOR = '+';

/** WebGME `common/regexp` `PROJECT_NAME` */
export const PROJECT_NAME_REGEXP = /^[0-9a-zA-Z_]+$/;
/** WebGME `common/regexp` `BRANCH` / `TAG` (non-empty) */
export const BRANCH_NAME_REGEXP = /^[0-9a-zA-Z_]+$/;

export interface ProjectRights {
  readonly read: boolean;
  readonly write: boolean;
  readonly delete: boolean;
}

/** Mirrors the `info` object returned by `getProjects({ info: true })`. */
export interface ProjectInfoData {
  readonly kind?: string;
  readonly description?: string;
  readonly createdAt?: string;
  readonly modifiedAt?: string;
  readonly viewedAt?: string;
  readonly creator?: string;
  readonly modifier?: string;
  readonly viewer?: string;
}

export interface ProjectSummary {
  /** `owner+name` */
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly rights: ProjectRights;
  readonly info: ProjectInfoData;
  /** Branch name → head commit hash (present when listed with `branches: true`) */
  readonly branches: Readonly<Record<string, string>>;
}

export interface BranchSummary {
  readonly name: string;
  readonly commitHash: string;
}

export interface TagSummary {
  readonly name: string;
  readonly commitHash: string;
}

export interface CommitSummary {
  readonly id: string;
  readonly rootHash: string;
  readonly parents: readonly string[];
  readonly updaters: readonly string[];
  /** Epoch milliseconds */
  readonly time: number;
  readonly message: string;
}

export interface ProjectSession {
  readonly projectId: string | null;
  readonly branchName: string | null;
  /** Active commit (branch head, or the commit viewed read-only when `branchName` is `null`) */
  readonly commitHash: string | null;
  readonly readOnly: boolean;
}

export const EMPTY_SESSION: ProjectSession = {
  projectId: null,
  branchName: null,
  commitHash: null,
  readOnly: false,
};

/** `file` = server seed (`gmeConfig.seedProjects`), `db` = snapshot of an existing project's branch/commit. */
export type SeedType = 'file' | 'db';

export interface SeedDescriptor {
  readonly type: SeedType;
  /** File seed name, or source project id for `db` seeds */
  readonly name: string;
  readonly label?: string;
  readonly branchName?: string;
  readonly commitHash?: string;
}

export type CreateProjectSource =
  | { readonly kind: 'blank' }
  | { readonly kind: 'seed'; readonly seed: SeedDescriptor }
  | { readonly kind: 'duplicate'; readonly projectId: string }
  | { readonly kind: 'package'; readonly blobHash: string; readonly withHistory?: boolean }
  | {
      readonly kind: 'custom';
      readonly flavorId: string;
      readonly payload: Readonly<Record<string, unknown>>;
    };

export interface CreateProjectRequest {
  readonly projectName: string;
  /** User or organization id (defaults to the current user) */
  readonly ownerId?: string;
  readonly source: CreateProjectSource;
  /** Optional project kind stored in project info */
  readonly projectKind?: string;
}

export interface UpdateProjectRequest {
  readonly name?: string;
  readonly ownerId?: string;
  readonly kind?: string;
  readonly description?: string;
}

export type MergeSelection = 'theirs' | 'mine' | 'other';

export interface MergeConflictSide {
  readonly path: string;
  readonly value: unknown;
}

/** Mirrors webgme-engine merge conflict items (`result.conflict.items`). */
export interface MergeConflictItem {
  readonly theirs: MergeConflictSide;
  readonly mine: MergeConflictSide;
  readonly other?: MergeConflictSide;
  selected: MergeSelection;
  readonly originalNodePath?: string;
}

/** Mirrors the webgme-engine `autoMerge` / `resolve` worker result. */
export interface MergeResult {
  readonly projectId?: string;
  readonly myCommitHash?: string;
  readonly theirCommitHash?: string;
  readonly baseCommitHash?: string;
  readonly targetBranchName?: string;
  readonly finalCommitHash?: string;
  readonly updatedBranch?: string;
  readonly conflict?: { readonly items: MergeConflictItem[]; readonly [key: string]: unknown };
  readonly [key: string]: unknown;
}

export interface SquashResult {
  /** `'SYNCED'` (branch moved) or `'FORKED'` (branch moved concurrently; new commit is dangling) */
  readonly status?: string;
  readonly hash?: string;
}

export interface ExportProjectRequest {
  readonly projectId: string;
  readonly branchName?: string | null;
  readonly commitHash?: string | null;
  readonly withAssets?: boolean;
  readonly withHistory?: boolean;
}

export interface ExportResult {
  readonly fileName?: string;
  readonly hash?: string;
  readonly downloadUrl?: string;
}

export type ProjectListEventType = 'PROJECT_CREATED' | 'PROJECT_DELETED';

export interface ProjectListEvent {
  readonly type: ProjectListEventType;
  readonly projectId: string;
}

export type ProjectRefEventType =
  | 'BRANCH_CREATED'
  | 'BRANCH_DELETED'
  | 'BRANCH_HASH_UPDATED'
  | 'TAG_CREATED'
  | 'TAG_DELETED';

export interface ProjectRefEvent {
  readonly type: ProjectRefEventType;
  readonly projectId: string;
  readonly branchName?: string;
  readonly tagName?: string;
  readonly newHash?: string;
  readonly oldHash?: string;
}

/**
 * Promise-based project/branch/commit API consumed by `<gme-project-manager>`.
 *
 * Only the listing methods are required; every optional method that is present
 * enables the corresponding UI action (see `getServiceCapabilities`). Use
 * `createClientProjectService(client)` to adapt a classic `webgme-engine`
 * browser `Client`, `InMemoryProjectService` for demos/tests, or implement it
 * against any custom backend.
 */
export interface ProjectServiceLike {
  listProjects(): Promise<ProjectSummary[]>;
  getBranches(projectId: string): Promise<BranchSummary[]>;
  /** Commits reachable from `start` (branch names and/or commit hashes), newest first */
  getHistory(projectId: string, start: string | readonly string[], count: number): Promise<CommitSummary[]>;
  /** Commits of the whole project older than `before` (timestamp or commit hash), newest first */
  getCommits(projectId: string, before: number | string, count: number): Promise<CommitSummary[]>;

  getUserId?(): string | null;
  getTags?(projectId: string): Promise<TagSummary[]>;
  getSession?(): ProjectSession;
  onSessionChange?(listener: (session: ProjectSession) => void): () => void;

  selectProject?(projectId: string, branchName: string | null): Promise<void>;
  selectBranch?(branchName: string): Promise<void>;
  selectCommit?(commitHash: string): Promise<void>;
  closeProject?(): Promise<void>;

  /** File seeds offered by the server (db snapshot seeds are derived from `listProjects`) */
  listSeeds?(): Promise<SeedDescriptor[]>;
  /** User + organization ids the current user may own projects as */
  listOwners?(): Promise<string[]>;
  /** Resolves to the new project id */
  createProject?(request: CreateProjectRequest): Promise<string>;
  deleteProject?(projectId: string): Promise<void>;
  /** Resolves to the new project id */
  renameProject?(projectId: string, newName: string): Promise<string>;
  /** Resolves to the new project id */
  transferProject?(projectId: string, newOwnerId: string): Promise<string>;
  updateProjectInfo?(projectId: string, info: { kind?: string; description?: string }): Promise<void>;
  exportProject?(request: ExportProjectRequest): Promise<ExportResult>;

  createBranch?(projectId: string, branchName: string, commitHash: string): Promise<void>;
  deleteBranch?(projectId: string, branchName: string, oldHash: string): Promise<void>;
  setBranchHash?(projectId: string, branchName: string, newHash: string, oldHash: string): Promise<void>;
  createTag?(projectId: string, tagName: string, commitHash: string): Promise<void>;
  deleteTag?(projectId: string, tagName: string): Promise<void>;
  squashCommits?(
    projectId: string,
    fromCommit: string,
    branchName: string,
    message: string | null,
  ): Promise<SquashResult>;

  /** `mine` is merged into `theirs` (webgme `autoMerge(projectId, mine, theirs)`) */
  merge?(projectId: string, mine: string, theirs: string): Promise<MergeResult>;
  resolveMerge?(result: MergeResult): Promise<MergeResult>;

  watchProjects?(handler: (event: ProjectListEvent) => void): () => void;
  watchProject?(projectId: string, handler: (event: ProjectRefEvent) => void): () => void;
}

export type ProjectServiceCapabilities = Readonly<Record<ProjectManagerActionId, boolean>> & {
  readonly closeProject: boolean;
  readonly tags: boolean;
  readonly seeds: boolean;
  readonly watch: boolean;
};

/** 14x14 inline SVG icons shared between `<gme-project-manager>` and `wireProjectManager`. */
export const PM_ICON_PROJECTS =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3.5A1.5 1.5 0 0 1 3.5 2h3.2l1.3 1.5h4.5A1.5 1.5 0 0 1 14 5v7.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5z"/></svg>';

export const PM_ICON_SYNC_UP =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12V3.5"/><path d="M4.5 7 8 3.5 11.5 7"/><path d="M3 13.5h10"/></svg>';

export const PM_ICON_CLOSE =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2.5H3.5A1.5 1.5 0 0 0 2 4v8a1.5 1.5 0 0 0 1.5 1.5H6"/><path d="M10.5 11 14 8l-3.5-3"/><path d="M6 8h8"/></svg>';

export interface ProjectCreateFlavorContext {
  readonly projectName: string;
  readonly ownerId: string;
  readonly projectKind: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly setValues: (patch: Readonly<Record<string, unknown>>) => void;
  readonly setProjectName: (name: string) => void;
  readonly requestRender: () => void;
}

export interface ProjectCreateFlavor {
  readonly id: string;
  readonly label: string;
  readonly hideBuiltinSources?: boolean;
  readonly initialValues?: () => Record<string, unknown>;
  readonly render: (container: HTMLElement, context: ProjectCreateFlavorContext) => void;
  readonly validate?: (values: Readonly<Record<string, unknown>>) => string | null;
  readonly create?: (request: CreateProjectRequest) => Promise<string>;
}

export interface PreOpenPromptOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly variant?: 'default' | 'primary' | 'danger';
  readonly input?: {
    readonly label: string;
    readonly placeholder?: string;
    readonly defaultValue?: string;
    readonly required?: boolean;
  };
}

export interface PreOpenPromptRequest {
  readonly title: string;
  readonly message: string;
  readonly options: readonly PreOpenPromptOption[];
  readonly cancelLabel?: string;
}

export interface PreOpenPromptResult {
  readonly optionId: string;
  readonly inputValue?: string;
}

export interface BeforeOpenProjectContext {
  readonly projectId: string;
  readonly project: ProjectSummary | null;
  readonly branchName: string | null;
  readonly promptChoice: (request: PreOpenPromptRequest) => Promise<PreOpenPromptResult | null>;
}

export type BeforeOpenProjectDecision =
  | void
  | 'proceed'
  | 'cancel'
  | {
      readonly action: 'proceed';
      readonly projectId?: string;
      readonly branchName?: string | null;
      readonly notice?: string;
      readonly refresh?: boolean;
    }
  | {
      readonly action: 'cancel';
      readonly notice?: string;
    };

export type ProjectBadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface ProjectBadge {
  readonly label: string;
  readonly title?: string;
  readonly tone?: ProjectBadgeTone;
}

export type ProjectSyncState =
  | 'unlinked'
  | 'synced'
  | 'ahead'
  | 'behind'
  | 'diverged'
  | 'syncing'
  | 'offline'
  | 'error';

export interface ProjectSyncAction {
  readonly id: string;
  readonly label: string;
  readonly title?: string;
  readonly variant?: 'default' | 'primary' | 'danger';
  readonly disabled?: boolean;
}

export interface ProjectSyncStatus {
  readonly state: ProjectSyncState;
  readonly summary: string;
  readonly detail?: string;
  readonly badgeText?: string;
  readonly canSyncUp?: boolean;
  readonly actions?: readonly ProjectSyncAction[];
}

export interface ProjectSyncResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly status?: ProjectSyncStatus;
  readonly refresh?: boolean;
}

export interface ProjectSyncProvider {
  readonly getStatus: (session: ProjectSession) => Promise<ProjectSyncStatus | null>;
  readonly sync: (session: ProjectSession, actionId?: string) => Promise<ProjectSyncResult>;
  readonly onStatusChange?: (listener: (status: ProjectSyncStatus | null) => void) => () => void;
}

export interface ProjectManagerToolbarQuickActions {
  readonly syncUp?: boolean;
  readonly closeProject?: boolean;
  readonly showIcons?: boolean;
}

export interface ProjectManagerConfig {
  /** Explicit whitelist of visible tabs (default all) */
  readonly tabs?: readonly ProjectManagerTab[];
  /** Blacklist tabs */
  readonly hiddenTabs?: readonly ProjectManagerTab[];
  /** Blacklist actions regardless of service capability (e.g. `['deleteProject', 'squashCommits']`) */
  readonly hiddenActions?: readonly ProjectManagerActionId[];
  /** Commits loaded per history page (default `100`, matching classic ProjectRepositoryWidget) */
  readonly pageSize?: number;
  /** Hide projects the user cannot read (default `true`) */
  readonly hideUnreadable?: boolean;
  /** Offer "duplicate project" creation (default `true`, like `gmeConfig.seedProjects.allowDuplication`) */
  readonly allowDuplication?: boolean;
  /** Close the popup after a project/branch/commit is opened (default `true`) */
  readonly closeOnOpen?: boolean;
  /** Replace built-in confirm prompts (return `true` to proceed) */
  readonly confirm?: (request: ConfirmRequest) => boolean | Promise<boolean>;
  /**
   * Uploads a `.webgmex` package to blob storage and resolves to its blob hash
   * (classic AssetWidget). When omitted, imports take a blob hash instead.
   */
  readonly uploadPackage?: (file: File) => Promise<string>;
  /** Domain flavor extension for creating new projects with external source requirements. */
  readonly createFlavor?: ProjectCreateFlavor;
  /** Preflight hook invoked before opening a project or switching branches. */
  readonly beforeOpenProject?: (
    context: BeforeOpenProjectContext,
  ) => Promise<BeforeOpenProjectDecision> | BeforeOpenProjectDecision;
  /** Custom choice-prompt renderer overriding the built-in choice dialog. */
  readonly promptChoice?: (request: PreOpenPromptRequest) => Promise<PreOpenPromptResult | null>;
  /** Optional badges rendered alongside project list entries. */
  readonly getProjectBadges?: (project: ProjectSummary) => readonly ProjectBadge[];
  /** Optional session-bound sync provider surfaced in the panel and toolbar quick actions. */
  readonly syncProvider?: ProjectSyncProvider;
  /**
   * Takes over "Merge into current" for a host with its own merge (a domain merge view):
   * return `true` when handled, and the service's `merge` is not called.
   */
  readonly mergeHandler?: (ctx: { projectId: string; from: string; into: string }) => boolean | void | Promise<boolean | void>;
  /**
   * Shows what a merge commit (two or more parents) kept and dropped, for a host that stores a
   * ledger on it. When set, merge commits in the history get a "Ledger" action that calls it.
   */
  readonly mergeLedgerHandler?: (ctx: { projectId: string; commit: CommitSummary }) => void | Promise<void>;
  /** Enables optional Sync Up and Close Project quick actions in `<gme-project-manager>`'s toolbar slot. */
  readonly toolbarQuickActions?: ProjectManagerToolbarQuickActions;
}

export interface ConfirmRequest {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel?: string;
  readonly danger?: boolean;
}

export function buildProjectId(ownerId: string, projectName: string): string {
  return `${ownerId}${PROJECT_ID_SEPARATOR}${projectName}`;
}

export function parseProjectId(projectId: string): { owner: string; name: string } {
  const idx = projectId.indexOf(PROJECT_ID_SEPARATOR);
  if (idx < 0) return { owner: '', name: projectId };
  return { owner: projectId.slice(0, idx), name: projectId.slice(idx + 1) };
}

/** Classic `WebGMEGlobal.getProjectDisplayedNameFromProjectId` (`owner / name`). */
export function formatProjectDisplayName(projectId: string, currentUserId?: string | null): string {
  const { owner, name } = parseProjectId(projectId);
  if (!owner || owner === currentUserId) return name;
  return `${owner} / ${name}`;
}

export function shortHash(hash: string | null | undefined, length = 7): string {
  if (!hash) return '';
  return hash.replace(/^#/, '').slice(0, length);
}

export function validateProjectName(
  name: string,
  options: { ownerId?: string | null; existingIds?: readonly string[] } = {},
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Project name is required.';
  if (!PROJECT_NAME_REGEXP.test(trimmed)) {
    return 'Project name may only contain letters, digits and underscores.';
  }
  if (trimmed.startsWith('_')) {
    return 'Project name may not start with "_".';
  }
  if (options.ownerId && options.existingIds?.includes(buildProjectId(options.ownerId, trimmed))) {
    return 'A project with this name already exists for this owner.';
  }
  return null;
}

export function validateRefName(
  name: string,
  existing: readonly string[] = [],
  kind: 'Branch' | 'Tag' = 'Branch',
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return `${kind} name is required.`;
  if (!BRANCH_NAME_REGEXP.test(trimmed)) {
    return `${kind} name may only contain letters, digits and underscores.`;
  }
  if (existing.includes(trimmed)) return `${kind} "${trimmed}" already exists.`;
  return null;
}

export type ProjectListFilter = 'all' | 'writable' | 'readOnly' | 'owned';

export type ProjectSortKey = 'rights' | 'name' | 'owner' | 'kind' | 'modified' | 'viewed' | 'created';

export interface ProjectListQuery {
  readonly query?: string;
  readonly filter?: ProjectListFilter;
  readonly userId?: string | null;
  readonly hideUnreadable?: boolean;
}

export function filterProjects(
  projects: readonly ProjectSummary[],
  options: ProjectListQuery = {},
): ProjectSummary[] {
  const q = (options.query ?? '').trim().toLowerCase();
  const filter = options.filter ?? 'all';
  const hideUnreadable = options.hideUnreadable ?? true;
  return projects.filter((p) => {
    if (hideUnreadable && !p.rights.read) return false;
    if (filter === 'writable' && !p.rights.write) return false;
    if (filter === 'readOnly' && (p.rights.write || !p.rights.read)) return false;
    if (filter === 'owned' && p.owner !== options.userId) return false;
    if (!q) return true;
    return (
      p.id.toLowerCase().includes(q) ||
      Boolean(p.info.kind?.toLowerCase().includes(q)) ||
      Boolean(p.info.description?.toLowerCase().includes(q))
    );
  });
}

function rightsRank(r: ProjectRights): number {
  if (r.write) return 2;
  if (r.read) return 1;
  return 0;
}

function timeOf(value: string | undefined): number {
  if (!value) return 0;
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Sorts projects. The default `'rights'` order matches classic ProjectsDialog:
 * read+write first, then read-only, then no access; ties by id (case-insensitive).
 * Date keys sort newest first.
 */
export function sortProjects(
  projects: readonly ProjectSummary[],
  key: ProjectSortKey = 'rights',
  reverse = false,
): ProjectSummary[] {
  const byId = (a: ProjectSummary, b: ProjectSummary) =>
    a.id.toLowerCase().localeCompare(b.id.toLowerCase());
  const cmp = (a: ProjectSummary, b: ProjectSummary): number => {
    switch (key) {
      case 'name':
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || byId(a, b);
      case 'owner':
        return a.owner.toLowerCase().localeCompare(b.owner.toLowerCase()) || byId(a, b);
      case 'kind':
        return (a.info.kind ?? '').localeCompare(b.info.kind ?? '') || byId(a, b);
      case 'modified':
        return timeOf(b.info.modifiedAt) - timeOf(a.info.modifiedAt) || byId(a, b);
      case 'viewed':
        return timeOf(b.info.viewedAt) - timeOf(a.info.viewedAt) || byId(a, b);
      case 'created':
        return timeOf(b.info.createdAt) - timeOf(a.info.createdAt) || byId(a, b);
      default:
        return rightsRank(b.rights) - rightsRank(a.rights) || byId(a, b);
    }
  };
  const sorted = [...projects].sort(cmp);
  return reverse ? sorted.reverse() : sorted;
}

/** Sorts refs with `master` first, then alphabetically (case-insensitive). */
export function sortRefs<T extends { readonly name: string }>(refs: readonly T[]): T[] {
  return [...refs].sort((a, b) => {
    if (a.name === 'master') return -1;
    if (b.name === 'master') return 1;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
}

export function refsFromRecord(record: Readonly<Record<string, string>> | null | undefined): BranchSummary[] {
  return sortRefs(Object.entries(record ?? {}).map(([name, commitHash]) => ({ name, commitHash })));
}

/**
 * Classic CreateProjectDialog offers every branch head of every readable project
 * as a `db` snapshot seed (`db:<projectId>#<hash>`).
 */
export function deriveSnapshotSeeds(
  projects: readonly ProjectSummary[],
  currentUserId?: string | null,
): SeedDescriptor[] {
  const seeds: SeedDescriptor[] = [];
  for (const p of projects) {
    if (!p.rights.read) continue;
    for (const b of refsFromRecord(p.branches)) {
      seeds.push({
        type: 'db',
        name: p.id,
        branchName: b.name,
        commitHash: b.commitHash,
        label: `${formatProjectDisplayName(p.id, currentUserId)} (${b.name} ${shortHash(b.commitHash, 8)})`,
      });
    }
  }
  return seeds;
}

export interface CommitRefLabels {
  readonly branches: readonly string[];
  readonly tags: readonly string[];
}

export function getCommitRefLabels(
  commitId: string,
  branches: readonly BranchSummary[],
  tags: readonly TagSummary[],
): CommitRefLabels {
  return {
    branches: branches.filter((b) => b.commitHash === commitId).map((b) => b.name),
    tags: tags.filter((t) => t.commitHash === commitId).map((t) => t.name),
  };
}

export interface CommitGraphRow {
  readonly commit: CommitSummary;
  readonly index: number;
  readonly lane: number;
}

export interface CommitGraphEdge {
  readonly fromIndex: number;
  /** `null` when no parent is loaded (drawn as a fading line to the bottom) */
  readonly toIndex: number | null;
  readonly fromLane: number;
  readonly toLane: number;
}

export interface CommitGraphLayout {
  readonly rows: readonly CommitGraphRow[];
  readonly edges: readonly CommitGraphEdge[];
  readonly laneCount: number;
}

/**
 * Swim-lane layout of a newest-first commit list, ported from classic
 * `ProjectRepositoryWidget._calculatePositionForCommit`: a commit continues the
 * lane of the first track whose end lists it as a parent; otherwise it opens a
 * new lane, except the `master` head which is pinned to lane 0.
 */
export function layoutCommitGraph(
  commits: readonly CommitSummary[],
  options: { readonly mainBranch?: BranchSummary | null } = {},
): CommitGraphLayout {
  const lanes: number[] = [];
  const trackEnds: string[] = [];
  const byId = new Map<string, CommitSummary>();
  const indexOf = new Map<string, number>();
  commits.forEach((c, i) => {
    byId.set(c.id, c);
    if (!indexOf.has(c.id)) indexOf.set(c.id, i);
  });

  commits.forEach((commit, i) => {
    const track = trackEnds.findIndex((endId) => byId.get(endId)?.parents.includes(commit.id));
    if (track !== -1) {
      lanes[i] = lanes[indexOf.get(trackEnds[track]!)!]!;
      trackEnds[track] = commit.id;
      return;
    }
    if (options.mainBranch && options.mainBranch.commitHash === commit.id) {
      for (let j = 0; j < i; j += 1) lanes[j] = lanes[j]! + 1;
      trackEnds.splice(0, 0, commit.id);
      lanes[i] = 0;
      return;
    }
    trackEnds.push(commit.id);
    lanes[i] = trackEnds.length - 1;
  });

  const rows: CommitGraphRow[] = commits.map((commit, index) => ({
    commit,
    index,
    lane: lanes[index]!,
  }));
  const edges: CommitGraphEdge[] = [];
  for (const row of rows) {
    let visibleParent = false;
    for (const parentId of row.commit.parents) {
      const pIdx = indexOf.get(parentId);
      if (pIdx === undefined) continue;
      visibleParent = true;
      edges.push({ fromIndex: row.index, toIndex: pIdx, fromLane: row.lane, toLane: rows[pIdx]!.lane });
    }
    if (!visibleParent && row.commit.parents.length > 0) {
      edges.push({ fromIndex: row.index, toIndex: null, fromLane: row.lane, toLane: row.lane });
    }
  }
  const laneCount = rows.reduce((m, r) => Math.max(m, r.lane + 1), 0);
  return { rows, edges, laneCount };
}

/** Rotates a conflict item's selection like classic MergeDialog (theirs → mine → other → theirs). */
export function nextMergeSelection(item: MergeConflictItem): MergeSelection {
  if (item.selected === 'theirs') return 'mine';
  if (item.selected === 'mine') return item.other ? 'other' : 'theirs';
  return 'theirs';
}

export function mergeHasConflicts(result: MergeResult | null | undefined): boolean {
  return Boolean(result?.conflict && result.conflict.items.length > 0);
}

export function formatRelativeTime(time: number, now: number = Date.now()): string {
  const diff = Math.max(0, now - time);
  const sec = Math.floor(diff / 1000);
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} d ago`;
  return new Date(time).toISOString().slice(0, 10);
}

export function getServiceCapabilities(service: ProjectServiceLike | null | undefined): ProjectServiceCapabilities {
  const has = (fn: unknown) => typeof fn === 'function';
  const s = service ?? ({} as Partial<ProjectServiceLike>);
  const canCreateBranch = has(s.createBranch);
  const canDeleteBranch = has(s.deleteBranch);
  return {
    openProject: has(s.selectProject),
    createProject: has(s.createProject),
    deleteProject: has(s.deleteProject),
    renameProject: has(s.renameProject),
    transferProject: has(s.transferProject),
    editProjectInfo: has(s.updateProjectInfo),
    exportProject: has(s.exportProject),
    openBranch: has(s.selectBranch) || has(s.selectProject),
    createBranch: canCreateBranch,
    deleteBranch: canDeleteBranch,
    renameBranch: canCreateBranch && canDeleteBranch,
    resetBranch: has(s.setBranchHash),
    mergeBranch: has(s.merge),
    createTag: has(s.createTag),
    deleteTag: has(s.deleteTag),
    viewCommit: has(s.selectCommit),
    squashCommits: has(s.squashCommits),
    closeProject: has(s.closeProject),
    tags: has(s.getTags),
    seeds: has(s.listSeeds),
    watch: has(s.watchProjects) || has(s.watchProject),
  };
}

export interface ActionContext {
  readonly capabilities: ProjectServiceCapabilities;
  readonly config?: ProjectManagerConfig;
  readonly rights?: ProjectRights | null;
}

const WRITE_ACTIONS = new Set<ProjectManagerActionId>([
  'createBranch',
  'deleteBranch',
  'renameBranch',
  'resetBranch',
  'mergeBranch',
  'createTag',
  'deleteTag',
  'squashCommits',
  'editProjectInfo',
  'renameProject',
]);
const DELETE_ACTIONS = new Set<ProjectManagerActionId>(['deleteProject', 'transferProject']);
const READ_ACTIONS = new Set<ProjectManagerActionId>([
  'openProject',
  'openBranch',
  'viewCommit',
  'exportProject',
]);

/**
 * An action is available when the service supports it, the integrator has not
 * hidden it, and the project rights allow it (write for ref/commit changes,
 * delete for delete/transfer — as in classic ProjectInfoDialog).
 */
export function isActionAvailable(action: ProjectManagerActionId, ctx: ActionContext): boolean {
  const canCustomCreate = action === 'createProject' && typeof ctx.config?.createFlavor?.create === 'function';
  if (!ctx.capabilities[action] && !canCustomCreate) return false;
  if (ctx.config?.hiddenActions?.includes(action)) return false;
  const rights = ctx.rights;
  if (rights) {
    if (WRITE_ACTIONS.has(action) && !rights.write) return false;
    if (DELETE_ACTIONS.has(action) && !rights.delete) return false;
    if (READ_ACTIONS.has(action) && !rights.read) return false;
  }
  return true;
}

export function resolveVisibleTabs(config: ProjectManagerConfig = {}): ProjectManagerTab[] {
  const base = config.tabs && config.tabs.length > 0 ? config.tabs : ALL_PROJECT_MANAGER_TABS;
  const hidden = new Set(config.hiddenTabs ?? []);
  return ALL_PROJECT_MANAGER_TABS.filter((t) => base.includes(t) && !hidden.has(t));
}

export interface BuildProjectToolbarButtonConfig {
  readonly id?: string;
  readonly label?: string;
  readonly icon?: string;
  readonly displayMode?: ToolbarDisplayMode;
  readonly title?: string;
  readonly group?: string;
}

export interface BuildProjectToolbarItemsInput {
  readonly session: ProjectSession;
  readonly userId: string | null;
  readonly busy: string | null;
  readonly canCloseProject: boolean;
  readonly hasSyncProvider: boolean;
  readonly syncStatus: ProjectSyncStatus | null;
  readonly toolbarButton?: BuildProjectToolbarButtonConfig;
  readonly syncUpButton?: boolean | BuildProjectToolbarButtonConfig;
  readonly closeButton?: boolean | BuildProjectToolbarButtonConfig;
  readonly showIcons?: boolean;
  readonly onOpenManager: () => void | Promise<void>;
  readonly onSyncUp: () => void | Promise<void>;
  readonly onCloseProject: () => void | Promise<void>;
}

export function formatSessionToolbarLabel(session: ProjectSession, userId: string | null): string {
  if (!session.projectId) return 'Projects';
  const name = formatProjectDisplayName(session.projectId, userId);
  return session.branchName ? `${name} · ${session.branchName}` : `${name} @ ${shortHash(session.commitHash)}`;
}

/**
 * Builds toolbar items and a deterministic change-detection signature shared by
 * `<gme-project-manager>` and `wireProjectManager`.
 */
export function buildProjectToolbarItems(
  input: BuildProjectToolbarItemsInput,
): { items: ToolbarButtonItemLike[]; signature: string } {
  const btn = input.toolbarButton ?? {};
  const label = btn.label ?? formatSessionToolbarLabel(input.session, input.userId);
  const showIcons = input.showIcons === true;
  const mainIcon = btn.icon ?? (showIcons ? PM_ICON_PROJECTS : undefined);
  const mainMode = btn.displayMode ?? (showIcons ? 'icon-text' : undefined);
  const items: ToolbarButtonItemLike[] = [
    {
      id: btn.id ?? 'global:project-manager',
      kind: 'button',
      label,
      ...(mainIcon ? { icon: mainIcon } : {}),
      ...(mainMode ? { displayMode: mainMode } : {}),
      title: btn.title ?? 'Open Project Manager (projects, branches, tags & history)',
      group: btn.group ?? 'project',
      onClick: input.onOpenManager,
    },
  ];

  const sigParts: string[] = [`pm:${label}:${mainIcon ?? ''}:${mainMode ?? ''}`];
  const hasProject = Boolean(input.session.projectId);
  const isBusy = Boolean(input.busy);
  sigParts.push(`open:${hasProject}`);

  if (hasProject && input.syncUpButton) {
    const cfg = typeof input.syncUpButton === 'object' ? input.syncUpButton : {};
    const disabled = isBusy || !input.hasSyncProvider || input.syncStatus?.canSyncUp === false;
    const summary = input.syncStatus?.summary;
    const baseTitle = cfg.title ?? 'Sync Up: commit and push to bound remote';
    const title = summary ? `${baseTitle} (${summary})` : baseTitle;
    const syncIcon = cfg.icon ?? PM_ICON_SYNC_UP;
    const syncMode = cfg.displayMode ?? 'icon-only';
    const badgeText = input.syncStatus?.badgeText;
    items.push({
      id: cfg.id ?? 'project:sync-up',
      kind: 'button',
      label: cfg.label ?? 'Sync Up',
      icon: syncIcon,
      displayMode: syncMode,
      title,
      group: cfg.group ?? btn.group ?? 'project',
      disabled,
      ...(badgeText ? { badgeText } : {}),
      onClick: input.onSyncUp,
    });
    sigParts.push(`sync:${disabled}:${badgeText ?? ''}:${title}`);
  }

  if (hasProject && input.closeButton) {
    const cfg = typeof input.closeButton === 'object' ? input.closeButton : {};
    const disabled = isBusy || !input.canCloseProject;
    const title = cfg.title ?? 'Close active project';
    items.push({
      id: cfg.id ?? 'project:close',
      kind: 'button',
      label: cfg.label ?? 'Close Project',
      icon: cfg.icon ?? PM_ICON_CLOSE,
      displayMode: cfg.displayMode ?? 'icon-only',
      title,
      group: cfg.group ?? btn.group ?? 'project',
      disabled,
      onClick: input.onCloseProject,
    });
    sigParts.push(`close:${disabled}:${title}`);
  }

  return { items, signature: sigParts.join('|') };
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

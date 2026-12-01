import type { GmeClientLike } from '@webgme-viz/visualizer';

export type LibraryManagerMode = 'panel' | 'popup';

/** Classic `client.getLibraryInfo(name)`: where the library was imported from. */
export interface LibraryOrigin {
  readonly projectId?: string;
  readonly branchName?: string;
  readonly commitHash?: string;
}

export interface LibrarySummary {
  /** Fully qualified library name (`'lib'`, or `'lib.nested'` for a library of a library) */
  readonly name: string;
  /** Last namespace segment */
  readonly shortName: string;
  /** Owning library for nested libraries, `null` for top-level ones */
  readonly parent: string | null;
  readonly depth: number;
  readonly rootId: string | null;
  readonly origin: LibraryOrigin | null;
  /** Meta concepts defined directly in this library (namespace === name) */
  readonly metaNodeIds: readonly string[];
  readonly sheetCount: number;
}

/**
 * Where to import a library from (classic AddOrUpdateLibraryDialog plus a server
 * project picker): a `.webgmex` blob, an intra-deployment project URL, a
 * project/branch/commit on the server, or a server seed.
 */
export type LibrarySource =
  | { readonly kind: 'file'; readonly blobHash: string }
  | { readonly kind: 'url'; readonly url: string }
  | {
      readonly kind: 'project';
      readonly projectId: string;
      readonly branchName?: string | null;
      readonly commitHash?: string | null;
    }
  | { readonly kind: 'seed'; readonly seedName: string };

export interface LibrarySourceProject {
  readonly id: string;
  readonly branches: Readonly<Record<string, string>>;
}

/**
 * Library API consumed by `<gme-library-manager>`. Only `listLibraries` is
 * required; each optional method present enables the matching UI action.
 * `createClientLibraryService(client)` adapts the classic webgme-engine Client.
 */
export interface LibraryServiceLike {
  listLibraries(): LibrarySummary[];
  /** Notifies when libraries may have changed (e.g. a territory on the project ROOT) */
  onChange?(listener: () => void): () => void;
  addLibrary?(name: string, source: LibrarySource): Promise<void>;
  /** `source === null` refreshes from the recorded origin branch */
  updateLibrary?(name: string, source: LibrarySource | null): Promise<void>;
  removeLibrary?(name: string): Promise<void>;
  renameLibrary?(oldName: string, newName: string): Promise<void>;
  /** Projects (and their branches) that can be imported as libraries */
  listSourceProjects?(): Promise<LibrarySourceProject[]>;
  listSeeds?(): Promise<string[]>;
}

export interface LibraryServiceCapabilities {
  readonly add: boolean;
  readonly update: boolean;
  readonly remove: boolean;
  readonly rename: boolean;
  readonly sourceProjects: boolean;
  readonly seeds: boolean;
}

export type LibraryManagerActionId = 'add' | 'update' | 'refresh' | 'remove' | 'rename' | 'view' | 'follow';

export interface LibraryManagerConfig {
  /** Blacklist actions regardless of service capability */
  readonly hiddenActions?: readonly LibraryManagerActionId[];
  /** Source tabs offered when adding / updating (default all supported) */
  readonly sources?: readonly LibrarySource['kind'][];
  /** Uploads a `.webgmex` file to blob storage and resolves to its blob hash */
  readonly uploadPackage?: (file: File) => Promise<string>;
  /** Replace built-in confirm prompts */
  readonly confirm?: (request: { title: string; message: string; danger?: boolean }) => boolean | Promise<boolean>;
}

export const LIBRARY_NAME_SEPARATOR = '.';

export function getLibraryCapabilities(service: LibraryServiceLike | null | undefined): LibraryServiceCapabilities {
  const has = (fn: unknown) => typeof fn === 'function';
  return {
    add: has(service?.addLibrary),
    update: has(service?.updateLibrary),
    remove: has(service?.removeLibrary),
    rename: has(service?.renameLibrary),
    sourceProjects: has(service?.listSourceProjects),
    seeds: has(service?.listSeeds),
  };
}

/** Library names become namespaces, so they may not contain `.` (the namespace separator). */
export function validateLibraryName(name: string, existing: readonly string[] = []): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Library name is required.';
  if (trimmed.includes(LIBRARY_NAME_SEPARATOR)) return 'Library name may not contain "."';
  if (!/^[0-9a-zA-Z_-]+$/.test(trimmed)) return 'Library name may only contain letters, digits, "_" and "-".';
  if (existing.includes(trimmed)) return `A library named "${trimmed}" already exists.`;
  return null;
}

/**
 * Parses an intra-deployment WebGME project URL (`?project=…&branch=…&commit=…`),
 * like classic AddOrUpdateLibraryDialog. Returns `null` without a project id.
 */
export function parseProjectUrl(url: string): (LibraryOrigin & { readonly projectId: string }) | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  const queryStart = trimmed.indexOf('?');
  const query = queryStart >= 0 ? trimmed.slice(queryStart + 1).split('#')[0]! : '';
  const params = new URLSearchParams(query);
  const projectId = params.get('project');
  if (!projectId) return null;
  const branchName = params.get('branch') || undefined;
  const commitHash = params.get('commit') || undefined;
  return { projectId, ...(branchName ? { branchName } : {}), ...(commitHash ? { commitHash } : {}) };
}

/**
 * Turns a `LibrarySource` into the argument of classic `client.addLibrary` /
 * `updateLibrary`: a blob hash or seed name string, or `{ projectId, branchName, commitHash }`.
 */
export function toClientLibraryArgument(source: LibrarySource): string | LibraryOrigin {
  switch (source.kind) {
    case 'file':
      if (!source.blobHash.trim()) throw new Error('A .webgmex package (blob hash) is required.');
      return source.blobHash.trim();
    case 'seed':
      if (!source.seedName.trim()) throw new Error('A seed name is required.');
      return source.seedName.trim();
    case 'url': {
      const parsed = parseProjectUrl(source.url);
      if (!parsed) throw new Error('Provided url is not valid, it must at least contain a project id.');
      return parsed;
    }
    default: {
      if (!source.projectId) throw new Error('A source project is required.');
      const info: { projectId: string; branchName?: string; commitHash?: string } = { projectId: source.projectId };
      if (source.commitHash) info.commitHash = source.commitHash;
      else info.branchName = source.branchName || 'master';
      return info;
    }
  }
}

export function formatLibraryOrigin(origin: LibraryOrigin | null | undefined): string {
  if (!origin?.projectId) return 'Imported from file (no origin project)';
  const where = origin.branchName ? `branch ${origin.branchName}` : 'commit';
  const hash = origin.commitHash ? ` @ ${origin.commitHash.replace(/^#/, '').slice(0, 7)}` : '';
  return `${origin.projectId} · ${where}${hash}`;
}

/** Origins recorded with a branch can be refreshed in place (classic "Refresh from branch"). */
export function canRefreshFromOrigin(origin: LibraryOrigin | null | undefined): boolean {
  return Boolean(origin?.projectId && origin.branchName);
}

/**
 * Collects library summaries from a client exposing the classic library API
 * (`getLibraryNames`, `getLibraryInfo`, ROOT `getLibraryRootId`, meta node
 * namespaces). Nested libraries follow their parent.
 */
export function collectLibraries(
  client: GmeClientLike & { getLibraryInfo?(name: string): LibraryOrigin | null | undefined },
): LibrarySummary[] {
  const names = [...(client.getLibraryNames?.() ?? [])].sort((a, b) => a.localeCompare(b));
  const root = client.getNode('');
  const metaNodes = client.getAllMetaNodes?.() ?? [];
  return names.map((name) => {
    const segments = name.split(LIBRARY_NAME_SEPARATOR);
    const rootId = root?.getLibraryRootId?.(name) ?? null;
    const sheets = rootId !== null ? client.getNode(rootId)?.getRegistry('MetaSheets') : undefined;
    return {
      name,
      shortName: segments[segments.length - 1]!,
      parent: segments.length > 1 ? segments.slice(0, -1).join(LIBRARY_NAME_SEPARATOR) : null,
      depth: segments.length - 1,
      rootId,
      origin: client.getLibraryInfo?.(name) ?? null,
      metaNodeIds: metaNodes.filter((n) => (n.getNamespace?.() ?? '') === name).map((n) => n.getId()),
      sheetCount: Array.isArray(sheets) ? sheets.length : 0,
    };
  });
}

export function isTopLevelLibrary(name: string): boolean {
  return !name.includes(LIBRARY_NAME_SEPARATOR);
}

export function isLibraryActionAvailable(
  action: LibraryManagerActionId,
  ctx: {
    capabilities: LibraryServiceCapabilities;
    config?: LibraryManagerConfig;
    library?: LibrarySummary | null;
    readOnly?: boolean;
  },
): boolean {
  if (ctx.config?.hiddenActions?.includes(action)) return false;
  const lib = ctx.library ?? null;
  const writable = !ctx.readOnly && (!lib || isTopLevelLibrary(lib.name));
  switch (action) {
    case 'add':
      return ctx.capabilities.add && !ctx.readOnly;
    case 'update':
      return ctx.capabilities.update && writable;
    case 'refresh':
      return ctx.capabilities.update && writable && canRefreshFromOrigin(lib?.origin);
    case 'remove':
      return ctx.capabilities.remove && writable;
    case 'rename':
      return ctx.capabilities.rename && writable;
    case 'view':
      return Boolean(lib?.rootId !== null && lib?.rootId !== undefined);
    case 'follow':
      return Boolean(lib?.origin?.projectId);
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object' && 'message' in err) return String((err as { message: unknown }).message);
  return String(err);
}

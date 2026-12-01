import type { GmeClientLike } from '@webgme-viz/visualizer';
import {
  collectLibraries,
  toClientLibraryArgument,
  type LibraryOrigin,
  type LibraryServiceLike,
  type LibrarySourceProject,
} from './core.js';

type Cb<T = unknown> = (err: unknown, result?: T) => void;

/**
 * Structural subset of the classic `webgme-engine` browser Client library API
 * (`libraries.js` + `gmeServerRequests.js`).
 */
export interface WebGmeLibraryClientLike extends GmeClientLike {
  getLibraryInfo?(libraryName: string): LibraryOrigin | null | undefined;
  addLibrary?(name: string, blobHashLibraryInfoOrSeedName: string | LibraryOrigin, cb: Cb): void;
  updateLibrary?(name: string, blobHashLibraryInfoOrSeedName: string | LibraryOrigin | null, cb: Cb): void;
  /** Synchronous: mutates ROOT and saves a commit */
  removeLibrary?(libraryName: string): void;
  /** Synchronous: mutates ROOT and saves a commit */
  renameLibrary?(oldName: string, newName: string): void;
  getProjects?(options: Record<string, unknown>, cb: Cb<Array<{ _id: string; branches?: Record<string, string> }>>): void;
}

type FetchLike = (
  url: string,
  init?: { method?: string; credentials?: 'include' | 'same-origin' },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface ClientLibraryServiceOptions {
  /** Overrides `client.getProjects({ branches: true })` for the "server project" source */
  readonly listSourceProjects?: () => Promise<LibrarySourceProject[]>;
  /** Seed names; overrides `GET <rest>/seeds` */
  readonly seeds?: readonly string[];
  /** webgme REST router base for `GET seeds` (default `'api'`); `false` disables it */
  readonly restBaseUrl?: string | false;
  readonly fetch?: FetchLike;
}

function call<T>(invoke: (cb: Cb<T>) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    invoke((err, result) => {
      if (err) reject(err instanceof Error ? err : new Error(String(err)));
      else resolve(result as T);
    });
  });
}

async function sync(fn: () => void): Promise<void> {
  fn();
}

/**
 * Adapts a classic webgme-engine browser Client to `LibraryServiceLike`.
 * Methods the client lacks are omitted so the UI hides the matching actions.
 * `onChange` keeps a territory on the project ROOT and its children (library roots).
 */
export function createClientLibraryService(
  client: WebGmeLibraryClientLike,
  options: ClientLibraryServiceOptions = {},
): LibraryServiceLike {
  const c = client;
  const rest = options.restBaseUrl === false ? null : (options.restBaseUrl ?? 'api').replace(/\/$/, '');
  const fetchFn: FetchLike | undefined =
    options.fetch ?? (globalThis as { fetch?: FetchLike }).fetch?.bind(globalThis);

  const service: LibraryServiceLike = {
    listLibraries: () => collectLibraries(c),
    onChange(listener) {
      const territoryId = c.addUI(null, () => listener());
      c.updateTerritory(territoryId, { '': { children: 1 } });
      return () => c.removeUI(territoryId);
    },
  };

  if (c.addLibrary) {
    service.addLibrary = (name, source) =>
      call((cb) => c.addLibrary!(name.trim(), toClientLibraryArgument(source), cb)).then(() => undefined);
  }
  if (c.updateLibrary) {
    service.updateLibrary = (name, source) =>
      call((cb) => c.updateLibrary!(name, source ? toClientLibraryArgument(source) : null, cb)).then(
        () => undefined,
      );
  }
  if (c.removeLibrary) {
    service.removeLibrary = (name) => sync(() => c.removeLibrary!(name));
  }
  if (c.renameLibrary) {
    service.renameLibrary = (oldName, newName) => sync(() => c.renameLibrary!(oldName, newName.trim()));
  }

  if (options.listSourceProjects) {
    service.listSourceProjects = options.listSourceProjects;
  } else if (c.getProjects) {
    service.listSourceProjects = async () => {
      const list = await call<Array<{ _id: string; branches?: Record<string, string> }>>((cb) =>
        c.getProjects!({ branches: true, rights: true, info: true }, cb),
      );
      return (list ?? []).map((p) => ({ id: p._id, branches: { ...(p.branches ?? {}) } }));
    };
  }

  if (options.seeds) {
    const seeds = [...options.seeds];
    service.listSeeds = async () => seeds;
  } else if (rest !== null && fetchFn) {
    service.listSeeds = async () => {
      try {
        const res = await fetchFn(`${rest}/seeds`, { method: 'GET', credentials: 'include' });
        if (!res.ok) return [];
        const body = await res.json();
        return Array.isArray(body) ? body.map(String) : [];
      } catch {
        return [];
      }
    };
  }

  return service;
}

/** True when the client exposes the classic library API (`getLibraryNames`). */
export function isWebGmeLibraryClient(client: unknown): client is WebGmeLibraryClientLike {
  return Boolean(client && typeof (client as WebGmeLibraryClientLike).getLibraryNames === 'function');
}

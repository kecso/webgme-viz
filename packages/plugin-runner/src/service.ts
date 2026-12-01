import type { GmeClientLike } from '@webgme-viz/visualizer';
import type {
  PluginExecutionRequest,
  PluginMessage,
  PluginMetadata,
  PluginResult,
  PluginServiceCapabilities,
  PluginServiceLike,
} from './core.js';

type FetchLike = (
  url: string,
  init?: { method?: string; credentials?: 'include' | 'same-origin' },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface ClientPluginServiceOptions {
  /** webgme REST router base URL (default `'api'`); pass `false` to disable REST lookups */
  readonly restBaseUrl?: string | false;
  /** Explicit static list of available plugin IDs (skips `GET <rest>/plugins`) */
  readonly availablePlugins?: readonly string[];
  /** Pre-loaded plugin metadata map (skips `GET <rest>/plugins/:id/metadata`) */
  readonly metadataById?: Readonly<Record<string, PluginMetadata>>;
  /** Custom fetch implementation (default `globalThis.fetch`) */
  readonly fetch?: FetchLike;
  /** Builds a download URL for an artifact blob hash (default `'rest/blob/download/<hash>'`) */
  readonly blobDownloadUrl?: (hash: string) => string;
}

function normalizePluginResult(
  raw: unknown,
  pluginId: string,
  fallbackError?: string,
): PluginResult {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  const rawMessages = Array.isArray(obj?.['messages']) ? obj!['messages'] : [];
  const messages: PluginMessage[] = rawMessages
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
    .map((m) => ({
      severity: typeof m['severity'] === 'string' ? m['severity'] : 'info',
      message: String(m['message'] ?? ''),
      activeNode:
        m['activeNode'] && typeof m['activeNode'] === 'object'
          ? (m['activeNode'] as { id?: string; name?: string })
          : null,
      commitHash: typeof m['commitHash'] === 'string' ? m['commitHash'] : undefined,
    }));

  const artifacts = Array.isArray(obj?.['artifacts'])
    ? obj!['artifacts'].filter((a): a is string => typeof a === 'string')
    : [];

  const commits = Array.isArray(obj?.['commits'])
    ? obj!['commits']
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map((c) => ({
          commitHash: typeof c['commitHash'] === 'string' ? c['commitHash'] : undefined,
          branchName: typeof c['branchName'] === 'string' ? c['branchName'] : undefined,
          status: typeof c['status'] === 'string' ? c['status'] : undefined,
        }))
    : undefined;

  return {
    success: Boolean(obj?.['success']) && !fallbackError,
    pluginId: typeof obj?.['pluginId'] === 'string' ? obj['pluginId'] : pluginId,
    pluginName: typeof obj?.['pluginName'] === 'string' ? obj['pluginName'] : pluginId,
    startTime: (obj?.['startTime'] as string | number | null | undefined) ?? null,
    finishTime: (obj?.['finishTime'] as string | number | null | undefined) ?? null,
    error: fallbackError ?? (typeof obj?.['error'] === 'string' ? obj['error'] : null),
    messages,
    artifacts,
    commits,
    projectId: typeof obj?.['projectId'] === 'string' ? obj['projectId'] : null,
  };
}

function normalizeMetadata(pluginId: string, raw: unknown): PluginMetadata {
  if (!raw || typeof raw !== 'object') {
    return { id: pluginId, name: pluginId };
  }
  const obj = raw as Record<string, unknown>;
  return {
    id: typeof obj['id'] === 'string' ? obj['id'] : pluginId,
    name: typeof obj['name'] === 'string' ? obj['name'] : pluginId,
    version: typeof obj['version'] === 'string' ? obj['version'] : undefined,
    description: typeof obj['description'] === 'string' ? obj['description'] : undefined,
    disableServerSideExecution: Boolean(obj['disableServerSideExecution']),
    disableBrowserSideExecution: Boolean(obj['disableBrowserSideExecution']),
    writeAccessRequired: Boolean(obj['writeAccessRequired']),
    canBeAborted: Boolean(obj['canBeAborted']),
    configStructure: Array.isArray(obj['configStructure'])
      ? (obj['configStructure'] as PluginMetadata['configStructure'])
      : undefined,
  };
}

/**
 * Adapts a live `webgme-engine` browser `Client` + its REST `/api/plugins` endpoints
 * into a `PluginServiceLike` for `<gme-plugin-runner>`.
 */
export function createClientPluginService(
  client: GmeClientLike,
  options: ClientPluginServiceOptions = {},
): PluginServiceLike {
  const restEnabled = options.restBaseUrl !== false;
  const restBase =
    typeof options.restBaseUrl === 'string' ? options.restBaseUrl.replace(/\/$/, '') : 'api';
  const fetchFn: FetchLike | undefined =
    options.fetch ??
    (typeof globalThis.fetch === 'function' ? (globalThis.fetch.bind(globalThis) as FetchLike) : undefined);

  const metadataCache = new Map<string, PluginMetadata>(
    Object.entries(options.metadataById ?? {}),
  );
  let cachedPluginList: string[] | null = options.availablePlugins
    ? [...options.availablePlugins]
    : null;

  const capabilities: PluginServiceCapabilities = {
    runBrowser: typeof client.runBrowserPlugin === 'function',
    runServer: typeof client.runServerPlugin === 'function',
    abort: typeof client.abortPlugin === 'function',
  };

  async function fetchJson(path: string): Promise<unknown> {
    if (!restEnabled || !fetchFn) return null;
    try {
      const res = await fetchFn(`${restBase}/${path.replace(/^\//, '')}`, {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  return {
    capabilities,

    async listAvailablePlugins(): Promise<readonly string[]> {
      if (cachedPluginList) return cachedPluginList;
      const body = await fetchJson('plugins');
      if (Array.isArray(body)) {
        cachedPluginList = body.filter((p): p is string => typeof p === 'string');
        return cachedPluginList;
      }
      return [];
    },

    async getPluginMetadata(pluginId: string): Promise<PluginMetadata> {
      const cached = metadataCache.get(pluginId);
      if (cached) return cached;
      const body = await fetchJson(`plugins/${encodeURIComponent(pluginId)}/metadata`);
      const meta = normalizeMetadata(pluginId, body);
      metadataCache.set(pluginId, meta);
      return meta;
    },

    async runPlugin(request: PluginExecutionRequest): Promise<PluginResult> {
      const side =
        request.executionSide ??
        (capabilities.runServer ? 'server' : capabilities.runBrowser ? 'browser' : null);
      if (!side) {
        throw new Error('Attached WebGME client does not support browser or server plugin execution.');
      }

      const runner = side === 'server' ? client.runServerPlugin : client.runBrowserPlugin;
      if (typeof runner !== 'function') {
        throw new Error(`Client does not support ${side}-side plugin execution.`);
      }

      const context = client.getCurrentPluginContext
        ? client.getCurrentPluginContext(
            request.pluginId,
            request.activeNodeId,
            request.activeSelection,
          )
        : {
            managerConfig: {
              activeNode: request.activeNodeId,
              activeSelection: [...request.activeSelection],
              branchName: client.getActiveBranchName?.() ?? undefined,
              commitHash: client.getActiveCommitHash?.() ?? undefined,
              namespace: '',
            },
            pluginConfig: {},
          };

      if (request.pluginConfig) {
        context['pluginConfig'] = { ...request.pluginConfig };
      }

      return new Promise<PluginResult>((resolve) => {
        runner.call(client, request.pluginId, context, (err: unknown, rawResult?: unknown) => {
          if (err) {
            const msg = err instanceof Error ? err.message : String(err);
            resolve(normalizePluginResult(rawResult, request.pluginId, msg));
          } else {
            resolve(normalizePluginResult(rawResult, request.pluginId));
          }
        });
      });
    },

    abortPlugin: capabilities.abort ? (id) => client.abortPlugin?.(id) : undefined,
    blobDownloadUrl:
      options.blobDownloadUrl ?? ((hash: string) => `rest/blob/download/${encodeURIComponent(hash)}`),
  };
}

export interface InMemoryPluginEntry {
  readonly metadata: PluginMetadata;
  readonly run: (
    request: PluginExecutionRequest,
  ) => Promise<Partial<PluginResult>> | Partial<PluginResult>;
}

/**
 * In-memory `PluginServiceLike` for unit tests, Storybook, and the browser playground.
 */
export class InMemoryPluginService implements PluginServiceLike {
  public readonly capabilities: PluginServiceCapabilities;
  private readonly plugins = new Map<string, InMemoryPluginEntry>();

  constructor(
    entries: readonly InMemoryPluginEntry[] = [],
    capabilities: Partial<PluginServiceCapabilities> = {},
  ) {
    for (const e of entries) {
      this.plugins.set(e.metadata.id, e);
    }
    this.capabilities = {
      runBrowser: capabilities.runBrowser ?? true,
      runServer: capabilities.runServer ?? true,
      abort: capabilities.abort ?? false,
    };
  }

  register(entry: InMemoryPluginEntry): void {
    this.plugins.set(entry.metadata.id, entry);
  }

  async listAvailablePlugins(): Promise<readonly string[]> {
    return Array.from(this.plugins.keys());
  }

  async getPluginMetadata(pluginId: string): Promise<PluginMetadata> {
    const found = this.plugins.get(pluginId);
    return found ? found.metadata : { id: pluginId, name: pluginId };
  }

  async runPlugin(request: PluginExecutionRequest): Promise<PluginResult> {
    const found = this.plugins.get(request.pluginId);
    if (!found) {
      return {
        success: false,
        pluginId: request.pluginId,
        pluginName: request.pluginId,
        error: `Unknown plugin '${request.pluginId}'.`,
        messages: [],
        artifacts: [],
      };
    }
    const startTime = Date.now();
    try {
      const partial = await found.run(request);
      return {
        success: partial.success ?? true,
        pluginId: found.metadata.id,
        pluginName: found.metadata.name,
        startTime,
        finishTime: Date.now(),
        error: partial.error ?? null,
        messages: partial.messages ?? [],
        artifacts: partial.artifacts ?? [],
        commits: partial.commits,
        projectId: partial.projectId ?? null,
      };
    } catch (err) {
      return {
        success: false,
        pluginId: found.metadata.id,
        pluginName: found.metadata.name,
        startTime,
        finishTime: Date.now(),
        error: err instanceof Error ? err.message : String(err),
        messages: [],
        artifacts: [],
      };
    }
  }

  blobDownloadUrl(hash: string): string {
    return `rest/blob/download/${encodeURIComponent(hash)}`;
  }
}

import type {
  GmeClientConnectionResult,
  GmeClientConnector,
  GmeClientConnectOptions,
  GmeClientLike,
} from '@webgme-viz/visualizer';

/**
 * Minimal structural interface of a classic `webgme-engine` browser `Client`
 * (e.g. `window.GME.classes.Client` served by WebGME's `/dist/webgme.classes.build.js`).
 */
export interface WebGmeNativeClientLike extends GmeClientLike {
  connectToDatabase(callback: (err: unknown) => void): void;
  disconnectFromDatabase?(callback?: (err: unknown) => void): void;
  selectProject(
    projectId: string,
    branchName: string | null | undefined,
    callback: (err: unknown) => void,
  ): void;
  selectBranch?(branchName: string, hashUpdateHandler?: unknown, callback?: (err: unknown) => void): void;
}

export type WebGmeClientConstructor = new (config?: Record<string, unknown>) => WebGmeNativeClientLike;

export interface WebGmeBrowserConnectorOptions {
  /** Optional explicit Client constructor; defaults to `(globalThis as any).GME?.classes?.Client`. */
  readonly ClientCtor?: WebGmeClientConstructor;
  /** Optional raw gmeConfig passed to `new Client(gmeConfig)`. */
  readonly gmeConfig?: Record<string, unknown>;
}

/**
 * Wraps an already-constructed `GmeClientLike` (e.g., from classic WebGME, a
 * mock client, or custom SDK) as a `GmeClientConnector` for `<gme-app>`.
 */
export function createStaticClientConnector(
  client: GmeClientLike,
  defaults: {
    readonly projectId?: string | null;
    readonly branchName?: string | null;
    readonly onDisconnect?: () => Promise<void> | void;
  } = {},
): GmeClientConnector {
  return {
    async connect(options: GmeClientConnectOptions): Promise<GmeClientConnectionResult> {
      return {
        client,
        projectId: options.projectId ?? defaults.projectId ?? null,
        branchName: options.branchName ?? defaults.branchName ?? null,
        disconnect: defaults.onDisconnect,
      };
    },
  };
}

function parseServerUrl(serverUrl: string): {
  origin: string;
  protocol: string;
  hostname: string;
  port: number;
} {
  const url = new URL(serverUrl);
  const protocol = url.protocol.replace(/:$/, '');
  return {
    origin: url.origin,
    protocol,
    hostname: url.hostname,
    port: url.port ? Number(url.port) : protocol === 'https' ? 443 : 80,
  };
}

function promisifyCallback(invoke: (cb: (err: unknown) => void) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    invoke((err) => {
      if (err) reject(err instanceof Error ? err : new Error(String(err)));
      else resolve();
    });
  });
}

/**
 * Connects `<gme-app server="..." project="..." branch="...">` to a live
 * `webgme-engine` server using either an injected `ClientCtor` or the browser
 * global `GME.classes.Client` (without bundling Socket.IO or RequireJS).
 *
 * `serverUrl` is exposed to the client config as `server: { protocol, host, port }`
 * plus `serverUrl`. The stock client ignores both and talks to the page origin, so a
 * cross-origin `serverUrl` without a custom `ClientCtor` is rejected with a clear error.
 */
export function createWebGmeBrowserConnector(
  options: WebGmeBrowserConnectorOptions = {},
): GmeClientConnector {
  return {
    async connect(connectOpts: GmeClientConnectOptions): Promise<GmeClientConnectionResult> {
      const globalGme = (globalThis as { GME?: { classes?: { Client?: WebGmeClientConstructor } } }).GME;
      const Ctor = options.ClientCtor ?? globalGme?.classes?.Client;
      if (!Ctor) {
        throw new Error(
          'WebGME browser Client constructor not found. Pass `ClientCtor` or load `/dist/webgme.classes.build.js` before connecting `<gme-app>`.',
        );
      }

      const cfg: Record<string, unknown> = { ...(options.gmeConfig ?? {}) };
      if (connectOpts.serverUrl) {
        const target = parseServerUrl(connectOpts.serverUrl);
        const pageOrigin = (globalThis as { location?: { origin?: string } }).location?.origin;
        if (!options.ClientCtor && pageOrigin && pageOrigin !== target.origin) {
          // The stock browser Client (webgme.classes.build.js) always opens its socket on the
          // page origin and only reads `gmeConfig.server.port` for karma runs.
          throw new Error(
            `The stock WebGME browser Client connects to the page origin (${pageOrigin}), not to "${target.origin}". ` +
              'Serve the page from the WebGME server, proxy /socket.io, /api and /rest to it, or pass a custom `ClientCtor`.',
          );
        }
        cfg['server'] = {
          ...(typeof cfg['server'] === 'object' && cfg['server'] !== null ? cfg['server'] : {}),
          protocol: target.protocol,
          host: target.hostname,
          port: target.port,
        };
        cfg['serverUrl'] = connectOpts.serverUrl;
      }

      const client = new Ctor(cfg);
      await promisifyCallback((cb) => client.connectToDatabase(cb));

      if (connectOpts.projectId) {
        await promisifyCallback((cb) =>
          client.selectProject(connectOpts.projectId!, connectOpts.branchName ?? 'master', cb),
        );
      }

      return {
        client,
        projectId: connectOpts.projectId ?? null,
        branchName: connectOpts.branchName ?? null,
        disconnect: client.disconnectFromDatabase
          ? () => promisifyCallback((cb) => client.disconnectFromDatabase!(cb))
          : undefined,
      };
    },
  };
}

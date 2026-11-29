import { getResultTransferables, getSnapshotTransferables } from './codec.js';
import type {
  IRouteEngine,
  RouterCapabilities,
  RoutingResult,
  RoutingSnapshot,
} from './types.js';

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  terminate(): void;
}

interface WorkerRequestMsg {
  type: 'route';
  snapshot: RoutingSnapshot;
}

interface WorkerResponseMsg {
  type: 'result' | 'error';
  epoch: number;
  result?: RoutingResult;
  error?: string;
}

/**
 * Host-side adapter executing any Worker-hosted JS or WebAssembly IRouteEngine
 * over zero-copy transferable TypedArrays with epoch-based stale-frame cancellation.
 */
export class WorkerRouteEngine implements IRouteEngine {
  readonly id: string;
  readonly capabilities: RouterCapabilities;

  private worker: WorkerLike;
  private latestEpoch = 0;
  private pending = new Map<
    number,
    { resolve: (res: RoutingResult) => void; reject: (err: Error) => void }
  >();

  private readonly onMessage = (ev: MessageEvent<WorkerResponseMsg>): void => {
    const msg = ev.data;
    if (!msg) return;
    const entry = this.pending.get(msg.epoch);
    if (!entry) return;
    this.pending.delete(msg.epoch);

    if (msg.type === 'error') {
      entry.reject(new Error(msg.error ?? 'Worker routing failed'));
      return;
    }

    // Drop stale epochs that finished out of order
    if (msg.epoch < this.latestEpoch) {
      entry.reject(new Error('Routing request superseded by newer epoch'));
      return;
    }

    if (msg.result) {
      entry.resolve(msg.result);
    }
  };

  constructor(
    worker: WorkerLike,
    options: { id?: string; capabilities?: Partial<RouterCapabilities> } = {},
  ) {
    this.id = options.id ?? 'worker-router';
    this.capabilities = {
      obstacleAvoidance: options.capabilities?.obstacleAvoidance ?? true,
      orthogonal: options.capabilities?.orthogonal ?? true,
      incremental: options.capabilities?.incremental ?? true,
      customWaypoints: options.capabilities?.customWaypoints ?? true,
    };
    this.worker = worker;
    this.worker.addEventListener('message', this.onMessage);
  }

  route(snapshot: RoutingSnapshot, signal?: AbortSignal): Promise<RoutingResult> {
    this.latestEpoch = Math.max(this.latestEpoch, snapshot.epoch);

    // Reject older superseded pending requests immediately
    for (const [epoch, entry] of Array.from(this.pending.entries())) {
      if (epoch < this.latestEpoch) {
        this.pending.delete(epoch);
        entry.reject(new Error('Routing request superseded by newer epoch'));
      }
    }

    return new Promise<RoutingResult>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Routing aborted'));
        return;
      }

      const onAbort = () => {
        this.pending.delete(snapshot.epoch);
        reject(new Error('Routing aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      this.pending.set(snapshot.epoch, {
        resolve: (res) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(res);
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      });

      const msg: WorkerRequestMsg = { type: 'route', snapshot };
      this.worker.postMessage(msg, getSnapshotTransferables(snapshot));
    });
  }

  dispose(): void {
    this.worker.removeEventListener('message', this.onMessage);
    for (const entry of this.pending.values()) {
      entry.reject(new Error('WorkerRouteEngine disposed'));
    }
    this.pending.clear();
    this.worker.terminate();
  }
}

/**
 * Worker-side helper: attach any synchronous or WASM `IRouteEngine` inside a
 * DedicatedWorkerGlobalScope to speak the zero-copy `WorkerRouteEngine` protocol.
 */
export function attachWorkerRouterHandler(
  scope: {
    addEventListener(type: 'message', listener: (ev: MessageEvent<WorkerRequestMsg>) => void): void;
    postMessage(message: unknown, transfer?: Transferable[]): void;
  },
  engine: IRouteEngine,
): void {
  scope.addEventListener('message', async (ev) => {
    const msg = ev.data;
    if (!msg || msg.type !== 'route') return;
    try {
      const result = await engine.route(msg.snapshot);
      const response: WorkerResponseMsg = {
        type: 'result',
        epoch: msg.snapshot.epoch,
        result,
      };
      scope.postMessage(response, getResultTransferables(result));
    } catch (err) {
      const response: WorkerResponseMsg = {
        type: 'error',
        epoch: msg.snapshot.epoch,
        error: err instanceof Error ? err.message : String(err),
      };
      scope.postMessage(response);
    }
  });
}

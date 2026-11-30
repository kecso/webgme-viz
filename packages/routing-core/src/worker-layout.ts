import type {
  ILayoutEngine,
  LayoutCapabilities,
  LayoutResult,
  LayoutSnapshot,
} from './layout.js';
import type { WorkerLike } from './worker-router.js';

interface WorkerLayoutRequestMsg {
  type: 'layout';
  snapshot: LayoutSnapshot;
}

interface WorkerLayoutResponseMsg {
  type: 'layout-result' | 'layout-error';
  epoch: number;
  result?: LayoutResult;
  error?: string;
}

/**
 * Host-side adapter executing any Worker-hosted `ILayoutEngine` (built-in MIT
 * engines or optional plugins like ELK/dagre/WASM) with monotonic epoch cancellation.
 */
export class WorkerLayoutEngine implements ILayoutEngine {
  readonly id: string;
  readonly capabilities: LayoutCapabilities;

  private worker: WorkerLike;
  private latestEpoch = 0;
  private pending = new Map<
    number,
    { resolve: (res: LayoutResult) => void; reject: (err: Error) => void }
  >();

  private readonly onMessage = (ev: MessageEvent<WorkerLayoutResponseMsg>): void => {
    const msg = ev.data;
    if (!msg) return;
    const entry = this.pending.get(msg.epoch);
    if (!entry) return;
    this.pending.delete(msg.epoch);

    if (msg.type === 'layout-error') {
      entry.reject(new Error(msg.error ?? 'Worker layout failed'));
      return;
    }

    if (msg.epoch < this.latestEpoch) {
      entry.reject(new Error('Layout request superseded by newer epoch'));
      return;
    }

    if (msg.result) {
      entry.resolve(msg.result);
    }
  };

  constructor(
    worker: WorkerLike,
    options: { id?: string; capabilities?: Partial<LayoutCapabilities> } = {},
  ) {
    this.id = options.id ?? 'worker-layout';
    this.capabilities = {
      supportsDirections: options.capabilities?.supportsDirections ?? true,
      supportsPinnedNodes: options.capabilities?.supportsPinnedNodes ?? true,
      producesRoutes: options.capabilities?.producesRoutes ?? false,
    };
    this.worker = worker;
    this.worker.addEventListener('message', this.onMessage);
  }

  layout(snapshot: LayoutSnapshot, signal?: AbortSignal): Promise<LayoutResult> {
    this.latestEpoch = Math.max(this.latestEpoch, snapshot.epoch);

    for (const [epoch, entry] of Array.from(this.pending.entries())) {
      if (epoch < this.latestEpoch) {
        this.pending.delete(epoch);
        entry.reject(new Error('Layout request superseded by newer epoch'));
      }
    }

    return new Promise<LayoutResult>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Layout aborted'));
        return;
      }

      const onAbort = () => {
        this.pending.delete(snapshot.epoch);
        reject(new Error('Layout aborted'));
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

      const msg: WorkerLayoutRequestMsg = { type: 'layout', snapshot };
      this.worker.postMessage(msg);
    });
  }

  dispose(): void {
    this.worker.removeEventListener('message', this.onMessage);
    for (const entry of this.pending.values()) {
      entry.reject(new Error('WorkerLayoutEngine disposed'));
    }
    this.pending.clear();
    this.worker.terminate();
  }
}

/**
 * Worker-side helper: attach any `ILayoutEngine` inside a DedicatedWorkerGlobalScope
 * to speak the `WorkerLayoutEngine` protocol.
 */
export function attachWorkerLayoutHandler(
  scope: {
    addEventListener(
      type: 'message',
      listener: (ev: MessageEvent<WorkerLayoutRequestMsg>) => void,
    ): void;
    postMessage(message: unknown): void;
  },
  engine: ILayoutEngine,
): void {
  scope.addEventListener('message', async (ev) => {
    const msg = ev.data;
    if (!msg || msg.type !== 'layout') return;
    try {
      const result = await engine.layout(msg.snapshot);
      const response: WorkerLayoutResponseMsg = {
        type: 'layout-result',
        epoch: msg.snapshot.epoch,
        result,
      };
      scope.postMessage(response);
    } catch (err) {
      const response: WorkerLayoutResponseMsg = {
        type: 'layout-error',
        epoch: msg.snapshot.epoch,
        error: err instanceof Error ? err.message : String(err),
      };
      scope.postMessage(response);
    }
  });
}

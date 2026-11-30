# Custom & WebAssembly Router Authoring Guide

`@webgme-viz/routing-core` separates **routing geometry** (`IRouteEngine`) from canvas rendering and SVG post-processing (corner rounding, Bezier smoothing, jump-crossing arcs, labels).

## 1. Implementing `IRouteEngine`

All routers consume a flat, zero-copy `RoutingSnapshot` (`Float32Array` / `Uint32Array`) and return a packed `RoutingResult`:

```ts
import {
  EDGE_STRIDE,
  PORT_STRIDE,
  type IRouteEngine,
  type RoutingResult,
  type RoutingSnapshot,
} from '@webgme-viz/routing-core';

export class CustomRouter implements IRouteEngine {
  readonly id = 'my-custom-router';
  readonly capabilities = {
    obstacleAvoidance: true,
    orthogonal: true,
    incremental: false,
    customWaypoints: true,
  };

  async route(snapshot: RoutingSnapshot): Promise<RoutingResult> {
    const t0 = performance.now();
    const edgeIndex: number[] = [];
    const points: number[] = [];

    const edgeCount = snapshot.edges.length / EDGE_STRIDE;
    for (let e = 0; e < edgeCount; e++) {
      const off = e * EDGE_STRIDE;
      const srcOff = snapshot.edges[off + 1]! * PORT_STRIDE;
      const dstOff = snapshot.edges[off + 2]! * PORT_STRIDE;

      const x1 = snapshot.ports[srcOff + 2]!;
      const y1 = snapshot.ports[srcOff + 3]!;
      const x2 = snapshot.ports[dstOff + 2]!;
      const y2 = snapshot.ports[dstOff + 3]!;

      const ptOffset = points.length / 2;
      points.push(x1, y1, (x1 + x2) / 2, y1, (x1 + x2) / 2, y2, x2, y2);
      edgeIndex.push(e, ptOffset, 4);
    }

    return {
      epoch: snapshot.epoch,
      edgeIndex: new Uint32Array(edgeIndex),
      points: new Float32Array(points),
      durationMs: performance.now() - t0,
    };
  }

  dispose(): void {}
}
```

## 2. Running a Router (or WASM Module) in a Web Worker

**Worker file (`router.worker.ts`):**
```ts
import { attachWorkerRouterHandler } from '@webgme-viz/routing-core';
import { CustomRouter } from './custom-router.js';

attachWorkerRouterHandler(self, new CustomRouter());
```

**Main thread:**
```ts
import { WorkerRouteEngine } from '@webgme-viz/routing-core';

const worker = new Worker(new URL('./router.worker.ts', import.meta.url), { type: 'module' });
const router = new WorkerRouteEngine(worker, { id: 'custom-wasm-worker' });

visualizer.setRouter(router);
```

`WorkerRouteEngine` automatically transfers the underlying `ArrayBuffer`s with zero serialization overhead and cancels stale drag frames via monotonic epoch numbers.

## 3. Pluggable Layout Engines (`ILayoutEngine`)

Parallel to `IRouteEngine`, `@webgme-viz/routing-core` provides a pluggable `ILayoutEngine` contract that computes top-left box positions for all nodes (and optionally precomputed edge routes):

```ts
import {
  LayeredDagLayoutEngine,
  TreeLayoutEngine,
  GridLayoutEngine,
  ForceDirectedLayoutEngine,
  WorkerLayoutEngine,
  attachWorkerLayoutHandler,
} from '@webgme-viz/routing-core';

// Built-in zero-dependency MIT layout engines
visualizer.setLayoutEngine(new LayeredDagLayoutEngine(), { direction: 'LR' });
await visualizer.applyLayout({ persist: true }); // persists positions via moveNodes intent
```

Optional external layout libraries (such as `elkjs` or `dagre`) can be wrapped as an `ILayoutEngine` (and hosted off-thread via `WorkerLayoutEngine` / `attachWorkerLayoutHandler`) without adding copyleft/heavy dependencies to the MIT core.

## 4. Flavor Drag Policies (`live` / `ghost` / `disabled`)

Flavors control on-diagram node dragging via `capabilities.nodeDragMode`:

- `'live'` *(default)*: Moves nodes live using fast dirty-edge `dragPreviewRouter` (`OrthogonalManhattanRouter`), then runs the full settled router (`OrthogonalVisibilityRouter`) on drop. Set `capabilities.ghostDragNodeThreshold` (e.g. `40`) to automatically fall back to `'ghost'` on large diagrams.
- `'ghost'`: Draws lightweight dashed placeholder rectangles during drag (zero edge rerouting while dragging), then commits and reroutes once on drop.
- `'disabled'`: Prevents dragging existing boxes on the diagram (ideal for `autoLayout: true` flavors) while **keeping external drag-and-drop from outside widgets fully enabled**.


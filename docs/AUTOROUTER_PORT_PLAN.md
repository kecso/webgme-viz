# Plan: Porting `webgme/autorouter` (Performance-First Architecture)

## 1. Motivation & Attribution

[`webgme/autorouter`](https://github.com/webgme/autorouter) (MIT License, Copyright (c) 2015–2018 Vanderbilt University, ISIS) is a JavaScript port by **Brian Broll (`brollb`)** of the classic C++ **GME AutoRouter** originally designed by **Miklós Maróti** at Vanderbilt University ISIS.

In our empirical benchmark ([`ROUTER_BENCHMARK.md`](./ROUTER_BENCHMARK.md)), `webgme/autorouter` stood out for its **0-overlap equal-spacing quality** on 12–40 node diagrams, while exposing two practical limitations in its legacy ES5 JavaScript implementation:

| Metric | Legacy `webgme/autorouter` (JS) | Built-in `OrthogonalVisibilityRouter` + Block Nudger (MIT TS) | Target Rust/WASM Port |
|---|---:|---:|---:|
| **12n / 20e** | 66.5 ms (0 hits, 0 ov) | 6.1 ms (0 hits, 0 ov) | **~2–5 ms** (0 hits, 0 ov) |
| **40n / 75e** | 203.3 ms (0 hits, 0 ov) | 59.3 ms (0 hits, 2 ov) | **~15–30 ms** (0 hits, 0 ov) |
| **100n / 200e** | *Crashes* (IEEE-754 float assert in `_sectionHasBlockedEdge`) | 208.9 ms (0 hits, 5 stub ov / 0 interior ov) | **~40–90 ms** (0 hits, 0 ov) |
| **200n / 400e** | 5,976 ms (4 hits, 37 ov) | 787.4 ms (0 hits, 52 ov) | **~150–400 ms** (0 hits, 0–5 ov) |
| **Incremental 1-node move** | Supported architecturally (crashed at 100n) | Full reroute (~210 ms at 100n; 0.08 ms Manhattan live drag) | **~5–20 ms** (incremental box move) |
| **Non-box polygons** | Boxes only | Convex & concave polygons | Boxes first; polygon slab extension optional |

Because we have already adapted Miklós Maróti's bracket/block equal-spacing and crossing-swap pass (`blockScanForward`, `blockScanBackward`, `blockSwitchWrongs`, `blockGetF`/`blockGetG`) into `@webgme-viz/routing-core` ([`block-nudger.ts`](../packages/routing-core/src/block-nudger.ts)), **raw throughput and incremental performance on large diagrams (200–1,000+ nodes)** is the primary differentiator for a full AutoRouter port.

All work on a future port should preserve full attribution to **Miklós Maróti** (GME `AutoRouter` / `ArEdgeList`), **Brian Broll** (`webgme/autorouter`), and **Vanderbilt University, ISIS** (MIT License), ideally published under the `webgme` organization.

---

## 2. Rust/WASM vs. Clean TypeScript Rewrite

| Dimension | Clean Modern TS Rewrite | Rust → WASM Port (Recommended for Port) |
|---|---|---|
| **Expected speedup over legacy ES5 JS** | **2–4×** (eliminates `[edge]` pointer boxes, always-on assert string formatting, Browserify/lodash overhead, GC churn) | **5–15×** (LLVM optimization, compact `i32` structs, zero GC pauses, cache-local arenas) |
| **Fixes IEEE-754 float crash?** | Yes (integer coordinates + flat 1D skyline) | Yes (native `i32` coordinates) |
| **Bundle / integration** | ~12–15 KB gz, sync init, zero WASM/CSP/AMD friction | ~35–60 KB gz `.wasm` + JS glue, async init, best run inside `WorkerRouteEngine` |
| **Multi-target reuse** | JS/TS runtimes only | Browser WASM, Node/Deno, native Rust CLI/server, Python bindings |

**Decision:**
- For everyday diagrams (`<= 150` nodes) and zero-friction Classic WebGME RequireJS deployment, keep pure-TS `OrthogonalVisibilityRouter` + `blockEqualSpaceRoutes` as the default.
- When undertaking the full `webgme/autorouter` port, target **Rust + WASM** (packaged as an optional `@webgme-viz/router-autorouter-wasm` adapter implementing `IRouteEngine` and running inside `WorkerRouteEngine`) so the effort captures the full **5–15× performance advantage**.

---

## 3. Target Architecture for the Rust/WASM Port

### 3.1 Core Data Representation (`crates/webgme-autorouter`)
1. **Exact Integer Geometry (`i32`):**
   - Replace JS `Number` coordinates and `0.999` bracket offsets with scaled integer coordinates (`i32`, e.g., fixed-point `coord * 2` or `coord * 4` so half-pixel midpoints are exact integers).
   - Eliminates the IEEE-754 assertion failure (`blockerX2 < newSectionX1`) seen in JS `AutoRouterEdgeList._sectionHasBlockedEdge`.
2. **Flat Arena Storage (`Vec<T>` + `u32` Handles):**
   - Replace deeply nested JS heap objects (`AutoRouterBox`, `AutoRouterPort`, `AutoRouterPath`, `AutoRouterEdge`, `AutoRouterPointList`) with contiguous arena vectors indexed by `u32` IDs (`const NONE: u32 = u32::MAX`).
   - Use intrusive `u32` prev/next arrays (`order_prev`, `order_next`) for $O(1)$ list reordering during `slide_but_not_pass`.
3. **1D Visibility Skyline for Block Scans:**
   - Replace the pointer-to-pointer `sectionNext`/`sectionDown` interval tree with the flat sorted 1D visibility skyline proven in [`block-nudger.ts`](../packages/routing-core/src/block-nudger.ts) — simpler, cache-friendly, and immune to interval-split degenerate cases.
4. **Module Mapping from `webgme/autorouter/src/` (~8,195 LOC JS → ~3,500–4,500 LOC Rust):**
   - `geom.rs` ← `AutoRouter.Point.js`, `AutoRouter.Rect.js`, `AutoRouter.Utils.js`, `AutoRouter.Constants.js`
   - `path.rs` ← `AutoRouter.PointList.js`, `AutoRouter.Path.js`
   - `box.rs` ← `AutoRouter.Box.js`, `AutoRouter.Port.js`
   - `edge_list.rs` ← `AutoRouter.Edge.js`, `AutoRouter.EdgeList.js` (block scans, bracket formulas, crossing swaps)
   - `graph.rs` ← `AutoRouter.Graph.js` (channel search, obstacle-avoiding path generation, incremental `move_box` / `add_box` / `remove_box`, custom path segments)
   - `wasm.rs` ← Thin `wasm-bindgen` (or raw `extern "C"` linear-memory) ABI accepting the packed `RoutingSnapshot` TypedArrays (`obstacles: Float32Array`, `ports: Float32Array`, `edges: Uint32Array`, `waypoints: Float32Array`) and writing directly into output `edgeIndex` / `points` buffers.

### 3.2 Integration with `@webgme-viz/routing-core`
- Publish as an **optional MIT package** (`@webgme-viz/router-autorouter-wasm` or upstream `@webgme/autorouter-wasm`) implementing `IRouteEngine`:
  ```ts
  import { WorkerRouteEngine } from '@webgme-viz/routing-core';
  import { AutoRouterWasmEngine } from '@webgme-viz/router-autorouter-wasm';
  ```
- Maintain persistent graph state across routing epochs so single-node drag updates (`dirtyEdges`) invoke incremental `move_box` instead of rebuilding the entire graph.
- Expose a clean fallback to `OrthogonalVisibilityRouter` when WASM instantiation is blocked by strict CSP policies.

### 3.3 Verification & Rollout Milestones
1. **Milestone A (Core Rust crate + unit & property tests):** Port geometry, graph routing, and `EdgeList` block scans; verify 0 panics across randomized 10–500 node graphs + WebGME's existing `test/` replay fixtures from `webgme/autorouter`.
2. **Milestone B (WASM build + `IRouteEngine` adapter):** Compile `wasm32-unknown-unknown` with `opt-level = "s"` + `wasm-opt`, wire `RoutingSnapshot` TypedArray bridge, verify inside `WorkerRouteEngine`.
3. **Milestone C (Head-to-head benchmark):** Run the deterministic 12n / 28n / 40n / 100n / 200n / 500n benchmark suite and compare latency, obstacle hits, overlaps, bends, and incremental drag latency against `OrthogonalVisibilityRouter` and legacy `webgme/autorouter` JS.

---

## 4. Tracked Low-Priority Backlog: Remaining Overlaps in Built-In OVR

In the current MIT TypeScript default (`OrthogonalVisibilityRouter` + `blockEqualSpaceRoutes`), empirical overlap counts are already very low (`0` at 12n, `2` at 28n, `2` at 40n, `5` at 100n, `52` at 200n). Quick future heuristics to investigate when time permits:
1. **Shared-pin port stub fan-out:** On `large-100`, all `5` remaining overlaps are port stubs exiting the exact same `(x, y)` pin. Assigning staggered stub lengths (`stubLength + k * 6`) when multiple edges share one fixed pin would reduce `large-100` overlaps toward `0` immediately.
2. **Crowded 200-node corridor spacing:** On `stress-200`, `~16` overlaps are shared-pin stubs and `~36` occur where `> 10` parallel wires share a narrow channel (`< 2px` per lane) or where A* concentrated traffic into one grid aisle. Increasing `sharedPenalty` adaptively on high-degree corridors and/or allowing a 3rd block iteration only when an overlap remains would shrink `stress-200` overlaps further.

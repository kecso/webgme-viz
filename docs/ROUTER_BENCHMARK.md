# Orthogonal Router Benchmark & Default Selection

To select the default orthogonal router for `@webgme-viz/routing-core`, we benchmarked readily available orthogonal routing engines across deterministic WebGME-style diagrams (`12` to `200` nodes, fixed N/S/E/W ports, blocking obstacles, parallel fan-out buses, feedback loops) plus a non-box polygon obstacle suite (circles, diamonds, hexagons, concave L-shapes).

## 1. Benchmark Summary (Box Obstacles)

| Router Engine | Bundle (gz) | License | 12n / 20e | 28n / 45e | 40n / 75e | 100n / 200e | 200n / 400e | Drag 1-Node (100n) |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| `OrthogonalManhattanRouter` (built-in) | 1.2 KB | MIT | **0.81 ms** (0 hits) | **2.68 ms** (8 hits, 104 ov) | **0.86 ms** (20 hits, 133 ov) | **2.11 ms** (59 hits, 480 ov) | **4.99 ms** (116 hits) | **0.08 ms** (dirty) |
| **`OrthogonalVisibilityRouter` + Block Equal-Spacing** (built-in MIT) | **8.3 KB** | **MIT** | **6.1 ms** (0 hits, **0 ov**) | **35.4 ms** (0 hits, **2 ov**) | **59.3 ms** (0 hits, **2 ov**) | **208.9 ms** (0 hits, **5 ov***) | **787.4 ms** (0 hits, **52 ov**) | **210 ms** (full) |
| `webgme/autorouter` (JS, `AutoRouter.EdgeList`) | 32.5 KB | MIT | 66.5 ms (0 hits, **0 ov**) | 179.8 ms (0 hits, **0 ov**) | 203.3 ms (0 hits, **0 ov**) | *crashes* (float assert) | 5,976 ms (4 hits, **37 ov**) | *crashes* |
| `@msagl/core` (`RectilinearEdgeRouter`) | 140.2 KB | MIT | 75.9 ms (0 hits, 0 ov) | 318.7 ms (0 hits, 21 ov) | 1,108 ms (0 hits, 104 ov) | >10,000 ms | >30,000 ms | >10,000 ms |
| `libavoid-js` (WASM, VPSC nudged) | 196.7 KB | LGPL-2.1+ | 8.18 ms (0 hits, 0 ov, 1.3 bends) | 1,961 ms (0 hits, 2 ov) | **17,607 ms** (VPSC blowup) | >60,000 ms | >60,000 ms | >60,000 ms |
| `libavoid-js` (WASM, `nudge=0`) | 196.7 KB | LGPL-2.1+ | 8.07 ms (0 hits, 5 ov) | 31.3 ms (0 hits, 136 ov) | 97.3 ms (0 hits, 264 ov) | 613.7 ms (0 hits, 932 ov) | 3,291 ms (0 hits, 2,072 ov) | 621.1 ms (`moveShape`) |
| `elkjs` (`elk.bundled.js`) | 472.0 KB | EPL-2.0 | N/A — `elk.fixed` performs no obstacle-avoiding routing (`elk.layered` repositions all nodes) | — | — | — | — | — |

*(Abbreviations: **hits** = non-endpoint obstacle intersections; **ov** = collinear overlapping wire pairs; `\*` on `large-100`, all 5 remaining overlaps in `OrthogonalVisibilityRouter` are shared-pin port stubs — **0 interior wire overlaps** across 200 edges. `libavoid-js` cold WASM init = 24.1 ms.)*

### Attribution for Bracket / Block Equal-Spacing (`block-nudger.ts`)

`OrthogonalVisibilityRouter` uses [`blockEqualSpaceRoutes`](../packages/routing-core/src/block-nudger.ts), whose bracket/block equal-spacing and crossing-swap passes (`blockGetF`, `blockGetG`, `scanForward`, `scanBackward`, `switchWrongs`) are adapted from the GME AutoRouter (`ArEdgeList`) originally designed by **Miklós Maróti** at Vanderbilt University ISIS and ported to JavaScript by **Brian Broll** (`brollb`) in [`webgme/autorouter`](https://github.com/webgme/autorouter) (MIT License, Copyright (c) 2015–2018 Vanderbilt University, ISIS). Our TypeScript adaptation replaces the linked pointer-to-pointer interval tree with a flat 1D visibility skyline (avoiding floating-point section-split crashes), enforces strict outward port-exit stub limits, and decomposes convex/concave `obstaclePolygon` shapes into scan slabs.

For the planned high-performance Rust/WASM port of the full `webgme/autorouter` engine (and low-priority overlap follow-ups for OVR), see [`AUTOROUTER_PORT_PLAN.md`](./AUTOROUTER_PORT_PLAN.md).

## 2. Non-Box Shape Routing (Circles, Diamonds, Hexagons, Concave L-Shapes)

| Router Engine | Behavior on Non-Box Shapes | Total Length (6 shapes / 9 edges) |
|---|---|---:|
| **`OrthogonalVisibilityRouter` (`obstaclePolygon` + Block Equal-Spacing)** | Rasterizes exact convex **and** concave polygons onto the visibility grid + scan-slab block equal-spacing; hugs diamond/hexagon diagonals, enters concave L-bays directly, 100% outward port exits | **2,367 px** (0 hits, 1.78 avg bends) |
| `OrthogonalVisibilityRouter` (AABB only) | Treats L-Block as a solid rectangle; detours wide around concave bays | 2,561 px (0 hits) |
| `@msagl/core` (`Polyline`) | Uses convex hulls (hugs diamonds/hexagons, detours outside concave bays); 165.8 ms for 6 shapes | 2,543 px (0 hits) |
| `libavoid-js` (Orthogonal mode) | Routes intermediate shapes around axis-aligned `routingBox()` (ignores polygon shape in orthogonal mode) | 2,553 px (2 straight fallbacks) |
| `webgme/autorouter` (JS) | Rectangular boxes only (no polygon obstacle support) | N/A |

## 3. Default Architecture Selected

`WebGMEVisualizer` ships with a **zero-dependency MIT two-tier routing & drag architecture**:

1. **Settled routing (default):** `OrthogonalVisibilityRouter` (full multi-obstacle avoidance, optional non-box `SceneNode.obstaclePolygon`, staircase bend smoothing, obstacle-verified micro-jog straightening, and Miklós Maróti / `webgme/autorouter`-adapted bracket/block equal-spacing & crossing-swap nudging).
2. **Live drag frames (`nodeDragMode: 'live'`):** `OrthogonalManhattanRouter` on dirty incident edges (`0.04–0.08 ms`), followed by one settled `OrthogonalVisibilityRouter` pass on drop.
3. **Ghost drag fallback (`nodeDragMode: 'ghost'` or `ghostDragNodeThreshold`):** Drags lightweight dashed placeholder boxes with zero edge rerouting during pointer movement, then commits and reroutes once on drop.
4. **Drag-disabled auto-layout flavors (`nodeDragMode: 'disabled'`):** Disables on-diagram box dragging while preserving external drag-and-drop from outside widgets, paired with pluggable `ILayoutEngine` (`LayeredDagLayoutEngine`, `TreeLayoutEngine`, `GridLayoutEngine`, `ForceDirectedLayoutEngine`, or external `WorkerLayoutEngine` plugins such as ELK/dagre).

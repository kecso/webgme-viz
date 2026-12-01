# `webgme-viz`

A compact, framework-agnostic, **pure-SVG visualization engine** refreshing WebGME's standard `ModelEditor` (unified with `SVGDecorator`) and `MetaEditor` visualizations.

> **Note on npm scope:** npm allows only a single slash in scoped package names (`@scope/package`), so packages use `@webgme-viz/*` (and can trivially be aliased to `@webgme/viz-*` if published under `@webgme`).

## Architectural Pillars

1. **One Pure-SVG Visualization Engine, Multiple Flavors:** Both `ModelEditor` and `MetaEditor` run on the same `<gme-diagram-canvas>` Web Component and headless TypeScript core—zero UI framework runtime dependencies, dual ESM + AMD/UMD builds for both modern frameworks (React/Vue/Svelte/Angular/Vanilla) and classic WebGME (`Visualizers.json`).
2. **Pluggable Node Scope + Visualizer-Owned Territory (`@webgme-viz/visualizer`):** The visualizer owns the `gme-client` territory lifecycle (`addUI` / `updateTerritory` / `removeUI`, multi-stage pattern expansion, canonical diffing, batch stabilization), while `INodeScope` plugs in *what* nodes are visualized, *how* they project to nodes/edges, and meta-aware interaction helpers (valid connection endpoint filtering, reconnection filtering, drop validation, search).
3. **Pluggable Connection Management & WASM Routing (`@webgme-viz/routing-core`):** Strict `IRouteEngine` protocol over zero-copy transferable `Float32Array` / `Uint32Array` buffers in a Web Worker, with sync micro-routers (Straight, Bezier, Orthogonal Manhattan), line-jump crossing arcs, and epoch cancellation.
4. **Unified SVG Nodes with Fixed & Dynamic Ports:** Declarative SVG slots (`data-gme-port`) and guide areas (`data-gme-port-area`) with 3-tier designer assignment rules (`PortSlot` → `PortLayoutRules` → SVG hints / legacy `PortOrientation` fallback).
5. **Standardized Cross-Widget Drag & Drop:** Native HTML5 `application/x-webgme-drag+json` MIME format + same-window `DragSession` channel enabling real-time `dragover` accept/reject validation across pure Web Components, external framework widgets, and classic WebGME `DropTarget` bridges.

## Workspace Packages

- [`packages/diagram-core`](packages/diagram-core) (`@webgme-viz/diagram-core`): Headless scene engine, camera/viewport, selection, alignment, highlight/search, meta-aware connection drawing session, fixed/dynamic port solver, and standardized cross-widget DnD protocol.
- [`packages/svg-shapes`](packages/svg-shapes) (`@webgme-viz/svg-shapes`): Dynamic node-aware SVG shape engine (`IShapeProvider` chain, async server asset loader with LRU caching, CSP-safe Tier 1 `data-gme-*` directive evaluator, Tier 2 keyed `svg` template renderer, analytical SVG transforms/port discovery, and stretchable default Model/Meta presets).
- [`packages/routing-core`](packages/routing-core) (`@webgme-viz/routing-core`): `IRouteEngine` contract, zero-copy TypedArray codec, Worker/WASM bridge with epoch cancellation, sync Straight/Bezier/Orthogonal micro-routers, and SVG path + jump-crossing post-processor.
- [`packages/visualizer`](packages/visualizer) (`@webgme-viz/visualizer`): Unified `WebGMEVisualizer`, visualizer-owned `TerritoryController` (1-stage & multi-stage pattern expansion), and `INodeScope` contract.
- [`packages/flavor-model`](packages/flavor-model) (`@webgme-viz/flavor-model`): `ModelEditorFlavor` & `ContainmentScope` (containment children, Aspect tabs, fixed/dynamic SVG ports, connection-to-connection edges, `LINE_CUSTOM_POINTS`, meta-aware validation, cross-widget DnD, read-only, and clipboard).
- [`packages/flavor-meta`](packages/flavor-meta) (`@webgme-viz/flavor-meta`): `MetaEditorFlavor` & `MetaSheetScope` (2-stage `ROOT` → `MetaSheet` territory expansion, 5 synthesized meta-rule edge types, N/S inheritance/mixin port validation, editable `MetaSheets` tabs, metamodel consistency checker, declarative UI actions, and decoupled modal hooks).
- [`packages/shape-engine-ejs`](packages/shape-engine-ejs) (`@webgme-viz/shape-engine-ejs`): Opt-in Tier 3 legacy EJS SVG shape engine plugin for migrating existing WebGME `<% ... %>` `SVGIcon` assets (with mandatory SVG sanitization).
- [`packages/adapter-webgme-classic`](packages/adapter-webgme-classic) (`@webgme-viz/adapter-webgme-classic`): Drop-in classic WebGME `PanelBaseWithHeader` / `IActivePanel` / `WebGMEGlobal.State` / `Toolbar` (including auto-surfaced flavor actions) / `KeyboardManager` / `DropTarget` adapter with ESM, CJS, and RequireJS AMD/UMD (`dist/webgme-viz-classic.amd.js`) builds + `Visualizers.json` descriptor helper.
- [`packages/diagram-canvas`](packages/diagram-canvas) (`@webgme-viz/diagram-canvas`): `<gme-diagram-canvas>` zero-dep pure-SVG Web Component editor (multi-instance safe, extensible `ModalHostLike` modal slots, fine-grained keyed SVG DOM patching, keyboard accessibility, print-ready SVG export + `themes/webgme-classic.css`).
- [`packages/property-editor`](packages/property-editor) (`@webgme-viz/property-editor`): Standalone configurable `<gme-property-editor>` (headless core + `panel`/`popup` Web Component + embedded `<gme-tree flavor="pointer-target">` pointer target picker + configurable `allowBasePointerEdit` / `readOnlyPointers` + `wirePropertyEditor()` multi-canvas wiring).
- [`packages/part-browser`](packages/part-browser) (`@webgme-viz/part-browser`): Standalone context-driven `<gme-part-browser>` (successor of the classic PartBrowser, formerly the create widget): parts valid in the active container drawn with their SVG rendering (list/grid), library filter, `panel`/`popup` modes, click/keyboard/DnD creation and `wirePartBrowser()`.
- [`packages/tree`](packages/tree) (`@webgme-viz/tree`): Generic flavor-based `<gme-tree>` (plus `<gme-inheritance-browser>`) supporting `'object-browser'` (containment/context navigator), `'inheritance-browser'` (base → derived/instance hierarchy), `'pointer-target'` (meta-validated pointer target picker), and custom `TreeFlavor` plugins, with `panel`/`popup`/`openPicker()` modes and `wireTree()`.
- [`packages/object-browser`](packages/object-browser) (`@webgme-viz/object-browser`): Standalone `<gme-object-browser>` Project Map tree built on `@webgme-viz/tree`'s `'object-browser'` flavor (`panel`/`popup` + live filter + DnD + `wireObjectBrowser()` with optional toolbar button wiring).
- [`packages/toolbar`](packages/toolbar) (`@webgme-viz/toolbar`): Standalone `<gme-toolbar>` + `<gme-footer>` (`ToolbarRegistry`, placement routing with status badges defaulting to footer, hidden global function houses, integrator filtering, `wireToolbar()`/`wireFooter()`, and `createMultiEditorToolbarCoordinator()`).
- [`packages/library-manager`](packages/library-manager) (`@webgme-viz/library-manager`): Standalone `<gme-library-manager>` for project libraries. It adds libraries from a `.webgmex` file, a project URL, a server project/branch/commit or a seed; lists them (including nested libraries) with origin and concepts; updates, refreshes from the origin branch, renames the namespace and removes them; and opens a read-only metamodel viewer popup, using the MetaEditor flavor scoped to the library root. Includes a classic client adapter and `wireLibraryManager()`.
- [`packages/project-manager`](packages/project-manager) (`@webgme-viz/project-manager`): Standalone `<gme-project-manager>` covering classic project management: projects (search, open, create blank / from seed / snapshot / duplicate / `.webgmex` import, delete, rename/transfer, info), branches and tags, a swim-lane commit history graph (view commit read-only, branch/tag/reset/squash from a commit), merge with conflict resolution, and export. Includes `panel`/`popup` modes, a promise-based `ProjectServiceLike` with a classic WebGME client adapter and an in-memory service, and `wireProjectManager()`.
- [`packages/plugin-runner`](packages/plugin-runner) (`@webgme-viz/plugin-runner`): Standalone `<gme-plugin-runner>` bundling toolbar plugin execution (`configStructure` forms, browser/server execution, results/artifacts) and configurable concept-vs-instance `validPlugins` management (defaults to active node; configurable to `'selection-or-active'`). Includes `createClientPluginService()`, `InMemoryPluginService`, and `wirePluginRunner()`.
- [`packages/app`](packages/app) (`@webgme-viz/app`): Declarative `<gme-app>` session & workspace context provider (W3C Context Protocol, `GmeWorkspaceStore`, live client event bridge, undo/redo, notifications, footer status badges, static & live WebGME client connectors, multi-editor & multi-app isolation).
- [`apps/live-env`](apps/live-env) (`@webgme-viz/live-env`): Live test environment: a real `webgme-engine` server (in-memory storage, no auth, no Docker) preloaded from JSON fixtures (`webgme-json-importer`), a headless-Chrome harness running the stock webgme client with every package, CLI (`pnpm live:start|stop|status|reset|logs`) and the live integration suite (`pnpm test:live`).
- [`apps/playground`](apps/playground): Interactive browser sandbox demonstrating declarative `<gme-app>` composition, Split View (2 concurrent editors), and pick-and-choose standalone UI components.

## Documentation

- [`docs/BUILDING_A_WEBGME_APP.md`](docs/BUILDING_A_WEBGME_APP.md): **Start here.** Architecture overview and step-by-step guide for composing `<gme-app>`, editors, flavors, and UI components into a fully functioning WebGME client UI (layers, context protocol, events, multi-editor/multi-app patterns, classic embedding, and integrator-owned gaps).
- [`docs/HOW_TO_BUILD_A_FLAVOR.md`](docs/HOW_TO_BUILD_A_FLAVOR.md): Step-by-step tutorial for authoring a custom WebGME flavor (scope, shapes, structured schema-form actions, SVG action/click links, context menus, and testing).
- [`docs/UI_COMPONENTS_GUIDE.md`](docs/UI_COMPONENTS_GUIDE.md): Configurable standalone Web Components (`<gme-property-editor>`, `<gme-part-browser>`, `<gme-object-browser>`, `<gme-toolbar>` + `ToolbarRegistry` & global function houses, `<gme-project-manager>` with a coverage table against classic WebGME, `<gme-library-manager>`, library-aware part browser, MetaEditor sheet dropdown and drop chooser) and canvas multi-selection roadmap note.
- [`docs/LIVE_TEST_ENVIRONMENT.md`](docs/LIVE_TEST_ENVIRONMENT.md): Testing against a real webgme server: commands, JSON fixture format and authoring rules, writing live specs, agent workflow, and the client-contract bugs this environment found and fixed.
- [`docs/SVG_PORTS_AND_SHAPES_GUIDE.md`](docs/SVG_PORTS_AND_SHAPES_GUIDE.md): Reference for Tier 1/2/3 dynamic SVG shapes, fixed/dynamic ports, `PortLayoutRules`, and overflow policies.
- [`docs/CUSTOM_ROUTER_GUIDE.md`](docs/CUSTOM_ROUTER_GUIDE.md): Reference for writing custom JS/WASM `IRouteEngine` & `ILayoutEngine` plugins and Worker bridges.
- [`docs/ROUTER_BENCHMARK.md`](docs/ROUTER_BENCHMARK.md): Empirical router benchmark & default selection (`OrthogonalVisibilityRouter` + Miklós Maróti / `webgme/autorouter` block equal-spacing).
- [`docs/AUTOROUTER_PORT_PLAN.md`](docs/AUTOROUTER_PORT_PLAN.md): Performance-first architecture plan for porting `webgme/autorouter` to Rust/WASM (plus OVR overlap follow-up backlog).
- [`docs/ARCHITECTURE_AND_PLAN.md`](docs/ARCHITECTURE_AND_PLAN.md): Complete feasibility study, WebGME codebase audit, specifications, and phased roadmap.

## Development

```bash
pnpm install
pnpm test
pnpm test:coverage   # Enforces >= 90% lines & >= 90% branches via v8 coverage
pnpm build
pnpm typecheck
pnpm dev:playground
pnpm test:live       # live suite against a real webgme server (needs Chrome; see docs/LIVE_TEST_ENVIRONMENT.md)
```

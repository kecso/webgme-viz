# WebGME Visualization Refresh: Feasibility Study & Architectural Plan (Rev. 2)

**Targets:** Unified SVG-Native Visualization Engine powering both **`ModelEditor`** (merged with `SVGDecorator` + `ModelDecorator`) and **`MetaEditor`** (as a predefined flavor)  
**Baseline Audited:** `webgme@2.50.1` / `webgme-engine@2.32.1` ([webgme/webgme](https://github.com/webgme/webgme))  
**Packaging:** Standalone pnpm TypeScript Monorepo (under your account), emitting dual ESM + AMD/UMD builds  
**Design Priorities:** 100% SVG-first scene with dynamic node-aware shapes · Pluggable node scope with visualizer-owned `gme-client` territory lifecycle · Classic WebGME drop-in compatibility · Pluggable / WebAssembly routing · Fixed & dynamic SVG ports · Minimal footprint & maximal cross-framework reusability

---

## 1. Executive Summary & Feasibility Verdict

| Initiative | Feasibility | Recommended Strategy | Primary Risk / Caveat |
| :--- | :---: | :--- | :--- |
| **Pluggable Node Scope & Visualizer-Owned Territory** | **High** | The **Visualizer owns the `gme-client` territory lifecycle** (`addUI` / `updateTerritory` / `removeUI`, multi-stage pattern expansion, event batching, initial-load stabilization). A pluggable **`INodeScope`** defines *which* nodes/patterns are in scope and how loaded nodes project to scene nodes/edges/mutations | Must guard against infinite multi-stage pattern expansion loops (canonical pattern diffing + microtask scheduling outside `gme-client`'s synchronous callback) |
| **100% Pure-SVG Unified Canvas & Framework Reuse** | **High** | Zero-dependency TypeScript core + native `<gme-diagram-canvas>` Web Component rendering **all nodes, ports, edges, and UML Meta cards in pure SVG**; only transient inputs/menus/dialogs use HTML | Pure-SVG UML class cards need deterministic vertical stacking & text truncation (~50 LOC helper — very clean for uniform row heights) |
| **MetaEditor as a Predefined Flavor of the Model Editor** | **High** | **One Visualization Engine** configured via a `VisualizationFlavor` (`scope: INodeScope` + `shapeProvider` + `capabilities` + `chrome`). `ModelEditor` and `MetaEditor` share 100% of territory lifecycle, canvas, SVG shape/port engine, and routing | Only the **plugged-in `INodeScope`** differs fundamentally (containment children & connection nodes vs. `MetaSheets` set members & synthesized meta-rule edges) |
| **Dynamic Node-Aware SVG (Beyond EJS)** | **High** | Pluggable `IShapeTemplateEngine` + `IShapeProvider` chain (Model-stored SVG → Server/Flavor preset SVG → Default box SVG). Default to **CSP-safe SVG directives (`data-gme-*` + AST expression evaluator)** for model-stored SVGs + **programmable JS/TS `svg` renderers** for server/preset shapes + optional opt-in legacy EJS adapter | Safe expression evaluator must cover practical DSML needs (conditionals, loops, attribute/registry/child access, math/formatting) without `eval`/`new Function` |
| **Pluggable Connection Management & WASM Routing** | **High** | Strict `IRouteEngine` contract over flat `Float32Array`/`Uint32Array` transferable buffers in a Web Worker; sync micro-routers for 60fps drag + lazy WASM router for obstacle avoidance | `libavoid-js` is **LGPL-2.1** (optional dynamically loaded plugin only); `msagl-rust` or a custom Rust WASM router is MIT-safe as default |
| **Fixed & Dynamic SVG Ports** | **High** | Declarative `data-gme-port` (fixed slots) & `data-gme-port-area` (guide geometries via native `SVGGeometryElement.getPointAtLength`) + 3-tier assignment rules (`PortSlot` → `PortLayoutRules` → SVG hints/legacy fallback) | Dynamic overflow on non-rectangular custom SVGs requires explicit policy (`expand` via 9-slice/stretch zones vs. `compress` vs. `cluster`) |

> [!TIP]
> **Key Architectural Breakthrough (Rev. 2):** Committing to **100% pure SVG** for the entire diagram scene AND modeling `MetaEditor` as a **predefined flavor** of the unified editor engine eliminates the need for a permanently synced HTML overlay layer, shrinks the total core footprint to **~45–60 KB gzipped** (down from ~38,600 LOC / >500 KB), gives both ModelEditor and MetaEditor pristine 1-line native SVG export, and naturally opens the door to making `Crosscut`, `SetEditor`, and custom DSML editors lightweight ~300-LOC flavors on the exact same engine.

---

## 2. Baseline Audit of `webgme/webgme` (`v2.50.1`)

Direct inspection of the repository shows why the current stack resists modernization:

| Subsystem | Files | Total LOC | Key Coupling / Legacy Bottlenecks |
| :--- | ---: | ---: | :--- |
| `src/client/js/Widgets/DiagramDesigner/` | 39 | 13,610 | RequireJS/AMD, jQuery, Underscore, **RaphaelJS**, 15+ prototype mixins sharing mutable state |
| `src/client/lib/autorouter/` (`action-applier.js`) | 2 | 9,786 | JS port of GME C++ AutoRouter; runs in RequireJS Web Worker with `JSON.parse(JSON.stringify(...))` per message |
| `src/client/js/Panels/ModelEditor/` + `Widgets/ModelEditor/` | 4 | 3,030 | `ModelEditorControl` (1,276 LOC) + `EventHandlers` (1,545 LOC); `WebGMEGlobal` singletons |
| `src/client/js/Panels/MetaEditor/` + `Widgets/MetaEditor/` | 13 | 4,748 | `MetaEditorControl` (2,316 LOC) + `EventHandlers` (1,321 LOC); Bootstrap/jQuery modals |
| `src/client/decorators/ModelDecorator/` | 13 | 2,584 | HTML box with N/S/E/W port divs (`PortOrientation` / `position.x > 300`); passive `<img>` SVG embed |
| `src/client/decorators/SVGDecorator/` | 18 | 1,778 | Inline `<svg>` + crude left/right HTML overlay ports (`SVGDecorator.Ports.js`, hardcoded `RIGHT_POS_X = 300`) |
| `src/client/decorators/MetaDecorator/` | 21 | 3,085 | HTML UML card + 4 Bootstrap dialogs + custom `getConnectionAreas` for inheritance/mixin N/S routing |
| **Total Target Visualization Stack** | **110** | **~38,621** | Plus `SvgManager.js` synchronous XHR (`$.ajax(..., {async: false})`) and raw `ejs.render` |

---

## 3. Unified Architecture: One SVG Visualization Engine, Pluggable Node Scopes & Flavors

Instead of building separate editors that each re-implement `gme-client` territory plumbing, we build **one framework-agnostic SVG Visualization Engine (`@webgme-viz/visualizer`)** that **owns its own `gme-client` territory lifecycle**, while **plugging in the Node Scope (`INodeScope`), Shape Provider (`IShapeProvider`), and Router (`IRouteEngine`)**.

```mermaid
flowchart TD
    subgraph Host["Host Integration (Thin Wrappers ~50–150 LOC)"]
        Classic["Classic WebGME Panel\n(AMD PanelBaseWithHeader + DropTarget + Visualizers.json)"]
        Modern["React / Vue / Svelte / Angular / Vanilla JS\n(Direct Web Component or Thin Wrapper)"]
    end

    subgraph Flavors["Predefined & Custom Flavors (Pluggable Scope + Shape Preset + Chrome)"]
        FModel["ModelEditor Flavor\n• ContainmentScope (children/aspects + conn nodes)\n• Model-First SVG ShapeProvider"]
        FMeta["MetaEditor Flavor\n• MetaSheetScope (ROOT MetaSheets + meta-rules)\n• Preset/Server SVG ShapeProvider (UML Cards)"]
        FCustom["Custom / Domain Scopes\n(Crosscut · SetEditor · PointerGraph · Multi-Level)"]
    end

    subgraph Viz["Unified Visualizer Engine (@webgme-viz/visualizer)"]
        Terr["TerritoryController (Visualizer-Owned)\n• client.addUI / updateTerritory / removeUI\n• Multi-Stage Pattern Expansion & Deep-Diff\n• Atomic Batching & Initial-Load Stabilization"]
        WC["&lt;gme-diagram-canvas&gt; Web Component\n100% Pure Native SVG Scene + Transient HTML Popovers"]
        Core["@webgme-viz/diagram-core\nScene Graph · Viewport · Selection · Port Solver · Intents"]
        Shapes["@webgme-viz/svg-shapes\nIShapeProvider Chain + Dynamic Node-Aware SVG Engine"]
        ConnMgr["Connection Manager\nWaypoints · Smoothing · Jump-Crossings · Labels"]
    end

    subgraph Routing["Pluggable Routing Layer (IRouteEngine)"]
        FastJS["Sync Micro-Routers\n(Straight / Bezier / Simple Ortho)"]
        Worker["Web Worker Bridge\n(Zero-Copy TypedArray Transfer)"]
        WASM["Optional WASM Routers\n(msagl-rust / libavoid-js / custom Rust)"]
    end

    GME["webgme-engine Client\n(Model Store & Micro-Commit Events)"]

    Classic --> FModel & FMeta
    Modern --> FModel & FMeta & FCustom
    FModel & FMeta & FCustom --> Terr & Shapes & WC
    Terr <-->|"addUI / updateTerritory / load·update·unload·complete"| GME
    Shapes -.->|"optional extra patterns"| Terr
    Terr --> Core
    WC <--> Core
    Shapes --> WC
    Core <--> ConnMgr
    ConnMgr --> FastJS
    ConnMgr --> Worker --> WASM
```

### 3.1 First-Class Pillar: Pluggable Node Scope & Visualizer-Owned Territory

A core WebGME strength is that a visualizer manages its own **territory patterns** against `gme-client`—handling initial loading of all required nodes and subscribing to live collaborative updates (`load`, `update`, `unload`, `complete`). In the current codebase, `ModelEditorControl` and `MetaEditorControl` each duplicate hundreds of lines of brittle territory plumbing (`_selfPatterns`, `_metaAspectMembersTerritoryId`, manual `eventQueue`, and `_delayedConnections` workarounds).

In the refreshed architecture, **`TerritoryController` lives inside the Visualizer itself**, while **what nodes are visualized is plugged in via `INodeScope`**:

```ts
export type TerritoryPatterns = Record<string, { children: number; [k: string]: unknown }>;

export interface ScopeContext {
  activeObjectId: string | null;
  activeTabId: string | null;
  libraryRootId?: string | null;
  filterState?: Record<string, boolean>;
}

export interface INodeScope {
  readonly id: string;

  /**
   * Purely computes the territory patterns needed given the current scope context
   * and whatever nodes are ALREADY loaded in `client`.
   *
   * Supports BOTH single-stage (ModelEditor: `{ [activeId]: { children: 2 } }`)
   * AND multi-stage expansion (MetaEditor: Stage 1 loads ROOT → Stage 2 adds
   * every member of the active MetaSheet; Crosscut: Stage 1 loads container →
   * Stage 2 loads arbitrary cross-tree set members).
   */
  resolvePatterns(ctx: ScopeContext, client: GmeClient): TerritoryPatterns;

  /**
   * Projects currently loaded nodes in the territory into the normalized diagram scene.
   * Called automatically by the visualizer on each committed territory batch.
   */
  project(ctx: ScopeContext, client: GmeClient, loadedIds: ReadonlySet<string>): {
    nodes: SceneNodeInput[];
    edges: SceneEdgeInput[];
    tabs?: TabDescriptor[];
    readOnly?: boolean;
  };

  /**
   * Translates canvas user intents back into atomic WebGME transactions.
   */
  applyIntent(intent: DiagramIntent, ctx: ScopeContext, client: GmeClient): Promise<void> | void;
}
```

#### How the Visualizer's `TerritoryController` Orchestrates Any Plugged-In Scope

1. **Single Lifecycle Owner:** On mount (or scope/context change), the visualizer calls `client.addUI(this, onEvents)`, tracks `loadedIds`, and cleans up with `client.removeUI(territoryId)` on destroy.
2. **Automatic Multi-Stage Pattern Expansion:** After each territory event batch (`load` / `update` / `unload` / `complete`):
   - The visualizer re-evaluates `scope.resolvePatterns(ctx, client)` AND merges any optional **shape-requested extra patterns** (`shapeProvider.getExtraPatterns(visibleNodeIds, client)` — replacing `DecoratorWithPortsBase.getTerritoryQuery()`, e.g., when a dynamic SVG needs to display a pointer target's attribute!).
   - It performs a **canonical deep-equal diff** against the active pattern map.
   - If new/removed patterns are needed (e.g., `MetaSheetScope` just finished loading `ROOT` and now knows the sheet's member IDs), it schedules `client.updateTerritory(territoryId, mergedPatterns)` on a **microtask** (never re-entering `gme-client`'s synchronous callback stack) with a loop guard (`maxExpansionDepth`).
3. **Zero Flicker & Zero `_delayedConnections` Hacks:**
   - The visualizer holds expensive WASM routing until the territory stabilizes (`complete` received AND no further pattern expansion pending), then runs `scope.project(...)` once to commit a consistent `{ nodes, ports, edges }` snapshot.
   - Subsequent collaborative micro-commits trigger targeted incremental projections and dirty-edge re-routing only.
4. **Drop-In Extensibility:** Anyone can plug in a custom scope—`ContainmentScope`, `MetaSheetScope`, `CrosscutScope`, `SetMembershipScope`, `PointerReachabilityScope`, or a filtered multi-level hierarchy—in ~50–150 LOC without touching territory plumbing, SVG rendering, or routing.

### 3.2 Meta-Aware Interactive Helpers & Standardized Cross-Widget Drag-and-Drop

Classic `DiagramDesignerWidget` + `ModelEditorControl` / `MetaEditorControl` rely on several essential interactive helper workflows that must be preserved as **clean, declarative, framework-agnostic contracts**:

1. **Meta-Aware Connection Validation & Valid-Endpoint Highlighting:**
   - When a user starts dragging a new connection from a node or port (or drags an existing connection's endpoint to reconnect), the canvas invokes `scope.filterValidConnectionTargets(source, candidates, edgeKind)` / `scope.filterValidReconnectionTargets(edgeId, end, candidates)`.
   - Valid endpoints immediately receive `valid-target` highlight styling (e.g., glowing connector rings) while invalid endpoints dim—using WebGME meta-rules (`GMEConcepts.getValidConnectionTypesFromSourceInAspect` in ModelEditor, or legal inheritance/mixin/pointer/containment targets in MetaEditor).
   - If multiple valid connection meta-types apply between `source` and `target`, `scope.getPossibleConnectionTypes(source, target)` returns the choices so the canvas opens a lightweight disambiguation popover.
2. **Search, Highlighting, & Drag/Copy Guardrails:**
   - `HighlightManager` & `SearchManager` parity built cleanly into `@webgme-viz/diagram-core` (`focus`, `valid-target`, `invalid-target`, `search-match` highlight channels + `search(query)` with pan-to-match).
   - `canDragNode(nodeId)`, `canCopyNode(nodeId)`, `canCopyEdge(edgeId)` hooks prevent illegal mutations before drag starts.
3. **Standardized Cross-Widget Drag-and-Drop Protocol (`application/x-webgme-drag+json` + `DragSession`):**
   - Pure Web Components, external React/Vue/Svelte widgets (e.g. a new `PartBrowser` or `TreeBrowser`), and classic WebGME jQuery `DropTarget` bridges share a single wire payload:
     ```ts
     export const WEBGME_DRAG_MIME = 'application/x-webgme-drag+json';
     export type WebGmeDragEffect =
       | 'DRAG_COPY' | 'DRAG_MOVE' | 'DRAG_CREATE_INSTANCE'
       | 'DRAG_CREATE_POINTER' | 'DRAG_SET_REPLACEABLE' | 'DRAG_ADD_MEMBER';

     export interface WebGmeDragPayload {
       version: 1;
       items: string[];              // GME node IDs (or domain item IDs)
       effects: WebGmeDragEffect[];
       sourceWidget?: string;
       params?: Record<string, unknown>;
     }
     ```
   - **Browser `dragover` Workaround Built In:** Standard HTML5 `DataTransfer.getData()` returns an empty string during `dragover` for security. Pairing `DataTransfer` MIME encoding with a lightweight same-window `DragSession` registry lets `<gme-diagram-canvas>` call `scope.queryDropActions(payload, target)` synchronously during `dragover` to render real-time accept/reject visual feedback on **both** the canvas background and individual hovered nodes (for pointer/set/replaceable drops)—and show an action menu on `drop` whenever multiple effects are valid!

---

## 4. Feasibility Check: Can `MetaEditor` Be a Predefined Flavor of `ModelEditor`?

**Verdict: YES — `MetaEditor` becomes a predefined `VisualizationFlavor` plugging `MetaSheetScope` + `PresetSvgShapeProvider` into the exact same visualizer engine.**

Auditing `MetaEditorControl.js` and `MetaDecorator.DiagramDesignerWidget.js` against `ModelEditorControl.js` proves that every single visual and interactive feature of `MetaEditor` maps directly onto the unified SVG engine:

| Capability | `ModelEditor` Flavor | `MetaEditor` Flavor | Unified Engine Mechanism |
| :--- | :--- | :--- | :--- |
| **Territory Patterns (Pluggable Scope)** | **1-stage:** `{ [activeId]: { children: 2 } }` (or aspect pattern with `children: 2` for ports) | **2-stage:** Stage 1 loads `ROOT` & library root (`children: 0`) → Stage 2 loads all active `MetaSheet` members + `MetaDocItem`s | Visualizer's `TerritoryController` driving `INodeScope.resolvePatterns()` + optional shape extra patterns |
| **Scene Nodes** | Containment children of `activeObject` (in active Aspect) | Set members of `MetaSheets` on `ROOT` (or library root) + `MetaDocItem` notes | `INodeScope.project()` emits normalized `SceneNode[]` with `NodeRenderContext` |
| **Scene Edges** | First-class WebGME connection nodes (`src`/`dst` pointers) | Synthesized virtual edges from meta-rules (`containment`, `pointer`, `set`, `inheritance`, `mixin`) | `INodeScope.project()` emits normalized `SceneEdge[]` (`kind`, `style`, `labels`, `editable`) |
| **Mutations** | Create/delete child nodes, set `position`, set `src`/`dst`, edit `name` | `setChildMeta`, `setPointerMetaTarget`, `setBase`, `addMixin`, `setMemberRegistry(sheet, id, 'position')`, edit multiplicity | `INodeScope.applyIntent(intent)` (`moveNodes`, `createEdge`, `deleteEdge`, `editLabel`, `nodeAction`) |
| **Node Shape Source** | **Model-first:** node's `SVGIcon` registry / asset → fallback to default stretchable box SVG | **Preset/Server-first:** bundled or server-hosted `MetaClassCard` & `MetaDocNote` dynamic SVG templates | Configurable **`IShapeProvider` chain** (Model → Server/Registry → Preset → Default) |
| **Ports & Connection Areas** | Fixed SVG slots (`data-gme-port`) + dynamic port areas (`data-gme-port-area`) for child port nodes | **Exact same port-area mechanism!** In `MetaDecorator.js:759–792`, `inheritance` & `mixin` simply restrict `src` to North (`N`) and `dst` to South (`S`), while other relations allow `N/E/S/W` | Edge-kind-aware port/area filter: `data-gme-port-accept-edge="inheritance:src,mixin:src"`! |
| **Card Interactions (`+ attr`, edit, delete)** | Double-click opens child model; inline rename; replaceable badge click | Clickable SVG triggers on the UML card (`+ Attribute`, edit row, delete row, JSON meta inspect) | Generic SVG event delegation: `data-gme-action="add-attribute"` → `scope.applyIntent({ type: 'nodeAction', ... })` |
| **Tabs, Filters & Chrome** | Read-only Aspect tabs (`addTabs: false`) | Editable `MetaSheets` tabs (`add/delete/rename/reorder`), Library switcher, 5-relation creation mode & Filter Panel, Consistency drawer | Declarative `FlavorConfig.chrome` slots (rendered natively by `<gme-diagram-canvas>` or bridged to `WebGMEGlobal.Toolbar`) |
| **Canvas Policies** | `allowRotation: true`, `connectToConnection: true`, `allowDragCopy: true` | `allowRotation: false`, `connectToConnection: false`, `allowDragCopy: false` | Declarative `FlavorConfig.capabilities` flags |

### Why Pure SVG Works Cleanly Even for MetaEditor UML Class Cards

A natural concern with dropping permanent HTML node overlays is rendering tabular UML class boxes (variable-length lists of attributes, aspects, and constraints). In pure SVG this is **surprisingly clean and deterministic**:
- UML rows have uniform height (`HEADER_H = 26`, `SECTION_H = 20`, `ROW_H = 18`), so a tiny **~50-LOC SVG vertical stack layout helper** computes exact `y` positions, divider lines, `<clipPath>` text truncation, and total `(width, height)` deterministically **before** routing — zero `ResizeObserver` loops!
- Inline renaming or adding an attribute spawns a single **transient screen-positioned `<input>`** only while actively typing, then commits and removes itself.
- Complex forms (`AttributeDetails`, `AspectDetails`, `ConstraintDetails`, `PointerNames`) are decoupled behind typed `flavor.onModalRequest(...)` hooks (backed by lightweight native `<dialog>` elements standalone, or WebGME's Bootstrap dialogs when inside classic WebGME).

---

## 5. Deep Dive: Dynamic Node-Aware SVG Engine (Replacing EJS Cleanly)

You highlighted a critical requirement: **keeping the ability to mix arbitrary SVG drawing with dynamic, node-aware capabilities** (accessing node attributes, registry, children, meta-info) without being locked into `ejs` — and supporting shapes coming either **from the model** (maximum dynamism) or **from the server / flavor configuration** (packaged visualization engine).

### 5.1 Unified `IShapeProvider` Resolution Chain

Every visualization flavor configures an ordered chain of shape sources:

```ts
export interface NodeRenderContext {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly metaType: string;
  readonly isAbstract: boolean;
  readonly isConnection: boolean;
  readonly isReplaceable: boolean;
  attr(name: string): unknown;
  reg(key: string): unknown;
  pointer(name: string): string | null;
  setMembers(name: string): readonly string[];
  children(): readonly NodeRenderContext[];
  ports(): readonly NodeRenderContext[];
  meta(): { attributes: MetaAttrDesc[]; pointers: string[]; sets: string[]; aspects: string[]; constraints: string[] };
}
```

Shape sources resolve in configurable priority order:
1. **Model-Stored Shape (`model-registry`):** Reads `SVGIcon` (inline SVG string or server asset URL) from the node itself — *default first priority for `ModelEditor`*.
2. **Server / URL Shape Pack (`server-asset`):** Fetches `.svg` or compiled shape modules asynchronously from a configured server endpoint (replacing `SvgManager`'s blocking synchronous `$.ajax(..., {async: false})`), with in-memory LRU + parsed `SVGElement` template caching.
3. **Flavor Preset Shape (`preset`):** Bundled pure-SVG templates configured on the visualization engine (e.g., `MetaClassCard`, `MetaDocNote`, `DefaultModelBox`) — *default first priority for `MetaEditor`*.

### 5.2 Dynamic Node-Aware SVG: 3 Clean Authoring Tiers (Zero `ejs` Lock-In)

Rather than forcing one templating syntax, `@webgme-viz/svg-shapes` exposes a tiny pluggable **`IShapeTemplateEngine`** with two built-in MIT zero-dep tiers and one optional legacy tier:

| Tier | Mechanism | Best For | Editable in Inkscape / Figma? | CSP-Safe (No `eval`)? | Fine-Grained DOM Updates? |
| :--- | :--- | :--- | :---: | :---: | :---: |
| **Tier 1 (Default for Model-Stored SVGs)** | **Declarative SVG Directives (`data-gme-*`) + Tiny Safe AST Expression Evaluator (~4 KB)** | DSML authors drawing custom SVGs in Inkscape/Figma and mixing in dynamic text, colors, visibility, geometry, repeated elements, and actions | **Yes (100% valid XML/SVG)** | **Yes** | **Yes** (patches only changed attrs/text/nodes) |
| **Tier 2 (Default for Server / Engine Presets)** | **Programmable SVG Render Functions `(ctx: NodeRenderContext) => SVGTemplate`** (tiny ~3 KB keyed `svg\`...\`` tagged template) | Server-hosted or packaged visualization engines (`MetaClassCard`, dynamic charts/gauges, complex procedural shapes) | N/A (TS/JS code) | **Yes** | **Yes** (keyed SVG DOM diffing) |
| **Tier 3 (Opt-In Legacy Plugin)** | **Legacy EJS Adapter (`@webgme-viz/shape-engine-ejs`)** | Migrating existing WebGME projects that already embed `<% ... %>` EJS inside `SVGIcon` | No (breaks XML parsers) | No (`new Function`) | No (full string re-parse) |

#### Example: Tier 1 Declarative Dynamic SVG (Valid in Inkscape, Node-Aware, Fixed + Dynamic Ports)

```xml
<svg viewBox="0 0 160 100" width="160" height="100" xmlns="http://www.w3.org/2000/svg">
  <!-- Dynamic body styling + conditional abstract dash -->
  <rect x="10" y="10" width="140" height="80" rx="6"
        data-gme-attr="fill: reg('color') || '#f8fafc';
                       stroke: reg('borderColor') || '#334155';
                       stroke-dasharray: isAbstract ? '5,3' : 'none'"
        stroke-width="1.5" />

  <!-- Dynamic node-data gauge bar computed directly from an attribute! -->
  <rect x="20" y="72" height="8" rx="3"
        data-gme-if="attr('load') != null"
        data-gme-attr="width: clamp(attr('load'), 0, 100) * 1.2;
                       fill: attr('load') > 80 ? '#ef4444' : '#22c55e'" />

  <!-- Dynamic DisplayFormat title -->
  <text x="80" y="30" text-anchor="middle" font-size="12"
        data-gme-text="displayName"
        data-gme-attr="fill: reg('textColor') || '#0f172a'">Block</text>

  <!-- FIXED PORT: Drawn directly on SVG, bound by designer rule or PortSlot -->
  <g data-gme-port="clk"
     data-gme-port-dir="W"
     data-gme-port-anchor="10,76"
     data-gme-port-unused="dim">
    <polygon points="10,70 18,76 10,82" fill="#64748b" />
    <text data-gme-port-label x="22" y="79" font-size="9">CLK</text>
  </g>

  <!-- DYNAMIC PORT AREA: Guide geometry; ports spaced automatically along path -->
  <line data-gme-port-area="outputs"
        data-gme-port-layout="distribute"
        data-gme-port-dir="normal"
        data-gme-port-spacing="14"
        data-gme-port-overflow="compress"
        data-gme-port-template="#pin-tpl"
        x1="150" y1="20" x2="150" y2="82"
        visibility="hidden" />

  <defs>
    <g id="pin-tpl">
      <circle r="4" fill="#fff" stroke="#0f172a" stroke-width="1.5" />
      <text data-gme-port-label x="-7" y="3" text-anchor="end" font-size="9" />
    </g>
  </defs>
</svg>
```

> [!NOTE]
> **Security & Sanitization:** All model-stored and server-fetched SVGs pass through a lightweight DOM sanitizer stripping `<script>`, `on*` inline handlers, and `javascript:` URIs before mounting, while Tier 1 expressions evaluate inside a sandboxed AST interpreter with no access to `window`/`document`/prototypes.

---

## 6. Deep Dive: Fixed & Dynamic SVG Port System

### 6.1 Designer-Configurable Port Assignment (3-Tier Precedence)

To keep SVG assets reusable across metamodels without hardcoding child names inside the SVG, port children (`isPort === true`) map to slots/areas via:

1. **Instance Override:** Child registry `PortSlot` (for fixed slot) or `PortArea` (for dynamic area).
2. **Meta-Type Rules (Parent Registry `PortLayoutRules`):**
   ```json
   {
     "fixed": [
       { "slot": "clk", "match": { "metaType": "ClockPort" } },
       { "slot": "rst", "match": { "attr": { "role": "reset" } } }
     ],
     "areas": [
       { "area": "inputs",  "match": { "metaType": "InputPort" },  "sortBy": "position.y" },
       { "area": "outputs", "match": { "metaType": "OutputPort" }, "sortBy": "name" }
     ],
     "fallbackArea": "inputs"
   }
   ```
3. **SVG Default Hints & Classic Compatibility:** Optional `data-gme-port-match` on SVG elements, falling back to `N`/`S`/`E`/`W` areas via `RegistryKeys.PORT_ORIENTATION` or `position.x > 300` (100% compatible with existing WebGME models).

### 6.2 Dynamic Port Area Geometry Solver & Overflow Policies

Because `<line>`, `<polyline>`, `<path>`, `<rect>`, and `<circle>` all implement standard **`SVGGeometryElement`**, dynamic port placement along any straight or curved guide takes ~80 LOC:
- Compute $L = \text{el.getTotalLength()}$; place $N$ sorted ports at $s_i = \frac{i+1}{N+1} L$ (`distribute`) or fixed pitch $d$ (`pack-start` / `pack-center` / `pack-end`).
- Sample $P_i = \text{el.getPointAtLength}(s_i)$ and compute outward normal via tangent finite difference $(s_i \pm \epsilon)$ when `data-gme-port-dir="normal"`.
- Transform $P_i$ and exit angle into canvas world space using analytical `viewBox` + SVG transform matrix math (avoiding cross-browser `getCTM()` quirks on detached SVGs and making the solver unit-testable in Node!).
- **Overflow Policies (`data-gme-port-overflow`):**
  - **`expand`** (default for stretchable / 9-slice SVGs tagged with `data-gme-stretch="y"` or the built-in Default Model Box): grows node height/width cleanly so ports never crowd.
  - **`compress`** (default for fixed-aspect custom icon SVGs): shrinks pitch down to `minSpacing` and auto-hides port labels below a readable threshold (showing them on hover tooltip).
  - **`cluster`**: caps visible pins and renders a `+N` overflow badge.

---

## 7. Deep Dive: Pluggable Connection Management & WebAssembly Routing

### 7.1 Clean Separation & Zero-Copy Worker Protocol

- **Connection Manager (Main Thread):** Owns interactive drawing, reconnection, pinned manual waypoints (`LINE_CUSTOM_POINTS`), Bezier/rounded-corner smoothing, jump-crossing arcs, and label offsets. Connection-to-connection edges (ModelEditor) are handled cleanly via a 2-pass virtual midpoint port.
- **Pure `IRouteEngine` (Worker / WASM):** Receives packed `Float32Array` / `Uint32Array` transferable `ArrayBuffer` snapshots (a 200-node / 400-edge diagram is **< 25 KB**, transferred in **< 0.1 ms** — eliminating `AutoRouter.Worker.js`'s `JSON.parse(JSON.stringify(...))`), with **epoch cancellation** so stale drag frames drop immediately.
- **Two-Tier Execution:** Synchronous micro-router (`~3 KB` TS Straight / Bezier / Simple Manhattan) during live 60fps dragging → async Worker/WASM obstacle-avoiding orthogonal router on throttled intervals / drag settle.

### 7.2 WASM & External Router Comparison

| Adapter Package | Engine | Size | License | Incremental | Parallel Separation | Recommendation |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| `@webgme-viz/router-basic` | Built-in TS (Straight / Bezier / Simple Ortho) | ~3 KB gz | MIT | Sync (<0.5 ms) | No | **Bundled default & drag-preview** |
| `@webgme-viz/router-msagl-wasm` | [msagl-rust](https://github.com/SignalCanvas/msagl-rust) rectilinear QPSC router | ~60–120 KB `.wasm` | MIT-friendly | Fast batch (<5 ms) | **Yes** | **Top MIT-safe WASM default candidate** |
| `@webgme-viz/router-libavoid` | [libavoid-js](https://www.npmjs.com/package/libavoid-js) (Adaptagrams C++ → WASM) | ~180–250 KB `.wasm` | **LGPL-2.1** | **Yes** | **Yes** | **Best quality; MUST be optional dynamically loaded plugin (LGPL)** |
| `@webgme-viz/router-elk` | `elkjs` / `elkjs-libavoid` | ~1.5 MB JS | EPL-2.0 | Batch | Yes | **Optional external adapter** (if auto-layout is also needed) |
| `@webgme-viz/router-ortho-wasm` | Custom minimal Rust visibility-graph + channel router | ~25–50 KB `.wasm` | MIT | Configurable | Yes | **Best long-term option if ultra-small MIT WASM is prioritized** |

---

## 8. Standalone Monorepo Structure & Classic WebGME Integration

Tying this to a dedicated **pnpm + TypeScript + Vite/tsup** monorepo under your account keeps builds modern, fast, and completely decoupled from WebGME's legacy Bower/RequireJS pipeline—while still publishing an AMD/UMD drop-in package for classic WebGME!

```text
webgme-viz/                              # Standalone pnpm monorepo
├── packages/
│   ├── diagram-core/                    # Headless scene, viewport, selection, port solver, intents (~14 KB gz)
│   ├── svg-shapes/                      # IShapeProvider chain, Tier 1 data-gme-* evaluator, Tier 2 svg`` renderer (~10 KB gz)
│   ├── routing-core/                    # IRouteEngine contract, TypedArray codec, Worker bridge, micro-routers (~6 KB gz)
│   ├── router-msagl-wasm/               # MIT WASM rectilinear router adapter (optional / lazy-loaded)
│   ├── router-libavoid/                 # Optional LGPL-2.1 libavoid-js dynamic plugin adapter
│   ├── shape-engine-ejs/                # Optional legacy EJS compatibility plugin
│   ├── diagram-canvas/                  # <gme-diagram-canvas> pure-SVG Web Component + webgme-classic.css (~14 KB gz)
│   ├── visualizer/                      # Unified WebGMEVisualizer: owns gme-client TerritoryController + INodeScope/Shape/Router orchestration (~6 KB gz)
│   ├── flavor-model/                    # ModelEditorFlavor: ContainmentScope (children/aspects/connections) + Model SVG/Ports + Default Box SVG (~7 KB gz)
│   ├── flavor-meta/                     # MetaEditorFlavor: MetaSheetScope (2-stage ROOT→Sheet territory + meta-rules) + Pure-SVG UML Cards (~9 KB gz)
│   ├── adapters-frameworks/             # Tiny (~40 LOC) React / Vue / Svelte wrappers (optional convenience)
│   └── adapter-webgme-classic/          # Dual AMD bundle: PanelBaseWithHeader + Visualizers.json drop-in + DropTarget bridge
└── apps/
    ├── playground/                      # Standalone browser sandbox (SVG+Ports, MetaCard, WASM router benchmark)
    └── webgme-demo/                     # Live WebGME server mounting adapter-webgme-classic via Visualizers.json
```

### Classic WebGME Drop-In Details (`packages/adapter-webgme-classic`)
- Built as clean **AMD modules** consumable directly by WebGME's RequireJS loader (`Visualizers.json` entries `ModelEditorNext` / `MetaEditorNext` for side-by-side rollout, or drop-in replacement).
- Bridges `PanelBaseWithHeader`, `IActivePanel`, `WebGMEGlobal.State`, `WebGMEGlobal.Toolbar`, `WebGMEGlobal.KeyboardManager`, and `DropTarget`/`DragHelper` (so dragging from legacy `PartBrowser` and `TreeBrowser` works seamlessly).
- `webgme-classic.css` reproduces classic WebGME styling via `--gme-*` CSS custom properties.

---

## 9. Risk Register

| Risk | Severity | Mitigation |
| :--- | :---: | :--- |
| **`libavoid-js` LGPL-2.1 license** vs. MIT core | High | Isolate in optional `@webgme-viz/router-libavoid` loaded dynamically at runtime; default to MIT `msagl-rust` or custom Rust WASM |
| **Multi-stage territory re-entrancy / expansion loops** in custom `INodeScope` plugins | Medium | Canonical deep-diff of merged patterns, microtask-scheduled `updateTerritory` (never inside `gme-client`'s sync callback), and explicit `maxExpansionDepth` circuit breaker |
| **Pure-SVG text wrapping / truncation** on MetaEditor UML cards | Low–Medium | Uniform row-height stack layout + SVG `<clipPath>` per row + cached `OffscreenCanvas`/`measureText` width estimation |
| **Legacy inline EJS SVGs** in existing user models | Medium | Keep core CSP-safe (Tier 1 directives + Tier 2 functions); offer opt-in `@webgme-viz/shape-engine-ejs` plugin for backward compatibility |
| **Analytical SVG matrix math vs. browser `getCTM()`** on complex nested SVG transforms | Medium | Support full SVG `transform` grammar (`translate/rotate/scale/matrix`) + `viewBox` in pure TS, verified against real Chromium `getCTM()` in Playwright tests |
| **Inter-panel drag & drop** from legacy jQuery `PartBrowser` / `TreeBrowser` | Low | Keep `DropTarget` on the thin classic AMD panel wrapper and forward world-space coordinates to `visualizer.handleExternalDrop()` |

---

## 10. Phased Implementation Plan

1. **Phase 1 — Monorepo Scaffold, Pure-SVG Canvas & Pluggable/WASM Routing Spike (2–3 weeks)**
   - Initialize pnpm workspace + dual ESM/AMD build + Vitest/Playwright harness.
   - Build `diagram-core`, `diagram-canvas` (`<gme-diagram-canvas>` + `webgme-classic.css`), and `routing-core` (`IRouteEngine` TypedArray worker bridge + micro-routers).
   - Benchmark `msagl-rust` vs. `libavoid-js` WASM adapters on 50/200/500-edge graphs inside `apps/playground`.
2. **Phase 2 — Dynamic Node-Aware SVG Engine & Fixed/Dynamic Port Solver (2–3 weeks)**
   - Implement `svg-shapes`: sanitized async loader, `IShapeProvider` chain (model → server → preset → default), Tier 1 `data-gme-*` safe AST expression engine, and Tier 2 keyed `svg\`...\`` renderer.
   - Implement fixed port discovery, dynamic port area solver (`getPointAtLength` + outward normals), 3-tier `PortLayoutRules` assignment, and `expand`/`compress`/`cluster` overflow policies.
   - Build the default stretchable Model SVG template.
3. **Phase 3 — Unified Visualizer (`TerritoryController` + `INodeScope`), `ModelEditorFlavor` & Classic WebGME Adapter (2–3 weeks)**
   - Build `@webgme-viz/visualizer` owning `gme-client` territory lifecycle (`addUI` / `updateTerritory` / `removeUI`, multi-stage pattern expansion, shape extra-pattern merging, batch stabilization).
   - Build `flavor-model` (`ContainmentScope`: children, aspects, connections, connection-to-connection, `LINE_CUSTOM_POINTS`, clipboard, read-only).
   - Build `adapter-webgme-classic` AMD wrapper + `DropTarget` bridge; test live inside `apps/webgme-demo` and standalone React/Vanilla demos.
4. **Phase 4 — `MetaEditorFlavor` (`MetaSheetScope`) on the Exact Same Visualizer (2 weeks)**
   - Build `flavor-meta` (`MetaSheetScope` with 2-stage ROOT→Sheet pattern expansion + meta-rule edge synthesis/mutations, pure-SVG `MetaClassCard` & `MetaDocNote` templates with `data-gme-action` triggers, edge-kind N/S port areas for inheritance/mixin, `MetaSheets` tabs, library selector, filter panel, consistency drawer, and decoupled dialog hooks).
   - Wire into `adapter-webgme-classic` and validate full metamodeling workflows.
5. **Phase 5 — Hardening, SVG Export, Docs & Optional Legacy Plugins (1–2 weeks)**
   - One-line SVG export & print support, keyboard accessibility, performance profiling on large diagrams.
   - Optional `@webgme-viz/shape-engine-ejs` plugin and authoring docs (`INodeScope` Guide, SVG Port Guide, Custom Router Guide).

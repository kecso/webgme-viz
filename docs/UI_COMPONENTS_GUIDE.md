# Standalone Configurable UI Component Packages

> For how these components fit together into a complete WebGME client UI, see **[Building a WebGME Client UI from Components](BUILDING_A_WEBGME_APP.md)**. This page is the per-component reference.

Each WebGME UI component is organized as its own **publishable npm workspace package** with:
1. Its pure headless TypeScript core (`core.ts`),
2. Its framework-agnostic Web Component (`element.ts`), and
3. Its own self-contained wiring helpers (`wiring.ts`).

Site builders can pick and choose only the packages they need—with **zero hard dependencies** between `@webgme-viz/diagram-canvas` and the other UI components. The editor (`<gme-diagram-canvas>`) remains a single package to which flavors (`@webgme-viz/flavor-model`, `@webgme-viz/flavor-meta`, or custom DSML flavors) are attached, and **multiple `<gme-diagram-canvas>` instances** can run side-by-side inside one WebGME application.

| Package | Custom Element | Wiring / Context | Modes |
| --- | --- | --- | --- |
| `@webgme-viz/app` | `<gme-app>` | W3C `context-request` provider (`GmeWorkspaceStore`), `createStaticClientConnector()`, `createWebGmeBrowserConnector()` | Transparent `display: contents` host (multi-app safe) |
| `@webgme-viz/diagram-canvas` | `<gme-diagram-canvas>` | Auto-wires to `<gme-app>`, or imperative `attachVisualizer()` / `registerModalHandler()` | Inplace SVG editor (multi-instance safe; `openInlineEditor()`, `data-gme-inline-edit`, `SceneEdge.tooltip`, `ScenePort.hideLabel`/`tooltip`) |
| `@webgme-viz/property-editor` | `<gme-property-editor>` | Auto-wires to `<gme-app>`, or imperative `wirePropertyEditor()` (embeds `<gme-tree flavor="pointer-target">` for pointer target selection) | `panel` \| `popup` |
| `@webgme-viz/part-browser` | `<gme-part-browser>` | Auto-wires to `<gme-app>`, or imperative `wirePartBrowser()` | `panel` \| `popup` |
| `@webgme-viz/tree` | `<gme-tree>`, `<gme-inheritance-browser>` | Auto-wires to `<gme-app>` (incl. flavor toolbar button), or imperative `wireTree()` | `panel` \| `popup` |
| `@webgme-viz/object-browser` | `<gme-object-browser>` | Specialization of `<gme-tree flavor="object-browser">`; auto-wires to `<gme-app>`, or imperative `wireObjectBrowser()` | `panel` \| `popup` |
| `@webgme-viz/toolbar` | `<gme-toolbar>`, `<gme-footer>` | Auto-wires to `<gme-app>` isolated registry, or imperative `wireToolbar()` / `wireFooter()` / `createMultiEditorToolbarCoordinator()` | `inplace` \| `popup` |
| `@webgme-viz/library-manager` | `<gme-library-manager>` | Auto-wires to `<gme-app>` (workspace client, read-only follow, `Libraries (n)` toolbar button), or imperative `wireLibraryManager()` | `panel` \| `popup` |
| `@webgme-viz/project-manager` | `<gme-project-manager>` | Auto-wires to `<gme-app>` (workspace client, session sync, `project · branch` toolbar button), or imperative `wireProjectManager()` | `panel` \| `popup` |
| `@webgme-viz/plugin-runner` | `<gme-plugin-runner>` | Auto-wires to `<gme-app>` (toolbar button + validPlugins manager), or imperative `wirePluginRunner()` | `panel` \| `popup` |
| `@webgme-viz/text-editor` | `<gme-text-editor>` | Auto-wires to `<gme-app>` (`auto-wire="false"` opts out), or imperative `setClient()` / `useMonaco()` | Hybrid Monaco + fallback textarea |

---

## 0. Declarative App Host (`@webgme-viz/app`)

Wrap any layout in `<gme-app>` (`display: contents`, so existing CSS Grid/Flex tracks stay intact) to provide an isolated `GmeWorkspaceStore`, `GmeClientLike` reference, and per-app `ToolbarRegistry` to all descendant components via the W3C Web Components **Context Protocol** (`context-request` event):

```html
<gme-app id="app" project="guest+ControlSystem" branch="master">
  <gme-toolbar mode="inplace"></gme-toolbar>
  <gme-part-browser mode="panel"></gme-part-browser>
  <gme-diagram-canvas id="model-pane"></gme-diagram-canvas>
  <gme-diagram-canvas id="meta-pane"></gme-diagram-canvas>
  <gme-property-editor mode="popup"></gme-property-editor>
  <gme-object-browser mode="popup"></gme-object-browser>
  <gme-tree flavor="inheritance-browser" mode="popup"></gme-tree>
</gme-app>
```

```ts
import { createWebGmeBrowserConnector } from '@webgme-viz/app';

// Either bring an existing client (classic WebGME or mock):
app.client = gmeClient;
// Or connect declaratively to a live WebGME server:
app.connector = createWebGmeBrowserConnector();
```

- **Zero boilerplate**: Descendants auto-discover the nearest ancestor `<gme-app>` (even if ES modules upgrade in arbitrary order), subscribe to active-editor switches, propagate modal handlers across all canvases, and auto-register toolbar buttons.
- **Multi-editor & multi-app safe**: Clicking between multiple `<gme-diagram-canvas>` editors inside `<gme-app>` automatically switches the active editor for Toolbar, Part Browser, and Property Editor; placing two `<gme-app>` trees on the same page keeps each subtree's client, editors, and toolbar completely isolated.
- **Opt-out**: Set `auto-wire="false"` on any child element (or use outside `<gme-app>`) to control wiring manually with `wire*()`.

### Diagram Canvas Generic In-Place Editing (`@webgme-viz/diagram-canvas`)
`<gme-diagram-canvas>` provides a floating Shadow DOM `<input>` overlay (`openInlineEditor(options)`) for domain-agnostic in-place SVG editing when the canvas is writable (`!engine.readOnly`):
- **`data-gme-inline-edit="<action>"`**: Place on any SVG sub-element (paired with optional `data-gme-inline-value`, `data-gme-inline-placeholder`, and JSON `data-gme-inline-payload`). Double-clicking opens the overlay without triggering `openNode`; pressing `Enter` or blurring commits (`'label'` / `'edit-label'` dispatches `{ type: 'editNodeLabel', nodeId, newValue }`; custom actions dispatch `{ type: 'nodeAction' | 'edgeAction', action, payload: { ...payload, value } }`), and `Escape` cancels.
- **`F2` & Boundary Ports**: Pressing `F2` with a single selected node opens the inline label editor (`editNodeLabel`); double-clicking a non-unused boundary port pin (`[data-port-id]`) dispatches `nodeAction` (`edit-port-label`) with `{ portId, value }`.
- **Floating Zoombar HUD, Zoom Lock & Reading Zoom (`zoom-controls`, `zoom-hud-mode`, `zoomLocked`, `zoomToReadable()`, `computeReadableScale()`)**: `<gme-diagram-canvas>` renders a bottom-right floating `.gme-zoom-hud` overlay configured via `zoom-hud-mode="hover" | "pinned" | "hidden"` (`zoomHudMode` property, defaulting to `'hover'`; `zoom-controls="false"` / `showZoomControls = false` also hides it). In `'hover'` mode, it renders a compact magnifying-glass + live `%` pill (`.gme-zoom-trigger`) that expands `.gme-zoom-drawer` on hover/focus and pins/unpins on click; the drawer exposes `-`, range slider, `100%` reset, `+`, **Zoom Lock** (`engine.setZoomLocked(...)`, converting wheel/touchpad scroll gestures into 2D panning `panBy(-deltaX, -deltaY)` and protecting scale against `{ respectZoomLock: true }`), **Fit to View** (`fitToContent()`, unlocking zoom), and **Reading Zoom (`Aa`, `zoomToReadable()`)** which scales SVG `<text>` to 12pt (`16px`) and engages Zoom Lock automatically.
- **Clickable Edge Metadata Badges (`SceneEdge.badges`)**: Edge descriptors can carry `badges?: readonly SceneEdgeBadge[]`, rendered along the edge label group as `.edge-meta-badge` pills (`data-gme-action="inspect-edge"`), dispatching `{ type: 'edgeAction', edgeId, action: 'inspect-edge' }` on click for host-provided property popups without cluttering on-edge text.
- **Corner-Placed & Non-Connectable Notes (`data.layoutCorner`, `data.nonConnectable`)**: Nodes setting `data.nonConnectable: true` omit hover connection handles when portless. When using `ElkLayoutEngine` (`@webgme-viz/layout-elk`), nodes with `data.layoutCorner: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'` (mapped to `LayoutNodeInput.cornerPlacement`) are excluded from ELK graph layering; `'top-left'` notes anchor at `(pad, pad)` and shift non-pinned flow nodes downward so context notes zoom/pan with the diagram without overlapping flow boxes.
- **Enclosing Diagram Bounding Frames & Boundary Ports (`data.isDiagramFrame`, `data.framePadding`, `data.frameInset`, `data.frameTopRightInset`, `data.frameTopRightSvg`, `port.data.frameSide`, `port.data.shape`, `port.labelPlacement`)**: A `SceneNode` with `data.isDiagramFrame: true` renders a sharp outer `<rect class="frame-border">` (plus optional `svgTemplate` upper-left inset and optional `data.frameTopRightSvg` upper-right inset anchored at `(w - frameTopRightInset.w, 0)`) that is skipped during marquee selection and direct frame dragging, expands automatically when inner boxes are dragged outward, and omits its outer rectangle as a routing obstacle in `packRoutingSnapshot()` (blocking only `data.frameInset` and `data.frameTopRightInset` when `{ w, h }` dimensions are given). `ElkLayoutEngine` (`hierarchyHandling: 'separate'` by default via `SEPARATE_CHILDREN` + LCA-lifted cross-boundary edges, keeping outer container relative order stable across expand/collapse; opt-in `'include'` uses `INCLUDE_CHILDREN`) keeps inner nodes inside the frame below `Math.max(frameInset.h, frameTopRightInset.h)`, reserves dual-corner header width, computes `LayoutResult.sizes` and `LayoutResult.portPositions` (`SideMask` / inward `angleDeg` along `port.data.frameSide` = `'N' | 'E' | 'S' | 'W'`), and renders boundary ports with `port.data.shape = 'square'` (or on any frame node) as crisp `11×11` squares in both `<gme-diagram-canvas>` and `exportSceneToSvg()`. Setting `labelPlacement: 'above'` renders boundary port labels crisply above their pin (`resolvePortLabelLayout`) with halo stroke readability.

---

## 1. Property Editor (`@webgme-viz/property-editor`)

Inspects and edits WebGME `Attributes`, `Pointers`, `Meta`, and `Preferences` (Basic, Color, Line, Icon) with type validation, inherited-vs-own reset controls, tree-based pointer target selection, and read-only enforcement.

- **Modes & Top Slot**: `mode="panel"` (docked sidebar widget) or `mode="popup"` (modal form with an **Update** / close button). Place any light-DOM child with `slot="top"` inside `<gme-property-editor>` to render a persistent summary card above the tabs in both `popup` and `panel` modes.
- **Pointer target tree picker & `base` pointer configurability**:
  - Editable pointers render a **Select...** button that opens an embedded `<gme-tree flavor="pointer-target">` modal filtering/validating candidate targets against WebGME META pointer rules (`isValidTargetOf`, `getValidPointerTarget`, or `getJsonMeta().pointers`).
  - By default, the **`base`** pointer is **visualized only** (shows its target name and path, with no Select/Clear controls and edits rejected). Set `allowBasePointerEdit: true` in `PropertyEditorConfig` to opt in to changing `base` via the Property Editor (routes through `client.setBase` / `client.delBase` with cycle protection).
  - Lock any additional pointers to visualize-only via `readOnlyPointers` (e.g. `readOnlyPointers: ['src', 'dst']`) or `readOnlyKeys`.
  - Configure the picker tree via `pointerPicker: { enabled, rootId, hideConnections, maxDepth, showInvalidNodes }`.
- **Flavor & Integrator Configuration (`PropertyEditorConfig`)**:
  - `groups`: Explicit whitelist of visible tabs (`'attributes' | 'pointers' | 'meta' | 'preferences'`).
  - `hiddenGroups`: Blacklist entire tabs (for example, `createModelEditorFlavor()` defaults to `{ hiddenGroups: ['meta'] }`).
  - `hiddenSubGroups`: Blacklist preference subgroups (`'Basic' | 'Color' | 'Line' | 'Icon'`).
  - `hiddenKeys`: Blacklist specific keys by short name (`'DisplayFormat'`) or qualified `group.name` (`'preferences.boxDecoration'`).
  - `internalKeys`: Property or pointer keys (e.g. `'pointers.base'`, `'attributes.srcPath'`) hidden by default and revealed automatically when `showHiddenInternals` is `true`.
  - `visiblePointers`: Pointer names explicitly exempted from `hiddenPointerPrefixes` (so domain pointers like `'t-src'` remain visible while internal `'t-*'` pointers stay hidden).
  - `pointerLabels` / `formatPointerLabel`: Static map or context-aware resolver supplying friendly display labels for pointers (e.g. `'source'`, `'target'`, `'payloadType'`) when `showHiddenInternals` is `false`.
  - `formatPointerTarget` / `hidePointerTargetPath`: Custom formatter for pointer target names (e.g. qualified names `Pkg::Block::State`) and toggle to hide raw `(<webgmePath>)` suffixes on named targets while falling back to the raw path when unnamed/unloaded or when `showHiddenInternals` is `true`.
  - `readOnlyKeys`: Force specific keys read-only without locking the entire node.
  - `allowBasePointerEdit`: Allow editing/clearing `'base'` (default `false` — visualized only).
  - `readOnlyPointers`: Additional pointer names to visualize read-only.
  - `pointerPicker`: Options for the embedded pointer-target `<gme-tree>` selector.
  - `showHidden`: Include attributes marked `hidden: true` in meta schema (default `false`).
- **Self-contained & Lifecycle-Driven Toolbar Wiring (`wirePropertyEditor`, `bindToolbarRegistry`)**: Registers itself as the `'property-editor'` modal handler on one or more `<gme-diagram-canvas>` editors (auto-reconnecting to whichever canvas invoked `Properties...`). Call `element.bindToolbarRegistry(registry, options)` (or pass `toolbarRegistry` / `toolbarButton` to `wirePropertyEditor`) to contribute a Properties toolbar button strictly while an active client or visualizer is attached (automatically omitted on empty/welcome views).

```ts
import { wirePropertyEditor } from '@webgme-viz/property-editor';

const props = wirePropertyEditor({
  mode: 'popup', // or 'panel'
  visualizer,
  canvases: [modelCanvas, metaCanvas],
  config: {
    hiddenSubGroups: ['Icon'],
    allowBasePointerEdit: false, // default: visualize `base` only
    readOnlyPointers: ['src', 'dst'],
    pointerPicker: { showInvalidNodes: false },
  },
});
```

---

## 2. Part Browser (`@webgme-viz/part-browser`)

The successor of classic WebGME's PartBrowser (renamed from the earlier "Create Widget": it is no longer only about creating elements, it is the place parts are browsed, dragged and, in the MetaEditor, shown or derived). It resolves the parts that may be created in the active container, draws each one with its **SVG rendering**, and lets you click, press Enter or drag a part onto the canvas.

- **Parts of the container**: the meta types the real client reports as valid children, **including the types derived from the rule targets** (`getValidChildrenTypesDetailed`, narrowed to the active aspect tab when it is a real aspect). Types whose multiplicity limit is reached are listed but disabled, with the reason as tooltip. Fallbacks are `getValidChildrenTypes()`, `getOwnJsonMeta().children` and `getAllMetaNodes()`, or a custom `resolveItems`.
- **SVG previews (default on, opt-out via `showPreviews: false` & `showSwatches: false`)**: every part is drawn like one of its instances would be on the canvas, scaled into a thumbnail: its own `SVGIcon` (inline SVG, `preset:` id or asset URL), color / border color / text color, abstract and connection styling, falling back to the default model box. Unused fixed port slots of custom shapes are hidden. Server SVG assets load in the background and the list updates when they arrive. Two layouts, **list** (preview and name per row) and **grid** (tiles), switched with the buttons in the header. Set `config.showPreviews: false` to omit SVG thumbnails and preview cache warming (and `config.showSwatches: false` to omit leading square swatch icons as well) when clean text items are desired; set `config.collapsibleCategories: true` (and optional `defaultCollapsedCategories: true`) to render expandable/collapsible category headers that auto-expand while searching.
- **Cached & pre-warmed after project load (`PartPreviewCache`)**: because WebGME loads all META nodes upfront (`client.getAllMetaNodes()`), `<gme-part-browser>` eagerly pre-warms its LRU SVG preview cache as soon as a project/branch/commit loads (even in closed `popup` mode) and clones cached `<svg>` DOM templates on subsequent renders (typing, library filtering, list/grid toggle, container switches, or canvas edits). Entries are keyed per `(resolver, size, partId)` with a visual signature so META edits, async URL SVG loads (`onShapeLoaded`), and project/branch switches invalidate automatically, while Split View editors with different shape resolvers stay hot side-by-side. Disable via `cachePreviews: false`, share one cache via `config.previewCache`, or call `warmPreviews()` / `invalidatePreviews(id?)` explicitly.
- **Extensible for META node structures & prototype ports (`PartPreviewStructure`)**: ports and nested prototype structures are omitted by default, but flavors or integrators can opt in via `config.resolveStructure(item, node, client)` (or `item.structure`) to supply prototype `ports` (solved through `resolveShapeAndPorts`), nested `children` (exposed via `ctx.children()` to Tier 1/2/3 SVG templates), extra `data`, or an explicit `cacheKey`.
- **Same shapes as the editor**: the ModelEditor flavor hands its shape resolver to the part browser (`createModelEditorFlavor().partBrowser.shapeResolver`), so DSML presets and asset providers apply to the previews too. Without one, the stock model resolver is used. The MetaEditor flavor keeps the stock resolver on purpose: parts are what gets instantiated, not the UML cards of the metamodel view.
- **Accessible and well-behaved**: parts are focusable buttons (Enter / Space create), successive clicks in panel mode fan out instead of stacking, and the drag payload carries `sourceWidget: 'PartBrowser'`.

- **Library aware, like the classic PartBrowser**: library meta types are listed under their fully qualified names (`SignalLib.Filter`) and grouped by namespace after the project's own types. When the project has libraries, a selector filters the list: **All**, **Project only (exclude libraries)**, or a single library. Nested libraries such as `a.b` are separate namespaces. Custom `resolveItems` should set `PartBrowserItem.namespace` to take part in filtering. The helpers are `filterItemsByLibrary(items, filter)` and `listLibraryNamespaces(client, items)`.
- **Dropping onto the MetaEditor** opens a chooser with two actions: **Show "X" on this sheet** and **Create new meta type derived from "X"**. The first places an existing project or library concept on the active sheet so you can draw rules to it. The second creates a new meta node based on X, which is the classic PartBrowser drop and names the new node `X_instance`. If X is already on the sheet, only the derive action is offered, and it still asks before acting (`DropActionDescriptor.meta.confirm`). The classic-WebGME adapter has no chooser UI and runs the first offered action.
- **Self-contained wiring (`wirePartBrowser`)**: Registers itself as the `'part-browser'` modal handler on one or more `<gme-diagram-canvas>` editors.

```ts
import { wirePartBrowser } from '@webgme-viz/part-browser';

const partBrowser = wirePartBrowser({
  mode: 'panel',
  visualizer,
  canvases: [modelCanvas, metaCanvas],
});
```

---

## 3. Generic Tree Component (`@webgme-viz/tree`) & Object Browser (`@webgme-viz/object-browser`)

`@webgme-viz/tree` provides a single generic, flavor-based tree Web Component (`<gme-tree>`) with live search (preserving ancestor paths to matches), Expand/Collapse All controls, badges/subtitles, DnD support, `panel`/`popup` modes, and a Promise-based `openPicker()` workflow:

- **Built-in Flavors**:
  1. **`object-browser`** (`createObjectBrowserFlavor()`): WebGME containment hierarchy / context navigator (`getChildrenIds`, click-to-select, double-click `gme-tree-open`, drag-and-drop). `<gme-object-browser>` in `@webgme-viz/object-browser` is a backwards-compatible specialization of `<gme-tree flavor="object-browser">`.
  2. **`inheritance-browser`** (`createInheritanceBrowserFlavor()`, also available as `<gme-inheritance-browser>`): WebGME inheritance hierarchy (`getBaseId` & `getInstancePaths`), showing FCO → META concepts → subtypes → instances with `META` / `Abstract` / `Lib` badges, containment location subtitles, and `metaOnly` / `hideConnections` / `hideLibraries` / `rootId` filters.
  3. **`pointer-target`** (`createPointerTargetFlavor()`): Containment tree tailored for picking valid WebGME pointer targets (embedded inside `<gme-property-editor>`). Validates targets via `isValidTargetOf` / `getValidPointerTarget` / `getJsonMeta().pointers`, highlights the current target, keeps non-selectable ancestor containers navigable, and prunes dead branches by default (`showInvalidNodes: false`).
  4. **Custom Flavors**: Pass any custom `TreeFlavor` object to `treeEl.flavor = myFlavor` or `wireTree({ flavor: myFlavor })`.
- **Programmatic Highlighting & Context Menus**: Call `treeEl.highlightNodeIds(nodeIds, { expand, scrollToFirst })` (and `treeEl.clearHighlights()`) to spotlight rows matching either `node.id` or `node.meta.gmeNodeId` and expand ancestor branches automatically. Right-clicking any tree row dispatches a cancelable, composed `gme-tree-contextmenu` `CustomEvent` (`detail: { node, nodeId, clientX, clientY, originalEvent }`).

```html
<!-- Object Browser (Containment / Project Map) -->
<gme-object-browser mode="popup"></gme-object-browser>

<!-- Inheritance Browser -->
<gme-tree flavor="inheritance-browser" mode="popup"></gme-tree>
<!-- or shorthand: <gme-inheritance-browser mode="popup"></gme-inheritance-browser> -->
```

```ts
import { wireTree } from '@webgme-viz/tree';

const inheritanceTree = wireTree({
  mode: 'popup',
  flavor: 'inheritance-browser',
  config: { metaOnly: false, hideLibraries: false },
  visualizer,
  toolbarRegistry, // optional — auto-adds 'Inheritance' toolbar button
  onOpenNode: (nodeId) => navigateTo(nodeId),
});
```

For legacy/dedicated Project Map usage, `wireObjectBrowser()` in `@webgme-viz/object-browser` continues to work identically.

---

## 4. Central Configurable Toolbar & Footer (`@webgme-viz/toolbar`)

A central toolbar + status-footer architecture designed around two principles:

1. **Active components & hidden global function houses contribute freely**:
   - Multiple concurrent editors coordinate via `createMultiEditorToolbarCoordinator(registry)` so only the focused/active editor's flavor actions appear at a time.
   - Hidden non-visual global function houses (Search Node, Plugin Executor, Routing/Layout controls, Export, Live Client Status, Undo/Redo) register via `createGlobalFunctionHouse(registry, sourceId, items)`.
   - Supported item kinds: `'button'`, `'dropdown'`, `'switch'`, `'badge'`, and `'search'`.
   - A flavor `'toolbar'` action becomes a **dropdown** when it defines `toolbarOptions(ctx, client)` and `toolbarValue(ctx, client)`. The selected value reaches `run()` as `payload`. The MetaEditor's **Sheet** picker works this way. The classic adapter renders these dropdowns only when the classic toolbar implements `addDropDownButton`.
   - **Brand slot & Footer extension (`<gme-footer>`) & placement routing**: `<gme-toolbar>` renders a configurable leading `brand` mark (`ToolbarBrandConfig`: `logoUrl` / `logoSvg`, `title`, `text`, `href` / `onClick`, or `brand: false` to hide). `<gme-footer>` (`GmeFooterElement`, extending `GmeToolbarElement`) shares the same `ToolbarRegistry` (`GME_TOOLBAR_REGISTRY_CONTEXT`) as an independent bottom DOM element. **Status badges (`kind: 'badge'`) route to `'footer'` by default**, and `ToolbarBadgeItem.segments` (`ToolbarBadgeSegment[]`: `text`, `iconUrl`, `iconSvg`, `iconBg`, `href`, `target`, `title`) supports multi-segment clickable attribution or status chips. Interactive controls default to `'toolbar'` (override via `placement: 'toolbar' | 'footer'` per item or source, or use `<gme-toolbar placement="all">` on a single-bar layout). Items with `align: 'end'` align to the right edge. When inside `<gme-app>`, `<gme-footer>` also provides an inline fly-up notification drawer bound to `GmeWorkspaceStore`.
2. **Integrators—not components—control what is exposed**:
   - Host applications centrally configure visibility and ordering via `registry.configure(ToolbarConfig)` or per-`<gme-toolbar>` / `<gme-footer>` `config` (`allowedIds`, `hiddenIds`, `allowedSources`, `hiddenSources`, `hiddenKinds`, `allowedPlacements`, `hiddenPlacements`, `order`).
- **Modes**: `mode="inplace"` (docked bar) or `mode="popup"` (floating command bar).
- **Wiring helpers**: `wireToolbar(...)` and `wireFooter(...)`.

```ts
import {
  getGlobalToolbarRegistry,
  createGlobalFunctionHouse,
  createMultiEditorToolbarCoordinator,
  wireToolbar,
} from '@webgme-viz/toolbar';

const registry = getGlobalToolbarRegistry();
wireToolbar({ registry, mode: 'inplace' });

// Multiple editors in one WebGME app:
const coordinator = createMultiEditorToolbarCoordinator(registry);
coordinator.registerEditor('model-pane', modelVisualizer, { activate: true });
coordinator.registerEditor('meta-pane', metaVisualizer, { activate: false });
// When user focuses MetaEditor pane:
coordinator.setActiveEditor('meta-pane');

// Hidden global function house:
createGlobalFunctionHouse(registry, 'global:plugins', [
  { id: 'global:run-plugin', kind: 'button', label: 'Run Plugin', onClick: runPlugin },
]);

// Integrator controls exposed items centrally:
registry.configure({
  hiddenIds: ['global:debug-dump'],
  order: ['global:project-map', 'global:run-plugin'],
});
```

---

## 5. Project Manager (`@webgme-viz/project-manager`)

Replaces the classic header project navigator and its dialogs (ProjectsDialog, CreateProjectDialog, ProjectInfoDialog, BranchesDialog, ProjectRepositoryWidget / project history, MergeDialog) with one component that has three tabs:

- **Projects**: search (id, kind, description), filter (all, read & write, read-only, owned by me), sort (access as in classic, name, owner, kind, last modified/viewed, created), open (also on double-click), and **New Project**. A new project can start blank (the `EmptyProject` seed), from a server seed or a snapshot of any branch head, as a duplicate of another project, or by importing a `.webgmex` package. There is also delete and **Info** (rename, transfer owner, kind, description, audit trail, rights, export).
- **Branches & Tags** of the focused project: open a branch, branch history, **Merge into current**, rename, new branch (from any branch head), delete (disabled for the open branch, as in classic). Tags can be viewed read-only, branched from, or deleted.
- **History**: a swim-lane commit graph that uses the same lane algorithm as `ProjectRepositoryWidget`. Each commit shows branch/tag pills, a `HEAD` / `viewing` marker, author and time. You can show all branches (`getCommits`) or a single branch (`getHistory`) and load more commits in pages. Per-commit actions: click the hash to **view the commit read-only** (`selectCommit`), **+Branch**, **+Tag**, **Reset…** a branch head to the commit, **Squash** (single-branch view), and **Export**.

The component talks to a promise-based **`ProjectServiceLike`**. Only the four listing methods are required. Every optional method that a service implements turns on the matching UI action, and actions are also gated by project rights (write for ref changes, delete for delete/transfer). The package ships three ways to get a service:

| Service | Use |
| --- | --- |
| `createClientProjectService(client, options?)` | Adapts the classic `webgme-engine` browser `Client` (`getProjects`, `getBranches`, `selectProject`, `seedProject`, `autoMerge`, `resolve`, `watchDatabase`, …). It only adds methods the client has. REST (`options.restBaseUrl`, default `'api'`) is used for project info PATCH, `GET seeds`, `GET user` (owners and orgs), and branch reset outside the open project. Inside `<gme-app>` this adapter is applied automatically when the workspace client exposes `getProjects`. |
| `new InMemoryProjectService(options)` | A full in-memory commit DAG with branches, tags, rights, seeding, merge (with optional simulated conflicts), squash and watchers. Use it for demos, prototyping and tests. The playground uses it. |
| Custom | Implement `ProjectServiceLike` against any backend. |

- **Modes**: `mode="popup"` (opened from its toolbar button; closes after a project, branch or commit is opened) or `mode="panel"` (docked; its toolbar button dispatches `gme-panel-focus`). `tab="projects" | "branches" | "history"` picks the initial tab.
- **Configuration (`ProjectManagerConfig`)**: `tabs` / `hiddenTabs`, `hiddenActions` (any `ProjectManagerActionId`, e.g. `['deleteProject', 'squashCommits', 'resetBranch']`), `pageSize` (default `100`), `hideUnreadable` (default `true`), `allowDuplication` (default `true`), `closeOnOpen` (default `true`), `confirm` (replace the built-in confirm prompts), `uploadPackage(file) → blobHash` (shows a file picker for imports; without it the import form takes a blob hash).
- **Session sync**: opening a project, branch or commit calls `workspace.setSession({ projectId, branchName, commitHash, readOnly })`. `<gme-app>` mirrors this into its `project` / `branch` attributes without reconnecting. Every editor picks up read-only mode from the client (`isCommitReadOnly()`), the same as in classic WebGME.
- **Events** (bubbling, composed): `gme-project-open` (`ProjectSession` plus `source: 'user' | 'service'`, fired on every session change including branch-head moves), `gme-project-change` (created / deleted / updated with `newProjectId`), `gme-ref-change` (`branch-created`, `branch-deleted`, `branch-renamed`, `branch-reset`, `tag-created`, `tag-deleted`, `squashed`), `gme-merge-complete`, `gme-project-export` (the element also starts the download).
- **Headless controller**: `element.controller` (`ProjectManagerController`) exposes every operation (`openProject`, `openBranch`, `viewCommit`, `createProject`, `updateProject`, `renameBranch`, `resetBranch`, `mergeBranch` / `setMergeSelection` / `resolveMerge`, `loadMoreHistory`, …), so you can drive the same flows from your own UI.
- **Self-contained wiring (`wireProjectManager`)**: for use outside `<gme-app>`, for example inside the classic WebGME UI. `buildProjectToolbarItems` always exposes `global:project-manager` and omits `project:sync-up` / `project:close` whenever no project session is active (so closed/welcome screens show no disabled session icons).

```ts
import { createClientProjectService, wireProjectManager } from '@webgme-viz/project-manager';

const pm = wireProjectManager({
  mode: 'popup',
  service: createClientProjectService(gmeClient, { restBaseUrl: 'api' }),
  workspace,          // optional — keeps GmeWorkspaceStore.setSession() in sync
  toolbarRegistry,    // optional — adds a live "project · branch" toolbar button
  config: { hiddenActions: ['squashCommits'], pageSize: 50 },
  onOpen: (session) => history.replaceState({}, '', `?project=${session.projectId}&branch=${session.branchName ?? ''}`),
});
```

Coverage compared with the classic WebGME UI:

| Classic WebGME | `<gme-project-manager>` |
| --- | --- |
| ProjectsDialog: list, rights ordering, filter, sort, open, delete, kind edit | Yes. Search and filter replace the alphabet tabs. Kind is edited in Info. |
| CreateProjectDialog: seed (file / db snapshot), duplicate, import `.webgmex` (with history) | Yes. Blank uses the `EmptyProject` seed. Upload goes through `config.uploadPackage`. |
| ProjectInfoDialog: rename, transfer, kind, description, audit | Yes. Rename only works when the client implements `renameProject`, because stock webgme-engine has no rename endpoint. |
| BranchesDialog / navigator: open branch, open tag read-only, delete branch, create branch | Yes. Branch rename is added as create plus delete, since WebGME has no rename. |
| ProjectRepositoryWidget: graph, load more, view commit, branch/tag from commit, squash, delete branch/tag | Yes, plus **Reset branch to commit** (`setBranchHash`), which the classic UI does not expose. |
| Merge into current branch + MergeDialog conflict resolution (theirs / mine / other) | Yes (`autoMerge` + `resolve`). Conflict paths are shown as text; classic links each one to the node. |
| Export project / with assets / with history | Yes (`exportProjectToFile`, blob download URL). |
| Undo / redo last commit, "Add external commits", libraries, export of selected models | Not included. These belong in editor or global function houses. |

---

## 6. Library Manager (`@webgme-viz/library-manager`)

Covers classic WebGME library management (AddOrUpdateLibraryDialog and the tree-browser library menu) and moves library *metamodel viewing* out of the MetaEditor into its own read-only popup.

- **List & info**: every library, including nested ones (`a.b`, shown under their parent), with its origin (`projectId · branch @ commit`, or "file" when imported from a package), number of concepts and sheets, and an expandable info panel that lists the library root, origin and fully qualified concept names.
- **Add** from four sources: a **file** (a `.webgmex` blob; set `config.uploadPackage(file) → blobHash` to get a file picker), a **project URL** from the same deployment (its `?project=…&branch=…&commit=…` query is parsed), a **server project** (pick a project and branch, or pin a commit hash), or a **seed**. Library names become namespaces, so they may not contain `.`.
- **Update** from any of those sources. **Refresh** re-imports the origin branch (classic "Refresh from branch"). **Rename** changes the namespace, and with it every concept's fully qualified name. **Remove** asks for confirmation first. **Origin** dispatches `gme-library-follow` with `{ name, origin }`; the playground opens the origin project's history in the project manager. Nested libraries are read-only because they are managed through the library that contains them. All edits are disabled while the session is read-only, for example while viewing a commit.
- **View metamodel**: opens a popup containing a read-only `<gme-diagram-canvas auto-wire="false">`. It runs the MetaEditor flavor scoped to the library root (`ScopeContext.libraryRootId`) and has its own picker for the library's sheets. Only one library is viewed at a time. The viewer is never registered as a workspace editor, so the toolbar, part browser and property editor keep following your real editors, and library sheets never appear in the project's MetaEditor.
- **Service**: `LibraryServiceLike` (only `listLibraries` is required). `createClientLibraryService(client, options?)` adapts the classic client's `getLibraryNames`, `getLibraryInfo`, `addLibrary` / `updateLibrary` (blob hash, seed name, or `{ projectId, branchName, commitHash }`), `removeLibrary`, `renameLibrary` and `getProjects`. It refreshes through a territory on ROOT. Options: `listSourceProjects`, `seeds` (otherwise `GET <rest>/seeds`), `restBaseUrl`, `fetch`. Inside `<gme-app>` the adapter is applied automatically when the client has `getLibraryNames`.
- **Configuration (`LibraryManagerConfig`)**: `hiddenActions` (`'add' | 'update' | 'refresh' | 'remove' | 'rename' | 'view' | 'follow'`), `sources` (which source tabs to offer), `uploadPackage`, `confirm`.
- **Events**: `gme-library-change` (`added` / `updated` / `removed` / `renamed`), `gme-library-follow`, `gme-panel-focus`.
- **Headless controller**: `element.controller` (`LibraryManagerController`). **Imperative wiring**: `wireLibraryManager({ client, service, toolbarRegistry, onChange, onFollowOrigin })`.

**Libraries in the project's MetaEditor.** Library concepts can be placed on your own sheets, through the part-browser drop chooser or by dragging from the object browser, as **read-only rule endpoints**. They render with a violet header, their fully qualified name and a `LIB` badge in place of the abstract toggle. You can draw rules *to* them: inheritance, mixins, containment, pointers and sets. Rules cannot start at a library concept, because the rule would be stored on the library node. The library's own rules show as non-editable edges. Attribute, rename and delete actions are hidden. "Remove from MetaSheet" only takes the concept off your sheet and never touches the library. Classic WebGME behaves the same way.

**Multiple MetaEditor diagrams.** Sheets are picked from the toolbar **Sheet** dropdown. **+ Sheet** asks for a title and switches to the new sheet. **Rename Sheet…** renames the active sheet, and **Delete Sheet** removes it (only when more than one exists; nodes and rules stay in the metamodel). New sheet ids never collide with deleted ones (`nextMetaSheetId`). A concept shown on a secondary sheet that isn't meta yet also joins the global META set, as in classic WebGME.

---

## 7. Plugin Runner & Valid-Plugins Manager (`@webgme-viz/plugin-runner`)

Standalone `<gme-plugin-runner>` component bundling plugin execution and `validPlugins` management directly into the toolbar:

- **Active-node default with opt-in selection targeting (`targetPolicy`)**: Which toolbar elements are shown always follows the active node (`activeObjectId`), and every toolbar element (flavor actions via `toolbarTarget`, and `<gme-plugin-runner>` via `targetPolicy`) defaults to `'active-node'`. Set `targetPolicy: 'selection-or-active'` on `<gme-plugin-runner>` (or `toolbarTarget: 'selection-or-active'` on a flavor action) when you want that specific toolbar element to target the selected node/edge and fall back to the active node.
- **Bundled valid-plugins management**: Users can add and remove `validPlugins` directly inside the toolbar's **Plugins** modal (**Manage Valid Plugins** tab), choosing whether to edit on the **META Concept** or the **Instance** (with one-click **Reset to inherited** when an instance has an override, and automatic read-only guards for library concepts).
- **Configurable behavior (`PluginRunnerConfig`)**:
  - `targetPolicy` (`'active-node'` default | `'selection-or-active'`): whether the plugin target stays on the active node or follows the selected node first.
  - `allowManageValidPlugins` (default `true`): enable/disable valid-plugin editing.
  - `manageTargetMode` (`'both'` default | `'concept'` | `'instance'`): restrict whether users can edit on the concept, the instance, or switch between both.
  - `defaultManageTarget` (`'concept'` | `'instance'`): default scope when `manageTargetMode: 'both'`.
  - `defaultExecutionSide` (`'auto'` | `'browser'` | `'server'`), `allowedPluginIds`, `hiddenPluginIds`, `showInlineRunButtons`, `maxInlineRunButtons`, `toolbarButton`.
- **Full execution UX**: Auto-loads `configStructure` forms (validation, dropdowns, numbers, booleans, sortable lists), executes via `createClientPluginService(client)` (wrapping live `runServerPlugin` / `runBrowserPlugin` + `/api/plugins`) or `InMemoryPluginService`, displays results/artifacts with clickable `gme-object-open` node navigation links, and publishes completion notifications to `<gme-app>` / `<gme-footer>`.

```ts
import { wirePluginRunner } from '@webgme-viz/plugin-runner';

const plugins = wirePluginRunner({
  mode: 'popup',
  visualizer,
  toolbarRegistry,
  config: {
    targetPolicy: 'active-node', // or 'selection-or-active'
    manageTargetMode: 'both', // or 'concept' | 'instance'
  },
});
```

---

## 8. Dual-Syntax Text Editor (`@webgme-viz/text-editor`)

`<gme-text-editor>` pairs a synchronized text buffer with WebGME graph selection and live validation diagnostics. It renders a full Monaco editor when supplied via `useMonaco(monaco, options)` and falls back cleanly to a line-numbered textarea otherwise.

- **Document Resolution & Custom Providers**: Defaults to `createAttributeTextProvider()` (reading/writing a node attribute), or accepts any domain `ITextDocumentProvider` via `setProvider(provider)` so containers (such as source-file nodes) always load full documents while resolving child selections to `sourceSpans`.
- **Workspace Auto-Wiring & Custom Routing (`auto-wire="false"`)**: Automatically binds to `<gme-app>`'s `GmeWorkspaceStore` unless `auto-wire="false"` is set on the element, allowing host shells with custom file/package routing to drive `selectDocumentNode(docNodeId)` and `revealNode(targetNodeId)` directly. When switching between documents asynchronously, `revealNode(nodeId)` retains a `pendingRevealNodeId` and reveals the target span once the new document's spans finish loading; `revealRange()` centers and highlights full multi-line ranges.
- **Monaco Adapter Options (`useMonaco(monaco, options)`)**:
  - `stylesheetUrl` / `overflowWidgetsDomNode`: injects Monaco CSS into Shadow DOM and hosts overflow/hover widgets without clipping.
  - `contextMenuActions`: registers custom `MonacoContextMenuAction` entries (`id`, `label`, `run(position)`) surfaced through a Shadow DOM context menu (avoiding Monaco global body menu styling issues inside Shadow DOM).
  - `diagnosticSource`: configures the marker `source` label shown in Monaco hovers and Problems views (defaults to `'webgme-viz'`).

---

## Testing Against a Real Server

All components are also exercised against a real `webgme-engine` server and the stock browser client (in-memory, no auth, no Docker): `pnpm test:live`, with `pnpm live:start|stop|status|reset|logs` for interactive use. Client-contract notes that custom clients and flavors should respect:

- `getJsonMeta()` / `getOwnJsonMeta()` list rule targets as path strings with parallel `minItems` / `maxItems` arrays. Read them with `getMetaRuleItems(rule)` / `findMetaRuleItem(rule, id)` from `@webgme-viz/visualizer`, which also accepts `{ id, min, max }` items.
- Create pointer and set rules with `setPointerMeta` (rule-level limits decide pointer vs set); `addPointerRuleTarget` / `removePointerRuleTarget` in `@webgme-viz/flavor-meta` do this.
- `setMemberRegistry(path, memberPath, setId, name, value)` takes the member before the set; `copyMoreNodes` / `moveMoreNodes` take `parentId` inside the parameters.
- The stock client has no `getValidConnectionTypes`; the ModelEditor derives connection types from the META (`resolveValidConnectionTypes`) unless the client provides the method.

See [`LIVE_TEST_ENVIRONMENT.md`](LIVE_TEST_ENVIRONMENT.md) for the full list of findings and fixes.

## Roadmap Note: Multi-Selection on the Canvas

Single-node / single-edge selection is currently active on `<gme-diagram-canvas>` (left-click selects, left-click on background deselects).

**Future Feature — Canvas Multi-Selection**: Supporting marquee / Shift+Click multi-selection on the diagram canvas is planned as a future enhancement. Notably, the headless Property Editor engine (`inspectNodeProperties`, `applyPropertyChange`, and `resetPropertyValue` in `@webgme-viz/property-editor`) **already implements full multi-node intersection, common-vs-mixed (`<multiple values>`) detection, and batched transactional edits** so multi-selection UI can plug in without reworking the property engine.

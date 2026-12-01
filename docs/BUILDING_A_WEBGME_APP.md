# Building a WebGME Client UI from Components

This guide explains how the `webgme-viz` packages fit together and how to assemble them into a working WebGME client UI. It starts from an empty HTML page and ends with a multi-editor app.

- The **[UI Components Guide](UI_COMPONENTS_GUIDE.md)** documents each component's options in detail.
- **[How to Build a Flavor](HOW_TO_BUILD_A_FLAVOR.md)** covers writing your own editor behavior.
- **[Architecture & Plan](ARCHITECTURE_AND_PLAN.md)** holds the original feasibility study and roadmap.

---

## 1. The Big Picture

A WebGME client UI built from these packages has four layers. Each layer only talks to the one below it through a small interface. This is what lets you swap or leave out pieces.

```mermaid
flowchart TD
  subgraph L4["4 - Page / Layout (yours)"]
    HTML["HTML + CSS grid/flex, routing, auth, branding"]
  end
  subgraph L3["3 - App host: @webgme-viz/app"]
    APP["gme-app"]
    WS["GmeWorkspaceStore (client, editors, active editor, selection, modal handlers)"]
    TBR["ToolbarRegistry (one per gme-app)"]
    APP --> WS
    APP --> TBR
  end
  subgraph L2["2 - UI components"]
    CANVAS["gme-diagram-canvas (one per editor)"]
    TB["gme-toolbar"]
    PE["gme-property-editor"]
    CW["gme-part-browser"]
    OB["gme-object-browser"]
    PM["gme-project-manager"]
    LM["gme-library-manager"]
  end
  subgraph L1["1 - Headless engine"]
    VIZ["WebGMEVisualizer (territory + flavor + DiagramEngine + router/layout)"]
    FLAV["Flavors: flavor-model, flavor-meta, custom"]
    CORE["diagram-core, routing-core, svg-shapes"]
  end
  CLIENT[("GmeClientLike: webgme-engine Client or mock")]

  HTML --> APP
  APP -. "context-request" .- CANVAS
  APP -. "context-request" .- TB
  APP -. "context-request" .- PE
  APP -. "context-request" .- CW
  APP -. "context-request" .- OB
  APP -. "context-request" .- PM
  APP -. "context-request" .- LM
  CANVAS --> VIZ
  VIZ --> FLAV
  VIZ --> CORE
  VIZ --> CLIENT
  WS --> CLIENT
  PM --> CLIENT
```

| Layer | Packages | Responsibility |
| --- | --- | --- |
| 1. Headless engine | `@webgme-viz/visualizer`, `diagram-core`, `routing-core`, `svg-shapes`, `flavor-model`, `flavor-meta` | Loads nodes from the client (territory) and projects them into a scene with a **flavor**. Also handles selection, connections, routing, layout and actions. No DOM. |
| 2. UI components | `diagram-canvas`, `toolbar`, `property-editor`, `part-browser`, `object-browser`, `project-manager`, `library-manager` | Custom elements that render and edit. Each one can be used on its own via `wire*()`, or wired automatically inside `<gme-app>`. |
| 3. App host | `@webgme-viz/app` | `<gme-app>` owns one WebGME session. It holds the client, the list of open editors, which editor is active, and a toolbar registry. It hands these to every component inside it. |
| 4. Page | your code | Layout, login, URL routing, notifications and anything else app-specific. |

### Mapping from the classic WebGME UI

| Classic WebGME | Replacement |
| --- | --- |
| `client.js` / `WebGMEGlobal.Client` | Same client, passed to `app.client` or connected via `app.connector` |
| `WebGMEGlobal.State` + `ActivePanel` | `GmeWorkspaceStore` (scoped to one `<gme-app>`, so several can share a page) |
| ModelEditor / MetaEditor panels + decorators | `<gme-diagram-canvas>` + `WebGMEVisualizer` + a flavor (`createModelEditorFlavor()`, `createMetaEditorFlavor()`) + SVG shapes |
| Part Browser | `<gme-part-browser>` |
| Property Editor panel | `<gme-property-editor>` |
| Object Browser / tree | `<gme-object-browser>` |
| Tree-browser library menu, AddOrUpdateLibraryDialog, MetaEditor library dropdown | `<gme-library-manager>` (library metamodels open in its read-only viewer popup) |
| MetaEditor sheet tabs | MetaEditor flavor toolbar **Sheet** dropdown + **+ Sheet** / **Rename Sheet…** / **Delete Sheet** |
| Header project navigator, ProjectsDialog, CreateProjectDialog, ProjectInfoDialog, BranchesDialog, ProjectRepositoryWidget, MergeDialog | `<gme-project-manager>` |
| Header / toolbar | `<gme-toolbar>` + `ToolbarRegistry` + global function houses |
| Layout manager | Plain HTML/CSS (`<gme-app>` uses `display: contents` and does not affect layout) |

---

## 2. How the Pieces Find Each Other

### 2.1 The context protocol

Components do **not** look anything up through `window` globals. When a component is connected to the page it dispatches a bubbling `context-request` event, following the W3C Web Components Community Group protocol. The nearest ancestor `<gme-app>` answers it and stops the event, so nested apps stay isolated.

| Context key | Value | Requested by |
| --- | --- | --- |
| `GME_WORKSPACE_CONTEXT` | `GmeWorkspaceStore` | canvas, property editor, part browser, object browser, project manager, library manager |
| `GME_CLIENT_CONTEXT` | `GmeClientLike \| null` (live updates) | custom components that only need the client |
| `GME_TOOLBAR_REGISTRY_CONTEXT` | `ToolbarRegistryLike` | toolbar, object browser (for its button) |

- Components get a **direct reference** to the client. They call `getNode()`, `setAttribute()` and the rest synchronously and manage their own territories. Client calls are not proxied through events.
- If a child upgrades before `<gme-app>` does (module load order), the request is retried in a microtask, so element definition order does not matter.
- Any component can opt out with `auto-wire="false"` and be wired by hand (§6).

### 2.2 The workspace store

`GmeWorkspaceStore` (`app.workspace`) is the single source of truth for one session:

- **Client lifecycle:** `setClient()`, `connect(connector)`, `disconnect()`. The status is one of `disconnected | connecting | connected | error`. `readOnly` comes from the client.
- **Session:** `projectId`, `branchName` and `commitHash` describe what is open. `setSession(patch)` updates them in place without replacing the client. `<gme-project-manager>` calls it after `selectProject` / `selectBranch` / `selectCommit`. `<gme-app>` mirrors the result into its `project` / `branch` attributes without reconnecting.
- **Editors:** every `<gme-diagram-canvas>` with a visualizer is registered as an editor. Its id is the element's `id`. Clicking or focusing a canvas makes it the **active editor**. Panels (properties, part browser) and the toolbar always follow the active editor.
- **Selection and active object:** mirrored from the active editor's engine (`selectionNodeIds`, `selectionEdgeIds`, `activeObjectId`).
- **Modal handlers:** components register a handler for a kind of popup (`'property-editor'`, `'part-browser'`). The store installs it on every current **and future** canvas.
- **Toolbar:** the store keeps a toolbar registry plus a coordinator that shows only the active editor's flavor actions.

Subscribe with `app.workspace.subscribe(fn)`, or listen for the bubbling `gme-workspace-change` DOM event.

### 2.3 Event reference

| Event | Dispatched by | Detail | Handled by |
| --- | --- | --- | --- |
| `context-request` | every component | `{ context, callback, subscribe }` | `<gme-app>` |
| `gme-workspace-change` | `<gme-app>` | `GmeWorkspaceState` | your page |
| `gme-object-open` | object browser (double-click) | `{ nodeId }` | `<gme-app>`: calls `onNavigate` if set, otherwise `workspace.setActiveObject(nodeId)` |
| `gme-editor-focus` | custom editors (optional) | `{ editorId }` | `<gme-app>` makes that editor active |
| `gme-panel-focus` | panel-mode components | `{ ... }` | your page (for example, reveal a collapsed sidebar) |
| `gme-object-select` | object browser | `{ nodeId }` | your page |
| `gme-project-open` | project manager | `{ projectId, branchName, commitHash, readOnly, source }` | your page (e.g. URL routing); the workspace session is already updated |
| `gme-project-change` / `gme-ref-change` / `gme-merge-complete` / `gme-project-export` | project manager | change details | your page |
| `gme-library-change` / `gme-library-follow` | library manager | `{ type, name, newName? }` / `{ name, origin }` | your page (e.g. open the origin project) |
| `gme-part-select` | part browser | item | your page |
| `gme-property-change` | property editor | change | your page |
| `gme-open-properties` / `gme-open-part-browser` | canvas, when no modal handler is registered | request | fallback hooks |

---

## 3. Step-by-Step: A Minimal Working App

### Step 1 — Install only what you need

```bash
pnpm add @webgme-viz/app @webgme-viz/visualizer @webgme-viz/diagram-canvas \
         @webgme-viz/flavor-model @webgme-viz/toolbar \
         @webgme-viz/property-editor @webgme-viz/part-browser @webgme-viz/tree @webgme-viz/object-browser \
         @webgme-viz/project-manager @webgme-viz/library-manager
```

Every UI component is optional except a canvas. Leave out the property editor, for example, and nothing else breaks.

### Step 2 — Define the custom elements

```ts
import '@webgme-viz/diagram-canvas/themes/webgme-classic.css';
import { defineAppElement, type GmeAppElement } from '@webgme-viz/app';
import { defineDiagramCanvasElement, type GmeDiagramCanvasElement } from '@webgme-viz/diagram-canvas';
import { defineToolbarElement } from '@webgme-viz/toolbar';
import { definePropertyEditorElement } from '@webgme-viz/property-editor';
import { definePartBrowserElement } from '@webgme-viz/part-browser';
import { defineTreeElement } from '@webgme-viz/tree';
import { defineObjectBrowserElement } from '@webgme-viz/object-browser';
import { defineProjectManagerElement } from '@webgme-viz/project-manager';
import { defineLibraryManagerElement } from '@webgme-viz/library-manager';

defineAppElement();
defineDiagramCanvasElement();
defineToolbarElement();
definePropertyEditorElement();
definePartBrowserElement();
defineTreeElement();
defineObjectBrowserElement();
defineProjectManagerElement();
defineLibraryManagerElement();
```

Each `define*Element(tagName?)` call is idempotent and safe under SSR. You can pass a custom tag name if needed.

### Step 3 — Lay out the page

Put everything belonging to one WebGME session inside **one** `<gme-app>`. The element is layout-transparent, so its children act as direct grid items.

```html
<body style="display:grid; grid-template: 'tb tb tb' 40px 'parts main props' 1fr / 220px 1fr 300px; height:100vh; margin:0">
  <gme-app id="app" project="guest+MyProject" branch="master" active-object="">
    <gme-toolbar mode="inplace" style="grid-area: tb"></gme-toolbar>
    <gme-part-browser mode="panel" style="grid-area: parts"></gme-part-browser>
    <gme-diagram-canvas id="main-editor" style="grid-area: main"></gme-diagram-canvas>
    <gme-property-editor mode="panel" style="grid-area: props"></gme-property-editor>
    <gme-object-browser mode="popup"></gme-object-browser> <!-- opened via its toolbar button -->
    <gme-tree flavor="inheritance-browser" mode="popup"></gme-tree> <!-- "Inheritance" toolbar button -->
    <gme-project-manager mode="popup"></gme-project-manager> <!-- "project · branch" toolbar button -->
    <gme-library-manager mode="popup"></gme-library-manager> <!-- "Libraries (n)" toolbar button -->
  </gme-app>
</body>
```

`<gme-app>` attributes:

| Attribute | Meaning |
| --- | --- |
| `project`, `branch` | Project and branch to open. When a `connector` is set, changing these reconnects. In-place switches (e.g. from `<gme-project-manager>`) are reflected here without reconnecting. |
| `server` | Server URL passed to the connector |
| `active-object` | Initial or current container node shown by the active editor |

### Step 4 — Give the app a client

Pick **one** of these:

```ts
const app = document.getElementById('app') as GmeAppElement;

// (a) Live webgme-engine server: uses the page's GME.classes.Client
//     (load /dist/webgme.classes.build.js first) or pass ClientCtor explicitly.
import { createWebGmeBrowserConnector } from '@webgme-viz/app';
app.connector = createWebGmeBrowserConnector({ gmeConfig: {} });

// (b) A client you already have (embedding in classic WebGME, tests, custom SDK):
app.client = existingClient;
```

The connector calls `connectToDatabase()` and then `selectProject(project, branch)`. Connection failures put the workspace into `status: 'error'` with an `errorMessage`. Show this in your UI by listening for `gme-workspace-change`.

### Step 5 — Create a visualizer per editor and attach it

The canvas only renders. The behavior comes from a `WebGMEVisualizer` configured with a **flavor**. You construct the visualizer yourself so that you control the flavor, router and layout per editor.

```ts
import { WebGMEVisualizer } from '@webgme-viz/visualizer';
import { createModelEditorFlavor } from '@webgme-viz/flavor-model';

const canvas = document.getElementById('main-editor') as GmeDiagramCanvasElement;
const visualizer = new WebGMEVisualizer({
  client: app.client!,              // or the same client you passed in step 4
  flavor: createModelEditorFlavor(),
  initialContext: { activeObjectId: '' },
  // router, dragPreviewRouter, layoutEngine, nodeDragMode, on*Metrics are optional
});

canvas.attachVisualizer(visualizer); // registers this editor with <gme-app>
visualizer.start();                  // opens the territory and starts loading nodes
```

With a connector, the client only exists after the connection succeeds. Create the visualizer when `gme-workspace-change` reports `status === 'connected'`.

From this point everything else is wired automatically:

- The **toolbar** shows the flavor's `toolbar` actions plus any global function houses.
- The **part browser** lists the parts valid in the active editor's container, each with its SVG rendering (list or grid). In `panel` mode you can click or drag parts onto the canvas. In `popup` mode it opens from the flavor's "+ Part Browser…" action.
- The **property editor** follows the active editor's selection, falling back to the active object. In `popup` mode it opens from the context menu's "Properties…".
- The **object browser** adds a "Project Map" toolbar button. Double-clicking a node navigates to it.
- The **library manager** adds a `Libraries (n)` toolbar button. Library concepts show up in the part browser, which has a library filter, and can be placed on MetaEditor sheets as read-only rule targets. Each library's own metamodel opens in a read-only viewer popup.
- The **project manager** adds a `project · branch` toolbar button. With a live client (connector option (a)) it adapts the client's storage API automatically. Opening a project, branch or commit switches the same client in place, updates the workspace session, and makes the editors read-only while a commit is being viewed.

### Step 6 — Navigation

By default, `gme-object-open` (and anything that calls `workspace.setActiveObject(id)`) changes the **active editor's** container. Override this to add URL routing or to open a different flavor:

```ts
app.onNavigate = (nodeId, workspace) => {
  history.pushState({}, '', `#/node${nodeId}`);
  workspace.setActiveObject(nodeId);
};
```

### Step 7 — App-wide commands (global function houses)

Commands that don't belong to any editor, such as search, plugin runner, export, undo/redo and status, are registered as **hidden function houses** on the app's toolbar registry:

```ts
import { createGlobalFunctionHouse } from '@webgme-viz/toolbar';

createGlobalFunctionHouse(app.toolbarRegistry, 'global:plugins', [
  { id: 'global:run-plugin', kind: 'button', label: 'Run Plugin',
    onClick: () => runPlugin(app.workspace.getActiveEditor()?.visualizer) },
]);
createGlobalFunctionHouse(app.toolbarRegistry, 'global:status', [
  { id: 'global:status', kind: 'badge', text: 'ready', tone: 'neutral' },
]);
```

Item kinds are `button`, `dropdown`, `switch`, `badge` and `search`. Always act on `app.workspace.getActiveEditor()` so commands follow whichever editor has focus.

### Step 8 — Decide what's exposed

As the integrator, you decide what users see. Components don't filter themselves based on where they're placed.

```ts
app.toolbarConfig = { hiddenIds: ['global:debug-dump'], order: ['global:project-map', 'global:run-plugin'] };

const props = document.querySelector('gme-property-editor')!;
props.config = { hiddenGroups: ['meta'], hiddenSubGroups: ['Icon'], readOnlyKeys: ['name'] };

const parts = document.querySelector('gme-part-browser')!;
parts.config = { hideAbstract: true, hiddenIds: ['/1/Internal'] };

const map = document.querySelector('gme-object-browser')!;
map.config = { hiddenMetaTypes: ['Connection'], maxDepth: 6 };
```

See the [UI Components Guide](UI_COMPONENTS_GUIDE.md) for every option.

---

## 4. Composition Patterns

### 4.1 Multiple editors in one session

Add more canvases inside the same `<gme-app>`, each with its own visualizer and flavor. Give each canvas a stable `id`, which becomes its editor id.

```html
<gme-app id="app" project="guest+MyProject" branch="master">
  <gme-toolbar></gme-toolbar>
  <gme-diagram-canvas id="model"></gme-diagram-canvas>
  <gme-diagram-canvas id="meta"></gme-diagram-canvas>
  <gme-property-editor mode="popup"></gme-property-editor>
</gme-app>
```

```ts
modelCanvas.attachVisualizer(new WebGMEVisualizer({ client, flavor: createModelEditorFlavor() }));
metaCanvas.attachVisualizer(new WebGMEVisualizer({ client, flavor: createMetaEditorFlavor(),
  initialContext: { activeObjectId: '', activeTabId: DEFAULT_META_SHEET_ID } }));
```

All editors share one client and one toolbar. Clicking into a canvas makes it active: the toolbar swaps to that flavor's actions, and the panels retarget to it. The active canvas gets a `data-gme-active` attribute you can style. The playground's **Split View (2 Editors)** button demonstrates this.

### 4.2 Multiple independent sessions on one page

Use separate `<gme-app>` elements, for example to compare two projects or branches. Each has its own client, editors, selection and toolbar registry. Context requests never cross an app boundary, even when the apps are nested.

### 4.3 Popup vs. docked

Every panel component supports both modes (`mode="panel"` / `"popup"`, or `"inplace"` / `"popup"` for the toolbar), and the mode can be changed at runtime. In popup mode the component registers itself as the canvas's modal handler, so context-menu and SVG actions open it. In panel mode it renders in place and dispatches `gme-panel-focus` when it wants attention.

### 4.4 Custom components

Any custom element can join the session:

```ts
import { requestContext, GME_WORKSPACE_CONTEXT } from '@webgme-viz/visualizer';

class MyStatusBar extends HTMLElement {
  private stopContext?: () => void;
  private stopState?: () => void;
  connectedCallback() {
    this.stopContext = requestContext(this, GME_WORKSPACE_CONTEXT, (ws) => {
      this.stopState?.();
      this.stopState = ws.subscribe((s) => {
        this.textContent = `${s.status} · ${s.projectId ?? ''} · ${s.selectionNodeIds.length} selected`;
      });
    });
  }
  disconnectedCallback() {
    this.stopState?.();
    this.stopContext?.();
  }
}
```

A custom editor that isn't a `<gme-diagram-canvas>` can call `workspace.registerEditor(id, visualizer)` and dispatch `gme-editor-focus` when focused.

---

## 5. Customizing Behavior (where code goes)

| You want to… | Put it in |
| --- | --- |
| Change what a diagram shows (scope, territory patterns, tabs) | A **flavor's scope**: [How to Build a Flavor](HOW_TO_BUILD_A_FLAVOR.md) |
| Change how nodes look, including ports | SVG shapes / shape providers: [SVG Ports & Shapes](SVG_PORTS_AND_SHAPES_GUIDE.md) |
| Add commands (toolbar, context menu, SVG click targets, form dialogs) | **Flavor actions** (`FlavorActionDescriptor`, `surfaces`, schema-form modals) |
| Add app-wide commands | **Global function houses** on `app.toolbarRegistry` |
| Change routing or layout | `router` / `layoutEngine` on the visualizer: [Custom Router Guide](CUSTOM_ROUTER_GUIDE.md) |
| Limit what users see | Integrator config: `toolbarConfig`, `PropertyEditorConfig`, `PartBrowserConfig`, `ObjectBrowserConfig` |
| React to session changes | `gme-workspace-change` / `app.workspace.subscribe()` |

---

## 6. Without `<gme-app>`: Imperative and Classic Embedding

`<gme-app>` is optional. Every component still has an imperative path. Use it when embedding into the **classic WebGME UI**, where the classic client and panels already exist, or when you want full manual control.

```ts
import { wirePropertyEditor } from '@webgme-viz/property-editor';
import { wirePartBrowser } from '@webgme-viz/part-browser';
import { wireObjectBrowser } from '@webgme-viz/object-browser';
import { getGlobalToolbarRegistry, wireToolbar, createMultiEditorToolbarCoordinator } from '@webgme-viz/toolbar';

canvas.setAttribute('auto-wire', 'false');   // or simply don't wrap in <gme-app>
canvas.attachVisualizer(visualizer);

const registry = getGlobalToolbarRegistry();
wireToolbar({ registry, mode: 'inplace' });
createMultiEditorToolbarCoordinator(registry).registerEditor('main', visualizer, { activate: true });
wirePropertyEditor({ mode: 'popup', visualizer, canvases: [canvas] });
wirePartBrowser({ mode: 'panel', visualizer, canvases: [canvas] });
wireObjectBrowser({ mode: 'popup', visualizer, toolbarRegistry: registry });
```

For a drop-in classic WebGME panel, `@webgme-viz/adapter-webgme-classic` provides `ClassicWebGmePanelAdapter` and `createClassicVisualizerDescriptor()`. These wrap a canvas and visualizer in the classic panel/widget lifecycle, including keyboard handling and SVG export.

---

## 7. What a "Fully Functioning" Client Still Needs from the Integrator

The packages cover modeling and editing. These classic WebGME features are **not packaged yet**. Today they belong in your page (§3 step 7 shows where to hook them in), and they are candidates for future function-house packages:

| Feature | Status / suggested approach |
| --- | --- |
| Project / branch / commit selection, project creation, history, merge | Packaged as `<gme-project-manager>` ([UI Components Guide §5](UI_COMPONENTS_GUIDE.md#5-project-manager-webgme-vizproject-manager)). With a non-WebGME backend, implement `ProjectServiceLike` and set `manager.service`. |
| Login / authentication | Handled by the webgme-engine server and session. The connector reuses the page's session. |
| Libraries (add / update / rename / remove / view metamodel) | Packaged as `<gme-library-manager>` ([UI Components Guide §6](UI_COMPONENTS_GUIDE.md#6-library-manager-webgme-vizlibrary-manager)). |
| Live client events, status badges, fork recovery & notifications | Built into `<gme-app>` (`attachLiveClientBridge` + `attachWorkspaceStatusHouse`) and `<gme-footer>` (status badges route to `<gme-footer>` by default, with fly-up notification drawer and one-click `Fork Branch` recovery on `AHEAD_NOT_SYNC`). |
| Undo / redo | Built into `<gme-app>` (`workspace.undo()` / `workspace.redo()`, `Ctrl+Z` / `Ctrl+Y`, and automatic toolbar Undo/Redo buttons when the client supports them). |
| Plugin execution & valid-plugin management | Packaged as `<gme-plugin-runner>` ([UI Components Guide §7](UI_COMPONENTS_GUIDE.md#7-plugin-runner--valid-plugins-manager-webgme-vizplugin-runner)): toolbar-integrated execution (`configStructure` forms, results/artifacts) and configurable concept-vs-instance `validPlugins` management (defaults to active node, configurable to `'selection-or-active'`). |
| URL deep linking | Use `app.onNavigate` plus `active-object` / `project` / `branch` attributes. |
| Aspects, constraints UI | Intentionally deferred (see roadmap). |
| Canvas multi-selection | Roadmap. The property editor engine already supports multiple nodes. |

---

## 8. Reference Implementation

[`apps/playground`](../apps/playground) assembles everything above in a single page:

- [`index.html`](../apps/playground/index.html): grid layout wrapped in `<gme-app>`.
- [`src/main.ts`](../apps/playground/src/main.ts): attaches the client (a mock), creates the visualizers, sets up global function houses (navigation, routing, search, plugins, selection, status), switches panel/popup modes, toggles Split View, gives the mock client the classic library API (a preloaded `SignalLib`, plus `PlantLib` addable from a server project, file, URL or seed) for `<gme-library-manager>`, and backs `<gme-project-manager>` with an `InMemoryProjectService` (demo projects, branches, tags, a simulated merge conflict and a "+ Remote Commit" button).

Run it with `pnpm dev:playground`.

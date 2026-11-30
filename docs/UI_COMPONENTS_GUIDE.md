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
| `@webgme-viz/diagram-canvas` | `<gme-diagram-canvas>` | Auto-wires to `<gme-app>`, or imperative `attachVisualizer()` / `registerModalHandler()` | Inplace SVG editor (multi-instance safe) |
| `@webgme-viz/property-editor` | `<gme-property-editor>` | Auto-wires to `<gme-app>`, or imperative `wirePropertyEditor()` | `panel` \| `popup` |
| `@webgme-viz/create-widget` | `<gme-create-widget>` | Auto-wires to `<gme-app>`, or imperative `wireCreateWidget()` | `panel` \| `popup` |
| `@webgme-viz/object-browser` | `<gme-object-browser>` | Auto-wires to `<gme-app>` (incl. toolbar button), or imperative `wireObjectBrowser()` | `panel` \| `popup` |
| `@webgme-viz/toolbar` | `<gme-toolbar>` | Auto-wires to `<gme-app>` isolated registry, or imperative `wireToolbar()` / `createMultiEditorToolbarCoordinator()` | `inplace` \| `popup` |

---

## 0. Declarative App Host (`@webgme-viz/app`)

Wrap any layout in `<gme-app>` (`display: contents`, so existing CSS Grid/Flex tracks stay intact) to provide an isolated `GmeWorkspaceStore`, `GmeClientLike` reference, and per-app `ToolbarRegistry` to all descendant components via the W3C Web Components **Context Protocol** (`context-request` event):

```html
<gme-app id="app" project="guest+ControlSystem" branch="master">
  <gme-toolbar mode="inplace"></gme-toolbar>
  <gme-create-widget mode="panel"></gme-create-widget>
  <gme-diagram-canvas id="model-pane"></gme-diagram-canvas>
  <gme-diagram-canvas id="meta-pane"></gme-diagram-canvas>
  <gme-property-editor mode="popup"></gme-property-editor>
  <gme-object-browser mode="popup"></gme-object-browser>
</gme-app>
```

```ts
import { createWebGmeBrowserConnector } from '@webgme-viz/app';

// Either bring an existing client (classic WebGME or mock):
app.client = gmeClient;
// Or connect declaratively to a live WebGME server:
app.connector = createWebGmeBrowserConnector();
```

- **Zero boilerplate**: Descendants auto-discover the nearest ancestor `<gme-app>` (even if ES modules upgrade in arbitrary order), subscribe to active-editor switches, propagate modal handlers across all canvases, and auto-register the Object Browser toolbar button.
- **Multi-editor & multi-app safe**: Clicking between multiple `<gme-diagram-canvas>` editors inside `<gme-app>` automatically switches the active editor for Toolbar, Create Widget, and Property Editor; placing two `<gme-app>` trees on the same page keeps each subtree's client, editors, and toolbar completely isolated.
- **Opt-out**: Set `auto-wire="false"` on any child element (or use outside `<gme-app>`) to control wiring manually with `wire*()`.

---

## 1. Property Editor (`@webgme-viz/property-editor`)

Inspects and edits WebGME `Attributes`, `Pointers`, `Meta`, and `Preferences` (Basic, Color, Line, Icon) with type validation, inherited-vs-own reset controls, and read-only enforcement.

- **Modes**: `mode="panel"` (docked sidebar widget) or `mode="popup"` (modal form with an **Update** button).
- **Flavor & Integrator Configuration (`PropertyEditorConfig`)**:
  - `groups`: Explicit whitelist of visible tabs (`'attributes' | 'pointers' | 'meta' | 'preferences'`).
  - `hiddenGroups`: Blacklist entire tabs (for example, `createModelEditorFlavor()` defaults to `{ hiddenGroups: ['meta'] }`).
  - `hiddenSubGroups`: Blacklist preference subgroups (`'Basic' | 'Color' | 'Line' | 'Icon'`).
  - `hiddenKeys`: Blacklist specific keys by short name (`'DisplayFormat'`) or qualified `group.name` (`'preferences.boxDecoration'`).
  - `readOnlyKeys`: Force specific keys read-only without locking the entire node.
  - `showHidden`: Include attributes marked `hidden: true` in meta schema (default `false`).
- **Self-contained wiring (`wirePropertyEditor`)**: Registers itself as the `'property-editor'` modal handler on one or more `<gme-diagram-canvas>` editor instances (auto-reconnecting to whichever canvas invoked `Properties...`).

```ts
import { wirePropertyEditor } from '@webgme-viz/property-editor';

const props = wirePropertyEditor({
  mode: 'popup', // or 'panel'
  visualizer,
  canvases: [modelCanvas, metaCanvas],
  config: { hiddenSubGroups: ['Icon'] },
});
```

---

## 2. Create Widget (`@webgme-viz/create-widget`)

Context-driven replacement for classic WebGME's Part Browser. Automatically resolves valid creatable children for the active container (falling back to `getOwnJsonMeta().children` or `getAllMetaNodes()`), or delegates to a custom `resolveItems` function.

- **Modes**:
  - `mode="panel"`: Docked palette supporting both drag-and-drop onto `<gme-diagram-canvas>` and click-to-create.
  - `mode="popup"`: Context-driven modal form triggered via `createOpenCreateWidgetAction()`.
- **Configuration (`CreateWidgetConfig`)**: `allowedIds`, `hiddenIds`, `hideAbstract` (default `true`), `hideConnections` (default `true`), `resolveItems`, `onCreate`.
- **Self-contained wiring (`wireCreateWidget`)**: Registers itself as the `'create-widget'` modal handler on one or more `<gme-diagram-canvas>` editors.

```ts
import { wireCreateWidget } from '@webgme-viz/create-widget';

const createWidget = wireCreateWidget({
  mode: 'panel',
  visualizer,
  canvases: [modelCanvas, metaCanvas],
});
```

---

## 3. Object Browser / Project Map (`@webgme-viz/object-browser`)

Hierarchical tree view of the WebGME containment hierarchy with live search (preserving ancestor paths to matching leaves), expand/collapse state, click-to-select, double-click navigation (`gme-object-open`), and drag-and-drop.

- **Modes**: `mode="panel"` (docked tree) or `mode="popup"` (opened from its toolbar button rather than canvas context menus).
- **Configuration (`ObjectBrowserConfig`)**: `rootId` (default `''`), `hideConnections`, `hiddenIds`, `hiddenMetaTypes`, `maxDepth`, `showCounts`.
- **Self-contained wiring (`wireObjectBrowser`)**: Optionally registers its own `'Project Map'` button into any `ToolbarRegistryLike` without hard-depending on `@webgme-viz/toolbar`.

```ts
import { wireObjectBrowser } from '@webgme-viz/object-browser';

const projectMap = wireObjectBrowser({
  mode: 'popup',
  visualizer,
  toolbarRegistry, // optional — auto-adds 'Project Map' toolbar button
  onOpenNode: (nodeId) => navigateTo(nodeId),
});
```

---

## 4. Central Configurable Toolbar (`@webgme-viz/toolbar`)

A central toolbar architecture designed around two principles:

1. **Active components & hidden global function houses contribute freely**:
   - Multiple concurrent editors coordinate via `createMultiEditorToolbarCoordinator(registry)` so only the focused/active editor's flavor actions appear at a time.
   - Hidden non-visual global function houses (Search Node, Plugin Executor, Routing/Layout controls, Export, Status) register via `createGlobalFunctionHouse(registry, sourceId, items)`.
   - Supported item kinds: `'button'`, `'dropdown'`, `'switch'`, `'badge'`, and `'search'`.
2. **Integrators—not components—control what is exposed**:
   - Host applications centrally configure visibility and ordering via `registry.configure(ToolbarConfig)` or per-`<gme-toolbar>` `config` (`allowedIds`, `hiddenIds`, `allowedSources`, `hiddenSources`, `hiddenKinds`, `order`).
- **Modes**: `mode="inplace"` (docked bar) or `mode="popup"` (floating command bar).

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

## Roadmap Note: Multi-Selection on the Canvas

Single-node / single-edge selection is currently active on `<gme-diagram-canvas>` (left-click selects, left-click on background deselects).

**Future Feature — Canvas Multi-Selection**: Supporting marquee / Shift+Click multi-selection on the diagram canvas is planned as a future enhancement. Notably, the headless Property Editor engine (`inspectNodeProperties`, `applyPropertyChange`, and `resetPropertyValue` in `@webgme-viz/property-editor`) **already implements full multi-node intersection, common-vs-mixed (`<multiple values>`) detection, and batched transactional edits** so multi-selection UI can plug in without reworking the property engine.

# Configurable UI Components Guide

`@webgme-viz` provides four standalone, headless-first Web Components that replace classic WebGME's tightly coupled UI panels (Property Editor, Part Browser, Object Browser / Project Map, and Toolbar) while remaining framework-agnostic and strictly MIT-licensed.

Every component separates pure state/business logic (in `@webgme-viz/visualizer`) from its Web Component shell (in `@webgme-viz/diagram-canvas`) and supports both **inplace/docked panel** and **popup** modes.

---

## 1. Property Editor (`<gme-property-editor>`)

Inspects and edits WebGME `Attributes`, `Pointers`, `Meta`, and `Preferences` (Basic, Color, Line, Icon) with type validation, inherited-vs-own reset controls, and read-only enforcement.

- **Modes**: `mode="panel"` (docked sidebar widget) or `mode="popup"` (modal form with an **Update** button).
- **Flavor & Integrator Configuration (`PropertyEditorConfig`)**:
  - `groups`: Explicit whitelist of visible tabs (`'attributes' | 'pointers' | 'meta' | 'preferences'`).
  - `hiddenGroups`: Blacklist entire tabs (for example, `createModelEditorFlavor()` defaults to `{ hiddenGroups: ['meta'] }` so modelers aren't overwhelmed by meta-level registry keys).
  - `hiddenSubGroups`: Blacklist preference subgroups (`'Basic' | 'Color' | 'Line' | 'Icon'`).
  - `hiddenKeys`: Blacklist specific keys by short name (`'DisplayFormat'`) or qualified `group.name` (`'preferences.boxDecoration'`).
  - `readOnlyKeys`: Force specific keys read-only without locking the entire node.
  - `showHidden`: Include attributes marked `hidden: true` in meta schema (default `false`).

```ts
import { createModelEditorFlavor } from '@webgme-viz/flavor-model';

const flavor = createModelEditorFlavor({
  propertyEditor: {
    hiddenGroups: ['meta'],
    hiddenSubGroups: ['Icon'],
    hiddenKeys: ['preferences.boxDecoration'],
  },
});
```

---

## 2. Create Widget (`<gme-create-widget>`)

A context-driven replacement for classic WebGME's Part Browser. Automatically resolves valid creatable children for the active container (falling back to `getOwnJsonMeta().children` or `getAllMetaNodes()`), or delegates to a custom `resolveItems` function.

- **Modes**:
  - `mode="panel"`: Docked palette supporting both drag-and-drop onto `<gme-diagram-canvas>` and click-to-create.
  - `mode="popup"`: Context-driven modal form triggered via `createOpenCreateWidgetAction()` (e.g., canvas context menu or toolbar).
- **Configuration (`CreateWidgetConfig`)**:
  - `allowedIds` / `hiddenIds`: Whitelist or blacklist creatable type IDs.
  - `hideAbstract` (default `true`) / `hideConnections` (default `true`).
  - `resolveItems(ctx, client)` / `onCreate(item, ctx, client, worldPos)`.

---

## 3. Object Browser / Project Map (`<gme-object-browser>`)

Hierarchical tree view of the WebGME containment hierarchy with live search (keeping ancestor paths to matching leaves), expand/collapse state, click-to-select, double-click navigation (`gme-object-open` event), and drag-and-drop support.

- **Modes**: `mode="panel"` (docked tree) or `mode="popup"` (opened from a dedicated toolbar button rather than the canvas right-click menu).
- **Configuration (`ObjectBrowserConfig`)**:
  - `rootId` (default `''` for WebGME ROOT).
  - `hideConnections`, `hiddenIds`, `hiddenMetaTypes`, `maxDepth`, `showCounts`.

---

## 4. Central Configurable Toolbar (`ToolbarRegistry` + `<gme-toolbar>`)

A central toolbar architecture designed around two core principles:

1. **Active components & hidden global function houses contribute freely**:
   - Active visualizers dedicate flavor actions via `bindVisualizerToToolbar(visualizer, registry)`.
   - Non-visual global function houses (Search Node, Plugin Executor, Routing/Layout controls, Project Map toggle, Export, Status badges) register via `createGlobalFunctionHouse(registry, sourceId, items)`.
   - Supported item kinds: `'button'`, `'dropdown'`, `'switch'`, `'badge'`, and `'search'`.
2. **Integrators—not components—control what is shown**:
   - Components declare all of their capabilities without hardcoding placement restrictions.
   - The host application centrally configures visibility and ordering via `registry.configure(ToolbarConfig)` or per-`<gme-toolbar>` `config`:
     - `allowedIds` / `hiddenIds`
     - `allowedSources` / `hiddenSources`
     - `hiddenKinds`
     - `order`
- **Modes**: `mode="inplace"` (classic docked top bar) or `mode="popup"` (floating command-bar dialog).

```ts
import {
  getGlobalToolbarRegistry,
  createGlobalFunctionHouse,
  bindVisualizerToToolbar,
} from '@webgme-viz/visualizer';

const registry = getGlobalToolbarRegistry();
bindVisualizerToToolbar(visualizer, registry);

createGlobalFunctionHouse(registry, 'global:plugins', [
  {
    id: 'global:run-plugin',
    kind: 'button',
    label: 'Run Plugin',
    onClick: () => runActivePlugin(),
  },
]);

// Integrator centrally restricts or reorders what users see:
registry.configure({
  hiddenIds: ['global:debug-dump'],
  order: ['global:project-map', 'global:run-plugin'],
});
```

---

## Roadmap Note: Multi-Selection on the Canvas

Single-node / single-edge selection is currently active on `<gme-diagram-canvas>` (left-click selects, left-click on background deselects).

**Future Feature — Canvas Multi-Selection**: Supporting marquee / Shift+Click multi-selection on the diagram canvas is planned as a future enhancement. Notably, the headless Property Editor engine (`inspectNodeProperties`, `applyPropertyChange`, and `resetPropertyValue` in `@webgme-viz/visualizer`) **already implements full multi-node intersection, common-vs-mixed (`<multiple values>`) detection, and batched transactional edits** so multi-selection UI can plug in without reworking the property engine.

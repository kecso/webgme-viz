# How to Build a Custom Flavor in `webgme-viz`

In `webgme-viz`, **every diagram editor is a `VisualizationFlavor`** plugged into the exact same pure-SVG engine (`@webgme-viz/visualizer` + `<gme-diagram-canvas>`). Both `ModelEditor` and `MetaEditor` are built this way, and you can build a specialized domain editor (StateMachine, Crosscut, SetEditor, Dataflow, FaultTree, etc.) in **~150–300 lines of TypeScript** without touching territory plumbing, SVG canvas rendering, or edge routing.

A `VisualizationFlavor` bundles four pieces:

| Piece | Contract | Responsibility |
| :--- | :--- | :--- |
| **Node Scope** | `INodeScope` | *What* nodes to load (`resolvePatterns`), *how* to project them (`project`), *how* mutations apply (`applyIntent`), plus connection/DnD validation |
| **Shapes & Ports** | `ShapeResolver` | How each node renders in pure SVG (Tier 1 `data-gme-*` directives, Tier 2 keyed `svg` functions, or server `.svg` packs) |
| **UI Actions & Modals** | `FlavorActionDescriptor[]` + `onModalRequest` | Specialized toolbar buttons, context-menu actions, inline SVG click triggers (`data-gme-action`), and decoupled form dialogs |
| **Capabilities** | `FlavorCapabilities` | Declarative canvas policies (`allowRotation`, `connectToConnection`, `allowDragCopy`, `editableTabs`) |

---

## Step 1: Implement Your `INodeScope`

The visualizer owns `gme-client`'s territory lifecycle (`addUI` / `updateTerritory` / `removeUI`, multi-stage expansion, batching). Your scope only implements pure pattern resolution, projection, and intent execution.

```ts
import type {
  DiagramIntent,
  EndpointRef,
  SceneEdge,
  SceneNode,
} from '@webgme-viz/diagram-core';
import type {
  GmeClientLike,
  INodeScope,
  ScopeContext,
  ScopeProjection,
  TerritoryPatterns,
} from '@webgme-viz/visualizer';

export class StateMachineScope implements INodeScope {
  readonly id = 'fsm-scope';

  /**
   * 1-stage example: load active container + direct children.
   * (For 2-stage scopes like MetaEditor or Crosscut, inspect nodes already
   * loaded in `client.getNode(...)` and append their member IDs — TerritoryController
   * automatically detects the diff and issues Stage 2 without flicker!)
   */
  resolvePatterns(ctx: ScopeContext): TerritoryPatterns {
    if (!ctx.activeObjectId) return {};
    return { [ctx.activeObjectId]: { children: 1 } };
  }

  project(
    ctx: ScopeContext,
    client: GmeClientLike,
    loadedIds: ReadonlySet<string>,
  ): ScopeProjection {
    const container = ctx.activeObjectId ? client.getNode(ctx.activeObjectId) : null;
    if (!container) return { nodes: [], edges: [] };

    const nodes: SceneNode[] = [];
    const edges: SceneEdge[] = [];

    for (const childId of container.getChildrenIds()) {
      if (!loadedIds.has(childId)) continue;
      const child = client.getNode(childId);
      if (!child) continue;

      const src = child.getPointerId?.('src');
      const dst = child.getPointerId?.('dst');
      if (src && dst) {
        edges.push({
          id: childId,
          kind: 'transition',
          src: { nodeId: src },
          dst: { nodeId: dst },
          style: { lineType: 'bezier', endMarker: 'arrow-classic', color: '#2563eb' },
          labels: { name: String(child.getAttribute('guard') ?? '') },
        });
      } else {
        const pos = (child.getRegistry('position') as { x: number; y: number } | undefined) ?? {
          x: 80,
          y: 80,
        };
        nodes.push({
          id: childId,
          name: String(child.getAttribute('name') ?? childId),
          displayName: String(child.getAttribute('name') ?? childId),
          x: pos.x,
          y: pos.y,
          w: 130,
          h: 56,
          svgTemplate: 'preset:fsm-state',
          ports: [],
          data: {
            attributes: { isInitial: child.getAttribute('isInitial') === true },
          },
        });
      }
    }

    return { nodes, edges };
  }

  applyIntent(intent: DiagramIntent, ctx: ScopeContext, client: GmeClientLike): void {
    if (intent.type === 'moveNodes') {
      client.startTransaction?.('Move states');
      for (const m of intent.moves) {
        client.setRegistry?.(m.id, 'position', { x: Math.round(m.x), y: Math.round(m.y) });
      }
      client.completeTransaction?.('Move states');
    } else if (intent.type === 'createEdge' && ctx.activeObjectId) {
      client.startTransaction?.('Create transition');
      const id = client.createNode?.({
        parentId: ctx.activeObjectId,
        baseId: '/meta/Transition',
      });
      if (id) {
        client.setPointer?.(id, 'src', intent.src.nodeId);
        client.setPointer?.(id, 'dst', intent.dst.nodeId);
      }
      client.completeTransaction?.('Create transition');
    }
  }

  /** Optional: meta-aware valid endpoint highlighting while drawing transitions */
  filterValidConnectionTargets(source: EndpointRef, candidates: EndpointRef[]): EndpointRef[] {
    return candidates.filter((c) => !c.portId && c.nodeId !== source.nodeId);
  }
}
```

---

## Step 2: Author a Pure-SVG Preset Shape (with Inline Actions)

Use **Tier 2** keyed `svg` templates for packaged flavor presets, or **Tier 1** `data-gme-*` directives for Inkscape-editable SVGs stored in the model. Add `data-gme-action="<action-id>"` to any SVG element to make it an interactive trigger!

```ts
import {
  createDefaultShapeResolver,
  svg,
  type NodeRenderContext,
} from '@webgme-viz/svg-shapes';

function renderFsmStateSvg(ctx: NodeRenderContext) {
  const isInitial = Boolean(ctx.attr('isInitial'));
  return svg`
    <svg viewBox="0 0 ${ctx.width} ${ctx.height}" width=${ctx.width} height=${ctx.height} xmlns="http://www.w3.org/2000/svg">
      <rect
        x="1"
        y="1"
        width=${ctx.width - 2}
        height=${ctx.height - 2}
        rx="16"
        fill=${isInitial ? '#dcfce7' : '#f8fafc'}
        stroke=${isInitial ? '#16a34a' : '#334155'}
        stroke-width=${isInitial ? 2.5 : 1.5}
      />
      <text x=${ctx.width / 2} y="32" text-anchor="middle" font-size="12" font-weight="600" fill="#0f172a">
        ${ctx.displayName}
      </text>
      <!-- Inline SVG trigger routed straight to your FlavorActionDescriptor! -->
      <g data-gme-action="fsm:toggle-initial" cursor="pointer">
        <circle cx="16" cy="16" r="6" fill=${isInitial ? '#16a34a' : '#cbd5e1'} />
      </g>
    </svg>
  `;
}

const fsmShapeResolver = createDefaultShapeResolver({
  mode: 'preset-first',
  extraPresets: {
    'preset:fsm-state': {
      kind: 'render-fn',
      key: 'preset:fsm-state',
      render: renderFsmStateSvg,
    },
  },
});
```

---

## Step 3: Declare Specialized UI-Triggered Actions & Modals

Any UI-triggered feature—toolbar buttons, node/edge/canvas context menu items, or inline `data-gme-action` clicks—belongs in `flavor.actions` as a `FlavorActionDescriptor`. Use `requestModal(...)` whenever an action needs user input so the flavor stays 100% UI-framework-agnostic.

```ts
import type {
  FlavorActionDescriptor,
  FlavorModalHandler,
  VisualizationFlavor,
} from '@webgme-viz/visualizer';

export interface CreateFsmFlavorOptions {
  actions?: readonly FlavorActionDescriptor[];
  onModalRequest?: FlavorModalHandler;
}

export function createStateMachineFlavor(
  options: CreateFsmFlavorOptions = {},
): VisualizationFlavor {
  const scope = new StateMachineScope();

  const builtInActions: FlavorActionDescriptor[] = [
    {
      id: 'fsm:toggle-initial',
      label: 'Toggle Initial State',
      surfaces: ['svg-trigger', 'node-context'],
      isEnabled: (_ctx, client) => !client.isProjectReadOnly?.(),
      run({ client, nodeId }) {
        if (!nodeId) return;
        const curr = client.getNode(nodeId)?.getAttribute('isInitial') === true;
        client.startTransaction?.('Toggle initial state');
        client.setAttribute?.(nodeId, 'isInitial', !curr);
        client.completeTransaction?.('Toggle initial state');
      },
    },
    {
      id: 'fsm:validate',
      label: 'Validate FSM',
      surfaces: ['toolbar', 'canvas-context'],
      async run({ client, context, requestModal }) {
        const container = context.activeObjectId ? client.getNode(context.activeObjectId) : null;
        const states = (container?.getChildrenIds() ?? [])
          .map((id) => client.getNode(id))
          .filter((n) => n && !n.getPointerId?.('src'));
        const hasInitial = states.some((s) => s?.getAttribute('isInitial') === true);
        await requestModal({
          kind: 'fsm-validation-report',
          title: 'State Machine Validation',
          initialData: { ok: hasInitial, stateCount: states.length },
        });
      },
    },
  ];

  // Let callers override built-ins by matching `id` or append new domain actions
  const merged = new Map(builtInActions.map((a) => [a.id, a]));
  for (const extra of options.actions ?? []) merged.set(extra.id, extra);

  return {
    id: 'fsm-editor',
    scope,
    shapeContributor: fsmShapeResolver,
    actions: Array.from(merged.values()),
    onModalRequest: options.onModalRequest,
    capabilities: {
      allowRotation: false,
      connectToConnection: false,
      allowDragCopy: true,
      editableTabs: false,
    },
  };
}
```

---

## Step 4: Mount Anywhere (Modern Web OR Classic WebGME)

### Standalone / React / Vue / Svelte / Vanilla JS
```ts
import { defineDiagramCanvasElement, type GmeDiagramCanvasElement } from '@webgme-viz/diagram-canvas';
import { WebGMEVisualizer } from '@webgme-viz/visualizer';

defineDiagramCanvasElement();

const flavor = createStateMachineFlavor({
  onModalRequest: async (req) => openMyDialog(req),
});

const visualizer = new WebGMEVisualizer({
  client: gmeClient,
  flavor,
  initialContext: { activeObjectId: '/fsm/root' },
});

const canvas = document.querySelector('gme-diagram-canvas') as GmeDiagramCanvasElement;
canvas.setShapeResolver(fsmShapeResolver);
canvas.attachVisualizer(visualizer);
visualizer.start();

// Dynamically render flavor toolbar buttons in your host UI:
for (const action of visualizer.getActions('toolbar')) {
  const btn = document.createElement('button');
  btn.textContent = action.label;
  btn.onclick = () => void visualizer.invokeAction(action.id);
  toolbarEl.appendChild(btn);
}
```

### Classic WebGME (`Visualizers.json`)
```ts
import {
  ClassicWebGmePanelAdapter,
  createClassicVisualizerDescriptor,
} from '@webgme-viz/adapter-webgme-classic';

// Toolbar actions from `flavor.actions` are automatically added to WebGMEGlobal.Toolbar!
const panel = new ClassicWebGmePanelAdapter({
  client,
  container: panelDomEl,
  flavor: createStateMachineFlavor({ onModalRequest: openBootstrapDialog }),
  state: WebGMEGlobal.State,
  toolbar: WebGMEGlobal.Toolbar,
  keyboardManager: WebGMEGlobal.KeyboardManager,
  dropTarget: DropTarget,
});

export const descriptor = createClassicVisualizerDescriptor({
  id: 'StateMachineViz',
  title: 'State Machine (SVG)',
  panel: 'panels/StateMachineViz/StateMachineVizPanel',
});
```

---

## Step 5: Unit-Test Your Flavor Headlessly (90%+ Coverage Gate)

Because `INodeScope`, `ShapeResolver`, `WebGMEVisualizer`, and `exportSceneToSvg` have **zero DOM runtime dependencies**, you can test the entire flavor—territory patterns, projection, transactions, SVG actions, modals, and SVG export—in pure Node.js with Vitest:

```bash
pnpm test:coverage   # Enforces >= 90% lines & >= 90% branches
```

import '@webgme-viz/diagram-canvas/themes/webgme-classic.css';
import {
  defineDiagramCanvasElement,
  type GmeDiagramCanvasElement,
} from '@webgme-viz/diagram-canvas';
import {
  SideMask,
  dragSession,
  writeDragPayload,
  type NodeDragMode,
  type PortOverflowPolicy,
  type SceneEdge,
  type SceneNode,
} from '@webgme-viz/diagram-core';
import {
  BezierRouter,
  ForceDirectedLayoutEngine,
  GridLayoutEngine,
  LayeredDagLayoutEngine,
  OrthogonalManhattanRouter,
  OrthogonalVisibilityRouter,
  StraightRouter,
  TreeLayoutEngine,
} from '@webgme-viz/routing-core';
import {
  DirectiveSvgShapeEngine,
  PRESET_META_CARD,
  PRESET_META_DOC_NOTE,
  createNodeRenderContextFromSceneNode,
  resolveShapeAndPorts,
} from '@webgme-viz/svg-shapes';
import {
  TERRITORY_EVENT_COMPLETE,
  TERRITORY_EVENT_LOAD,
  WebGMEVisualizer,
  type GmeClientLike,
  type GmeNodeLike,
  type INodeScope,
  type TerritoryEvent,
  type TerritoryPatterns,
} from '@webgme-viz/visualizer';

defineDiagramCanvasElement();

const directiveEngine = new DirectiveSvgShapeEngine();

function buildControllerSvgMarkup(overflowPolicy: PortOverflowPolicy): string {
  return `
<svg viewBox="0 0 180 116" width="180" height="116" xmlns="http://www.w3.org/2000/svg">
  <rect x="6" y="4" width="168" height="108" rx="6"
        data-gme-stretch="y"
        data-gme-attr="fill: reg('color') || '#f8fafc';
                       stroke: reg('borderColor') || '#334155';
                       stroke-dasharray: isAbstract ? '5,3' : 'none'"
        stroke-width="1.5" />

  <text x="90" y="22" text-anchor="middle" font-size="11" font-weight="600"
        data-gme-text="displayName"
        data-gme-attr="fill: reg('textColor') || '#0f172a'">Controller</text>

  <!-- Live CSP-safe node-aware load gauge bar -->
  <rect x="24" y="34" width="132" height="10" rx="4" fill="#e2e8f0" />
  <rect x="24" y="34" height="10" rx="4"
        data-gme-if="attr('load') != null"
        data-gme-attr="width: clamp(attr('load'), 0, 100) * 1.32;
                       fill: attr('load') > 80 ? '#ef4444' : attr('load') > 55 ? '#f59e0b' : '#22c55e'" />
  <text x="90" y="57" text-anchor="middle" font-size="9" fill="#475569"
        data-gme-text="format('CPU Load: {0}%', round(attr('load')))">CPU Load</text>

  <!-- FIXED PORT: drawn directly in SVG, bound by PortLayoutRules -->
  <g data-gme-port="clk"
     data-gme-port-dir="W"
     data-gme-port-anchor="6,92"
     data-gme-port-unused="dim"
     data-gme-pin="bottom">
    <polygon points="6,86 15,92 6,98" fill="#64748b" />
    <text data-gme-port-label x="19" y="95" font-size="9" fill="#334155">CLK</text>
  </g>

  <!-- DYNAMIC PORT AREAS: guide lines automatically sampled & solved -->
  <line data-gme-port-area="inputs"
        data-gme-port-layout="distribute"
        data-gme-port-dir="normal"
        data-gme-port-spacing="18"
        data-gme-port-overflow="${overflowPolicy}"
        data-gme-stretch="y"
        x1="6" y1="24" x2="6" y2="78"
        visibility="hidden" />

  <line data-gme-port-area="outputs"
        data-gme-port-layout="distribute"
        data-gme-port-dir="normal"
        data-gme-port-spacing="18"
        data-gme-port-min-spacing="12"
        data-gme-port-min-label-spacing="13"
        data-gme-port-overflow="${overflowPolicy}"
        data-gme-port-template="#pin-tpl"
        data-gme-stretch="y"
        x1="174" y1="24" x2="174" y2="104"
        visibility="hidden" />

  <defs>
    <g id="pin-tpl">
      <circle r="4.5" fill="#ffffff" stroke="#0f172a" stroke-width="1.5" />
      <text data-gme-port-label x="-8" y="3" text-anchor="end" font-size="9" fill="#334155" />
    </g>
  </defs>
</svg>`.trim();
}

// Minimal in-memory WebGME client backing both ModelEditor and MetaEditor flavors
class PlaygroundGmeClient implements GmeClientLike {
  private callbacks = new Map<string, (events: TerritoryEvent[]) => void>();
  private nextId = 1;
  public modelNodes: SceneNode[] = [];
  public modelEdges: SceneEdge[] = [];
  public dynamicPortCount = 2;
  public controllerLoad = 62;
  public overflowPolicy: PortOverflowPolicy = 'expand';

  constructor() {
    this.seedModel();
  }

  private buildControllerNode(existingPos?: { x: number; y: number }): SceneNode {
    const markup = buildControllerSvgMarkup(this.overflowPolicy);
    const compiled = directiveEngine.compile({
      kind: 'svg-markup',
      markup,
      key: `controller:${this.overflowPolicy}`,
    });

    const baseNode: SceneNode = {
      id: '/m/proc',
      name: 'Controller',
      displayName: 'Controller (Tier 1 SVG)',
      x: existingPos?.x ?? 290,
      y: existingPos?.y ?? 65,
      w: 180,
      h: 116,
      color: '#f8fafc',
      borderColor: '#334155',
      svgTemplate: markup,
      ports: [],
      data: {
        attributes: { load: this.controllerLoad },
      },
    };

    const dynamicChildren = Array.from({ length: this.dynamicPortCount }, (_, i) => ({
      id: `/m/proc/out_${i}`,
      name: `out_${i}`,
      metaType: 'OutputPort',
    }));

    const solved = resolveShapeAndPorts({
      template: compiled,
      ctx: createNodeRenderContextFromSceneNode(baseNode),
      rules: {
        fixed: [{ slot: 'clk', match: { metaType: 'ClockPort' } }],
        areas: [
          { area: 'inputs', match: { metaType: 'InputPort' }, sortBy: 'name' },
          { area: 'outputs', match: { metaType: 'OutputPort' }, sortBy: 'name' },
        ],
      },
      children: [
        { id: '/m/proc/clk', name: 'CLK', metaType: 'ClockPort' },
        { id: '/m/proc/in_0', name: 'in_0', metaType: 'InputPort' },
        ...dynamicChildren,
      ],
    });

    baseNode.w = solved.size.w;
    baseNode.h = solved.size.h;
    baseNode.ports = solved.portResult.ports;
    baseNode.data = {
      ...(baseNode.data ?? {}),
      portOverflowBadges: solved.overflowBadges,
    };
    return baseNode;
  }

  private refreshController(): void {
    const idx = this.modelNodes.findIndex((n) => n.id === '/m/proc');
    if (idx >= 0) {
      const prev = this.modelNodes[idx]!;
      this.modelNodes[idx] = this.buildControllerNode({ x: prev.x, y: prev.y });
    }
  }

  seedModel(): void {
    this.modelNodes = [
      {
        id: '/m/sensor',
        name: 'TempSensor',
        displayName: 'TempSensor',
        x: 50,
        y: 80,
        w: 130,
        h: 70,
        color: '#eff6ff',
        borderColor: '#2563eb',
        ports: [
          {
            id: '/m/sensor/out',
            ownerNodeId: '/m/sensor',
            name: 'data',
            localX: 130,
            localY: 35,
            angleDeg: 0,
            sideMask: SideMask.E,
            kind: 'fixed',
            metaType: 'OutputPort',
          },
        ],
      },
      this.buildControllerNode(),
      {
        id: '/m/act',
        name: 'Motor',
        displayName: 'Motor',
        x: 575,
        y: 90,
        w: 130,
        h: 70,
        color: '#f0fdf4',
        borderColor: '#16a34a',
        ports: [
          {
            id: '/m/act/in',
            ownerNodeId: '/m/act',
            name: 'cmd',
            localX: 0,
            localY: 35,
            angleDeg: 180,
            sideMask: SideMask.W,
            kind: 'fixed',
            metaType: 'InputPort',
          },
        ],
      },
    ];

    this.modelEdges = [
      {
        id: '/m/c1',
        kind: 'signal',
        src: { nodeId: '/m/sensor', portId: '/m/sensor/out' },
        dst: { nodeId: '/m/proc', portId: '/m/proc/in_0' },
        style: { lineType: 'orthogonal', endMarker: 'arrow-classic', jumpCrossings: true },
        labels: { name: 'temp_bus' },
      },
      {
        id: '/m/c2',
        kind: 'signal',
        src: { nodeId: '/m/proc', portId: '/m/proc/out_0' },
        dst: { nodeId: '/m/act', portId: '/m/act/in' },
        style: { lineType: 'orthogonal', endMarker: 'arrow-classic', jumpCrossings: true },
        labels: { name: 'pwm' },
      },
    ];
  }

  addDynamicOutputPort(): void {
    this.dynamicPortCount += 1;
    this.refreshController();
    this.notifyAll();
  }

  setControllerLoad(load: number): void {
    this.controllerLoad = load;
    this.refreshController();
    this.notifyAll();
  }

  setOverflowPolicy(policy: PortOverflowPolicy): void {
    this.overflowPolicy = policy;
    this.refreshController();
    this.notifyAll();
  }

  notifyAll(): void {
    for (const cb of this.callbacks.values()) {
      cb([
        { eid: '/m', etype: TERRITORY_EVENT_LOAD },
        { eid: null, etype: TERRITORY_EVENT_COMPLETE },
      ]);
    }
  }

  addUI(_ctx: unknown, callback: (events: TerritoryEvent[]) => void): string {
    const id = `t_${this.nextId++}`;
    this.callbacks.set(id, callback);
    return id;
  }

  removeUI(territoryId: string): void {
    this.callbacks.delete(territoryId);
  }

  updateTerritory(territoryId: string, _patterns: TerritoryPatterns): void {
    const cb = this.callbacks.get(territoryId);
    queueMicrotask(() => {
      cb?.([
        { eid: '/m', etype: TERRITORY_EVENT_LOAD },
        { eid: null, etype: TERRITORY_EVENT_COMPLETE },
      ]);
    });
  }

  getNode(_nodeId: string): GmeNodeLike | null {
    return null;
  }
}

const client = new PlaygroundGmeClient();

const modelScope: INodeScope = {
  id: 'playground-model-scope',
  resolvePatterns: () => ({ '/m': { children: 2 } }),
  project: () => ({
    nodes: client.modelNodes.map((n) => ({ ...n, ports: [...n.ports] })),
    edges: client.modelEdges.map((e) => ({ ...e })),
  }),
  applyIntent(intent) {
    if (intent.type === 'moveNodes') {
      for (const m of intent.moves) {
        const node = client.modelNodes.find((n) => n.id === m.id);
        if (node) {
          node.x = m.x;
          node.y = m.y;
        }
      }
      client.notifyAll();
    } else if (intent.type === 'createEdge') {
      client.modelEdges.push({
        id: `/m/c_${Date.now()}`,
        kind: 'signal',
        src: intent.src,
        dst: intent.dst,
        style: { lineType: 'orthogonal', endMarker: 'arrow-classic', jumpCrossings: true },
        labels: { name: 'link' },
      });
      client.notifyAll();
    }
  },
  filterValidConnectionTargets(src, candidates) {
    const srcNode = client.modelNodes.find((n) => n.id === src.nodeId);
    const srcPort = srcNode?.ports.find((p) => p.id === src.portId);
    if (!srcPort) return [];
    const wantedType = srcPort.metaType === 'OutputPort' ? 'InputPort' : 'OutputPort';
    return candidates.filter((c) => {
      if (!c.portId || c.nodeId === src.nodeId) return false;
      const n = client.modelNodes.find((x) => x.id === c.nodeId);
      const p = n?.ports.find((x) => x.id === c.portId);
      return p?.metaType === wantedType;
    });
  },
  queryDropActions(payload, target) {
    if (target.kind === 'canvas' && payload.items.length > 0) {
      return [
        { id: 'inst', effect: 'DRAG_CREATE_INSTANCE', label: `Create ${payload.items[0]} here` },
      ];
    }
    return [];
  },
  executeDropAction(_action, payload, target) {
    const id = `/m/node_${Date.now()}`;
    const label = payload.items[0]?.split('/').pop() ?? 'Block';
    client.modelNodes.push({
      id,
      name: label,
      displayName: label,
      x: Math.round(target.worldPos.x),
      y: Math.round(target.worldPos.y),
      w: 130,
      h: 70,
      ports: [
        {
          id: `${id}/in`,
          ownerNodeId: id,
          name: 'in',
          localX: 0,
          localY: 35,
          angleDeg: 180,
          sideMask: SideMask.W,
          kind: 'dynamic',
          metaType: 'InputPort',
        },
        {
          id: `${id}/out`,
          ownerNodeId: id,
          name: 'out',
          localX: 130,
          localY: 35,
          angleDeg: 0,
          sideMask: SideMask.E,
          kind: 'dynamic',
          metaType: 'OutputPort',
        },
      ],
    });
    client.notifyAll();
  },
};

const metaNodes: SceneNode[] = [
  {
    id: '/meta/Component',
    name: 'Component',
    displayName: 'Component',
    x: 240,
    y: 40,
    w: 190,
    h: 110,
    isAbstract: true,
    svgTemplate: PRESET_META_CARD,
    ports: [],
    data: {
      attributes: [
        { name: 'name', type: 'string' },
        { name: 'periodMs', type: 'integer' },
      ],
      aspects: ['DataFlow', 'Hardware'],
    },
  },
  {
    id: '/meta/Controller',
    name: 'Controller',
    displayName: 'Controller',
    x: 110,
    y: 230,
    w: 190,
    h: 100,
    svgTemplate: PRESET_META_CARD,
    ports: [],
    data: {
      attributes: [{ name: 'gain', type: 'float' }],
      constraints: ['PositiveGain'],
    },
  },
  {
    id: '/meta/Port',
    name: 'Port',
    displayName: 'Port',
    x: 390,
    y: 230,
    w: 180,
    h: 95,
    svgTemplate: PRESET_META_CARD,
    ports: [],
    data: {
      attributes: [{ name: 'direction', type: 'enum' }],
    },
  },
  {
    id: '/meta/Note1',
    name: 'MetaDoc',
    displayName: 'Pure-SVG MetaNote\nClick + on cards to\nadd attributes live',
    x: 500,
    y: 50,
    w: 165,
    h: 72,
    svgTemplate: PRESET_META_DOC_NOTE,
    ports: [],
  },
];

const metaEdges: SceneEdge[] = [
  {
    id: 'inh1',
    kind: 'inheritance',
    src: { nodeId: '/meta/Controller' },
    dst: { nodeId: '/meta/Component' },
    style: { color: '#dc2626', endMarker: 'inheritance', lineType: 'orthogonal' },
  },
  {
    id: 'cont1',
    kind: 'containment',
    src: { nodeId: '/meta/Component' },
    dst: { nodeId: '/meta/Port' },
    style: { color: '#0f172a', startMarker: 'diamond-filled', lineType: 'orthogonal' },
    labels: { dstText: '0..*' },
  },
];

const metaScope: INodeScope = {
  id: 'playground-meta-scope',
  resolvePatterns: () => ({ '': { children: 0 } }),
  project: () => ({ nodes: metaNodes, edges: metaEdges }),
  applyIntent(intent) {
    if (intent.type === 'moveNodes') {
      for (const m of intent.moves) {
        const n = metaNodes.find((x) => x.id === m.id);
        if (n) {
          n.x = m.x;
          n.y = m.y;
        }
      }
      client.notifyAll();
    } else if (intent.type === 'nodeAction' && intent.action === 'add-attribute') {
      const n = metaNodes.find((x) => x.id === intent.nodeId);
      const attrs = (n?.data?.['attributes'] as Array<{ name: string; type: string }>) ?? [];
      attrs.push({ name: `attr_${attrs.length + 1}`, type: 'string' });
      client.notifyAll();
    }
  },
};

const metricsEl = document.getElementById('metrics')!;
const canvas = document.getElementById('canvas') as GmeDiagramCanvasElement;

const visualizer = new WebGMEVisualizer({
  client,
  flavor: {
    id: 'model-editor',
    scope: modelScope,
    capabilities: {
      allowRotation: true,
      connectToConnection: true,
      allowDragCopy: true,
      editableTabs: false,
    },
  },
  initialContext: { activeObjectId: '/m' },
  router: new OrthogonalVisibilityRouter(),
  layoutEngine: new LayeredDagLayoutEngine(),
  onRouteMetrics(m) {
    metricsEl.textContent = `router=${m.routerId} | edges=${m.edgeCount} | ${m.durationMs.toFixed(2)}ms`;
  },
  onLayoutMetrics(m) {
    metricsEl.textContent = `layout=${m.layoutId} | nodes=${m.nodeCount} | ${m.durationMs.toFixed(2)}ms`;
  },
});

canvas.attachVisualizer(visualizer);
visualizer.start();

// Wire UI controls
document.getElementById('flavor-select')!.addEventListener('change', (ev) => {
  const value = (ev.target as HTMLSelectElement).value;
  visualizer.setScope(value === 'meta' ? metaScope : modelScope);
});

document.getElementById('router-select')!.addEventListener('change', (ev) => {
  const value = (ev.target as HTMLSelectElement).value;
  if (value === 'straight') visualizer.setRouter(new StraightRouter());
  else if (value === 'bezier') visualizer.setRouter(new BezierRouter());
  else if (value === 'ortho') visualizer.setRouter(new OrthogonalManhattanRouter());
  else visualizer.setRouter(new OrthogonalVisibilityRouter());
});

document.getElementById('drag-select')!.addEventListener('change', (ev) => {
  const mode = (ev.target as HTMLSelectElement).value as NodeDragMode;
  canvas.nodeDragMode = mode;
});

const layoutSelect = document.getElementById('layout-select') as HTMLSelectElement;
document.getElementById('apply-layout-btn')!.addEventListener('click', () => {
  const val = layoutSelect.value;
  const engine =
    val === 'tree'
      ? new TreeLayoutEngine()
      : val === 'grid'
        ? new GridLayoutEngine()
        : val === 'force'
          ? new ForceDirectedLayoutEngine()
          : new LayeredDagLayoutEngine();
  visualizer.setLayoutEngine(engine);
  void visualizer.applyLayout({ persist: true });
});

document.getElementById('load-slider')!.addEventListener('input', (ev) => {
  client.setControllerLoad(Number((ev.target as HTMLInputElement).value));
});

document.getElementById('overflow-select')!.addEventListener('change', (ev) => {
  client.setOverflowPolicy((ev.target as HTMLSelectElement).value as PortOverflowPolicy);
});

document.getElementById('search-input')!.addEventListener('input', (ev) => {
  visualizer.search((ev.target as HTMLInputElement).value);
});

document.getElementById('add-port-btn')!.addEventListener('click', () => {
  client.addDynamicOutputPort();
});

document.getElementById('export-svg-btn')!.addEventListener('click', () => {
  const blob = new Blob([canvas.exportSvg()], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'webgme-viz-export.svg';
  a.click();
  URL.revokeObjectURL(url);
});

// Wire external PartBrowser palette items using the standardized WebGME DnD protocol
for (const item of Array.from(document.querySelectorAll<HTMLElement>('.palette-item'))) {
  item.addEventListener('dragstart', (ev) => {
    const metaId = item.dataset['meta'] ?? '/meta/Block';
    writeDragPayload(ev.dataTransfer, {
      version: 1,
      items: [metaId],
      effects: ['DRAG_CREATE_INSTANCE'],
      sourceWidget: 'PlaygroundPartBrowser',
    });
  });
  item.addEventListener('dragend', () => {
    dragSession.end();
  });
}

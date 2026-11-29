import '@webgme-viz/diagram-canvas/themes/webgme-classic.css';
import {
  defineDiagramCanvasElement,
  type GmeDiagramCanvasElement,
} from '@webgme-viz/diagram-canvas';
import {
  SideMask,
  dragSession,
  solveNodePorts,
  writeDragPayload,
  type SceneEdge,
  type SceneNode,
} from '@webgme-viz/diagram-core';
import {
  BezierRouter,
  OrthogonalManhattanRouter,
  StraightRouter,
} from '@webgme-viz/routing-core';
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

// Minimal in-memory WebGME client backing both ModelEditor and MetaEditor flavors
class PlaygroundGmeClient implements GmeClientLike {
  private callbacks = new Map<string, (events: TerritoryEvent[]) => void>();
  private nextId = 1;
  public modelNodes: SceneNode[] = [];
  public modelEdges: SceneEdge[] = [];
  public dynamicPortCount = 2;

  constructor() {
    this.seedModel();
  }

  private buildProcessorPorts() {
    const dynamicChildren = Array.from({ length: this.dynamicPortCount }, (_, i) => ({
      id: `/m/proc/out_${i}`,
      name: `out_${i}`,
      metaType: 'OutputPort',
    }));
    return solveNodePorts({
      ownerNodeId: '/m/proc',
      nodeWidth: 170,
      nodeHeight: 110,
      fixedSlots: [
        { slotId: 'clk', anchorX: 0, anchorY: 88, direction: 'W', unusedPolicy: 'dim' },
      ],
      dynamicAreas: [
        {
          areaId: 'inputs',
          guidePoints: [{ x: 0, y: 24 }, { x: 0, y: 74 }],
          layout: 'distribute',
          direction: 'normal',
        },
        {
          areaId: 'outputs',
          guidePoints: [{ x: 170, y: 24 }, { x: 170, y: 94 }],
          layout: 'distribute',
          direction: 'normal',
        },
      ],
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
    }).ports;
  }

  seedModel(): void {
    this.modelNodes = [
      {
        id: '/m/sensor',
        name: 'TempSensor',
        displayName: 'TempSensor',
        x: 60,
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
      {
        id: '/m/proc',
        name: 'Controller',
        displayName: 'Controller (SVG+Ports)',
        x: 290,
        y: 65,
        w: 170,
        h: 110,
        color: '#f8fafc',
        borderColor: '#334155',
        ports: this.buildProcessorPorts(),
      },
      {
        id: '/m/act',
        name: 'Motor',
        displayName: 'Motor',
        x: 560,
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
    const proc = this.modelNodes.find((n) => n.id === '/m/proc');
    if (proc) proc.ports = this.buildProcessorPorts();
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
  // Meta-aware connection filtering: OutputPort -> InputPort only!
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
    svgTemplate: 'preset:meta-card',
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
    svgTemplate: 'preset:meta-card',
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
    svgTemplate: 'preset:meta-card',
    ports: [],
    data: {
      attributes: [{ name: 'direction', type: 'enum' }],
    },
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
  router: new OrthogonalManhattanRouter(),
  onRouteMetrics(m) {
    metricsEl.textContent = `router=${m.routerId} | edges=${m.edgeCount} | ${m.durationMs.toFixed(2)}ms`;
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
  else visualizer.setRouter(new OrthogonalManhattanRouter());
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

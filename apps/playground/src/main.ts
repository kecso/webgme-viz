import '@webgme-viz/diagram-canvas/themes/webgme-classic.css';
import {
  defineAppElement,
  type GmeAppElement,
} from '@webgme-viz/app';
import {
  definePartBrowserElement,
  type GmePartBrowserElement,
} from '@webgme-viz/part-browser';
import {
  defineDiagramCanvasElement,
  type GmeDiagramCanvasElement,
} from '@webgme-viz/diagram-canvas';
import {
  SideMask,
  type NodeDragMode,
  type PortOverflowPolicy,
  type SceneEdge,
  type SceneNode,
} from '@webgme-viz/diagram-core';
import { DEFAULT_META_SHEET_ID, createMetaEditorFlavor } from '@webgme-viz/flavor-meta';
import {
  createClientLibraryService,
  defineLibraryManagerElement,
  type GmeLibraryManagerElement,
} from '@webgme-viz/library-manager';
import { defineObjectBrowserElement } from '@webgme-viz/object-browser';
import {
  InMemoryPluginService,
  definePluginRunnerElement,
  type GmePluginRunnerElement,
} from '@webgme-viz/plugin-runner';
import {
  InMemoryProjectService,
  defineProjectManagerElement,
  type GmeProjectManagerElement,
} from '@webgme-viz/project-manager';
import {
  definePropertyEditorElement,
  type GmePropertyEditorElement,
} from '@webgme-viz/property-editor';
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
  createNodeRenderContextFromSceneNode,
  resolveShapeAndPorts,
} from '@webgme-viz/svg-shapes';
import {
  createGlobalFunctionHouse,
  defineFooterElement,
  defineToolbarElement,
  type GmeToolbarElement,
} from '@webgme-viz/toolbar';
import {
  defineInheritanceBrowserElement,
  defineTreeElement,
} from '@webgme-viz/tree';
import {
  TERRITORY_EVENT_COMPLETE,
  TERRITORY_EVENT_LOAD,
  WebGMEVisualizer,
  createOpenPartBrowserAction,
  getMetaRuleItems,
  createPropertiesAction,
  type CreateNodeParams,
  type FlavorActionDescriptor,
  type GmeClientLike,
  type GmeJsonMeta,
  type GmeNodeLike,
  type INodeScope,
  type TerritoryEvent,
  type TerritoryPatterns,
  type VisualizationFlavor,
} from '@webgme-viz/visualizer';

defineAppElement();
defineDiagramCanvasElement();
definePropertyEditorElement();
definePartBrowserElement();
defineTreeElement();
defineInheritanceBrowserElement();
defineObjectBrowserElement();
defineToolbarElement();
defineFooterElement();
defineProjectManagerElement();
defineLibraryManagerElement();
definePluginRunnerElement();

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

  <!-- Live CSP-safe node-aware load gauge bar (click gauge to edit load via SVG click trigger) -->
  <g data-gme-click="controller-load-gauge" cursor="pointer">
    <title>Click to set CPU Load</title>
    <rect x="24" y="34" width="132" height="10" rx="4" fill="#e2e8f0" />
    <rect x="24" y="34" height="10" rx="4"
          data-gme-if="attr('load') != null"
          data-gme-attr="width: clamp(attr('load'), 0, 100) * 1.32;
                         fill: attr('load') > 80 ? '#ef4444' : attr('load') > 55 ? '#f59e0b' : '#22c55e'" />
    <text x="90" y="57" text-anchor="middle" font-size="9" fill="#475569"
          data-gme-text="format('CPU Load: {0}%', round(attr('load')))">CPU Load</text>
  </g>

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

/** Mock-internal rule storage; converted to the real parallel-array format on read. */
interface StoredRule {
  min?: number;
  max?: number;
  items?: Array<{ id: string; min?: number; max?: number }>;
}
type StoredMeta = Omit<GmeJsonMeta, 'children' | 'pointers'> & {
  children?: StoredRule;
  pointers?: Record<string, StoredRule>;
};

interface StoredMetaNode {
  id: string;
  name: string;
  baseId: string | null;
  isLibraryElement?: boolean;
  isLibraryRoot?: boolean;
  /** Library namespace for library roots and concepts */
  namespace?: string;
  parentId?: string;
  registry: Record<string, unknown>;
  attrs: Record<string, unknown>;
  sets: Record<string, string[]>;
  memberRegistries: Record<string, Record<string, Record<string, unknown>>>;
  ownMeta: StoredMeta;
  mixins: string[];
}

interface LibraryConceptTemplate {
  key: string;
  name: string;
  base?: string;
  abstract?: boolean;
  attributes?: Record<string, { type: string; default?: unknown; desc?: string }>;
  children?: string[];
  pointers?: Record<string, { targets: string[]; max: number }>;
  sheet: string;
  pos: { x: number; y: number };
  color?: string;
}

interface LibraryTemplate {
  sheets: Array<{ id: string; title: string }>;
  concepts: LibraryConceptTemplate[];
}

/** Demo library contents keyed by template; selected from the add-library source. */
const LIBRARY_TEMPLATES: Record<string, LibraryTemplate> = {
  signal: {
    sheets: [
      { id: 'blocks', title: 'Blocks' },
      { id: 'wiring', title: 'Wiring' },
    ],
    concepts: [
      { key: 'Block', name: 'Block', abstract: true, sheet: 'blocks', pos: { x: 260, y: 40 }, attributes: { sampleTime: { type: 'float', default: 0.01, desc: 'Sample time [s]' } }, children: ['Port'] },
      { key: 'Filter', name: 'Filter', base: 'Block', sheet: 'blocks', pos: { x: 80, y: 250 }, attributes: { cutoffHz: { type: 'float', default: 50 } } },
      { key: 'Gain', name: 'Gain', base: 'Block', sheet: 'blocks', pos: { x: 440, y: 250 }, attributes: { k: { type: 'float', default: 1 } } },
      { key: 'Port', name: 'Port', sheet: 'wiring', pos: { x: 80, y: 60 }, attributes: { direction: { type: 'string', default: 'in' } } },
      { key: 'Wire', name: 'Wire', sheet: 'wiring', pos: { x: 400, y: 60 }, pointers: { src: { targets: ['Port'], max: 1 }, dst: { targets: ['Port'], max: 1 } }, color: '#ecfeff' },
    ],
  },
  plant: {
    sheets: [{ id: 'plant', title: 'Plant' }],
    concepts: [
      { key: 'Plant', name: 'Plant', sheet: 'plant', pos: { x: 240, y: 40 }, children: ['Valve', 'Pipe'], attributes: { location: { type: 'string', default: '' } } },
      { key: 'Valve', name: 'Valve', sheet: 'plant', pos: { x: 60, y: 260 }, attributes: { opening: { type: 'integer', default: 0 } } },
      { key: 'Pipe', name: 'Pipe', sheet: 'plant', pos: { x: 440, y: 260 }, attributes: { diameterMm: { type: 'integer', default: 50 } } },
    ],
  },
};

/**
 * The real webgme core reports containment/pointer rules as parallel arrays
 * (`items: paths[]`, `minItems[]`, `maxItems[]`); the mock stores `{ id, min, max }` objects
 * and converts on read so the demo exercises the same shape as a live server.
 */
function toRealJsonMeta(meta: StoredMeta): GmeJsonMeta {
  const convert = (rule: StoredRule) => {
    const items = getMetaRuleItems(rule);
    return {
      ...(rule.min !== undefined ? { min: rule.min } : {}),
      ...(rule.max !== undefined ? { max: rule.max } : {}),
      items: items.map((i) => i.id),
      minItems: items.map((i) => i.min ?? -1),
      maxItems: items.map((i) => i.max ?? -1),
    };
  };
  return {
    ...meta,
    ...(meta.children ? { children: convert(meta.children) } : {}),
    ...(meta.pointers
      ? { pointers: Object.fromEntries(Object.entries(meta.pointers).map(([name, rule]) => [name, convert(rule)])) }
      : {}),
  };
}

/** Which demo template a library source resolves to (seed name, blob hash or origin project). */
function libraryTemplateFor(arg: unknown): string {
  if (typeof arg === 'string') return /plant/i.test(arg) ? 'plant' : 'signal';
  const projectId = (arg as { projectId?: string } | null)?.projectId ?? '';
  return /Plant/.test(projectId) ? 'plant' : 'signal';
}

/**
 * In-memory WebGME client backing BOTH:
 *  - Interactive ModelEditor demo (context-distinct Sensor/Controller/Actuator/LockedRef nodes + dynamic SVG)
 *  - Full MetaEditorFlavor (real `MetaSheetScope`, FCO/Abstract/Connection/Concrete nodes, full WebGME Attribute Details,
 *    edge cardinality/rename/delete, and element removal)
 */
class PlaygroundGmeClient implements GmeClientLike {
  private callbacks = new Map<string, (events: TerritoryEvent[]) => void>();
  private territoryPatterns = new Map<string, TerritoryPatterns>();
  private nextId = 1;
  private createdSeq = 1;
  private txDepth = 0;
  private txDirty = false;

  public modelNodes: SceneNode[] = [];
  public modelEdges: SceneEdge[] = [];
  public dynamicPortCount = 2;
  public controllerLoad = 62;
  public sensorOffset = 0;
  public sensorUnit = 'C';
  public motorEstop = false;
  public overflowPolicy: PortOverflowPolicy = 'expand';
  public metaStore = new Map<string, StoredMetaNode>();
  /** Set while <gme-project-manager> views a commit (or a read-only project) */
  public commitReadOnly = false;

  constructor() {
    this.seedModel();
    this.seedMeta();
    this.seedLibraries();
  }

  private putMeta(data: Partial<StoredMetaNode> & { id: string }): void {
    this.metaStore.set(data.id, {
      id: data.id,
      name: data.name ?? data.id,
      baseId: data.baseId ?? null,
      isLibraryElement: data.isLibraryElement ?? false,
      isLibraryRoot: data.isLibraryRoot ?? false,
      namespace: data.namespace,
      parentId: data.parentId,
      registry: data.registry ?? {},
      attrs: data.attrs ?? { name: data.name ?? data.id },
      sets: data.sets ?? {},
      memberRegistries: data.memberRegistries ?? {},
      ownMeta: data.ownMeta ?? {},
      mixins: data.mixins ?? [],
    });
  }

  private seedMeta(): void {
    this.metaStore.clear();
    this.putMeta({
      id: '',
      name: 'ROOT',
      registry: {
        MetaSheets: [{ SetID: DEFAULT_META_SHEET_ID, title: 'META', order: 0 }],
      },
      sets: {
        [DEFAULT_META_SHEET_ID]: ['/meta/FCO', '/meta/Component', '/meta/Controller', '/meta/Port', '/meta/Signal'],
      },
      memberRegistries: {
        [DEFAULT_META_SHEET_ID]: {
          '/meta/FCO': { position: { x: 40, y: 40 } },
          '/meta/Component': { position: { x: 270, y: 40 } },
          '/meta/Controller': { position: { x: 100, y: 255 } },
          '/meta/Port': { position: { x: 370, y: 255 } },
          '/meta/Signal': { position: { x: 630, y: 120 } },
        },
      },
    });
    this.putMeta({
      id: '/meta/FCO',
      name: 'FCO',
      isLibraryElement: true,
      ownMeta: {
        attributes: {
          name: { type: 'string', desc: 'Human-readable node identifier' },
        },
      },
    });
    this.putMeta({
      id: '/meta/Component',
      name: 'Component',
      baseId: '/meta/FCO',
      registry: { isAbstract: true },
      ownMeta: {
        attributes: {
          tag: { type: 'string', default: '', regexp: '^[a-zA-Z0-9_-]*$', desc: 'Optional component tag' },
          periodMs: { type: 'integer', default: 10, min: 1, max: 10000, desc: 'Execution period in ms' },
        },
        children: {
          items: [{ id: '/meta/Port', min: 0, max: -1 }],
        },
      },
    });
    this.putMeta({
      id: '/meta/Controller',
      name: 'Controller',
      baseId: '/meta/Component',
      ownMeta: {
        attributes: {
          gain: { type: 'float', default: 1.5, min: 0, max: 100, desc: 'Proportional controller gain' },
          controlLaw: {
            type: 'string',
            multiline: true,
            multilineType: 'python',
            default: 'def step(err, gain):\n    return err * gain',
            desc: 'Python control law snippet',
          },
        },
      },
    });
    this.putMeta({
      id: '/meta/Port',
      name: 'Port',
      baseId: '/meta/FCO',
      ownMeta: {
        attributes: {
          direction: { type: 'string', enum: ['in', 'out', 'inout'], default: 'in' },
        },
      },
    });
    this.putMeta({
      id: '/meta/Signal',
      name: 'Signal',
      baseId: '/meta/FCO',
      ownMeta: {
        attributes: {
          bandwidth: { type: 'integer', default: 100, min: 1 },
          encrypted: { type: 'boolean', default: false },
        },
        pointers: {
          src: { min: 1, max: 1, items: [{ id: '/meta/Port', min: 1, max: 1 }] },
          dst: { min: 1, max: 1, items: [{ id: '/meta/Port', min: 1, max: 1 }] },
        },
      },
    });
  }

  private buildControllerNode(existingPos?: { x: number; y: number }): SceneNode {
    const markup = buildControllerSvgMarkup(this.overflowPolicy);
    const compiled = directiveEngine.compile({
      kind: 'svg-markup',
      markup,
      key: `controller:${this.overflowPolicy}`,
    });

    const prev = this.modelNodes.find((n) => n.id === '/m/proc');
    const baseNode: SceneNode = {
      id: '/m/proc',
      name: prev?.name ?? 'Controller',
      displayName: prev?.displayName ?? 'Controller (Tier 1 SVG)',
      metaType: 'Controller',
      x: existingPos?.x ?? 290,
      y: existingPos?.y ?? 65,
      w: 180,
      h: 116,
      color: prev?.color ?? '#f8fafc',
      borderColor: prev?.borderColor ?? '#334155',
      textColor: prev?.textColor,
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
        displayName: `TempSensor (${this.sensorOffset >= 0 ? '+' : ''}${this.sensorOffset}°${this.sensorUnit})`,
        metaType: 'Sensor',
        x: 50,
        y: 80,
        w: 145,
        h: 70,
        color: '#eff6ff',
        borderColor: '#2563eb',
        ports: [
          {
            id: '/m/sensor/out',
            ownerNodeId: '/m/sensor',
            name: 'data',
            localX: 145,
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
        displayName: this.motorEstop ? 'Motor [E-STOP]' : 'Motor',
        metaType: 'Actuator',
        x: 575,
        y: 90,
        w: 135,
        h: 70,
        color: this.motorEstop ? '#fef2f2' : '#f0fdf4',
        borderColor: this.motorEstop ? '#dc2626' : '#16a34a',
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
      {
        id: '/m/power',
        name: 'PowerBus',
        displayName: 'PowerBus (Locked)',
        metaType: 'ReadOnlyRef',
        x: 295,
        y: 255,
        w: 165,
        h: 62,
        color: '#f1f5f9',
        borderColor: '#64748b',
        isAbstract: true,
        ports: [
          {
            id: '/m/power/vcc',
            ownerNodeId: '/m/power',
            name: '24V',
            localX: 82.5,
            localY: 0,
            angleDeg: 270,
            sideMask: SideMask.N,
            kind: 'fixed',
            metaType: 'OutputPort',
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
    this.controllerLoad = Math.max(0, Math.min(100, load));
    this.refreshController();
    this.notifyAll();
  }

  setOverflowPolicy(policy: PortOverflowPolicy): void {
    this.overflowPolicy = policy;
    this.refreshController();
    this.notifyAll();
  }

  private emitForTerritory(id: string): void {
    const cb = this.callbacks.get(id);
    if (!cb) return;
    const patterns = this.territoryPatterns.get(id) ?? {};
    const events: TerritoryEvent[] = [];
    for (const key of Object.keys(patterns)) {
      if (this.metaStore.has(key) || key === '/m') {
        events.push({ eid: key, etype: TERRITORY_EVENT_LOAD });
      }
    }
    if (events.length === 0) {
      events.push({ eid: '/m', etype: TERRITORY_EVENT_LOAD });
    }
    events.push({ eid: null, etype: TERRITORY_EVENT_COMPLETE });
    cb(events);
  }

  notifyAll(): void {
    if (this.txDepth > 0) {
      this.txDirty = true;
      return;
    }
    for (const id of this.callbacks.keys()) {
      this.emitForTerritory(id);
    }
  }

  addUI(_ctx: unknown, callback: (events: TerritoryEvent[]) => void): string {
    const id = `t_${this.nextId++}`;
    this.callbacks.set(id, callback);
    return id;
  }

  removeUI(territoryId: string): void {
    this.callbacks.delete(territoryId);
    this.territoryPatterns.delete(territoryId);
  }

  updateTerritory(territoryId: string, patterns: TerritoryPatterns): void {
    this.territoryPatterns.set(territoryId, patterns);
    queueMicrotask(() => this.emitForTerritory(territoryId));
  }

  private modelNodeMetaAttrs(metaType?: string): Record<string, Record<string, unknown>> {
    if (metaType === 'Controller') {
      return {
        name: { type: 'string', desc: 'Node name attribute' },
        load: { type: 'integer', min: 0, max: 100, default: 62, desc: 'Controller CPU load (%)' },
        controlLaw: {
          type: 'string',
          multiline: true,
          multilineType: 'python',
          desc: 'Control law Python snippet',
        },
      };
    }
    if (metaType === 'Sensor') {
      return {
        name: { type: 'string', desc: 'Node name attribute' },
        offset: { type: 'float', min: -50, max: 50, desc: 'Sensor calibration offset' },
        unit: { type: 'string', enum: ['C', 'F', 'K'], desc: 'Measurement unit' },
      };
    }
    if (metaType === 'Actuator') {
      return {
        name: { type: 'string', desc: 'Node name attribute' },
        estop: { type: 'boolean', desc: 'Emergency stop engaged' },
      };
    }
    return { name: { type: 'string', desc: 'Node name attribute' } };
  }

  isCommitReadOnly(): boolean {
    return this.commitReadOnly;
  }

  getNode(nodeId: string): GmeNodeLike | null {
    const d = this.metaStore.get(nodeId);
    if (d) {
      return {
        getId: () => d.id,
        getMetaTypeId: () => d.baseId,
        getParentId: () => (d.id === '' ? null : (d.parentId ?? '')),
        getBaseId: () => d.baseId,
        getChildrenIds: () =>
          d.id === ''
            ? ['/m', ...Array.from(this.metaStore.keys()).filter((k) => k !== '')]
            : [],
        getAttribute: (k) => (k === 'name' ? d.name : d.attrs[k]),
        getOwnAttributeNames: () => ['name', ...Object.keys(d.attrs)],
        getAttributeNames: () => ['name', ...Object.keys(d.attrs)],
        getValidAttributeNames: () => ['name', ...Object.keys(d.ownMeta.attributes ?? {})],
        getAttributeMeta: (k) =>
          k === 'name'
            ? { type: 'string', desc: 'Node name attribute' }
            : (d.ownMeta.attributes?.[k] as Record<string, unknown> | undefined),
        getRegistry: (k) => d.registry[k],
        getOwnRegistryNames: () => Object.keys(d.registry),
        getPointerNames: () => (d.baseId ? ['base'] : []),
        getPointerId: (k) => (k === 'base' ? d.baseId : null),
        getSetNames: () => Object.keys(d.sets),
        getMemberIds: (setName) => d.sets[setName] ?? [],
        getMemberRegistry: (setName, memberId, regName) =>
          d.memberRegistries[setName]?.[memberId]?.[regName],
        getOwnJsonMeta: () => toRealJsonMeta(d.ownMeta),
        getOwnMixinPaths: () => d.mixins,
        isMetaNode: () => !d.isLibraryRoot && d.id !== '',
        isAbstract: () => Boolean(d.registry['isAbstract']),
        isConnection: () => Boolean(d.ownMeta.pointers?.['src'] && d.ownMeta.pointers?.['dst']),
        isLibraryRoot: () => Boolean(d.isLibraryRoot),
        isLibraryElement: () => Boolean(d.isLibraryElement),
        getNamespace: () => (d.isLibraryRoot ? '' : (d.namespace ?? '')),
        getFullyQualifiedName: () => (d.namespace && !d.isLibraryRoot ? `${d.namespace}.${d.name}` : d.name),
        getLibraryRootId: (name) => (d.id === '' ? (this.libraries.get(name)?.rootId ?? null) : null),
      };
    }

    if (nodeId === '/m') {
      return {
        getId: () => '/m',
        getParentId: () => '',
        getBaseId: () => '/meta/Component',
        getMetaTypeId: () => '/meta/Component',
        getChildrenIds: () => [...this.modelNodes.map((n) => n.id), ...this.modelEdges.map((e) => e.id)],
        getAttribute: (k) => (k === 'name' ? 'ControlSystem' : undefined),
        getAttributeNames: () => ['name'],
        getOwnAttributeNames: () => ['name'],
        getRegistry: () => undefined,
        getOwnRegistryNames: () => [],
      };
    }

    const mNode = this.modelNodes.find((n) => n.id === nodeId);
    if (mNode) {
      const attrMeta = this.modelNodeMetaAttrs(mNode.metaType);
      const attrsObj = ((mNode.data?.['attributes'] as Record<string, unknown> | undefined) ?? {});
      const regObj = ((mNode.data?.['registry'] as Record<string, unknown> | undefined) ?? {});
      const getAttr = (k: string): unknown => {
        if (k === 'name') return mNode.name;
        if (mNode.metaType === 'Controller' && k === 'load') return this.controllerLoad;
        if (mNode.metaType === 'Sensor' && k === 'offset') return this.sensorOffset;
        if (mNode.metaType === 'Sensor' && k === 'unit') return this.sensorUnit;
        if (mNode.metaType === 'Actuator' && k === 'estop') return this.motorEstop;
        return attrsObj[k];
      };
      const getReg = (k: string): unknown => {
        if (k === 'color') return mNode.color;
        if (k === 'borderColor') return mNode.borderColor;
        if (k === 'textColor') return mNode.textColor;
        if (k === 'isAbstract') return Boolean(mNode.isAbstract);
        return regObj[k];
      };
      return {
        getId: () => mNode.id,
        getParentId: () => '/m',
        getBaseId: () => (mNode.metaType ? `/meta/${mNode.metaType}` : '/meta/Component'),
        getMetaTypeId: () => (mNode.metaType ? `/meta/${mNode.metaType}` : '/meta/Component'),
        getChildrenIds: () => mNode.ports.map((p) => p.id),
        getAttribute: getAttr,
        getValidAttributeNames: () => Object.keys(attrMeta),
        getAttributeNames: () => Array.from(new Set(['name', ...Object.keys(attrMeta), ...Object.keys(attrsObj)])),
        getOwnAttributeNames: () => Array.from(new Set(['name', ...Object.keys(attrMeta), ...Object.keys(attrsObj)])),
        getAttributeMeta: (k) => attrMeta[k],
        getRegistry: getReg,
        getOwnRegistryNames: () => {
          const keys = new Set(Object.keys(regObj));
          if (mNode.color) keys.add('color');
          if (mNode.borderColor) keys.add('borderColor');
          if (mNode.textColor) keys.add('textColor');
          if (mNode.isAbstract) keys.add('isAbstract');
          return Array.from(keys);
        },
        getPointerNames: () => ['base', 'ref'],
        getValidPointerNames: () => ['ref'],
        getValidPointerTarget: (k) => (k === 'ref' ? ['/meta/Component'] : []),
        getPointerId: (k) => {
          if (k === 'base') return mNode.metaType ? `/meta/${mNode.metaType}` : '/meta/Component';
          const ptrs = (mNode.data?.['pointers'] as Record<string, string | null> | undefined) ?? {};
          return ptrs[k] ?? null;
        },
        isAbstract: () => Boolean(mNode.isAbstract),
        isLibraryElement: () => mNode.metaType === 'ReadOnlyRef',
      };
    }

    const mEdge = this.modelEdges.find((e) => e.id === nodeId);
    if (mEdge) {
      const regObj = ((mEdge.data?.['registry'] as Record<string, unknown> | undefined) ?? {});
      const getReg = (k: string): unknown => {
        if (k === 'color') return mEdge.style?.color;
        if (k === 'lineWidth') return mEdge.style?.width ?? 1.5;
        if (k === 'lineStartArrow') return mEdge.style?.startMarker ?? 'none';
        if (k === 'lineEndArrow') return mEdge.style?.endMarker ?? 'arrow-classic';
        if (k === 'lineStyle') return mEdge.style?.dashArray ? 'dash' : 'solid';
        return regObj[k];
      };
      return {
        getId: () => mEdge.id,
        getParentId: () => '/m',
        getBaseId: () => '/meta/Signal',
        getMetaTypeId: () => '/meta/Signal',
        getChildrenIds: () => [],
        getAttribute: (k) => (k === 'name' ? (mEdge.labels?.name ?? '') : undefined),
        getValidAttributeNames: () => ['name'],
        getAttributeNames: () => ['name'],
        getOwnAttributeNames: () => ['name'],
        getAttributeMeta: (k) => (k === 'name' ? { type: 'string', desc: 'Connection name attribute' } : undefined),
        getRegistry: getReg,
        getOwnRegistryNames: () => {
          const keys = new Set(Object.keys(regObj));
          if (mEdge.style?.color) keys.add('color');
          if (mEdge.style?.width) keys.add('lineWidth');
          if (mEdge.style?.endMarker) keys.add('lineEndArrow');
          if (mEdge.style?.startMarker) keys.add('lineStartArrow');
          if (mEdge.style?.dashArray) keys.add('lineStyle');
          return Array.from(keys);
        },
        getPointerNames: () => ['base', 'src', 'dst'],
        getPointerId: (k) => {
          if (k === 'base') return '/meta/Signal';
          if (k === 'src') return mEdge.src.nodeId;
          if (k === 'dst') return mEdge.dst.nodeId;
          return null;
        },
        isConnection: () => true,
      };
    }

    return null;
  }

  startTransaction(): void {
    this.txDepth++;
  }

  completeTransaction(): void {
    this.txDepth = Math.max(0, this.txDepth - 1);
    if (this.txDepth === 0 && this.txDirty) {
      this.txDirty = false;
      this.notifyAll();
    }
  }

  createNode(params: CreateNodeParams): string {
    const id = `/meta/Type_${this.createdSeq++}`;
    this.putMeta({
      id,
      name: `Type_${this.createdSeq - 1}`,
      baseId: params.baseId && this.metaStore.has(params.baseId) ? params.baseId : null,
      registry: params.position ? { position: params.position } : {},
    });
    this.notifyAll();
    return id;
  }

  // ---- Classic webgme-engine library API (libraries.js + gmeServerRequests.js) ----

  private libraries = new Map<
    string,
    { rootId: string; template: string; origin: { projectId?: string; branchName?: string; commitHash?: string } | null; revision: number }
  >();
  private librarySeq = 1;

  getAllMetaNodes(): GmeNodeLike[] {
    return Array.from(this.metaStore.values())
      .filter((d) => d.id !== '' && !d.isLibraryRoot)
      .map((d) => this.getNode(d.id)!)
      .filter(Boolean);
  }

  getLibraryNames(): string[] {
    return Array.from(this.libraries.keys()).sort();
  }

  getLibraryInfo(name: string): { projectId?: string; branchName?: string; commitHash?: string } | null {
    return this.libraries.get(name)?.origin ?? null;
  }

  addLibrary(name: string, source: unknown, cb: (err: unknown) => void): void {
    setTimeout(() => {
      if (this.libraries.has(name)) {
        cb(new Error(`Library "${name}" already exists.`));
        return;
      }
      this.installLibrary(name, libraryTemplateFor(source), this.originOf(source), 1);
      this.notifyAll();
      cb(null);
    }, 150);
  }

  updateLibrary(name: string, source: unknown, cb: (err: unknown) => void): void {
    setTimeout(() => {
      const lib = this.libraries.get(name);
      if (!lib) {
        cb(new Error(`Library "${name}" does not exist.`));
        return;
      }
      const template = source ? libraryTemplateFor(source) : lib.template;
      const origin = source
        ? this.originOf(source)
        : lib.origin && { ...lib.origin, commitHash: `#${Math.abs(this.hashString(`${name}:${Date.now()}`)).toString(16).padEnd(40, 'a')}` };
      this.uninstallLibrary(name);
      this.installLibrary(name, template, origin, lib.revision + 1);
      this.notifyAll();
      cb(null);
    }, 150);
  }

  removeLibrary(name: string): void {
    this.uninstallLibrary(name);
    this.notifyAll();
  }

  renameLibrary(oldName: string, newName: string): void {
    const lib = this.libraries.get(oldName);
    if (!lib || this.libraries.has(newName)) throw new Error(`Cannot rename library "${oldName}" to "${newName}".`);
    this.libraries.delete(oldName);
    this.libraries.set(newName, lib);
    for (const d of this.metaStore.values()) {
      if (d.namespace === oldName) d.namespace = newName;
    }
    const root = this.metaStore.get(lib.rootId);
    if (root) root.name = newName;
    this.notifyAll();
  }

  private originOf(source: unknown): { projectId?: string; branchName?: string; commitHash?: string } | null {
    if (!source || typeof source !== 'object') return null;
    const s = source as { projectId?: string; branchName?: string; commitHash?: string };
    return {
      projectId: s.projectId,
      branchName: s.branchName,
      commitHash: s.commitHash ?? `#${Math.abs(this.hashString(`${s.projectId}:${s.branchName}`)).toString(16).padEnd(40, '0').slice(0, 40)}`,
    };
  }

  private hashString(text: string): number {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return h;
  }

  private installLibrary(
    name: string,
    templateKey: string,
    origin: { projectId?: string; branchName?: string; commitHash?: string } | null,
    revision: number,
  ): void {
    const template = LIBRARY_TEMPLATES[templateKey] ?? LIBRARY_TEMPLATES['signal']!;
    const rootId = `/L${this.librarySeq++}`;
    const idOf = (key: string) => `${rootId}/${key}`;
    const sets: Record<string, string[]> = {};
    const memberRegistries: Record<string, Record<string, Record<string, unknown>>> = {};
    for (const sh of template.sheets) {
      sets[sh.id] = [];
      memberRegistries[sh.id] = {};
    }
    for (const c of template.concepts) {
      sets[c.sheet]!.push(idOf(c.key));
      memberRegistries[c.sheet]![idOf(c.key)] = { position: c.pos };
      const attributes: NonNullable<GmeJsonMeta['attributes']> = { ...(c.attributes ?? {}) };
      if (revision > 1) attributes['revision'] = { type: 'integer', default: revision, desc: 'Added by library update' };
      this.putMeta({
        id: idOf(c.key),
        name: c.name,
        parentId: rootId,
        namespace: name,
        isLibraryElement: true,
        baseId: c.base ? idOf(c.base) : '/meta/FCO',
        registry: { ...(c.abstract ? { isAbstract: true } : {}), ...(c.color ? { color: c.color } : {}) },
        ownMeta: {
          attributes,
          ...(c.children ? { children: { items: c.children.map((k) => ({ id: idOf(k), min: 0, max: -1 })) } } : {}),
          ...(c.pointers
            ? {
                pointers: Object.fromEntries(
                  Object.entries(c.pointers).map(([ptr, rule]) => [
                    ptr,
                    { min: 1, max: rule.max, items: rule.targets.map((k) => ({ id: idOf(k), min: 0, max: rule.max })) },
                  ]),
                ),
              }
            : {}),
        },
      });
    }
    this.putMeta({
      id: rootId,
      name,
      isLibraryRoot: true,
      registry: { MetaSheets: template.sheets.map((sh, idx) => ({ SetID: sh.id, title: sh.title, order: idx })) },
      sets,
      memberRegistries,
    });
    this.libraries.set(name, { rootId, template: templateKey, origin, revision });
  }

  private uninstallLibrary(name: string): void {
    const lib = this.libraries.get(name);
    if (!lib) return;
    this.libraries.delete(name);
    const removed = new Set([lib.rootId, ...Array.from(this.metaStore.values()).filter((d) => d.parentId === lib.rootId).map((d) => d.id)]);
    for (const id of removed) this.metaStore.delete(id);
    for (const node of this.metaStore.values()) {
      if (node.baseId && removed.has(node.baseId)) node.baseId = '/meta/FCO';
      node.mixins = node.mixins.filter((m) => !removed.has(m));
      for (const setName of Object.keys(node.sets)) node.sets[setName] = node.sets[setName]!.filter((m) => !removed.has(m));
      if (node.ownMeta.children?.items) node.ownMeta.children.items = node.ownMeta.children.items.filter((i) => !removed.has(i.id));
      for (const [ptr, def] of Object.entries(node.ownMeta.pointers ?? {})) {
        if (!def.items) continue;
        def.items = def.items.filter((i) => !removed.has(i.id));
        if (def.items.length === 0) delete node.ownMeta.pointers![ptr];
      }
    }
  }

  /** Preloads the demo SignalLib (imported from demo+MetaLibrary) so the playground starts with a library. */
  seedLibraries(): void {
    this.installLibrary('SignalLib', 'signal', { projectId: 'demo+MetaLibrary', branchName: 'master', commitHash: '#5ad0c1e2b3a4958677a8b9c0d1e2f30415263748' }, 1);
  }

  deleteNode(nodeId: string): void {
    const target = this.metaStore.get(nodeId);
    if (!target || target.isLibraryElement) return;
    this.metaStore.delete(nodeId);
    for (const node of this.metaStore.values()) {
      if (node.baseId === nodeId) node.baseId = null;
      node.mixins = node.mixins.filter((m) => m !== nodeId);
      for (const setName of Object.keys(node.sets)) {
        node.sets[setName] = node.sets[setName]!.filter((m) => m !== nodeId);
      }
      if (node.ownMeta.children?.items) {
        node.ownMeta.children.items = node.ownMeta.children.items.filter((i) => i.id !== nodeId);
      }
      if (node.ownMeta.pointers) {
        for (const [ptrName, ptrDef] of Object.entries(node.ownMeta.pointers)) {
          if (ptrDef.items) {
            ptrDef.items = ptrDef.items.filter((i) => i.id !== nodeId);
            if (ptrDef.items.length === 0) delete node.ownMeta.pointers[ptrName];
          }
        }
      }
    }
    this.notifyAll();
  }

  setAttribute(nodeId: string, name: string, value: unknown): void {
    const d = this.metaStore.get(nodeId);
    if (d) {
      if (name === 'name') d.name = String(value);
      d.attrs[name] = value;
      this.notifyAll();
      return;
    }

    const mNode = this.modelNodes.find((n) => n.id === nodeId);
    if (mNode) {
      if (name === 'name') {
        mNode.name = String(value);
        mNode.displayName =
          mNode.metaType === 'Sensor'
            ? `${mNode.name} (${this.sensorOffset >= 0 ? '+' : ''}${this.sensorOffset}°${this.sensorUnit})`
            : mNode.metaType === 'Actuator' && this.motorEstop
              ? `${mNode.name} [E-STOP]`
              : mNode.name;
      } else if (mNode.metaType === 'Controller' && name === 'load') {
        const val = Number(value);
        (document.getElementById('load-slider') as HTMLInputElement).value = String(val);
        this.setControllerLoad(val);
        return;
      } else if (mNode.metaType === 'Sensor' && (name === 'offset' || name === 'unit')) {
        if (name === 'offset') this.sensorOffset = Number(value);
        if (name === 'unit') this.sensorUnit = String(value);
        mNode.displayName = `${mNode.name} (${this.sensorOffset >= 0 ? '+' : ''}${this.sensorOffset}°${this.sensorUnit})`;
      } else if (mNode.metaType === 'Actuator' && name === 'estop') {
        this.motorEstop = Boolean(value);
        mNode.displayName = this.motorEstop ? `${mNode.name} [E-STOP]` : mNode.name;
        mNode.color = this.motorEstop ? '#fef2f2' : '#f0fdf4';
        mNode.borderColor = this.motorEstop ? '#dc2626' : '#16a34a';
      } else {
        mNode.data ??= {};
        const attrs = ((mNode.data['attributes'] as Record<string, unknown> | undefined) ?? {});
        attrs[name] = value;
        mNode.data['attributes'] = attrs;
      }
      this.notifyAll();
      return;
    }

    const mEdge = this.modelEdges.find((e) => e.id === nodeId);
    if (mEdge && name === 'name') {
      mEdge.labels = { ...(mEdge.labels ?? {}), name: String(value) };
      this.notifyAll();
    }
  }

  delAttribute(nodeId: string, name: string): void {
    const d = this.metaStore.get(nodeId);
    if (d) {
      delete d.attrs[name];
      this.notifyAll();
      return;
    }
    const mNode = this.modelNodes.find((n) => n.id === nodeId);
    if (mNode?.data?.['attributes']) {
      delete (mNode.data['attributes'] as Record<string, unknown>)[name];
      this.notifyAll();
    }
  }

  setRegistry(nodeId: string, name: string, value: unknown): void {
    const d = this.metaStore.get(nodeId);
    if (d) {
      d.registry[name] = value;
      this.notifyAll();
      return;
    }

    const mNode = this.modelNodes.find((n) => n.id === nodeId);
    if (mNode) {
      if (name === 'color') mNode.color = String(value);
      else if (name === 'borderColor') mNode.borderColor = String(value);
      else if (name === 'textColor') mNode.textColor = String(value);
      else if (name === 'isAbstract') mNode.isAbstract = Boolean(value);
      else {
        mNode.data ??= {};
        const reg = ((mNode.data['registry'] as Record<string, unknown> | undefined) ?? {});
        reg[name] = value;
        mNode.data['registry'] = reg;
      }
      if (mNode.id === '/m/proc') this.refreshController();
      this.notifyAll();
      return;
    }

    const mEdge = this.modelEdges.find((e) => e.id === nodeId);
    if (mEdge) {
      mEdge.style ??= { lineType: 'orthogonal', endMarker: 'arrow-classic', jumpCrossings: true };
      if (name === 'color') mEdge.style.color = String(value);
      else if (name === 'lineWidth') mEdge.style.width = Number(value);
      else if (name === 'lineStartArrow') mEdge.style.startMarker = String(value) as NonNullable<SceneEdge['style']>['startMarker'];
      else if (name === 'lineEndArrow') mEdge.style.endMarker = String(value) as NonNullable<SceneEdge['style']>['endMarker'];
      else if (name === 'lineStyle') {
        const s = String(value);
        mEdge.style.dashArray = s === 'dash' ? '6,4' : s === 'dot' ? '2,3' : s === 'dash-dot' ? '6,3,2,3' : undefined;
      } else {
        mEdge.data ??= {};
        const reg = ((mEdge.data['registry'] as Record<string, unknown> | undefined) ?? {});
        reg[name] = value;
        mEdge.data['registry'] = reg;
      }
      this.notifyAll();
    }
  }

  delRegistry(nodeId: string, name: string): void {
    const d = this.metaStore.get(nodeId);
    if (d) {
      delete d.registry[name];
      this.notifyAll();
      return;
    }
    const mNode = this.modelNodes.find((n) => n.id === nodeId);
    if (mNode) {
      if (name === 'color') mNode.color = undefined;
      else if (name === 'borderColor') mNode.borderColor = undefined;
      else if (name === 'textColor') mNode.textColor = undefined;
      else if (name === 'isAbstract') mNode.isAbstract = false;
      else if (mNode.data?.['registry']) delete (mNode.data['registry'] as Record<string, unknown>)[name];
      if (mNode.id === '/m/proc') this.refreshController();
      this.notifyAll();
      return;
    }
    const mEdge = this.modelEdges.find((e) => e.id === nodeId);
    if (mEdge?.style) {
      if (name === 'color') mEdge.style.color = undefined;
      else if (name === 'lineWidth') mEdge.style.width = undefined;
      else if (name === 'lineStyle') mEdge.style.dashArray = undefined;
      else if (name === 'lineStartArrow') mEdge.style.startMarker = undefined;
      else if (name === 'lineEndArrow') mEdge.style.endMarker = 'arrow-classic';
      this.notifyAll();
    }
  }

  setMemberRegistry(nodeId: string, memberId: string, setName: string, regName: string, value: unknown): void {
    const d = this.metaStore.get(nodeId);
    if (!d) return;
    d.memberRegistries[setName] ??= {};
    d.memberRegistries[setName]![memberId] ??= {};
    d.memberRegistries[setName]![memberId]![regName] = value;
    this.notifyAll();
  }

  addMember(nodeId: string, memberId: string, setName: string): void {
    const d = this.metaStore.get(nodeId);
    if (!d) return;
    d.sets[setName] ??= [];
    if (!d.sets[setName]!.includes(memberId)) d.sets[setName]!.push(memberId);
    this.notifyAll();
  }

  delMember(nodeId: string, memberId: string, setName: string): void {
    const d = this.metaStore.get(nodeId);
    if (!d || !d.sets[setName]) return;
    d.sets[setName] = d.sets[setName]!.filter((x) => x !== memberId);
    this.notifyAll();
  }

  createSet(nodeId: string, setName: string): void {
    const d = this.metaStore.get(nodeId);
    if (d) {
      d.sets[setName] ??= [];
      this.notifyAll();
    }
  }

  deleteSet(nodeId: string, setName: string): void {
    const d = this.metaStore.get(nodeId);
    if (d) {
      delete d.sets[setName];
      this.notifyAll();
    }
  }

  setBase(nodeId: string, baseId: string): void {
    const d = this.metaStore.get(nodeId);
    if (d) {
      d.baseId = baseId;
      this.notifyAll();
    }
  }

  delBase(nodeId: string): void {
    const d = this.metaStore.get(nodeId);
    if (d) {
      d.baseId = null;
      this.notifyAll();
    }
  }

  addMixin(nodeId: string, mixinId: string): void {
    const d = this.metaStore.get(nodeId);
    if (d && !d.mixins.includes(mixinId)) {
      d.mixins.push(mixinId);
      this.notifyAll();
    }
  }

  delMixin(nodeId: string, mixinId: string): void {
    const d = this.metaStore.get(nodeId);
    if (d) {
      d.mixins = d.mixins.filter((x) => x !== mixinId);
      this.notifyAll();
    }
  }

  setPointer(nodeId: string, name: string, targetId: string): void {
    const mNode = this.modelNodes.find((n) => n.id === nodeId);
    if (!mNode) return;
    const data = (mNode.data ??= {});
    const ptrs = ((data['pointers'] as Record<string, string | null> | undefined) ?? {});
    ptrs[name] = targetId;
    data['pointers'] = ptrs;
    this.notifyAll();
  }

  delPointer(nodeId: string, name: string): void {
    const mNode = this.modelNodes.find((n) => n.id === nodeId);
    if (!mNode?.data?.['pointers']) return;
    (mNode.data['pointers'] as Record<string, string | null>)[name] = null;
    this.notifyAll();
  }

  setChildMeta(nodeId: string, childId: string, min = -1, max = -1): void {
    const d = this.metaStore.get(nodeId);
    if (!d) return;
    d.ownMeta.children ??= { items: [] };
    d.ownMeta.children.items ??= [];
    const existing = d.ownMeta.children.items.find((x) => x.id === childId);
    if (existing) {
      existing.min = min;
      existing.max = max;
    } else {
      d.ownMeta.children.items.push({ id: childId, min, max });
    }
    this.notifyAll();
  }

  delChildMeta(nodeId: string, childId: string): void {
    const d = this.metaStore.get(nodeId);
    if (!d?.ownMeta.children?.items) return;
    d.ownMeta.children.items = d.ownMeta.children.items.filter((x) => x.id !== childId);
    this.notifyAll();
  }

  setPointerMetaTarget(nodeId: string, name: string, targetId: string, min = -1, max = 1): void {
    const d = this.metaStore.get(nodeId);
    if (!d) return;
    d.ownMeta.pointers ??= {};
    d.ownMeta.pointers[name] ??= { min, max, items: [] };
    d.ownMeta.pointers[name]!.max = max;
    const items = (d.ownMeta.pointers[name]!.items ??= []);
    const existing = items.find((x) => x.id === targetId);
    if (existing) {
      existing.min = min;
      existing.max = max;
    } else {
      items.push({ id: targetId, min, max });
    }
    this.notifyAll();
  }

  setPointerMeta(
    nodeId: string,
    name: string,
    rule: { min?: number; max?: number; items?: Array<{ id: string; min?: number; max?: number }> },
  ): void {
    const d = this.metaStore.get(nodeId);
    if (!d) return;
    d.ownMeta.pointers ??= {};
    d.ownMeta.pointers[name] = { min: rule.min, max: rule.max, items: (rule.items ?? []).map((i) => ({ ...i })) };
    this.notifyAll();
  }

  delPointerMeta(nodeId: string, name: string): void {
    const d = this.metaStore.get(nodeId);
    if (!d?.ownMeta.pointers) return;
    delete d.ownMeta.pointers[name];
    this.notifyAll();
  }

  delPointerMetaTarget(nodeId: string, name: string, targetId: string): void {
    const d = this.metaStore.get(nodeId);
    const items = d?.ownMeta.pointers?.[name]?.items;
    if (!items) return;
    d!.ownMeta.pointers![name]!.items = items.filter((x) => x.id !== targetId);
    if (d!.ownMeta.pointers![name]!.items!.length === 0) {
      delete d!.ownMeta.pointers![name];
    }
    this.notifyAll();
  }

  setAttributeMeta(nodeId: string, name: string, schema: Record<string, unknown>): void {
    const d = this.metaStore.get(nodeId);
    if (!d) return;
    d.ownMeta.attributes ??= {};
    d.ownMeta.attributes[name] = schema as { type?: string; default?: unknown; enum?: string[] };
    this.notifyAll();
  }

  delAttributeMeta(nodeId: string, name: string): void {
    const d = this.metaStore.get(nodeId);
    if (d?.ownMeta.attributes) {
      delete d.ownMeta.attributes[name];
      this.notifyAll();
    }
  }

  setAspectMetaTarget(nodeId: string, aspectName: string, targetId: string): void {
    const d = this.metaStore.get(nodeId);
    if (!d) return;
    d.ownMeta.aspects ??= {};
    d.ownMeta.aspects[aspectName] ??= [];
    if (!d.ownMeta.aspects[aspectName]!.includes(targetId)) {
      d.ownMeta.aspects[aspectName]!.push(targetId);
    }
    this.notifyAll();
  }

  delAspectMeta(nodeId: string, aspectName: string): void {
    const d = this.metaStore.get(nodeId);
    if (d?.ownMeta.aspects) {
      delete d.ownMeta.aspects[aspectName];
      this.notifyAll();
    }
  }

  setConstraint(nodeId: string, name: string, constraint: Record<string, unknown>): void {
    const d = this.metaStore.get(nodeId);
    if (!d) return;
    d.ownMeta.constraints ??= {};
    d.ownMeta.constraints[name] = constraint;
    this.notifyAll();
  }

  delConstraint(nodeId: string, name: string): void {
    const d = this.metaStore.get(nodeId);
    if (d?.ownMeta.constraints) {
      delete d.ownMeta.constraints[name];
      this.notifyAll();
    }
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
    } else if (intent.type === 'deleteSelection') {
      const lockedIds = new Set(
        client.modelNodes.filter((n) => n.metaType === 'ReadOnlyRef').map((n) => n.id),
      );
      const delNodes = new Set(intent.nodeIds.filter((id) => !lockedIds.has(id)));
      const delEdges = new Set(intent.edgeIds);
      client.modelNodes = client.modelNodes.filter((n) => !delNodes.has(n.id));
      client.modelEdges = client.modelEdges.filter(
        (e) => !delEdges.has(e.id) && !delNodes.has(e.src.nodeId) && !delNodes.has(e.dst.nodeId),
      );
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
    const dropped = payload.items[0] ? client.getNode(payload.items[0]) : null;
    const label = String(dropped?.getAttribute('name') ?? 'Block');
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

const isModelNodeUnlocked = (target?: { node?: SceneNode }) =>
  target?.node?.metaType !== 'ReadOnlyRef';

const modelActions: FlavorActionDescriptor[] = [
  {
    id: 'model:calibrate-sensor',
    label: 'Calibrate Sensor...',
    group: 'specialized',
    surfaces: ['node-context'],
    isVisible: (_ctx, _c, target) => target?.node?.metaType === 'Sensor',
    async run({ nodeId, requestModal }) {
      const node = client.modelNodes.find((n) => n.id === nodeId);
      if (!node) return;
      const res = await requestModal({
        kind: 'calibrate-sensor',
        title: `Calibrate ${node.name}`,
        initialData: { offset: client.sensorOffset, unit: client.sensorUnit },
        form: {
          fields: [
            { name: 'offset', label: 'Calibration Offset', type: 'number', required: true, min: -50, max: 50 },
            {
              name: 'unit',
              label: 'Temperature Unit',
              type: 'select',
              options: [
                { value: 'C', label: 'Celsius (°C)' },
                { value: 'F', label: 'Fahrenheit (°F)' },
                { value: 'K', label: 'Kelvin (K)' },
              ],
            },
          ],
          submitLabel: 'Apply Calibration',
        },
      });
      if (!res || res['offset'] === undefined) return;
      client.sensorOffset = Number(res['offset']);
      client.sensorUnit = String(res['unit'] ?? 'C');
      node.displayName = `${node.name} (${client.sensorOffset >= 0 ? '+' : ''}${client.sensorOffset}°${client.sensorUnit})`;
      client.notifyAll();
    },
  },
  {
    id: 'model:set-load',
    label: 'Set CPU Load...',
    group: 'specialized',
    surfaces: ['svg-trigger', 'node-context'],
    svgClickId: 'controller-load-gauge',
    isVisible: (_ctx, _c, target) => target?.node?.metaType === 'Controller',
    async run({ requestModal }) {
      const res = await requestModal({
        kind: 'set-load',
        title: 'Set Controller CPU Load',
        initialData: { load: client.controllerLoad },
        form: {
          fields: [{ name: 'load', label: 'CPU Load (%)', type: 'number', required: true, min: 0, max: 100 }],
          submitLabel: 'Apply Load',
        },
      });
      if (!res || res['load'] === undefined) return;
      const val = Number(res['load']);
      (document.getElementById('load-slider') as HTMLInputElement).value = String(val);
      client.setControllerLoad(val);
    },
  },
  {
    id: 'model:add-output-port',
    label: '+ Add Output Port',
    group: 'specialized',
    surfaces: ['node-context'],
    isVisible: (_ctx, _c, target) => target?.node?.metaType === 'Controller',
    run() {
      client.addDynamicOutputPort();
    },
  },
  {
    id: 'model:toggle-estop',
    label: 'Toggle E-Stop',
    group: 'specialized',
    surfaces: ['node-context'],
    isVisible: (_ctx, _c, target) => target?.node?.metaType === 'Actuator',
    resolveLabel: () => (client.motorEstop ? 'Release E-Stop' : 'Engage E-Stop'),
    run({ nodeId }) {
      const node = client.modelNodes.find((n) => n.id === nodeId);
      if (!node) return;
      client.motorEstop = !client.motorEstop;
      node.displayName = client.motorEstop ? `${node.name} [E-STOP]` : node.name;
      node.color = client.motorEstop ? '#fef2f2' : '#f0fdf4';
      node.borderColor = client.motorEstop ? '#dc2626' : '#16a34a';
      client.notifyAll();
    },
  },
  {
    id: 'model:inspect-locked',
    label: 'Inspect Locked Reference...',
    group: 'info',
    surfaces: ['node-context'],
    isVisible: (_ctx, _c, target) => target?.node?.metaType === 'ReadOnlyRef',
    async run({ node, requestModal }) {
      await requestModal({
        kind: 'inspect-locked',
        title: `Locked Library Reference: ${node?.name ?? 'PowerBus'}`,
        initialData: {
          info: [
            `Node ID: ${node?.id ?? '/m/power'}`,
            'Meta Type: ReadOnlyRef (read-only external bus)',
            'Editing, styling, and deletion are hidden by context predicates.',
          ],
        },
        form: {
          fields: [{ name: 'info', label: 'Reference Details', type: 'readonly-list' }],
          submitLabel: 'Close',
        },
      });
    },
  },
  createPropertiesAction(),
  {
    id: 'model:rename-node',
    label: 'Rename Node...',
    group: 'node',
    surfaces: ['node-context'],
    isVisible: (_ctx, _c, target) => isModelNodeUnlocked(target),
    async run({ nodeId, requestModal }) {
      const node = client.modelNodes.find((n) => n.id === nodeId);
      if (!node) return;
      const res = await requestModal({
        kind: 'rename-node',
        title: 'Rename Node',
        initialData: { name: node.name },
        form: {
          fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
          submitLabel: 'Rename',
        },
      });
      if (!res || typeof res['name'] !== 'string' || !res['name'].trim()) return;
      client.setAttribute(node.id, 'name', res['name'].trim());
    },
  },
  {
    id: 'model:delete-node',
    label: 'Delete Node',
    group: 'danger',
    shortcut: 'Del',
    surfaces: ['node-context'],
    isVisible: (_ctx, _c, target) => isModelNodeUnlocked(target),
    run({ nodeId, dispatchIntent }) {
      if (nodeId) dispatchIntent?.({ type: 'deleteSelection', nodeIds: [nodeId], edgeIds: [] });
    },
  },
  {
    id: 'model:rename-edge',
    label: 'Rename Connection...',
    group: 'edge',
    surfaces: ['edge-context', 'svg-trigger'],
    svgAction: 'edit-edge-label',
    async run({ edgeId, requestModal }) {
      const edge = client.modelEdges.find((e) => e.id === edgeId);
      if (!edge) return;
      const res = await requestModal({
        kind: 'rename-edge',
        title: 'Rename Connection',
        initialData: { name: edge.labels?.name ?? '' },
        form: {
          fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
          submitLabel: 'Rename',
        },
      });
      if (!res || typeof res['name'] !== 'string' || !res['name'].trim()) return;
      client.setAttribute(edge.id, 'name', res['name'].trim());
    },
  },
  createOpenPartBrowserAction(),
  {
    id: 'model:delete-edge',
    label: 'Delete Connection',
    group: 'danger',
    shortcut: 'Del',
    surfaces: ['edge-context'],
    run({ edgeId, dispatchIntent }) {
      if (edgeId) dispatchIntent?.({ type: 'deleteSelection', nodeIds: [], edgeIds: [edgeId] });
    },
  },
];

const libraryCreateItems = () =>
  Array.from(client.metaStore.values())
    .filter((n) => n.namespace && n.isLibraryElement && !n.registry['isAbstract'])
    .map((n) => ({
      id: n.id,
      name: `${n.namespace}.${n.name}`,
      namespace: n.namespace,
      category: `${n.namespace} · Library`,
      description: 'Library concept',
      color: '#f5f3ff',
      borderColor: '#7c3aed',
    }));

const modelFlavor: VisualizationFlavor = {
  id: 'model-editor',
  scope: modelScope,
  actions: modelActions,
  propertyEditor: {
    hiddenGroups: ['meta'],
  },
  partBrowser: {
    resolveItems: () => [
      ...libraryCreateItems(),
      {
        id: '/meta/Processor',
        name: 'Processor',
        category: 'Blocks',
        description: 'Dynamic SVG controller with ports',
        color: '#f8fafc',
        borderColor: '#334155',
        // The part is previewed with its own SVG, exactly as its instances are drawn
        svgIcon: buildControllerSvgMarkup('expand'),
      },
      {
        id: '/meta/Sensor',
        name: 'Sensor',
        category: 'Blocks',
        description: 'Sensor block with output port',
        color: '#eff6ff',
        borderColor: '#2563eb',
      },
      {
        id: '/meta/Actuator',
        name: 'Actuator',
        category: 'Blocks',
        description: 'Actuator block with input port',
        color: '#f0fdf4',
        borderColor: '#16a34a',
      },
    ],
  },
  capabilities: {
    allowRotation: true,
    connectToConnection: true,
    allowDragCopy: true,
    editableTabs: false,
  },
};

// The MetaEditor flavor's default part-browser config already lists every meta concept,
// including library concepts under their fully qualified names.
const metaFlavorWithCreate: VisualizationFlavor = createMetaEditorFlavor();

const app = document.getElementById('gme-app') as GmeAppElement;
const canvas = document.getElementById('canvas') as GmeDiagramCanvasElement;
const canvasMeta = document.getElementById('canvas-meta') as GmeDiagramCanvasElement;
const editorsMainEl = document.getElementById('editors-main')!;
const paneSecondaryEl = document.getElementById('pane-secondary')!;
const splitViewBtn = document.getElementById('split-view-btn') as HTMLButtonElement;
const mainToolbarEl = document.getElementById('main-toolbar') as GmeToolbarElement;
const openToolbarBtn = document.getElementById('open-toolbar-btn') as HTMLButtonElement;
const createDockEl = document.getElementById('create-dock')!;
const partBrowserEl = document.getElementById('part-browser') as GmePartBrowserElement;
const propDockEl = document.getElementById('prop-dock')!;
const propEditorEl = document.getElementById('prop-editor') as GmePropertyEditorElement;
const pmDockEl = document.getElementById('pm-dock')!;
const projectManagerEl = document.getElementById('project-manager') as GmeProjectManagerElement;

// Give <gme-app> the client — all nested components (<gme-toolbar>, <gme-part-browser>,
// <gme-diagram-canvas>, <gme-property-editor>, <gme-object-browser>) auto-wire via Context Protocol!
app.client = client;
const toolbarRegistry = app.toolbarRegistry;

let selectedRouter = 'visibility';
let selectedDrag: NodeDragMode = 'live';
let selectedLayout = 'layered';
let showMetricsBadge = true;
let searchQuery = '';
let statusBadgeText = 'ready';

const getSelectedLayoutEngine = () => {
  if (selectedLayout === 'tree') return new TreeLayoutEngine();
  if (selectedLayout === 'grid') return new GridLayoutEngine();
  if (selectedLayout === 'force') return new ForceDirectedLayoutEngine();
  return new LayeredDagLayoutEngine();
};

const visualizer = new WebGMEVisualizer({
  client,
  flavor: modelFlavor,
  initialContext: { activeObjectId: '/m' },
  router: new OrthogonalVisibilityRouter(),
  layoutEngine: new LayeredDagLayoutEngine(),
  onRouteMetrics(m) {
    statusBadgeText = `${m.routerId} · ${m.edgeCount}e · ${m.durationMs.toFixed(1)}ms`;
    updateStatusHouse();
  },
  onLayoutMetrics(m) {
    statusBadgeText = `${m.layoutId} · ${m.nodeCount}n · ${m.durationMs.toFixed(1)}ms`;
    updateStatusHouse();
  },
});

const getActiveVisualizer = () => app.workspace.getActiveEditor()?.visualizer ?? visualizer;
const getActiveCanvas = () =>
  ((app.workspace.getActiveEditor()?.canvas as GmeDiagramCanvasElement | undefined) ?? canvas);

// Just attach the visualizer to the canvas — <gme-app> automatically registers it,
// wires the central toolbar, Part Browser, Property Editor, and Project Map!
canvas.attachVisualizer(visualizer);

const flavorSelectEl = document.getElementById('flavor-select') as HTMLSelectElement;
let partBrowserModeState: 'panel' | 'popup' = 'panel';

const switchFlavor = (value: 'model' | 'meta') => {
  flavorSelectEl.value = value;
  const activeViz = getActiveVisualizer();
  if (value === 'meta') {
    activeViz.setFlavor(metaFlavorWithCreate);
    activeViz.setContext({ activeObjectId: '', activeTabId: DEFAULT_META_SHEET_ID });
  } else {
    activeViz.setFlavor(modelFlavor);
    activeViz.setContext({ activeObjectId: '/m', activeTabId: null });
  }
  const activeEditorId = app.workspace.getState().activeEditorId;
  if (activeEditorId) app.workspace.setActiveEditor(activeEditorId);
};

// Handle Object Browser double-click navigation bubbling up to <gme-app>
app.onNavigate = (nodeId) => {
  if (nodeId === '' || nodeId.startsWith('/meta/')) {
    switchFlavor('meta');
  } else if (nodeId === '/m' || nodeId.startsWith('/m/')) {
    switchFlavor('model');
  }
};

// Reveal docked sidebars if a panel-mode component requests focus from <gme-app>
app.addEventListener('gme-panel-focus', (ev) => {
  const comp = (ev as CustomEvent<{ component?: string }>).detail?.component;
  if (comp === 'part-browser') createDockEl.classList.remove('popup-host');
  if (comp === 'property-editor') propDockEl.classList.remove('popup-host');
  if (comp === 'project-manager') pmDockEl.classList.remove('popup-host');
});

// Hidden global function houses contributing to <gme-app>'s isolated ToolbarRegistry
const navHouse = createGlobalFunctionHouse(
  toolbarRegistry,
  'global:navigation',
  [
    {
      id: 'global:create-popup',
      kind: 'button',
      label: 'Parts',
      group: 'navigation',
      title: 'Part Browser',
      onClick: () => {
        if (partBrowserModeState === 'popup') {
          void partBrowserEl.openPopup();
        } else {
          createDockEl.classList.toggle('popup-host');
        }
      },
    },
  ],
  { priority: 20 },
);

const buildRoutingItems = () => [
  {
    id: 'global:router',
    kind: 'dropdown' as const,
    label: 'Router',
    group: 'routing',
    value: selectedRouter,
    options: [
      { value: 'visibility', label: 'Visibility A*' },
      { value: 'ortho', label: 'Manhattan' },
      { value: 'bezier', label: 'Bezier' },
      { value: 'straight', label: 'Straight' },
    ],
    onChange: (val: string) => {
      selectedRouter = val;
      const v = getActiveVisualizer();
      if (val === 'straight') v.setRouter(new StraightRouter());
      else if (val === 'bezier') v.setRouter(new BezierRouter());
      else if (val === 'ortho') v.setRouter(new OrthogonalManhattanRouter());
      else v.setRouter(new OrthogonalVisibilityRouter());
      routingHouse.update(buildRoutingItems());
    },
  },
  {
    id: 'global:drag',
    kind: 'dropdown' as const,
    label: 'Drag',
    group: 'routing',
    value: selectedDrag,
    options: [
      { value: 'live', label: 'Live' },
      { value: 'ghost', label: 'Ghost Box' },
      { value: 'disabled', label: 'Disabled' },
    ],
    onChange: (val: string) => {
      selectedDrag = val as NodeDragMode;
      const v = getActiveVisualizer();
      v.setNodeDragMode(selectedDrag);
      getActiveCanvas().nodeDragMode = selectedDrag;
      routingHouse.update(buildRoutingItems());
    },
  },
  {
    id: 'global:layout',
    kind: 'dropdown' as const,
    label: 'Layout',
    group: 'routing',
    value: selectedLayout,
    options: [
      { value: 'layered', label: 'Layered DAG' },
      { value: 'tree', label: 'Tree' },
      { value: 'grid', label: 'Grid' },
      { value: 'force', label: 'Force' },
    ],
    onChange: (val: string) => {
      selectedLayout = val;
      getActiveVisualizer().setLayoutEngine(getSelectedLayoutEngine());
      routingHouse.update(buildRoutingItems());
    },
  },
  {
    id: 'global:apply-layout',
    kind: 'button' as const,
    label: 'Apply Layout',
    group: 'routing',
    onClick: () => {
      const v = getActiveVisualizer();
      v.setLayoutEngine(getSelectedLayoutEngine());
      void v.applyLayout({ persist: true });
    },
  },
];
const routingHouse = createGlobalFunctionHouse(toolbarRegistry, 'global:routing', buildRoutingItems(), {
  priority: 30,
});

const searchHouse = createGlobalFunctionHouse(
  toolbarRegistry,
  'global:search',
  [
    {
      id: 'global:search-nodes',
      kind: 'search',
      group: 'search',
      placeholder: 'Search nodes...',
      value: searchQuery,
      onInput: (val: string) => {
        searchQuery = val;
        getActiveVisualizer().search(val);
      },
    },
  ],
  { priority: 40 },
);

const pluginRunnerEl = document.getElementById('plugin-runner') as GmePluginRunnerElement;
client.setRegistry('/m', 'validPlugins', 'ModelValidator StatsReporter');
client.setRegistry('/meta/Processor', 'validPlugins', 'ModelValidator CodeGenerator');
pluginRunnerEl.service = new InMemoryPluginService([
  {
    metadata: {
      id: 'ModelValidator',
      name: 'Model Validator',
      version: '1.0.0',
      description: 'Checks diagram topology, naming, and connections on the target node.',
      configStructure: [
        { name: 'strict', displayName: 'Strict naming', valueType: 'boolean', value: true },
        { name: 'maxDepth', displayName: 'Max depth', valueType: 'integer', value: 5, minValue: 1, maxValue: 20 },
      ],
    },
    run: (req) => {
      const v = getActiveVisualizer();
      return {
        success: true,
        messages: [
          {
            severity: 'info',
            message: `Validated ${req.activeNodeId || 'ROOT'} (${v.engine.getNodes().length} nodes, ${v.engine.getEdges().length} edges, strict=${String(req.pluginConfig?.['strict'] ?? true)})`,
            activeNode: { id: req.activeNodeId, name: String(client.getNode(req.activeNodeId)?.getAttribute('name') ?? req.activeNodeId) },
          },
        ],
      };
    },
  },
  {
    metadata: {
      id: 'CodeGenerator',
      name: 'Code Generator',
      version: '2.1.0',
      description: 'Generates target source artifact from the selected block or model.',
      configStructure: [
        { name: 'language', displayName: 'Target Language', valueType: 'string', value: 'TypeScript', valueItems: ['TypeScript', 'Rust', 'C++'] },
        { name: 'emitTests', displayName: 'Emit unit tests', valueType: 'boolean', value: false },
      ],
    },
    run: (req) => ({
      success: true,
      messages: [
        {
          severity: 'info',
          message: `Generated ${String(req.pluginConfig?.['language'] ?? 'TypeScript')} bundle for ${req.activeNodeId || 'ROOT'}`,
          activeNode: { id: req.activeNodeId },
        },
      ],
      artifacts: ['demo_artifact_hash_0123456789abcdef'],
    }),
  },
  {
    metadata: {
      id: 'StatsReporter',
      name: 'Stats Reporter',
      version: '1.0.0',
      description: 'Summarizes active editor & selection metrics.',
    },
    run: (req) => ({
      success: true,
      messages: [
        {
          severity: 'info',
          message: `Target ${req.activeNodeId || 'ROOT'} · selection: ${req.activeSelection.length} item(s)`,
        },
      ],
    }),
  },
]);

const selectionHouse = createGlobalFunctionHouse(
  toolbarRegistry,
  'global:selection',
  [
    {
      id: 'global:delete-selected',
      kind: 'button',
      label: 'Delete Selected',
      variant: 'danger',
      group: 'actions',
      title: 'Delete selected nodes/edges (Del)',
      onClick: () => {
        const v = getActiveVisualizer();
        const sel = v.engine.getSelection();
        if (sel.nodeIds.length === 0 && sel.edgeIds.length === 0) return;
        v.engine.dispatchIntent({
          type: 'deleteSelection',
          nodeIds: [...sel.nodeIds],
          edgeIds: [...sel.edgeIds],
        });
        v.engine.setSelection([], []);
      },
    },
    {
      id: 'global:export-svg',
      kind: 'button',
      label: 'Export SVG',
      group: 'actions',
      onClick: () => {
        const svgStr = getActiveCanvas().exportSvg({ title: 'webgme-viz-diagram' });
        const blob = new Blob([svgStr], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'webgme-diagram.svg';
        a.click();
        URL.revokeObjectURL(url);
      },
    },
  ],
  { priority: 60 },
);

const buildStatusItems = () => [
  {
    id: 'global:metrics-toggle',
    kind: 'switch' as const,
    label: 'Metrics',
    group: 'status',
    checked: showMetricsBadge,
    onChange: (checked: boolean) => {
      showMetricsBadge = checked;
      app.toolbarConfig = {
        hiddenIds: showMetricsBadge ? [] : ['global:metrics-badge'],
      };
      updateStatusHouse();
    },
  },
  {
    id: 'global:metrics-badge',
    kind: 'badge' as const,
    text: statusBadgeText,
    tone: 'info' as const,
    group: 'status',
    align: 'end' as const,
  },
];
const statusHouse = createGlobalFunctionHouse(toolbarRegistry, 'global:status', buildStatusItems(), {
  priority: 70,
});
function updateStatusHouse(): void {
  statusHouse.update(buildStatusItems());
}

// Keep references live
void navHouse;
void searchHouse;
void selectionHouse;

visualizer.start();

// ---- Split View (2 concurrent editors inside one <gme-app>) ----
let metaVisualizer: WebGMEVisualizer | null = null;
let splitEnabled = false;
splitViewBtn.addEventListener('click', () => {
  splitEnabled = !splitEnabled;
  editorsMainEl.classList.toggle('split', splitEnabled);
  paneSecondaryEl.classList.toggle('hidden', !splitEnabled);
  splitViewBtn.textContent = splitEnabled ? 'Single View (1 Editor)' : 'Split View (2 Editors)';

  if (splitEnabled) {
    // Ensure primary shows ModelEditor and secondary shows MetaEditor side-by-side
    visualizer.setFlavor(modelFlavor);
    visualizer.setContext({ activeObjectId: '/m', activeTabId: null });
    flavorSelectEl.value = 'model';
    if (!metaVisualizer) {
      metaVisualizer = new WebGMEVisualizer({
        client,
        flavor: metaFlavorWithCreate,
        initialContext: { activeObjectId: '', activeTabId: DEFAULT_META_SHEET_ID },
        router: new OrthogonalVisibilityRouter(),
        layoutEngine: new LayeredDagLayoutEngine(),
        onRouteMetrics(m) {
          statusBadgeText = `meta · ${m.routerId} · ${m.edgeCount}e · ${m.durationMs.toFixed(1)}ms`;
          updateStatusHouse();
        },
      });
      canvasMeta.attachVisualizer(metaVisualizer);
      metaVisualizer.start();
    }
    app.workspace.setActiveEditor('canvas');
  } else {
    app.workspace.setActiveEditor('canvas');
  }
});

// ---- Wire Component Placement Mode Selectors ----

flavorSelectEl.addEventListener('change', () => {
  switchFlavor(flavorSelectEl.value === 'meta' ? 'meta' : 'model');
});

// Toolbar Inplace vs Popup
document.getElementById('toolbar-mode-select')!.addEventListener('change', (ev) => {
  const mode = (ev.target as HTMLSelectElement).value === 'popup' ? 'popup' : 'inplace';
  mainToolbarEl.mode = mode;
  openToolbarBtn.classList.toggle('hidden', mode !== 'popup');
});
openToolbarBtn.addEventListener('click', () => mainToolbarEl.toggle());

// Part Browser Docked Panel vs Popup
const applyCreateMode = (mode: 'panel' | 'popup') => {
  partBrowserModeState = mode;
  partBrowserEl.mode = mode;
  createDockEl.classList.toggle('popup-host', mode === 'popup');
};
applyCreateMode('panel');
document.getElementById('create-mode-select')!.addEventListener('change', (ev) => {
  applyCreateMode((ev.target as HTMLSelectElement).value === 'popup' ? 'popup' : 'panel');
});

// Property Editor Popup vs Docked Panel
const applyPropertyEditorMode = (mode: 'popup' | 'panel') => {
  propEditorEl.mode = mode;
  propDockEl.classList.toggle('popup-host', mode === 'popup');
};
applyPropertyEditorMode('popup');
document.getElementById('prop-mode-select')!.addEventListener('change', (ev) => {
  applyPropertyEditorMode((ev.target as HTMLSelectElement).value === 'panel' ? 'panel' : 'popup');
});

// Dynamic SVG Demo Controls
document.getElementById('load-slider')!.addEventListener('input', (ev) => {
  client.setControllerLoad(Number((ev.target as HTMLInputElement).value));
});
document.getElementById('overflow-select')!.addEventListener('change', (ev) => {
  client.setOverflowPolicy((ev.target as HTMLSelectElement).value as PortOverflowPolicy);
});
document.getElementById('add-port-btn')!.addEventListener('click', () => {
  client.addDynamicOutputPort();
});

// ---- Project Manager (projects, seeds, branches, tags, history graph, merge) ----
// The mock client has no storage API, so the demo backs <gme-project-manager> with an
// in-memory service. Against a live webgme-engine server the component adapts the
// workspace client automatically (createClientProjectService) and needs no service.
const projectService = new InMemoryProjectService({
  userId: 'demo',
  orgs: ['acme'],
  seeds: ['EmptyProject', 'SignalFlowSystem'],
  projects: [
    {
      name: 'ControlSystem',
      info: { kind: 'ControlSystem', description: 'Playground model (Sensor → Controller → Motor)' },
      commits: [
        { message: 'Initial commit', user: 'demo' },
        { message: 'Add TempSensor and Motor', user: 'demo' },
        { message: 'Add Controller with dynamic ports', user: 'alice' },
        { message: 'Wire temp_bus and pwm signals', user: 'demo' },
        { message: 'Tune controller gain', user: 'bob' },
      ],
      branches: [
        {
          name: 'dev',
          fromIndex: 2,
          commits: [
            { message: 'Experiment: PID control law', user: 'alice' },
            { message: 'Raise controller load threshold', user: 'alice' },
          ],
        },
        { name: 'feature_ports', fromIndex: 3, commits: [{ message: 'Add CLK fixed port', user: 'bob' }] },
      ],
      tags: [
        { name: 'v1_0', index: 1 },
        { name: 'v1_1', index: 3 },
      ],
    },
    {
      name: 'MetaLibrary',
      info: { kind: 'Library', description: 'Reusable FCO / Component / Port meta types' },
      commits: [{ message: 'Initial meta' }, { message: 'Add Signal connection type' }],
    },
    {
      owner: 'acme',
      name: 'SharedPlant',
      rights: { write: false, delete: false },
      info: { kind: 'Plant', description: 'Read-only project shared by the acme organization' },
      commits: [{ message: 'Plant model', user: 'acme_admin' }],
    },
  ],
  mergeConflicts: (_projectId, mine) =>
    mine === 'dev'
      ? [
          {
            theirs: { path: '/m/proc/attr/load', value: 62 },
            mine: { path: '/m/proc/attr/load', value: 85 },
            other: { path: '/m/proc/attr/load', value: 50 },
            selected: 'theirs',
            originalNodePath: '/m/proc',
          },
          {
            theirs: { path: '/m/act/attr/name', value: 'Motor' },
            mine: { path: '/m/act/attr/name', value: 'ServoMotor' },
            selected: 'theirs',
            originalNodePath: '/m/act',
          },
        ]
      : [],
});

void projectService.selectProject('demo+ControlSystem', 'master').then(() => {
  projectManagerEl.service = projectService;
});

// Opening a commit (or a read-only project) makes every editor read-only, like classic WebGME.
app.addEventListener('gme-project-open', (ev) => {
  const detail = (ev as CustomEvent<{ readOnly: boolean; branchName: string | null; commitHash: string | null }>).detail;
  client.commitReadOnly = detail.readOnly;
  statusBadgeText = detail.branchName
    ? `branch ${detail.branchName}`
    : `viewing ${detail.commitHash?.slice(1, 8) ?? ''} (read-only)`;
  updateStatusHouse();
  client.notifyAll();
});

const applyProjectManagerMode = (mode: 'popup' | 'panel') => {
  projectManagerEl.mode = mode;
  pmDockEl.classList.toggle('popup-host', mode === 'popup');
};
applyProjectManagerMode('popup');
document.getElementById('pm-mode-select')!.addEventListener('change', (ev) => {
  applyProjectManagerMode((ev.target as HTMLSelectElement).value === 'panel' ? 'panel' : 'popup');
});

let remoteCommitSeq = 1;
document.getElementById('remote-commit-btn')!.addEventListener('click', () => {
  const session = projectService.getSession();
  if (!session.projectId || !session.branchName) return;
  projectService.commit(session.projectId, session.branchName, `Remote change #${remoteCommitSeq++}`, 'bob');
});

// ---- Library Manager (libraries of the open project, read-only metamodel viewer) ----
// The mock client implements the classic library API, so <gme-library-manager> adapts it
// automatically through <gme-app>. The server-project source lists the demo projects.
const libraryManagerEl = document.getElementById('library-manager') as GmeLibraryManagerElement;
libraryManagerEl.service = createClientLibraryService(client, {
  seeds: ['SignalFlowSystem', 'PlantSeed'],
  listSourceProjects: async () =>
    (await projectService.listProjects()).map((p) => ({ id: p.id, branches: p.branches })),
});

// "Origin" on a library opens its source project's history in the Project Manager.
app.addEventListener('gme-library-follow', (ev) => {
  const origin = (ev as CustomEvent<{ origin: { projectId?: string } }>).detail.origin;
  if (!origin.projectId) return;
  libraryManagerEl.close();
  projectManagerEl.controller.focusProject(origin.projectId);
  projectManagerEl.openPopup('history');
});

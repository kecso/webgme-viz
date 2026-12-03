import { describe, expect, it, vi } from 'vitest';
import {
  TERRITORY_EVENT_COMPLETE,
  TERRITORY_EVENT_LOAD,
  WebGMEVisualizer,
  type CreateNodeParams,
  type GmeClientLike,
  type GmeNodeLike,
  type TerritoryEvent,
  type TerritoryPatterns,
} from '@webgme-viz/visualizer';
import { createDefaultShapeResolver } from '@webgme-viz/svg-shapes';
import { ALL_ASPECT_ID, ContainmentScope, createModelEditorFlavor } from '../src/index.js';

interface MutableNodeData {
  id: string;
  parentId: string | null;
  baseId?: string | null;
  children: string[];
  attrs: Record<string, unknown>;
  registry: Record<string, unknown>;
  pointers: Record<string, string | null>;
  sets: Record<string, string[]>;
  memberRegistries: Record<string, Record<string, Record<string, unknown>>>;
  validAspects?: string[];
  validChildrenTypes?: string[];
  isConnection?: boolean;
  isAbstract?: boolean;
  isLibraryRoot?: boolean;
  isLibraryElement?: boolean;
  types?: string[];
}

class InMemoryGmeClient implements GmeClientLike {
  public nodes = new Map<string, MutableNodeData>();
  public validConnTypes = new Map<string, string[]>();
  public transactions: string[] = [];
  public projectReadOnly = false;
  public commitReadOnly = false;
  public useSingleDelete = false;
  private callbacks = new Map<string, (events: TerritoryEvent[]) => void>();
  private nextId = 1;
  private createdSeq = 1;

  put(data: Partial<MutableNodeData> & { id: string }): MutableNodeData {
    const full: MutableNodeData = {
      id: data.id,
      parentId: data.parentId ?? null,
      baseId: data.baseId ?? null,
      children: data.children ?? [],
      attrs: data.attrs ?? { name: data.id.split('/').pop() ?? data.id },
      registry: data.registry ?? {},
      pointers: data.pointers ?? {},
      sets: data.sets ?? {},
      memberRegistries: data.memberRegistries ?? {},
      validAspects: data.validAspects,
      validChildrenTypes: data.validChildrenTypes,
      isConnection: data.isConnection,
      isAbstract: data.isAbstract,
      isLibraryRoot: data.isLibraryRoot,
      isLibraryElement: data.isLibraryElement,
      types: data.types,
    };
    this.nodes.set(full.id, full);
    return full;
  }

  private wrap(d: MutableNodeData): GmeNodeLike {
    return {
      getId: () => d.id,
      getParentId: () => d.parentId,
      getBaseId: () => d.baseId ?? null,
      getChildrenIds: () => d.children,
      getAttribute: (k) => d.attrs[k],
      getAttributeNames: () => Object.keys(d.attrs),
      getRegistry: (k) => d.registry[k],
      getRegistryNames: () => Object.keys(d.registry),
      getPointerId: (k) => d.pointers[k] ?? null,
      getPointerNames: () => Object.keys(d.pointers),
      getSetNames: () => Object.keys(d.sets),
      getMemberIds: (setName) => d.sets[setName] ?? [],
      getMemberRegistry: (setName, memberId, regName) =>
        d.memberRegistries[setName]?.[memberId]?.[regName],
      getValidAspectNames: () => d.validAspects ?? [],
      getValidChildrenTypes: () => d.validChildrenTypes ?? [],
      isConnection: () => Boolean(d.isConnection),
      isAbstract: () => Boolean(d.isAbstract),
      isLibraryRoot: () => Boolean(d.isLibraryRoot),
      isLibraryElement: () => Boolean(d.isLibraryElement),
      isTypeOf: (metaId) => Boolean(d.types?.includes(metaId) || d.baseId === metaId),
    };
  }

  addUI(_ctx: unknown, cb: (events: TerritoryEvent[]) => void): string {
    const id = `t_${this.nextId++}`;
    this.callbacks.set(id, cb);
    return id;
  }

  removeUI(territoryId: string): void {
    this.callbacks.delete(territoryId);
  }

  updateTerritory(territoryId: string, patterns: TerritoryPatterns): void {
    const cb = this.callbacks.get(territoryId);
    if (!cb) return;
    const events: TerritoryEvent[] = [];
    const seen = new Set<string>();
    const loadTree = (id: string, depth: number) => {
      const node = this.nodes.get(id);
      if (!node || seen.has(id)) return;
      seen.add(id);
      events.push({ eid: id, etype: TERRITORY_EVENT_LOAD });
      if (depth > 0) {
        for (const cid of node.children) loadTree(cid, depth - 1);
      }
    };
    for (const [id, rule] of Object.entries(patterns)) {
      loadTree(id, rule.children ?? 0);
    }
    events.push({ eid: null, etype: TERRITORY_EVENT_COMPLETE });
    cb(events);
  }

  getNode(nodeId: string): GmeNodeLike | null {
    const d = this.nodes.get(nodeId);
    return d ? this.wrap(d) : null;
  }

  getAspectTerritoryPattern(nodeId: string, aspectName: string) {
    return { children: 1, aspect: aspectName, root: nodeId };
  }

  isProjectReadOnly(): boolean {
    return this.projectReadOnly;
  }

  isCommitReadOnly(): boolean {
    return this.commitReadOnly;
  }

  startTransaction(msg = ''): void {
    this.transactions.push(`start:${msg}`);
  }

  completeTransaction(msg = ''): void {
    this.transactions.push(`end:${msg}`);
  }

  setAttribute(nodeId: string, name: string, value: unknown): void {
    const d = this.nodes.get(nodeId);
    if (d) d.attrs[name] = value;
  }

  setRegistry(nodeId: string, name: string, value: unknown): void {
    const d = this.nodes.get(nodeId);
    if (d) d.registry[name] = value;
  }

  setMemberRegistry(
    nodeId: string,
    memberId: string,
    setName: string,
    regName: string,
    value: unknown,
  ): void {
    const d = this.nodes.get(nodeId);
    if (!d) return;
    d.memberRegistries[setName] ??= {};
    d.memberRegistries[setName]![memberId] ??= {};
    d.memberRegistries[setName]![memberId]![regName] = value;
  }

  setPointer(nodeId: string, name: string, targetId: string): void {
    const d = this.nodes.get(nodeId);
    if (d) d.pointers[name] = targetId;
  }

  addMember(nodeId: string, memberId: string, setName: string): void {
    const d = this.nodes.get(nodeId);
    if (!d) return;
    d.sets[setName] ??= [];
    if (!d.sets[setName]!.includes(memberId)) d.sets[setName]!.push(memberId);
  }

  createNode(params: CreateNodeParams): string {
    const newId = `${params.parentId}/new_${this.createdSeq++}`;
    this.put({
      id: newId,
      parentId: params.parentId,
      baseId: params.baseId,
      registry: params.position ? { position: params.position } : {},
    });
    const parent = this.nodes.get(params.parentId);
    parent?.children.push(newId);
    return newId;
  }

  deleteNode(nodeId: string): void {
    const node = this.nodes.get(nodeId);
    if (node?.parentId) {
      const p = this.nodes.get(node.parentId);
      if (p) p.children = p.children.filter((c) => c !== nodeId);
    }
    this.nodes.delete(nodeId);
  }

  deleteNodes = (nodeIds: string[]): void => {
    for (const id of nodeIds) this.deleteNode(id);
  };

  copyMoreNodes(params: { parentId: string } & Record<string, unknown>): Record<string, string> {
    const result: Record<string, string> = {};
    const { parentId, ...sources } = params;
    for (const [srcId, cfg] of Object.entries(sources)) {
      const orig = this.nodes.get(srcId);
      const copyId = `${parentId}/copy_${this.createdSeq++}`;
      const pos = ((cfg as { registry?: { position?: { x: number; y: number } } })?.registry?.position) ?? {
        x: 0,
        y: 0,
      };
      this.put({
        id: copyId,
        parentId,
        baseId: orig?.baseId ?? srcId,
        attrs: { ...(orig?.attrs ?? { name: 'Copy' }) },
        registry: { ...(orig?.registry ?? {}), position: pos },
      });
      this.nodes.get(parentId)?.children.push(copyId);
      result[srcId] = copyId;
    }
    return result;
  }

  moveMoreNodes(params: { parentId: string } & Record<string, unknown>): Record<string, string> {
    const result: Record<string, string> = {};
    const { parentId, ...sources } = params;
    for (const [srcId, cfg] of Object.entries(sources)) {
      const node = this.nodes.get(srcId);
      if (node) {
        node.parentId = parentId;
        const pos = (cfg as { registry?: { position?: { x: number; y: number } } })?.registry?.position;
        if (pos) node.registry['position'] = pos;
        result[srcId] = srcId;
      }
    }
    return result;
  }

  getValidConnectionTypes(srcId: string, dstId: string): string[] {
    return this.validConnTypes.get(`${srcId}->${dstId}`) ?? [];
  }
}

function seedRichModel(client: InMemoryGmeClient) {
  client.put({ id: '/meta/Block', attrs: { name: 'Block' } });
  client.put({ id: '/meta/Port', attrs: { name: 'OutputPort' } });
  client.put({ id: '/meta/InPort', attrs: { name: 'InputPort' } });
  client.put({ id: '/meta/Signal', attrs: { name: 'Signal' }, isConnection: true });
  client.put({ id: '/meta/NoteLink', attrs: { name: 'NoteLink' }, isConnection: true });

  client.put({
    id: '/sys',
    attrs: { name: 'ControlSystem' },
    children: ['/sys/a', '/sys/b', '/sys/c1', '/sys/c2', '/sys/dangling'],
    validAspects: ['Electrical', 'Thermal'],
    validChildrenTypes: ['/meta/Block'],
    sets: { Electrical: ['/sys/a', '/sys/b'] },
    memberRegistries: {
      Electrical: { '/sys/a': { position: { x: 42, y: 84 } } },
    },
  });

  client.put({
    id: '/sys/a',
    parentId: '/sys',
    baseId: '/meta/Block',
    attrs: { name: 'Sensor', rate: 50 },
    registry: {
      position: { x: 100, y: 120 },
      DisplayFormat: '$name ($rate Hz)',
      color: '#eff6ff',
      borderColor: '#2563eb',
      rotation: 0,
      isReplaceable: false,
      PortLayoutRules: {
        areas: [{ area: 'outputs', match: { metaType: 'OutputPort' }, sortBy: 'name' }],
      },
    },
    pointers: { ref: null, base: '/meta/Block' },
    sets: { group: [] },
    children: ['/sys/a/p_out', '/sys/a/not_port'],
  });

  client.put({
    id: '/sys/a/p_out',
    parentId: '/sys/a',
    baseId: '/meta/Port',
    attrs: { name: 'out0' },
    registry: { isPort: true, PortOrientation: 'E', position: { x: 400, y: 20 } },
  });

  // Non-port child inside /sys/a should be ignored as a port
  client.put({
    id: '/sys/a/not_port',
    parentId: '/sys/a',
    baseId: '/meta/Block',
    attrs: { name: 'InnerSubBlock' },
  });

  client.put({
    id: '/sys/b',
    parentId: '/sys',
    baseId: '/meta/Block',
    attrs: { name: 'Actuator' },
    registry: {
      position: { x: 400, y: 120 },
      isAbstract: true,
      SVGIcon:
        '<svg viewBox="0 0 120 60" width="120" height="60" xmlns="http://www.w3.org/2000/svg">' +
        '<rect x="0" y="0" width="120" height="60" />' +
        '<line data-gme-port-area="inputs" data-gme-port-dir="W" data-gme-port-overflow="cluster" data-gme-port-min-spacing="40" x1="0" y1="10" x2="0" y2="50" />' +
        '</svg>',
    },
    children: ['/sys/b/p_in1', '/sys/b/p_in2', '/sys/b/p_in3'],
  });

  client.put({
    id: '/sys/b/p_in1',
    parentId: '/sys/b',
    baseId: '/meta/InPort',
    attrs: { name: 'in1' },
    registry: { isPort: true, PortArea: 'inputs' },
  });
  client.put({
    id: '/sys/b/p_in2',
    parentId: '/sys/b',
    baseId: '/meta/InPort',
    attrs: { name: 'in2' },
    registry: { isPort: true, PortArea: 'inputs' },
  });
  client.put({
    id: '/sys/b/p_in3',
    parentId: '/sys/b',
    baseId: '/meta/InPort',
    attrs: { name: 'in3' },
    registry: { isPort: true, PortArea: 'inputs' },
  });

  // Regular connection: /sys/a/p_out -> /sys/b/p_in1 with custom waypoints
  client.put({
    id: '/sys/c1',
    parentId: '/sys',
    baseId: '/meta/Signal',
    isConnection: true,
    attrs: { name: 'sig1', srcText: '1', dstText: '1' },
    pointers: { src: '/sys/a/p_out', dst: '/sys/b/p_in1' },
    registry: {
      lineStyle: {
        color: '#2563eb',
        width: 2,
        type: 'orthogonal',
        customPoints: [[250, 150], { x: 300, y: 150 }],
      },
    },
  });

  // Connection-to-connection edge: /sys/a -> /sys/c1
  client.put({
    id: '/sys/c2',
    parentId: '/sys',
    baseId: '/meta/NoteLink',
    isConnection: true,
    attrs: { name: 'tap' },
    pointers: { src: '/sys/a', dst: '/sys/c1' },
    registry: {
      LINE_CUSTOM_POINTS: [[200, 200]],
    },
  });

  // Dangling connection pointing outside loaded container (should be skipped safely)
  client.put({
    id: '/sys/dangling',
    parentId: '/sys',
    baseId: '/meta/Signal',
    isConnection: true,
    pointers: { src: '/sys/a', dst: '/outside/node' },
  });

  client.validConnTypes.set('/sys/a/p_out->/sys/b/p_in1', ['/meta/Signal', '/meta/NoteLink']);
  client.validConnTypes.set('/sys/a/p_out->/sys/b', ['/meta/NoteLink']);
}

describe('@webgme-viz/flavor-model: ContainmentScope & ModelEditorFlavor', () => {
  it('resolves 1-stage containment & aspect patterns and projects nodes, SVG ports, connections, connection-to-connection junctions, and Aspect tabs', () => {
    const client = new InMemoryGmeClient();
    seedRichModel(client);

    const flavor = createModelEditorFlavor();
    expect(flavor.id).toBe('model-editor');
    expect(flavor.capabilities.connectToConnection).toBe(true);

    // Null activeObject -> empty patterns & empty scene
    expect(flavor.scope.resolvePatterns({ activeObjectId: null, activeTabId: null }, client)).toEqual({});
    expect(
      flavor.scope.project({ activeObjectId: null, activeTabId: null }, client, new Set()).nodes,
    ).toEqual([]);
    expect(
      flavor.scope.project({ activeObjectId: '/missing', activeTabId: null }, client, new Set()).nodes,
    ).toEqual([]);

    // Default containment pattern uses children: 2
    expect(
      flavor.scope.resolvePatterns({ activeObjectId: '/sys', activeTabId: ALL_ASPECT_ID }, client),
    ).toEqual({ '/sys': { children: 2 } });

    // Aspect pattern merges getAspectTerritoryPattern with children >= 2
    const aspectPattern = flavor.scope.resolvePatterns(
      { activeObjectId: '/sys', activeTabId: 'Electrical' },
      client,
    );
    expect(aspectPattern['/sys']?.children).toBe(2);
    expect(aspectPattern['/sys']?.['aspect']).toBe('Electrical');

    const loaded = new Set([
      '/sys',
      '/sys/a',
      '/sys/a/p_out',
      '/sys/a/not_port',
      '/sys/b',
      '/sys/b/p_in1',
      '/sys/b/p_in2',
      '/sys/b/p_in3',
      '/sys/c1',
      '/sys/c2',
      '/sys/dangling',
    ]);

    const proj = flavor.scope.project(
      { activeObjectId: '/sys', activeTabId: ALL_ASPECT_ID },
      client,
      loaded,
    );

    expect(proj.readOnly).toBe(false);
    expect(proj.tabs?.map((t) => t.id)).toEqual(['All', 'Electrical', 'Thermal']);

    // /sys/a, /sys/b, PLUS virtual midpoint junction for /sys/c1 (connection-to-connection target!)
    expect(proj.nodes.map((n) => n.id)).toEqual(['/sys/a', '/sys/b', '/sys/c1']);
    const sensor = proj.nodes.find((n) => n.id === '/sys/a')!;
    expect(sensor.displayName).toBe('Sensor (50 Hz)');
    expect(sensor.ports.map((p) => p.id)).toEqual(['/sys/a/p_out']);

    // /sys/b has cluster overflow badge from its SVG area
    const actuator = proj.nodes.find((n) => n.id === '/sys/b')!;
    expect(actuator.isAbstract).toBe(true);
    expect(actuator.ports.length).toBe(1);
    expect((actuator.data?.['portOverflowBadges'] as Array<{ count: number }>)?.[0]?.count).toBe(2);

    // Virtual junction node for /sys/c1
    const junction = proj.nodes.find((n) => n.id === '/sys/c1')!;
    expect(junction.data?.['virtualConnectionJunction']).toBe(true);

    // Edges: /sys/c1 and /sys/c2 (dangling excluded)
    expect(proj.edges.map((e) => e.id)).toEqual(['/sys/c1', '/sys/c2']);
    const c1 = proj.edges.find((e) => e.id === '/sys/c1')!;
    expect(c1.src).toEqual({ nodeId: '/sys/a', portId: '/sys/a/p_out' });
    expect(c1.dst).toEqual({ nodeId: '/sys/b', portId: '/sys/b/p_in1' });
    expect(c1.waypoints).toEqual([
      { x: 250, y: 150 },
      { x: 300, y: 150 },
    ]);
    expect(c1.labels?.name).toBe('sig1');
    expect(c1.labels?.srcText).toBe('1');
    expect(c1.labels?.dstText).toBe('1');

    const c2 = proj.edges.find((e) => e.id === '/sys/c2')!;
    expect(c2.dst).toEqual({ nodeId: '/sys/c1' });
    expect(c2.waypoints).toEqual([{ x: 200, y: 200 }]);

    // Aspect projection uses aspect member position for /sys/a
    const aspectProj = flavor.scope.project(
      { activeObjectId: '/sys', activeTabId: 'Electrical' },
      client,
      loaded,
    );
    expect(aspectProj.activeTabId).toBe('Electrical');
    expect(aspectProj.nodes.find((n) => n.id === '/sys/a')?.x).toBe(42);
    expect(aspectProj.nodes.find((n) => n.id === '/sys/a')?.y).toBe(84);

    // Thermal aspect has no members -> filters out boxes
    const emptyAspect = flavor.scope.project(
      { activeObjectId: '/sys', activeTabId: 'Thermal' },
      client,
      loaded,
    );
    expect(emptyAspect.nodes.length).toBe(0);
  });

  it('applies all canvas intents atomically inside WebGME transactions and respects read-only state', () => {
    const client = new InMemoryGmeClient();
    seedRichModel(client);
    const opened: string[] = [];
    const customActions: string[] = [];

    const scope = new ContainmentScope({
      onOpenNode: (id) => opened.push(id),
      onNodeAction: (id, action) => customActions.push(`${id}:${action}`),
    });
    const ctx = { activeObjectId: '/sys', activeTabId: ALL_ASPECT_ID };

    // openNode & selectTab
    scope.applyIntent({ type: 'openNode', nodeId: '/sys/a' }, ctx, client);
    scope.applyIntent({ type: 'selectTab', tabId: 'Electrical' }, ctx, client);
    expect(opened).toEqual(['/sys/a']);

    // moveNodes (default vs aspect)
    scope.applyIntent({ type: 'moveNodes', moves: [] }, ctx, client);
    scope.applyIntent({ type: 'moveNodes', moves: [{ id: '/sys/a', x: 111.4, y: 222.6 }] }, ctx, client);
    expect(client.nodes.get('/sys/a')?.registry['position']).toEqual({ x: 111, y: 223 });

    scope.applyIntent(
      { type: 'moveNodes', moves: [{ id: '/sys/a', x: 15, y: 25 }] },
      { activeObjectId: '/sys', activeTabId: 'Electrical' },
      client,
    );
    expect(client.nodes.get('/sys')?.memberRegistries['Electrical']?.['/sys/a']?.['position']).toEqual({
      x: 15,
      y: 25,
    });

    // rotateNodes
    scope.applyIntent({ type: 'rotateNodes', ids: ['/sys/a'], deltaDeg: 90 }, ctx, client);
    expect(client.nodes.get('/sys/a')?.registry['rotation']).toBe(90);
    scope.applyIntent({ type: 'rotateNodes', ids: ['/sys/a'], deltaDeg: -180 }, ctx, client);
    expect(client.nodes.get('/sys/a')?.registry['rotation']).toBe(270);

    // createEdge (explicit type + inferred first valid type)
    scope.applyIntent(
      {
        type: 'createEdge',
        src: { nodeId: '/sys/a', portId: '/sys/a/p_out' },
        dst: { nodeId: '/sys/b', portId: '/sys/b/p_in1' },
      },
      ctx,
      client,
    );
    const createdId = client.nodes.get('/sys')!.children.find((id) => id.includes('new_'))!;
    expect(client.nodes.get(createdId)?.pointers).toEqual({
      src: '/sys/a/p_out',
      dst: '/sys/b/p_in1',
    });

    // reconnectEdge
    scope.applyIntent(
      { type: 'reconnectEdge', edgeId: createdId, end: 'dst', newEndpoint: { nodeId: '/sys/b' } },
      ctx,
      client,
    );
    expect(client.nodes.get(createdId)?.pointers['dst']).toBe('/sys/b');

    // updateWaypoints
    scope.applyIntent(
      { type: 'updateWaypoints', edgeId: '/sys/c1', waypoints: [{ x: 10.2, y: 20.8 }] },
      ctx,
      client,
    );
    expect((client.nodes.get('/sys/c1')?.registry['lineStyle'] as { customPoints: number[][] }).customPoints).toEqual([
      [10, 21],
    ]);

    // editNodeLabel & editEdgeLabel
    scope.applyIntent({ type: 'editNodeLabel', nodeId: '/sys/a', newValue: 'RenamedSensor' }, ctx, client);
    expect(client.nodes.get('/sys/a')?.attrs['name']).toBe('RenamedSensor');
    scope.applyIntent(
      { type: 'editEdgeLabel', edgeId: '/sys/c1', field: 'name', newValue: 'renamed_sig' },
      ctx,
      client,
    );
    expect(client.nodes.get('/sys/c1')?.attrs['name']).toBe('renamed_sig');

    // nodeAction: built-in toggle-replaceable + custom hook
    scope.applyIntent({ type: 'nodeAction', nodeId: '/sys/a', action: 'toggle-replaceable' }, ctx, client);
    expect(client.nodes.get('/sys/a')?.registry['isReplaceable']).toBe(true);
    scope.applyIntent({ type: 'nodeAction', nodeId: '/sys/a', action: 'inspect' }, ctx, client);
    expect(customActions).toEqual(['/sys/a:inspect']);

    // deleteSelection (batch deleteNodes + fallback deleteNode)
    scope.applyIntent({ type: 'deleteSelection', nodeIds: [], edgeIds: [createdId] }, ctx, client);
    expect(client.nodes.has(createdId)).toBe(false);

    // Fallback when deleteNodes is absent
    const fallbackClient = Object.assign(Object.create(Object.getPrototypeOf(client)), client);
    fallbackClient.deleteNodes = undefined;
    scope.applyIntent({ type: 'deleteSelection', nodeIds: [], edgeIds: ['/sys/c2'] }, ctx, fallbackClient);
    expect(client.nodes.has('/sys/c2')).toBe(false);

    // Read-only blocks mutations cleanly
    client.projectReadOnly = true;
    scope.applyIntent({ type: 'editNodeLabel', nodeId: '/sys/a', newValue: 'Blocked' }, ctx, client);
    expect(client.nodes.get('/sys/a')?.attrs['name']).toBe('RenamedSensor');
  });

  it('supports meta-aware connection/reconnection filtering, cross-widget DnD, search, guardrails, and clipboard copy/paste', async () => {
    const client = new InMemoryGmeClient();
    seedRichModel(client);
    const scope = new ContainmentScope();
    const ctx = { activeObjectId: '/sys', activeTabId: ALL_ASPECT_ID };

    // Connection target filtering & disambiguation choices
    const choices = scope.getPossibleConnectionTypes(
      { nodeId: '/sys/a', portId: '/sys/a/p_out' },
      { nodeId: '/sys/b', portId: '/sys/b/p_in1' },
      ctx,
      client,
    );
    expect(choices.map((c) => c.label)).toEqual(['Signal', 'NoteLink']);

    const validTargets = scope.filterValidConnectionTargets(
      { nodeId: '/sys/a', portId: '/sys/a/p_out' },
      [
        { nodeId: '/sys/a', portId: '/sys/a/p_out' },
        { nodeId: '/sys/b', portId: '/sys/b/p_in1' },
        { nodeId: '/sys/b', portId: '/sys/b/p_in2' },
        { nodeId: '/sys/b' },
      ],
      ctx,
      client,
    );
    expect(validTargets).toEqual([
      { nodeId: '/sys/b', portId: '/sys/b/p_in1' },
      { nodeId: '/sys/b' },
    ]);

    // Reconnection filtering
    const validReconn = scope.filterValidReconnectionTargets(
      '/sys/c1',
      'dst',
      [{ nodeId: '/sys/b', portId: '/sys/b/p_in1' }, { nodeId: '/sys/b' }],
      ctx,
      client,
    );
    expect(validReconn.length).toBe(2);
    expect(scope.filterValidReconnectionTargets('/missing', 'dst', [], ctx, client)).toEqual([]);

    // Canvas drops: DRAG_CREATE_INSTANCE, DRAG_COPY, DRAG_MOVE
    const canvasPayload = {
      version: 1 as const,
      items: ['/meta/Block'],
      effects: ['DRAG_CREATE_INSTANCE' as const, 'DRAG_COPY' as const, 'DRAG_MOVE' as const],
    };
    const canvasTarget = { kind: 'canvas' as const, worldPos: { x: 250, y: 300 } };
    const canvasActions = scope.queryDropActions(canvasPayload, canvasTarget, ctx, client);
    expect(canvasActions.map((a) => a.effect)).toEqual([
      'DRAG_CREATE_INSTANCE',
      'DRAG_COPY',
      'DRAG_MOVE',
    ]);

    scope.executeDropAction(canvasActions[0]!, canvasPayload, canvasTarget, ctx, client);
    expect(client.nodes.get('/sys')!.children.some((id) => id.includes('new_'))).toBe(true);

    scope.executeDropAction(
      canvasActions[1]!,
      { version: 1, items: ['/sys/a'], effects: ['DRAG_COPY'] },
      canvasTarget,
      ctx,
      client,
    );
    expect(client.nodes.get('/sys')!.children.some((id) => id.includes('copy_'))).toBe(true);

    scope.executeDropAction(
      canvasActions[2]!,
      { version: 1, items: ['/sys/b'], effects: ['DRAG_MOVE'] },
      canvasTarget,
      ctx,
      client,
    );
    expect(client.nodes.get('/sys/b')?.registry['position']).toEqual({ x: 250, y: 300 });

    // Node drops: DRAG_CREATE_POINTER, DRAG_ADD_MEMBER, DRAG_SET_REPLACEABLE
    const nodePayload = {
      version: 1 as const,
      items: ['/sys/b'],
      effects: [
        'DRAG_CREATE_POINTER' as const,
        'DRAG_ADD_MEMBER' as const,
        'DRAG_SET_REPLACEABLE' as const,
      ],
    };
    const nodeTarget = { kind: 'node' as const, nodeId: '/sys/a', worldPos: { x: 110, y: 130 } };
    const nodeActions = scope.queryDropActions(nodePayload, nodeTarget, ctx, client);
    expect(nodeActions.map((a) => a.effect)).toEqual([
      'DRAG_CREATE_POINTER',
      'DRAG_ADD_MEMBER',
      'DRAG_SET_REPLACEABLE',
    ]);

    for (const act of nodeActions) {
      scope.executeDropAction(act, nodePayload, nodeTarget, ctx, client);
    }
    expect(client.nodes.get('/sys/a')?.pointers['ref']).toBe('/sys/b');
    expect(client.nodes.get('/sys/a')?.sets['group']).toEqual(['/sys/b']);
    expect(client.nodes.get('/sys/a')?.registry['isReplaceable']).toBe(true);

    // Guardrails & search
    expect(scope.canDragNode('/sys/a', ctx, client)).toBe(true);
    expect(scope.canCopyNode('/sys/a', ctx, client)).toBe(true);
    expect(scope.canCopyEdge('/sys/c1', ctx, client)).toBe(true);

    client.nodes.get('/sys/a')!.isLibraryElement = true;
    expect(scope.canDragNode('/sys/a', ctx, client)).toBe(false);

    const proj = scope.project(ctx, client, new Set(['/sys', '/sys/a', '/sys/a/p_out']));
    expect(scope.searchNode(proj.nodes[0]!, 'sensor')).toBe(true);
    expect(scope.searchNode(proj.nodes[0]!, 'out0')).toBe(true);
    expect(scope.searchNode(proj.nodes[0]!, 'zzzz')).toBe(false);

    // Clipboard copy & paste
    expect(scope.copySelection([], [], ctx)).toBeNull();
    const clip = scope.copySelection(['/sys/a'], [], ctx);
    expect(clip?.nodeIds).toEqual(['/sys/a']);
    expect(scope.getClipboard()).toEqual(clip);

    const pasted = scope.pasteSelection(ctx, client, { x: 40, y: 40 });
    expect(pasted.length).toBe(1);
    expect(client.nodes.get(pasted[0]!)?.registry['position']).toEqual({ x: 140, y: 160 });

    // Reconnection src end + missing pointers + readOnly drops/paste/rotations
    expect(
      scope.filterValidReconnectionTargets('/sys/c1', 'src', [{ nodeId: '/sys/a', portId: '/sys/a/p_out' }], ctx, client).length,
    ).toBe(1);
    expect(scope.queryDropActions(canvasPayload, canvasTarget, { activeObjectId: null, activeTabId: null }, client)).toEqual([]);
    expect(scope.queryDropActions(nodePayload, { kind: 'node', nodeId: '/missing', worldPos: { x: 0, y: 0 } }, ctx, client)).toEqual([]);
    expect(scope.pasteSelection({ activeObjectId: null, activeTabId: null }, client)).toEqual([]);

    const restricted = new ContainmentScope({
      connectToConnection: false,
      allowRotation: false,
      allowDragCopy: false,
    });
    restricted.applyIntent({ type: 'rotateNodes', ids: ['/sys/a'], deltaDeg: 90 }, ctx, client);
    expect(restricted.canCopyNode('/sys/a', ctx, client)).toBe(false);
    expect(restricted.canCopyEdge('/sys/c1', ctx, client)).toBe(false);
    restricted.applyIntent(
      { type: 'editEdgeLabel', edgeId: '/sys/c1', field: 'dstText', newValue: '0..1' },
      ctx,
      client,
    );
    expect(client.nodes.get('/sys/c1')?.attrs['dstText']).toBe('0..1');

    // Default position fallback, DisplayFormat with missing attr, metaType port detection without isPort reg, connectToConnection=false
    client.put({
      id: '/sys/plain',
      parentId: '/sys',
      attrs: { name: 'Plain' },
      registry: { metaType: 'CustomBlock', DisplayFormat: '$name $missing' },
      children: ['/sys/plain/meta_port'],
    });
    client.put({
      id: '/sys/plain/meta_port',
      parentId: '/sys/plain',
      attrs: { name: 'mp' },
      registry: { metaType: 'DataPort' },
    });
    client.nodes.get('/sys')!.children.push('/sys/plain');
    const restrictedProj = restricted.project(
      ctx,
      client,
      new Set(['/sys', '/sys/a', '/sys/b', '/sys/c1', '/sys/c2', '/sys/plain', '/sys/plain/meta_port']),
    );
    const plainNode = restrictedProj.nodes.find((n) => n.id === '/sys/plain')!;
    expect(plainNode.displayName).toBe('Plain ');
    expect(plainNode.ports.map((p) => p.id)).toEqual(['/sys/plain/meta_port']);
    expect(restricted.searchNode(plainNode, 'customblock')).toBe(true);
    // connectToConnection=false excludes c2 (which targets connection /sys/c1)
    expect(restrictedProj.edges.some((e) => e.id === '/sys/c2')).toBe(false);

    // Empty deleteSelection, null activeObject createEdge, explicit connectionTypeId, missing valid type
    scope.applyIntent({ type: 'deleteSelection', nodeIds: [], edgeIds: [] }, ctx, client);
    scope.applyIntent(
      { type: 'createEdge', src: { nodeId: '/sys/a' }, dst: { nodeId: '/sys/b' } },
      { activeObjectId: null, activeTabId: null },
      client,
    );
    scope.applyIntent(
      { type: 'createEdge', src: { nodeId: '/sys/a' }, dst: { nodeId: '/sys/a' } },
      ctx,
      client,
    );
    scope.applyIntent(
      {
        type: 'createEdge',
        src: { nodeId: '/sys/a' },
        dst: { nodeId: '/sys/b' },
        connectionTypeId: '/meta/Signal',
      },
      ctx,
      client,
    );
    expect(
      scope.getPossibleConnectionTypes({ nodeId: '/sys/a' }, { nodeId: '/sys/a' }, ctx, client),
    ).toEqual([]);
    expect(
      scope.getPossibleConnectionTypes(
        { nodeId: '/sys/a' },
        { nodeId: '/sys/b' },
        { activeObjectId: null, activeTabId: null },
        client,
      ),
    ).toEqual([]);

    // Invalid drop child type rejected; readOnly executeDropAction/pasteSelection no-op
    expect(
      scope.queryDropActions(
        { version: 1, items: ['/meta/Signal'], effects: ['DRAG_CREATE_INSTANCE'] },
        canvasTarget,
        ctx,
        client,
      ),
    ).toEqual([]);
    client.commitReadOnly = true;
    scope.executeDropAction(canvasActions[0]!, canvasPayload, canvasTarget, ctx, client);
    expect(scope.pasteSelection(ctx, client)).toEqual([]);
    client.commitReadOnly = false;
    client.nodes.get('/sys')!.isLibraryRoot = true;
    expect(scope.canDragNode('/sys/a', ctx, client)).toBe(false);
    client.nodes.get('/sys')!.isLibraryRoot = false;

    // End-to-end integration with WebGMEVisualizer & built-in ModelEditor actions
    let modalResp: Record<string, unknown> | null = null;
    const modalReqs: Array<{ kind: string; initialData?: Record<string, unknown>; form?: { fields: ReadonlyArray<{ label: string }> } }> = [];
    const customLog: string[] = [];
    const viz = new WebGMEVisualizer({
      client,
      flavor: createModelEditorFlavor({
        onModalRequest: (req) => {
          modalReqs.push(req);
          return modalResp;
        },
        actions: [
          {
            id: 'model:custom',
            label: 'Custom Model Action',
            surfaces: ['toolbar'],
            run: () => {
              customLog.push('ran');
            },
          },
        ],
      }),
      initialContext: ctx,
    });
    const routeSpy = vi.fn();
    viz.engine.on('sceneChange', routeSpy);
    viz.start();
    expect(viz.engine.getNodes().length).toBeGreaterThanOrEqual(2);
    expect(routeSpy).toHaveBeenCalled();

    // Built-in node & edge actions (Properties..., rename, delete) + custom override
    expect(viz.getActions('node-context', { nodeId: '/sys/a' }).map((a) => a.id)).toEqual([
      'gme:properties',
      'model:rename-node',
      'model:delete-node',
    ]);
    expect(viz.getActions('edge-context', { edgeId: '/sys/c1' }).map((a) => a.id)).toEqual([
      'gme:properties',
      'model:rename-edge',
      'model:delete-edge',
    ]);

    await viz.invokeAction('gme:properties', { nodeId: '/sys/a' });
    expect(modalReqs.at(-1)?.kind).toBe('property-editor');
    expect(modalReqs.at(-1)?.initialData?.['nodeIds']).toEqual(['/sys/a']);

    modalResp = { name: 'AlphaRenamed' };
    await viz.invokeAction('model:rename-node', { nodeId: '/sys/a' });
    expect(client.nodes.get('/sys/a')?.attrs['name']).toBe('AlphaRenamed');

    modalResp = { name: 'wire_renamed' };
    await viz.invokeAction('edit-edge-label', { edgeId: '/sys/c1' });
    expect(modalReqs.at(-1)?.form?.fields[0]?.label).toBe('Name');
    expect(client.nodes.get('/sys/c1')?.attrs['name']).toBe('wire_renamed');

    // Cancel, missing id & read-only guards
    modalResp = null;
    await viz.invokeAction('gme:properties');
    await viz.invokeAction('model:rename-node');
    await viz.invokeAction('model:rename-node', { nodeId: '/sys/a' });
    await viz.invokeAction('model:rename-edge');
    await viz.invokeAction('model:rename-edge', { edgeId: '/sys/c1' });
    await viz.invokeAction('model:delete-edge');
    await viz.invokeAction('model:delete-edge', { edgeId: '/sys/c1' });
    await viz.invokeAction('model:delete-node');
    await viz.invokeAction('model:delete-node', { nodeId: '/sys/a' });
    await viz.invokeAction('model:custom');
    expect(customLog).toEqual(['ran']);

    client.projectReadOnly = true;
    const renameAct = viz.getActions('node-context', { nodeId: '/sys/a' }).find((a) => a.id === 'model:rename-node')!;
    expect(viz.isActionEnabled(renameAct)).toBe(false);
    client.projectReadOnly = false;

    expect(viz.getFlavor().propertyEditor).toEqual({ hiddenGroups: ['meta'] });
    const customFlavor = createModelEditorFlavor({
      propertyEditor: { hiddenGroups: ['meta', 'pointers'] },
      partBrowser: { hideAbstract: false },
    });
    expect(customFlavor.propertyEditor).toEqual({ hiddenGroups: ['meta', 'pointers'] });
    expect(customFlavor.partBrowser).toEqual({
      hideAbstract: false,
      shapeResolver: customFlavor.scope.shapeResolver,
    });
    const ownResolver = createDefaultShapeResolver({ mode: 'model-first' });
    expect(createModelEditorFlavor({ partBrowser: { shapeResolver: ownResolver } }).partBrowser?.shapeResolver).toBe(
      ownResolver,
    );

    viz.destroy();
  });

  it('filters hiddenRelidPrefixes and hiddenPointerPrefixes in ContainmentScope unless showHiddenInternals is toggled', async () => {
    const client = new InMemoryGmeClient();
    client.put({ id: '', parentId: null, children: ['/meta', '/sys'], attrs: { name: 'ROOT' } });
    client.put({ id: '/meta', parentId: '', children: ['/meta/Block', '/meta/Port'], attrs: { name: 'META' } });
    client.put({ id: '/meta/Block', parentId: '/meta', children: [], attrs: { name: 'Block' } });
    client.put({ id: '/meta/Port', parentId: '/meta', children: [], attrs: { name: 'Port' }, registry: { isPort: true } });
    client.put({ id: '/sys', parentId: '', children: ['/sys/a', '/sys/b', '/sys/-s1'], attrs: { name: 'System' } });
    client.put({
      id: '/sys/a',
      parentId: '/sys',
      baseId: '/meta/Block',
      children: ['/sys/a/p1', '/sys/a/-s2'],
      attrs: { name: 'A' },
      registry: { position: { x: 20, y: 20 } },
      pointers: { 't-target': '/sys/b', customRef: '/sys/b' },
    });
    client.put({
      id: '/sys/b',
      parentId: '/sys',
      baseId: '/meta/Block',
      children: [],
      attrs: { name: 'B' },
      registry: { position: { x: 200, y: 20 } },
    });
    client.put({
      id: '/sys/a/p1',
      parentId: '/sys/a',
      baseId: '/meta/Port',
      children: [],
      attrs: { name: 'p1' },
      registry: { isPort: true },
    });
    client.put({
      id: '/sys/-s1',
      parentId: '/sys',
      baseId: '/meta/Block',
      children: [],
      attrs: { name: 'mirror' },
      registry: { position: { x: 10, y: 10 } },
    });
    client.put({
      id: '/sys/a/-s2',
      parentId: '/sys/a',
      baseId: '/meta/Port',
      children: [],
      attrs: { name: 'mirrorPort' },
      registry: { isPort: true },
    });

    const flavor = createModelEditorFlavor({
      hiddenRelidPrefixes: ['-s'],
      hiddenPointerPrefixes: ['t-'],
      hiddenSetPrefixes: ['t-'],
    });
    const scope = flavor.scope;
    expect(flavor.propertyEditor?.hiddenPointerPrefixes).toEqual(['t-']);
    expect(flavor.propertyEditor?.hiddenSetPrefixes).toEqual(['t-']);

    const ctx = { activeObjectId: '/sys', activeTabId: 'All' };
    const loaded = new Set<string>(['/sys', '/sys/a', '/sys/a/p1', '/sys/a/-s2', '/sys/b', '/sys/-s1']);
    const filtered = scope.project(ctx, client, loaded);
    expect(filtered.nodes.some((n) => n.id === '/sys/-s1')).toBe(false);
    const nodeA = filtered.nodes.find((n) => n.id === '/sys/a')!;
    expect(nodeA.ports.some((p) => p.id === '/sys/a/-s2')).toBe(false);
    expect((nodeA.data?.['pointers'] as Record<string, unknown>)['t-target']).toBeUndefined();
    expect((nodeA.data?.['pointers'] as Record<string, unknown>)['customRef']).toBe('/sys/b');

    const toggleAction = flavor.actions?.find((a) => a.id === 'model:toggle-internals');
    expect(toggleAction).toBeDefined();
    expect(scope.getShowHiddenInternals()).toBe(false);
    scope.setShowHiddenInternals(true);
    const raw = scope.project(ctx, client, loaded);
    expect(raw.nodes.some((n) => n.id === '/sys/-s1')).toBe(true);
    const rawNodeA = raw.nodes.find((n) => n.id === '/sys/a')!;
    expect(rawNodeA.ports.some((p) => p.id === '/sys/a/-s2')).toBe(true);
    expect((rawNodeA.data?.['pointers'] as Record<string, unknown>)['t-target']).toBe('/sys/b');
  });
});

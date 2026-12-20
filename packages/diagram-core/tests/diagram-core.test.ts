import { describe, expect, it } from 'vitest';
import {
  DiagramEngine,
  computeReadableScale,
  SideMask,
  WEBGME_DRAG_MIME,
  directionToAngleAndMask,
  dragSession,
  endpointKey,
  fromLegacyWebGmeDragInfo,
  isWebGmeDragEvent,
  portAcceptsEdgeKind,
  readDragPayload,
  solveNodePorts,
  writeDragPayload,
  type SceneEdge,
  type SceneNode,
} from '../src/index.js';

describe('@webgme-viz/diagram-core: Port Solver', () => {
  it('resolves fixed ports via 3-tier precedence and distributes dynamic ports evenly', () => {
    const result = solveNodePorts({
      ownerNodeId: '/a',
      nodeWidth: 160,
      nodeHeight: 100,
      fixedSlots: [
        { slotId: 'clk', anchorX: 0, anchorY: 80, direction: 'W', unusedPolicy: 'dim' },
        { slotId: 'rst', anchorX: 0, anchorY: 92, direction: 'W', unusedPolicy: 'dim' },
        {
          slotId: 'hinted',
          anchorX: 80,
          anchorY: 0,
          direction: 'N',
          unusedPolicy: 'hide',
          defaultMatch: { namePattern: '^irq_' },
        },
        { slotId: 'explicit', anchorX: 80, anchorY: 100, direction: 'S', unusedPolicy: 'keep' },
      ],
      dynamicAreas: [
        {
          areaId: 'inputs',
          guidePoints: [
            { x: 0, y: 15 },
            { x: 0, y: 65 },
          ],
          layout: 'distribute',
          direction: 'normal',
        },
        {
          areaId: 'outputs',
          guidePoints: [
            { x: 160, y: 15 },
            { x: 160, y: 85 },
          ],
          layout: 'distribute',
          direction: 'normal',
        },
        {
          areaId: 'top',
          guidePoints: [
            { x: 20, y: 0 },
            { x: 140, y: 0 },
          ],
          layout: 'pack-center',
          direction: 'N',
          defaultMatch: { attr: { role: 'ctrl' } },
        },
      ],
      rules: {
        fixed: [{ slot: 'clk', match: { metaType: ['ClockPort'] } }],
        areas: [
          { area: 'inputs', match: { metaType: 'InputPort' }, sortBy: 'name' },
          { area: 'outputs', match: { metaType: 'OutputPort' }, sortBy: 'position.x' },
        ],
      },
      children: [
        { id: '/a/pClk', name: 'CLK', metaType: 'ClockPort' },
        { id: '/a/pExp', name: 'EXP', portSlot: 'explicit' },
        { id: '/a/pIrq', name: 'irq_0' },
        { id: '/a/pCtrl', name: 'ctrl', attributes: { role: 'ctrl' } },
        { id: '/a/pArea', name: 'forced', portArea: 'inputs' },
        { id: '/a/pIn2', name: 'in_b', metaType: 'InputPort' },
        { id: '/a/pIn1', name: 'in_a', metaType: 'InputPort' },
        { id: '/a/pOut1', name: 'out_1', metaType: 'OutputPort', legacyPosition: { x: 10, y: 0 } },
        { id: '/a/pLegacyE', name: 'legE', legacyPosition: { x: 350, y: 10 } },
        { id: '/a/pLegacyW', name: 'legW', legacyOrientation: 'W', legacyPosition: { x: 20, y: 5 } },
      ],
    });

    const clk = result.ports.find((p) => p.id === '/a/pClk');
    expect(clk?.kind).toBe('fixed');
    expect(clk?.localX).toBe(0);
    expect(clk?.localY).toBe(80);
    expect(clk?.sideMask).toBe(SideMask.W);

    expect(result.ports.find((p) => p.id === '/a/pExp')?.slotOrAreaId).toBe('explicit');
    expect(result.ports.find((p) => p.id === '/a/pIrq')?.slotOrAreaId).toBe('hinted');
    expect(result.ports.find((p) => p.id === '/a/pCtrl')?.slotOrAreaId).toBe('top');
    expect(result.ports.find((p) => p.id === '/a/pLegacyE')?.slotOrAreaId).toBe('outputs');
    expect(result.ports.find((p) => p.id === '/a/pLegacyW')?.slotOrAreaId).toBe('inputs');

    // Unused fixed slot 'rst' is emitted dimmed
    const rst = result.ports.find((p) => p.slotOrAreaId === 'rst');
    expect(rst?.unused).toBe(true);
  });

  it('supports expand (vertical & horizontal), pack-start/end/center, cluster, compress, angle masks, and edge-kind filtering', () => {
    expect(directionToAngleAndMask(0)).toEqual({ angleDeg: 0, sideMask: SideMask.E });
    expect(directionToAngleAndMask(90)).toEqual({ angleDeg: 90, sideMask: SideMask.S });
    expect(directionToAngleAndMask(180)).toEqual({ angleDeg: 180, sideMask: SideMask.W });
    expect(directionToAngleAndMask(270)).toEqual({ angleDeg: 270, sideMask: SideMask.N });
    expect(directionToAngleAndMask('E').sideMask).toBe(SideMask.E);
    expect(directionToAngleAndMask(undefined, 90).sideMask).toBe(SideMask.S);

    const children = Array.from({ length: 6 }, (_, i) => ({
      id: `/n/p${i}`,
      name: `p${i}`,
      metaType: 'InputPort',
      legacyPosition: { x: i * 10, y: i * 10 },
    }));

    const expandedV = solveNodePorts({
      ownerNodeId: '/n',
      nodeWidth: 120,
      nodeHeight: 60,
      fixedSlots: [],
      dynamicAreas: [
        {
          areaId: 'W',
          guidePoints: [
            { x: 0, y: 10 },
            { x: 0, y: 50 },
          ],
          layout: 'pack-start',
          spacing: 16,
          overflow: 'expand',
          acceptEdgeKinds: ['inheritance:src', 'mixin:src'],
        },
      ],
      children,
    });

    expect(expandedV.recommendedSize.h).toBe(116);
    expect(portAcceptsEdgeKind(expandedV.ports[0]!, 'inheritance', 'src')).toBe(true);
    expect(portAcceptsEdgeKind(expandedV.ports[0]!, 'inheritance', 'dst')).toBe(false);
    expect(portAcceptsEdgeKind({ ...expandedV.ports[0]!, acceptEdgeKinds: ['*'] }, 'any', 'dst')).toBe(true);
    expect(portAcceptsEdgeKind({ ...expandedV.ports[0]!, acceptEdgeKinds: undefined }, 'any', 'dst')).toBe(true);

    // Horizontal expand + pack-end + fallbackArea
    const expandedH = solveNodePorts({
      ownerNodeId: '/n',
      nodeWidth: 80,
      nodeHeight: 60,
      fixedSlots: [],
      dynamicAreas: [
        {
          areaId: 'N',
          guidePoints: [
            { x: 10, y: 0 },
            { x: 70, y: 0 },
          ],
          layout: 'pack-end',
          spacing: 20,
          overflow: 'expand',
        },
      ],
      rules: { fallbackArea: 'N' },
      children,
    });
    expect(expandedH.recommendedSize.w).toBe(140);

    // Cluster overflow with overflowAnchors
    const clustered = solveNodePorts({
      ownerNodeId: '/n',
      nodeWidth: 120,
      nodeHeight: 60,
      fixedSlots: [],
      dynamicAreas: [
        {
          areaId: 'W',
          guidePoints: [
            { x: 0, y: 10 },
            { x: 0, y: 50 },
          ],
          minSpacing: 20,
          overflow: 'cluster',
        },
      ],
      children,
    });
    expect(clustered.ports.length).toBe(2);
    expect(clustered.overflowCounts['W']).toBe(4);
    expect(clustered.overflowAnchors['W']).toEqual({ x: 0, y: 50 });

    // Degenerate 1-point & invalid regex fallback
    const degen = solveNodePorts({
      ownerNodeId: '/n',
      nodeWidth: 100,
      nodeHeight: 100,
      fixedSlots: [
        {
          slotId: 'badre',
          anchorX: 0,
          anchorY: 0,
          direction: 'W',
          defaultMatch: { namePattern: '[unclosed' },
        },
      ],
      dynamicAreas: [{ areaId: 'pt', guidePoints: [{ x: 50, y: 50 }] }],
      children: [
        { id: '/n/1', name: '[unclosed' },
        { id: '/n/2', name: 'other' },
      ],
    });
    expect(degen.ports.find((p) => p.id === '/n/1')?.kind).toBe('fixed');
    expect(degen.ports.find((p) => p.id === '/n/2')?.localX).toBe(50);
  });
});

describe('@webgme-viz/diagram-core: DiagramEngine (Viewport, Selection, Align/Distribute, Drafts, DnD)', () => {
  const makeNodes = (): SceneNode[] => [
    {
      id: '/n1',
      name: 'SourceBlock',
      displayName: 'SourceBlock',
      x: 10,
      y: 20,
      w: 100,
      h: 60,
      ports: [
        {
          id: '/n1/out',
          ownerNodeId: '/n1',
          name: 'out',
          localX: 100,
          localY: 30,
          angleDeg: 0,
          sideMask: SideMask.E,
          kind: 'dynamic',
          metaType: 'OutputPort',
        },
      ],
    },
    {
      id: '/n2',
      name: 'MidBlock',
      displayName: 'MidBlock',
      x: 150,
      y: 80,
      w: 80,
      h: 50,
      ports: [
        {
          id: '/n2/in',
          ownerNodeId: '/n2',
          name: 'in',
          localX: 0,
          localY: 25,
          angleDeg: 180,
          sideMask: SideMask.W,
          kind: 'dynamic',
          metaType: 'InputPort',
        },
      ],
    },
    {
      id: '/n3',
      name: 'SinkBlock',
      displayName: 'SinkBlock',
      x: 350,
      y: 200,
      w: 100,
      h: 60,
      ports: [],
    },
  ];

  const makeEdges = (): SceneEdge[] => [
    {
      id: '/e1',
      kind: 'signal',
      src: { nodeId: '/n1', portId: '/n1/out' },
      dst: { nodeId: '/n2', portId: '/n2/in' },
    },
  ];

  it('handles viewport transforms, snapping, tabs, selection, alignment, distribution, and search', () => {
    const engine = new DiagramEngine({ gridSize: 10, snapToGrid: true });
    engine.setScene(makeNodes(), makeEdges());

    // Viewport
    engine.panBy(20, 30);
    expect(engine.getViewport()).toEqual({ tx: 20, ty: 30, scale: 1 });
    engine.zoomAt({ x: 100, y: 100 }, 2);
    const vp = engine.getViewport();
    expect(vp.scale).toBe(2);
    const world = engine.screenToWorld({ x: 100, y: 100 });
    expect(engine.worldToScreen(world).x).toBeCloseTo(100, 5);
    expect(engine.worldToScreen(world).y).toBeCloseTo(100, 5);

    expect(engine.snap(24)).toBe(20);
    engine.snapToGrid = false;
    expect(engine.snap(24)).toBe(24);
    engine.snapToGrid = true;

    // Tabs
    engine.setTabs([{ id: 't1', title: 'One' }, { id: 't2', title: 'Two' }], 't2');
    expect(engine.getTabs().activeTabId).toBe('t2');
    engine.setTabs([{ id: 't1', title: 'One' }]);
    expect(engine.getTabs().activeTabId).toBe('t1');

    // Selection & marquee & pruning
    engine.toggleNodeSelection('/n1', false);
    engine.toggleNodeSelection('/n2', true);
    expect(engine.getSelection().nodeIds).toEqual(['/n1', '/n2']);
    engine.toggleNodeSelection('/n1', true);
    expect(engine.getSelection().nodeIds).toEqual(['/n2']);
    engine.toggleNodeSelection('/missing', true);

    engine.selectInRect({ x: 0, y: 0, w: 200, h: 120 }, false);
    expect(engine.getSelection().nodeIds).toEqual(['/n1', '/n2']);
    engine.selectInRect({ x: 340, y: 190, w: 120, h: 80 }, true);
    expect(engine.getSelection().nodeIds).toEqual(['/n1', '/n2', '/n3']);

    // Alignment & Distribution intents
    const intents: unknown[] = [];
    const unsub = engine.on('intent', (i) => intents.push(i));
    for (const mode of ['left', 'right', 'top', 'bottom', 'center-h', 'center-v'] as const) {
      engine.alignSelected(mode);
    }
    engine.distributeSelected('horizontal');
    engine.distributeSelected('vertical');
    expect(intents.length).toBe(8);

    // Search & highlights
    expect(engine.search('sink')).toEqual(['/n3']);
    expect(engine.getHighlights('search-match').has('/n3')).toBe(true);
    expect(engine.search('   ')).toEqual([]);
    engine.clearHighlights();
    expect(engine.getHighlights('search-match').size).toBe(0);

    // Edge route update & selection pruning on setScene
    engine.setSelection(['/n1', '/n3'], ['/e1']);
    engine.updateEdgeRoutes(new Map([['/e1', [{ x: 0, y: 0 }, { x: 10, y: 10 }]]]));
    expect(engine.getEdge('/e1')?.routedPoints?.length).toBe(2);
    engine.setScene([makeNodes()[0]!], []);
    expect(engine.getSelection()).toEqual({ nodeIds: ['/n1'], edgeIds: [] });

    // Clear selection + readOnly dispatch guard
    engine.clearSelection();
    engine.clearSelection(); // idempotent
    engine.readOnly = true;
    const beforeCount = intents.length;
    engine.dispatchIntent({ type: 'deleteSelection', nodeIds: ['/n1'], edgeIds: [] });
    expect(intents.length).toBe(beforeCount);
    engine.dispatchIntent({ type: 'openNode', nodeId: '/n1' });
    expect(intents.length).toBe(beforeCount + 1);
    unsub();
  });

  it('a read-only engine still passes the merge view badges (diff: node actions)', () => {
    const engine = new DiagramEngine();
    engine.setScene(makeNodes(), makeEdges());
    const intents: unknown[] = [];
    engine.on('intent', (i) => intents.push(i));
    engine.readOnly = true;
    engine.dispatchIntent({ type: 'nodeAction', nodeId: '/n1', action: 'edit-port-label' });
    expect(intents).toHaveLength(0);
    engine.dispatchIntent({ type: 'nodeAction', nodeId: '/n1', action: 'diff:descendants' });
    expect(intents).toHaveLength(1);
  });

  it('handles connection & reconnection drafts, valid target highlighting, and external drop feedback', () => {
    const engine = new DiagramEngine();
    engine.setScene(makeNodes(), makeEdges());

    const intents: unknown[] = [];
    engine.on('intent', (i) => intents.push(i));

    const draft = engine.beginConnectionDraft(
      { nodeId: '/n1', portId: '/n1/out' },
      { x: 150, y: 60 },
      { filterTargets: (_src, candidates) => candidates.filter((c) => c.portId === '/n2/in') },
    );
    expect(draft.validTargetKeys.has(endpointKey({ nodeId: '/n2', portId: '/n2/in' }))).toBe(true);
    engine.updateConnectionDraft({ x: 160, y: 70 }, { nodeId: '/n2', portId: '/n2/in' });
    expect(engine.getConnectionDraft()?.isHoveredTargetValid).toBe(true);
    engine.updateConnectionDraft({ x: 160, y: 70 }, null);
    expect(engine.getConnectionDraft()?.isHoveredTargetValid).toBe(false);

    // Invalid commit rejected
    expect(engine.commitConnectionDraft({ nodeId: '/n1' })).toBe(false);
    expect(engine.commitConnectionDraft({ nodeId: '/n1' })).toBe(false); // no active draft

    // Valid create commit
    engine.beginConnectionDraft({ nodeId: '/n1', portId: '/n1/out' }, { x: 150, y: 60 });
    expect(engine.commitConnectionDraft({ nodeId: '/n2', portId: '/n2/in' }, '/meta/Sig')).toBe(true);
    expect(intents.at(-1)).toEqual({
      type: 'createEdge',
      src: { nodeId: '/n1', portId: '/n1/out' },
      dst: { nodeId: '/n2', portId: '/n2/in' },
      edgeKind: undefined,
      connectionTypeId: '/meta/Sig',
    });

    // Reconnection draft (missing edge, src, dst)
    expect(engine.beginReconnectDraft('/missing', 'src', { x: 0, y: 0 })).toBeNull();
    const reconn = engine.beginReconnectDraft('/e1', 'dst', { x: 300, y: 200 }, (_id, _end, c) =>
      c.filter((x) => x.nodeId === '/n3'),
    );
    expect(reconn?.mode).toBe('reconnect-dst');
    expect(engine.commitConnectionDraft({ nodeId: '/n3' })).toBe(true);
    expect(intents.at(-1)).toEqual({
      type: 'reconnectEdge',
      edgeId: '/e1',
      end: 'dst',
      newEndpoint: { nodeId: '/n3' },
    });

    // External drop feedback (writable vs readOnly)
    const payload = { version: 1 as const, items: ['/meta/Block'], effects: ['DRAG_COPY' as const] };
    const fb = engine.evaluateExternalDrop(payload, { kind: 'canvas', worldPos: { x: 10, y: 20 } }, () => [
      { id: 'c', effect: 'DRAG_COPY', label: 'Copy' },
    ]);
    expect(fb.accepted).toBe(true);
    expect(engine.getExternalDropFeedback()?.accepted).toBe(true);
    engine.clearExternalDropFeedback();
    engine.clearExternalDropFeedback();
    expect(engine.getExternalDropFeedback()).toBeNull();

    engine.readOnly = true;
    const roFb = engine.evaluateExternalDrop(payload, { kind: 'canvas', worldPos: { x: 0, y: 0 } }, () => [
      { id: 'c', effect: 'DRAG_COPY', label: 'Copy' },
    ]);
    expect(roFb.accepted).toBe(false);
  });

  it('supports DataTransfer MIME serialization, DragSession, malformed JSON resilience, and legacy WebGME DragInfo', () => {
    const store = new Map<string, string>();
    const dt = {
      setData: (type: string, val: string) => store.set(type, val),
      getData: (type: string) => store.get(type) ?? '',
      get types() {
        return Array.from(store.keys());
      },
    } as unknown as DataTransfer;

    expect(isWebGmeDragEvent(null)).toBe(false);
    expect(isWebGmeDragEvent(dt)).toBe(false);

    const payload = {
      version: 1 as const,
      items: ['/meta/Block'],
      effects: ['DRAG_CREATE_INSTANCE' as const],
      sourceWidget: 'PartBrowser',
    };
    writeDragPayload(dt, payload);
    expect(isWebGmeDragEvent(dt)).toBe(true);
    expect(readDragPayload(dt)).toEqual(payload);

    dragSession.end();
    expect(isWebGmeDragEvent(dt)).toBe(true); // still true via MIME type!
    expect(readDragPayload(dt)).toEqual(payload);

    // Malformed JSON falls back to dragSession (null)
    store.set(WEBGME_DRAG_MIME, '{invalid');
    expect(readDragPayload(dt)).toBeNull();
    writeDragPayload(null, payload);
    expect(readDragPayload(null)).toEqual(payload);
    dragSession.end();

    // Legacy WebGME DragInfo conversions
    expect(fromLegacyWebGmeDragInfo(null)).toBeNull();
    expect(fromLegacyWebGmeDragInfo({ DRAG_ITEMS: [] })).toBeNull();
    expect(
      fromLegacyWebGmeDragInfo({ DRAG_ITEMS: ['/a'], DRAG_PARAMS: { foo: 1 } }),
    ).toEqual({
      version: 1,
      items: ['/a'],
      effects: ['DRAG_COPY'],
      sourceWidget: 'LegacyWebGME',
      params: { foo: 1 },
    });
  });

  it('supports fitToBounds, focusRect, and transient highlight channels', () => {
    const engine = new DiagramEngine();
    const vpFit = engine.fitToBounds({ x: 100, y: 50, w: 400, h: 200 }, { w: 800, h: 600 }, 40);
    expect(vpFit.scale).toBeGreaterThan(0);
    const vpFocus = engine.focusRect({ x: 200, y: 200, w: 100, h: 80 }, { w: 800, h: 600 }, 64);
    expect(vpFocus.scale).toBeGreaterThan(0);

    // Transient highlights merge into getHighlights() and getEntityHighlightChannels()
    engine.setHighlights('focus', ['/n1']);
    engine.setTransientHighlights({ '/n1': 'conflicted', '/n2': 'soft-warning' });
    expect(engine.getEntityHighlightChannels('/n1')).toEqual(expect.arrayContaining(['focus', 'conflicted']));
    expect(engine.getEntityHighlightChannels('/n2')).toEqual(['soft-warning']);
    expect(engine.getHighlights('soft-warning').has('/n2')).toBe(true);

    engine.clearTransientHighlights();
    expect(engine.getEntityHighlightChannels('/n1')).toEqual(['focus']);
    expect(engine.getEntityHighlightChannels('/n2')).toEqual([]);
  });

  it('computes legible reading scale and enforces zoomLock against accidental zoom', () => {
    expect(computeReadableScale([10, 10, 11.5, 9.5, 8])).toBeCloseTo(1.6, 5);
    expect(computeReadableScale([])).toBeCloseTo(1.6, 5);
    expect(computeReadableScale([3], { minZoom: 0.2, maxZoom: 4 })).toBe(4);
    expect(computeReadableScale([200], { minZoom: 0.2, maxZoom: 4 })).toBe(0.2);

    const engine = new DiagramEngine();
    engine.zoomToScale(1.6, { x: 400, y: 300 });
    expect(engine.getViewport().scale).toBeCloseTo(1.6, 5);

    engine.setZoomLocked(true);
    expect(engine.isZoomLocked()).toBe(true);
    engine.zoomAt({ x: 400, y: 300 }, 0.5);
    expect(engine.getViewport().scale).toBeCloseTo(1.6, 5);
    engine.zoomToScale(0.8);
    expect(engine.getViewport().scale).toBeCloseTo(1.6, 5);

    // Panning and force-zoom still work while locked; fitToBounds respects lock when asked
    engine.panBy(-30, -45);
    engine.fitToBounds({ x: 0, y: 0, w: 2000, h: 1500 }, { w: 800, h: 600 }, 36, { respectZoomLock: true });
    expect(engine.getViewport().scale).toBeCloseTo(1.6, 5);

    engine.zoomToScale(1.0, undefined, { force: true });
    expect(engine.getViewport().scale).toBe(1.0);
  });
});

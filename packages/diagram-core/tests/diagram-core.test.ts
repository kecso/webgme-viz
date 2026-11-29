import { describe, expect, it } from 'vitest';
import {
  DiagramEngine,
  SideMask,
  dragSession,
  endpointKey,
  fromLegacyWebGmeDragInfo,
  portAcceptsEdgeKind,
  readDragPayload,
  solveNodePorts,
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
      ],
      rules: {
        fixed: [{ slot: 'clk', match: { metaType: 'ClockPort' } }],
        areas: [
          { area: 'inputs', match: { metaType: 'InputPort' }, sortBy: 'name' },
          { area: 'outputs', match: { metaType: 'OutputPort' }, sortBy: 'name' },
        ],
      },
      children: [
        { id: '/a/pClk', name: 'CLK', metaType: 'ClockPort' },
        { id: '/a/pIn2', name: 'in_b', metaType: 'InputPort' },
        { id: '/a/pIn1', name: 'in_a', metaType: 'InputPort' },
        { id: '/a/pOut1', name: 'out_1', metaType: 'OutputPort' },
      ],
    });

    const clk = result.ports.find((p) => p.id === '/a/pClk');
    expect(clk?.kind).toBe('fixed');
    expect(clk?.localX).toBe(0);
    expect(clk?.localY).toBe(80);
    expect(clk?.sideMask).toBe(SideMask.W);

    // Unused fixed slot 'rst' is emitted dimmed
    const rst = result.ports.find((p) => p.slotOrAreaId === 'rst');
    expect(rst?.unused).toBe(true);

    // Dynamic input ports sorted by name and spaced at 1/3 and 2/3 of [15..65]
    const inA = result.ports.find((p) => p.id === '/a/pIn1')!;
    const inB = result.ports.find((p) => p.id === '/a/pIn2')!;
    expect(inA.localY).toBeCloseTo(15 + 50 / 3, 2);
    expect(inB.localY).toBeCloseTo(15 + (100 / 3), 2);
    expect(inA.sideMask).toBe(SideMask.W); // Outward normal points West!

    const out1 = result.ports.find((p) => p.id === '/a/pOut1')!;
    expect(out1.localY).toBeCloseTo(50, 2);
    expect(out1.sideMask).toBe(SideMask.E); // Outward normal points East!
  });

  it('supports expand and cluster overflow policies plus edge-kind filtering', () => {
    const children = Array.from({ length: 6 }, (_, i) => ({
      id: `/n/p${i}`,
      name: `p${i}`,
      metaType: 'InputPort',
    }));

    const expanded = solveNodePorts({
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
          spacing: 16,
          overflow: 'expand',
          acceptEdgeKinds: ['inheritance:src', 'mixin:src'],
        },
      ],
      children,
    });

    // 6 * 16 = 96 > 40 guide length => +56px height recommended
    expect(expanded.recommendedSize.h).toBe(116);
    expect(portAcceptsEdgeKind(expanded.ports[0]!, 'inheritance', 'src')).toBe(true);
    expect(portAcceptsEdgeKind(expanded.ports[0]!, 'inheritance', 'dst')).toBe(false);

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
  });
});

describe('@webgme-viz/diagram-core: Meta-Aware Connection Drafts & Cross-Widget DnD', () => {
  const sampleNodes: SceneNode[] = [
    {
      id: '/n1',
      name: 'SourceBlock',
      displayName: 'SourceBlock',
      x: 10,
      y: 20,
      w: 120,
      h: 80,
      ports: [
        {
          id: '/n1/out',
          ownerNodeId: '/n1',
          name: 'out',
          localX: 120,
          localY: 40,
          angleDeg: 0,
          sideMask: SideMask.E,
          kind: 'dynamic',
          metaType: 'OutputPort',
        },
      ],
    },
    {
      id: '/n2',
      name: 'SinkBlock',
      displayName: 'SinkBlock',
      x: 240,
      y: 20,
      w: 120,
      h: 80,
      ports: [
        {
          id: '/n2/in',
          ownerNodeId: '/n2',
          name: 'in',
          localX: 0,
          localY: 40,
          angleDeg: 180,
          sideMask: SideMask.W,
          kind: 'dynamic',
          metaType: 'InputPort',
        },
      ],
    },
  ];

  it('highlights only meta-valid connection targets and rejects invalid commits', () => {
    const engine = new DiagramEngine();
    engine.setScene(sampleNodes, []);

    const intents: unknown[] = [];
    engine.on('intent', (i) => intents.push(i));

    const draft = engine.beginConnectionDraft(
      { nodeId: '/n1', portId: '/n1/out' },
      { x: 150, y: 60 },
      {
        filterTargets: (_src, candidates) =>
          candidates.filter((c) => c.portId === '/n2/in'),
      },
    );

    expect(draft.validTargetKeys.has(endpointKey({ nodeId: '/n2', portId: '/n2/in' }))).toBe(true);
    expect(draft.validTargetKeys.has(endpointKey({ nodeId: '/n1', portId: '/n1/out' }))).toBe(false);
    expect(engine.getHighlights('valid-target').size).toBe(1);

    // Invalid target commit should be rejected
    expect(engine.commitConnectionDraft({ nodeId: '/n1' })).toBe(false);
    expect(intents.length).toBe(0);

    // Valid target commit dispatches createEdge intent
    engine.beginConnectionDraft(
      { nodeId: '/n1', portId: '/n1/out' },
      { x: 150, y: 60 },
      { filterTargets: (_src, c) => c.filter((x) => x.portId === '/n2/in') },
    );
    expect(engine.commitConnectionDraft({ nodeId: '/n2', portId: '/n2/in' })).toBe(true);
    expect(intents).toEqual([
      {
        type: 'createEdge',
        src: { nodeId: '/n1', portId: '/n1/out' },
        dst: { nodeId: '/n2', portId: '/n2/in' },
        edgeKind: undefined,
        connectionTypeId: undefined,
      },
    ]);
  });

  it('supports same-window DragSession and legacy WebGME DragInfo conversion', () => {
    const legacy = fromLegacyWebGmeDragInfo(
      { DRAG_ITEMS: ['/meta/Block'], DRAG_EFFECTS: ['DRAG_CREATE_INSTANCE'] },
      'PartBrowser',
    );
    expect(legacy).toEqual({
      version: 1,
      items: ['/meta/Block'],
      effects: ['DRAG_CREATE_INSTANCE'],
      sourceWidget: 'PartBrowser',
      params: undefined,
    });

    dragSession.start(legacy!);
    expect(readDragPayload(null)).toEqual(legacy);
    dragSession.end();
    expect(readDragPayload(null)).toBeNull();
  });
});

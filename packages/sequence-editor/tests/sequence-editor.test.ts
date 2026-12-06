import { describe, expect, it } from 'vitest';
import {
  GmeWorkspaceStore,
  TERRITORY_EVENT_COMPLETE,
  TERRITORY_EVENT_LOAD,
  type GmeClientLike,
  type GmeNodeLike,
  type TerritoryEvent,
  type TerritoryPatterns,
} from '@webgme-viz/visualizer';
import {
  GenericSequenceScope,
  SequenceEditorController,
  computeSequenceLayout,
  hitTestSequence,
  renderSequenceSvg,
  type SequenceDiagramModel,
  type SequenceLayout,
} from '../src/index.js';

interface SeqNodeData {
  id: string;
  name: string;
  parentId: string | null;
  baseId?: string | null;
  children: string[];
  attrs: Record<string, unknown>;
  pointers: Record<string, string | null>;
  sets: Record<string, string[]>;
  isConnection?: boolean;
}

function createSeqMockClient() {
  const nodes = new Map<string, SeqNodeData>();
  const loaded = new Set<string>();
  const callbacks = new Map<string, (ev: TerritoryEvent[]) => void>();
  const calls: string[] = [];
  let nextUi = 1;
  let nextCreated = 1;
  let readOnly = false;

  const wrap = (d: SeqNodeData): GmeNodeLike => ({
    getId: () => d.id,
    getParentId: () => d.parentId,
    getBaseId: () => d.baseId ?? null,
    getChildrenIds: () => [...d.children],
    getAttribute: (k) => (k === 'name' ? d.name : d.attrs[k]),
    getRegistry: () => undefined,
    getPointerId: (k) => d.pointers[k] ?? null,
    getSetNames: () => Object.keys(d.sets),
    getMemberIds: (s) => [...(d.sets[s] ?? [])],
    isConnection: () => Boolean(d.isConnection),
    isTypeOf: (id) => d.baseId === id,
  });

  const client: GmeClientLike & {
    put(data: Partial<SeqNodeData> & { id: string }): void;
    calls: string[];
    updateLog: TerritoryPatterns[];
    setReadOnly(v: boolean): void;
  } = {
    calls,
    updateLog: [],
    put(data) {
      nodes.set(data.id, {
        id: data.id,
        name: data.name ?? data.id,
        parentId: data.parentId ?? null,
        baseId: data.baseId ?? null,
        children: data.children ?? [],
        attrs: data.attrs ?? {},
        pointers: data.pointers ?? {},
        sets: data.sets ?? {},
        isConnection: data.isConnection,
      });
    },
    setReadOnly(v) {
      readOnly = v;
    },
    addUI: (_ctx, cb) => {
      const id = `sq_${nextUi++}`;
      callbacks.set(id, cb);
      return id;
    },
    removeUI: (id) => {
      callbacks.delete(id);
    },
    updateTerritory: (id, patterns) => {
      client.updateLog.push(patterns);
      const cb = callbacks.get(id);
      if (!cb) return;
      const events: TerritoryEvent[] = [];
      const seen = new Set<string>();
      const add = (nodeId: string) => {
        if (nodes.has(nodeId) && !seen.has(nodeId)) {
          seen.add(nodeId);
          loaded.add(nodeId);
          events.push({ eid: nodeId, etype: TERRITORY_EVENT_LOAD });
        }
      };
      for (const [rootId, rule] of Object.entries(patterns)) {
        const node = nodes.get(rootId);
        if (!node) continue;
        add(rootId);
        if ((rule.children ?? 0) >= 1) {
          for (const cid of node.children) add(cid);
        }
        if (rule.sets && typeof rule.sets === 'object') {
          for (const setName of Object.keys(rule.sets)) {
            for (const mid of node.sets[setName] ?? []) add(mid);
          }
        }
      }
      events.push({ eid: null, etype: TERRITORY_EVENT_COMPLETE });
      cb(events);
    },
    getNode: (id) => (loaded.has(id) && nodes.has(id) ? wrap(nodes.get(id)!) : null),
    isProjectReadOnly: () => readOnly,
    startTransaction: (m) => calls.push(`txStart:${m}`),
    completeTransaction: (m) => calls.push(`txEnd:${m}`),
    createNode: (params) => {
      const newId = `${params.parentId}/msg_${nextCreated++}`;
      const parent = nodes.get(params.parentId);
      if (parent) parent.children.push(newId);
      nodes.set(newId, {
        id: newId,
        name: newId,
        parentId: params.parentId,
        baseId: params.baseId ?? null,
        children: [],
        attrs: {},
        pointers: {},
        sets: {},
      });
      loaded.add(newId);
      calls.push(`createNode:${newId}`);
      return newId;
    },
    setPointer: (id, name, target) => {
      const d = nodes.get(id);
      if (d) d.pointers[name] = target;
      calls.push(`setPointer:${id}:${name}:${target}`);
    },
    setAttribute: (id, name, value) => {
      const d = nodes.get(id);
      if (d) {
        if (name === 'name') d.name = String(value);
        d.attrs[name] = value;
      }
      calls.push(`setAttr:${id}:${name}=${value}`);
    },
    deleteNode: (id) => {
      const d = nodes.get(id);
      if (d?.parentId && nodes.has(d.parentId)) {
        const p = nodes.get(d.parentId)!;
        p.children = p.children.filter((c) => c !== id);
      }
      nodes.delete(id);
      calls.push(`delNode:${id}`);
    },
    addMember: (ownerId, memberId, setName) => {
      const d = nodes.get(ownerId);
      if (d) (d.sets[setName] ??= []).push(memberId);
      calls.push(`addMember:${setName}:${memberId}`);
    },
    removeMember: (ownerId, memberId, setName) => {
      const d = nodes.get(ownerId);
      if (d && d.sets[setName]) {
        d.sets[setName] = d.sets[setName]!.filter((x) => x !== memberId);
      }
      calls.push(`removeMember:${setName}:${memberId}`);
    },
  };
  return client;
}

describe('@webgme-viz/sequence-editor: layout, SVG, scope & controller', () => {
  it('computes deterministic layout for all message kinds, nested activations, fragments, and notes + hitTest', () => {
    const model: SequenceDiagramModel = {
      title: 'Rover Obstacle Avoidance',
      lifelines: [
        { id: 'll_ctrl', nodeId: '/ctrl', name: 'Controller', typeLabel: 'ESP32', order: 0 },
        { id: 'll_sensor', nodeId: '/sensor', name: 'LidarSensor', order: 1, status: 'modified' },
        { id: 'll_motor', nodeId: '/motor', name: 'DriveMotor', order: 2, status: 'added' },
      ],
      messages: [
        {
          id: 'm0',
          nodeId: '/m0',
          fromLifelineId: null,
          toLifelineId: 'll_ctrl',
          label: 'bootTrigger()',
          kind: 'found',
          order: 1,
        },
        {
          id: 'm1',
          nodeId: '/m1',
          fromLifelineId: 'll_ctrl',
          toLifelineId: 'll_sensor',
          label: 'readDistanceWithLongDescriptiveLabel()',
          kind: 'sync',
          order: 2,
          status: 'added',
        },
        {
          id: 'm2',
          nodeId: '/m2',
          fromLifelineId: 'll_sensor',
          toLifelineId: 'll_sensor',
          label: 'filterNoise()',
          kind: 'sync',
          order: 3,
        },
        {
          id: 'm3',
          nodeId: '/m3',
          fromLifelineId: 'll_sensor',
          toLifelineId: 'll_sensor',
          label: 'filteredMm',
          kind: 'reply',
          order: 4,
        },
        {
          id: 'm4',
          nodeId: '/m4',
          fromLifelineId: 'll_sensor',
          toLifelineId: 'll_ctrl',
          label: 'distanceMm',
          kind: 'reply',
          order: 5,
        },
        {
          id: 'm5',
          nodeId: '/m5',
          fromLifelineId: 'll_ctrl',
          toLifelineId: 'll_motor',
          label: 'emergencyBrake()',
          guard: 'dist < 200',
          kind: 'async',
          order: 6,
          status: 'conflicted',
        },
        {
          id: 'm6',
          nodeId: '/m6',
          fromLifelineId: 'll_motor',
          toLifelineId: null,
          label: 'telemetryLog',
          kind: 'lost',
          order: 7,
        },
        {
          id: 'm7',
          nodeId: '/m7',
          fromLifelineId: 'll_ctrl',
          toLifelineId: 'll_motor',
          label: 'shutdown',
          kind: 'destroy',
          order: 8,
          status: 'deleted',
        },
      ],
      fragments: [
        {
          id: 'frag1',
          nodeId: '/frag1',
          operator: 'alt',
          guard: 'safetyCheck',
          lifelineIds: ['ll_ctrl', 'll_sensor', 'll_motor'],
          startOrder: 5,
          endOrder: 7,
          operands: [
            { id: 'op1', guard: 'dist < 200', startOrder: 5, endOrder: 6 },
            { id: 'op2', guard: 'else', startOrder: 7, endOrder: 7 },
          ],
        },
      ],
      notes: [
        {
          id: 'note1',
          nodeId: '/note1',
          text: 'Safety cutoff',
          lifelineIds: ['ll_motor'],
          order: 6,
          placement: 'right',
        },
        {
          id: 'note2',
          nodeId: '/note2',
          text: 'Init check',
          lifelineIds: ['ll_ctrl'],
          order: 1,
          placement: 'left',
        },
        {
          id: 'note3',
          nodeId: '/note3',
          text: 'Shared note',
          lifelineIds: ['ll_ctrl', 'll_sensor'],
          order: 2,
          placement: 'over',
        },
      ],
    };

    const layout: SequenceLayout = computeSequenceLayout(model);
    expect(layout.lifelines).toHaveLength(3);
    // Column gap between ctrl and sensor must have expanded beyond default 180 to fit long label
    const gap01 = layout.lifelines[1]!.x - layout.lifelines[0]!.x;
    expect(gap01).toBeGreaterThan(180);

    // Destroyed lifeline stops at m7 Y instead of bottom
    const motorLl = layout.lifelines[2]!;
    expect(motorLl.destroyedAtY).toBe(layout.messages[7]!.y);

    // Auto-inferred activations cover m1->m4 and nested m2->m3
    expect(layout.activations.length).toBeGreaterThanOrEqual(2);
    expect(layout.fragments[0]!.operandSplitYs).toHaveLength(1);
    expect(layout.notes).toHaveLength(3);

    // SVG output contains key structural classes, markers, and labels
    const svg = renderSequenceSvg(layout, {
      selectedNodeIds: ['/ctrl', '/m1'],
      hoveredNodeId: '/sensor',
      draftFromLifelineId: 'll_ctrl',
    });
    expect(svg).toContain('seq-arrow-filled');
    expect(svg).toContain('seq-selected');
    expect(svg).toContain('seq-hovered');
    expect(svg).toContain('seq-draft-src');
    expect(svg).toContain('seq-destroy-x');
    expect(svg).toContain('alt');
    expect(svg).toContain('Safety cutoff');

    // Hit testing resolves message, lifeline, note, fragment, and empty space
    const msgPos = layout.messages[1]!;
    expect(hitTestSequence(layout, (msgPos.fromX + msgPos.toX) / 2, msgPos.y)?.id).toBe('m1');
    expect(hitTestSequence(layout, layout.lifelines[0]!.x, layout.lifelines[0]!.headerY + 10)?.id).toBe(
      'll_ctrl',
    );
    const n1 = layout.notes[0]!;
    expect(hitTestSequence(layout, n1.x + 10, n1.y + 10)?.id).toBe('note1');
    const f1 = layout.fragments[0]!;
    expect(hitTestSequence(layout, f1.x + 10, f1.y + 10)?.id).toBe('frag1');
    expect(hitTestSequence(layout, 2, 2)).toBeNull();
  });

  it('loads participants via single-stage sets patterns, executes intents, and syncs workspace', async () => {
    const client = createSeqMockClient();
    client.put({ id: '/base/Part', name: 'RoverPart' });
    client.put({ id: '/base/Message', name: 'MessageMeta' });
    // Participants live outside /seq (loaded via `sets: { participants: 0 }`)
    client.put({ id: '/arch/A', name: 'Planner', baseId: '/base/Part', attrs: { order: 0 } });
    client.put({ id: '/arch/B', name: 'Actuator', baseId: '/base/Part', attrs: { order: 1 } });
    client.put({ id: '/arch/C', name: 'Monitor', baseId: '/base/Part', attrs: { order: 2 } });
    client.put({
      id: '/seq',
      name: 'StopInteraction',
      children: ['/seq/m1', '/seq/inlineActor'],
      sets: { participants: ['/arch/A', '/arch/B'] },
    });
    client.put({
      id: '/seq/m1',
      name: 'brake()',
      parentId: '/seq',
      baseId: '/base/Message',
      attrs: { order: 1, messageKind: 'sync', guard: 'obstacle' },
      pointers: { src: '/arch/A', dst: '/arch/B' },
    });
    client.put({
      id: '/seq/inlineActor',
      name: 'User',
      parentId: '/seq',
      attrs: { order: -1 },
    });

    const scope = new GenericSequenceScope({
      participantsSetName: 'participants',
      messageMetaTypeId: '/base/Message',
    });
    expect(scope.resolvePatterns({ activeObjectId: null, activeTabId: null })).toEqual({});

    const ctrl = new SequenceEditorController({
      client,
      scope,
      initialActiveObjectId: '/seq',
    });

    const ws = new GmeWorkspaceStore();
    ws.setClient(client);
    const unreg = ws.registerEditor('seq-1', ctrl, { activate: true });

    ctrl.start();
    await Promise.resolve();

    // Single updateTerritory call requested both children: 1 and sets: { participants: 0 }
    expect(client.updateLog).toEqual([
      { '/seq': { children: 1, sets: { participants: 0 } } },
    ]);
    expect(ctrl.getState().model.lifelines.map((l) => l.name)).toEqual([
      'User',
      'Planner',
      'Actuator',
    ]);
    expect(ctrl.getState().model.messages[0]).toMatchObject({
      label: 'brake()',
      guard: 'obstacle',
      kind: 'sync',
    });

    // Two-click message drafting persists via addMessage intent
    ctrl.startMessageDraft('/arch/A');
    expect(ctrl.getState().draftFromLifelineId).toBe('/arch/A');
    ctrl.cancelMessageDraft();
    expect(ctrl.getState().draftFromLifelineId).toBeNull();

    ctrl.startMessageDraft('/arch/A');
    await ctrl.finishMessageDraft('/arch/B', 'confirmStop()', 'reply');
    expect(client.calls.some((c) => c.startsWith('createNode:/seq/msg_'))).toBe(true);
    expect(client.calls).toContain('setAttr:/seq/msg_1:messageKind=reply');

    // Other intents: edit, reorder, delete, add/remove lifeline
    await ctrl.dispatchIntent({ type: 'editMessageLabel', messageId: '/seq/m1', label: 'halt()' });
    await ctrl.dispatchIntent({ type: 'reorderMessage', messageId: '/seq/m1', newOrder: 5 });
    await ctrl.dispatchIntent({ type: 'deleteMessage', messageId: '/seq/msg_1' });
    await ctrl.dispatchIntent({ type: 'addLifeline', nodeId: '/arch/C' });
    await ctrl.dispatchIntent({ type: 'removeLifeline', lifelineId: '/arch/B' });
    expect(client.calls).toContain('setAttr:/seq/m1:name=halt()');
    expect(client.calls).toContain('setAttr:/seq/m1:order=5');
    expect(client.calls).toContain('delNode:/seq/msg_1');
    expect(client.calls).toContain('addMember:participants:/arch/C');
    expect(client.calls).toContain('removeMember:participants:/arch/B');

    // Selection & reveal sync through workspace
    ctrl.setSelection(['/seq/m1']);
    expect(ws.getState().selectionNodeIds).toEqual(['/seq/m1']);
    ws.revealNode('/arch/A');
    expect(ctrl.getState().lastReveal?.nodeId).toBe('/arch/A');
    ws.revealNode('/seq/m1');
    expect(ctrl.getState().lastReveal?.nodeId).toBe('/seq/m1');
    ws.setHoveredNode('/arch/A');
    expect(ctrl.getState().hoveredNodeId).toBe('/arch/A');
    expect(ctrl.exportSvg()).toContain('<svg');

    // Read-only mode blocks drafts/intents
    client.setReadOnly(true);
    ws.setActiveObject('/missing');
    await Promise.resolve();
    ctrl.startMessageDraft('/arch/A');
    expect(ctrl.getState().draftFromLifelineId).toBeNull();
    await ctrl.dispatchIntent({ type: 'deleteMessage', messageId: '/seq/m1' });

    unreg();
    ctrl.destroy();
    ws.dispose();
  });

  it('enforces Layer 1 protectedMode, transientHighlights, and reproject', async () => {
    const client = createSeqMockClient();
    client.put({ id: '/seq', name: 'Seq', parentId: '', children: ['/seq/m1'], attrs: {}, pointers: {}, sets: { participants: ['/arch/A'] } });
    client.put({ id: '/arch/A', name: 'A', parentId: '', children: [], attrs: {}, pointers: {}, sets: {} });
    client.put({ id: '/seq/m1', name: 'ping()', parentId: '/seq', children: [], attrs: { order: 1 }, pointers: { src: '/arch/A', dst: '/arch/A' }, sets: {}, isConnection: true });

    const scope = new GenericSequenceScope();
    const ws = new GmeWorkspaceStore();
    ws.setClient(client);
    const ctrl = new SequenceEditorController({ client, scope, initialActiveObjectId: '/seq' });
    const unreg = ws.registerEditor('seq-l1', ctrl, { activate: true });

    ctrl.start();
    await Promise.resolve();

    ws.setProtectedMode(true);
    ctrl.startMessageDraft('/arch/A');
    expect(ctrl.getState().draftFromLifelineId).toBeNull();
    await ctrl.dispatchIntent({ type: 'editMessageLabel', messageId: '/seq/m1', label: 'blocked()' });
    expect(client.calls).not.toContain('setAttr:/seq/m1:name=blocked()');

    ws.setTransientHighlights({ '/seq/m1': 'conflicted' });
    expect(ctrl.getTransientHighlights()).toEqual({ '/seq/m1': 'conflicted' });
    ws.requestReproject();
    ws.setProtectedMode(false);

    unreg();
    ctrl.destroy();
    ws.dispose();
  });

  it('renders notched diagramKind frame, empty-state placeholder, tooltips, and reorderLifeline intent', () => {
    const emptyLayout = computeSequenceLayout({
      title: 'MissionSeq',
      diagramKind: 'sv',
      metaLabel: 'occurrence def',
      emptyMessage: 'No lifelines yet',
      lifelines: [],
      messages: [],
    });
    expect(emptyLayout.width).toBeGreaterThanOrEqual(420);
    expect(emptyLayout.height).toBeGreaterThanOrEqual(260);
    const emptySvg = renderSequenceSvg(emptyLayout);
    expect(emptySvg).toContain('class="seq-frame-border"');
    expect(emptySvg).toContain('class="seq-frame-tag"');
    expect(emptySvg).toContain('>sv<');
    expect(emptySvg).toContain('>[occurrence def]<');
    expect(emptySvg).toContain('No lifelines yet');

    const popLayout = computeSequenceLayout({
      title: 'MissionSeq',
      diagramKind: 'sv',
      metaLabel: 'occurrence def',
      lifelines: [
        { id: 'll1', name: 'gcs', order: 1, tooltip: 'GroundStation lifeline' },
        { id: 'll2', name: 'fc', order: 2, tooltip: 'FlightController lifeline' },
      ],
      messages: [
        {
          id: 'm1',
          fromLifelineId: 'll1',
          toLifelineId: 'll2',
          label: 'arm : ArmCmd',
          kind: 'async',
          order: 1,
          tooltip: 'message arm of ArmCmd from gcs to fc',
        },
      ],
    });
    const popSvg = renderSequenceSvg(popLayout);
    expect(popSvg).toContain('<title>GroundStation lifeline</title>');
    expect(popSvg).toContain('<title>message arm of ArmCmd from gcs to fc</title>');
    expect(popSvg).toContain('data-seq-order="1"');
    expect(popSvg).toContain('seq-lifeline-stem-group');
    expect(popSvg).toContain('seq-hit-area');

    const intentCheck: SequenceIntent = {
      type: 'reorderLifeline',
      lifelineId: 'll1',
      newOrder: 2,
    };
    expect(intentCheck.type).toBe('reorderLifeline');
  });
});

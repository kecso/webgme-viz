import { describe, expect, it } from 'vitest';
import { findByName } from '../src/fixtures.mjs';
import { useLive } from './helpers/live';

/** The MetaEditor flavor (sheets, rules, drop chooser, part-browser concepts) on the real client. */
describe('MetaEditor on a live webgme server', () => {
  const live = useLive();

  it('projects the sheets of the SignalFlow metamodel, including the REAL rule format', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, viz, waitFor, sleep } = window.live;
        const client = await open('guest+SignalFlow');
        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor: viz.flavorMeta.createMetaEditorFlavor(),
          initialContext: { activeObjectId: '', activeTabId: 'MetaAspectSet_blocks' },
        });
        visualizer.start();
        const nm = (id: string) => String(client.getNode(id)?.getAttribute('name') ?? id);
        const sheet = async (id: string, count: number) => {
          if (visualizer.getContext().activeTabId !== id) visualizer.setContext({ activeTabId: id });
          await waitFor(() => visualizer.engine.getNodes().length === count, `${count} nodes on ${id}`, 15000);
          await sleep(150);
          return {
            nodes: visualizer.engine.getNodes().map((n) => n.displayName).sort(),
            edges: visualizer.engine
              .getEdges()
              .map((e) => `${e.kind}:${nm(e.src.nodeId)}>${nm(e.dst.nodeId)}:${e.labels?.name ?? ''}`)
              .sort(),
          };
        };
        const blocks = await sheet('MetaAspectSet_blocks', 5);
        const wiring = await sheet('MetaAspectSet_wiring', 2);
        const tabs = visualizer.engine.getTabs().tabs.map((t) => t.title);
        visualizer.destroy();
        return { blocks, wiring, tabs };
      }),
    );
    expect(r.tabs).toEqual(['META', 'Blocks', 'Wiring']);
    expect(r.blocks.nodes).toEqual(['Component', 'Gain', 'Sink', 'Source', 'System']);
    expect(r.blocks.edges).toEqual([
      'containment:System>Component:',
      'inheritance:Gain>Component:',
      'inheritance:Sink>Component:',
      'inheritance:Source>Component:',
    ]);
    expect(r.wiring.nodes).toEqual(['Port', 'Signal']);
    expect(r.wiring.edges).toEqual(['pointer:Signal>Port:dst', 'pointer:Signal>Port:src']);
  });

  it('edits the metamodel through intents and the two-way drop chooser; every change reaches the server', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, viz, waitFor, sleep, settle } = window.live;
        const seed = await open('guest+SignalFlow');
        const id = await fork(seed, 'guest+SignalFlow', 'MetaEdit');
        const client = await open(id);
        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor: viz.flavorMeta.createMetaEditorFlavor(),
          initialContext: { activeObjectId: '', activeTabId: 'MetaAspectSet_wiring' },
        });
        visualizer.start();
        await waitFor(() => visualizer.engine.getNodes().length === 2, 'the wiring sheet');

        const metaId = (name: string): string =>
          client.getAllMetaNodes().find((n: { getAttribute(k: string): string }) => n.getAttribute('name') === name).getId();
        const gain = metaId('Gain');
        const source = metaId('Source');
        const signal = metaId('Signal');
        const port = metaId('Port');
        const canvas = { kind: 'canvas' as const, worldPos: { x: 100, y: 300 } };
        const out: Record<string, unknown> = {};

        // Drop chooser: an existing concept can be shown on the sheet OR used as a base
        const offered = visualizer.evaluateDrop(
          { version: 1, items: [gain], effects: ['DRAG_ADD_MEMBER', 'DRAG_CREATE_INSTANCE'], sourceWidget: 'PartBrowser' },
          canvas,
        );
        out['offered'] = offered.actions.map((a) => a.id);
        await visualizer.executeDrop(offered.actions.find((a) => a.id === 'add-to-metasheet')!, offered.actions.length ? offered.payload : offered.payload, canvas);
        await waitFor(() => visualizer.engine.getNodes().length === 3, 'Gain shown on the sheet');
        const derived = visualizer.evaluateDrop(
          { version: 1, items: [source], effects: ['DRAG_CREATE_INSTANCE'], sourceWidget: 'PartBrowser' },
          { kind: 'canvas', worldPos: { x: 300, y: 300 } },
        );
        await visualizer.executeDrop(derived.actions.find((a) => a.id === 'create-derived-meta-type')!, derived.payload, derived.target);
        await waitFor(() => visualizer.engine.getNodes().length === 4, 'the derived type on the sheet');
        await sleep(200);

        // Rules, relations, sheets
        // The real client applies one commit per round trip: intents fired in the same tick would
        // overwrite each other, so (like a user) wait for each change to land before the next.
        const dispatch = async (intent: unknown) => {
          visualizer.engine.dispatchIntent(intent as never);
          await sleep(350);
        };
        await dispatch({ type: 'createEdge', src: { nodeId: gain }, dst: { nodeId: port }, edgeKind: 'containment' });
        await dispatch({ type: 'createEdge', src: { nodeId: signal }, dst: { nodeId: gain }, edgeKind: 'pointer', connectionTypeId: 'tap' });
        await dispatch({ type: 'createEdge', src: { nodeId: signal }, dst: { nodeId: gain }, edgeKind: 'set', connectionTypeId: 'taps' });
        await dispatch({
          type: 'editEdgeLabel',
          edgeId: viz.flavorMeta.encodeMetaEdgeId('containment', gain, port),
          field: 'dstText',
          newValue: '1..4',
        });
        await dispatch({ type: 'moveNodes', moves: [{ id: gain, x: 410, y: 222 }] });
        await dispatch({ type: 'addTab' });
        const tabs = visualizer.engine.getTabs().tabs;
        const added = tabs[tabs.length - 1]!;
        await dispatch({ type: 'renameTab', tabId: added.id, title: 'Scratch sheet' });

        // The rules come back through the real getOwnJsonMeta() in the real (parallel array) format
        await waitFor(
          () => visualizer.engine.getEdges().filter((e) => e.kind === 'containment' || e.kind === 'pointer' || e.kind === 'set').length >= 5,
          'the new relations',
          15000,
        );
        const raw = client.getNode(gain).getOwnJsonMeta().children;
        out['rawChildren'] = { items: raw.items, minItems: raw.minItems, maxItems: raw.maxItems };
        out['edgeKinds'] = visualizer.engine.getEdges().map((e) => e.kind).sort();
        out['tabs'] = visualizer.engine.getTabs().tabs.map((t) => t.title);
        await settle(client);
        // a second client sees the committed rules (a set has rule-level max -1, a pointer 1)
        const fresh = await open(id);
        const rules = fresh.getNode(signal).getOwnJsonMeta().pointers;
        out['ruleLimits'] = { tap: rules.tap.max, taps: rules.taps.max };
        out['validPointerNames'] = fresh.getNode(signal).getValidPointerNames();
        visualizer.destroy();
        return { id, out };
      }),
    );
    expect(r.out['offered']).toEqual(['add-to-metasheet', 'create-derived-meta-type']);
    expect(r.out['edgeKinds']).toEqual(expect.arrayContaining(['containment', 'pointer', 'set']));
    // the real getOwnJsonMeta() lists rule targets as PATH STRINGS with parallel minItems/maxItems
    const raw = r.out['rawChildren'] as { items: unknown[]; minItems: number[]; maxItems: number[] };
    expect(raw.items.every((item) => typeof item === 'string')).toBe(true);
    expect(raw.minItems).toHaveLength(raw.items.length);
    expect(r.out['tabs']).toContain('Scratch sheet');

    const state = await live.exportJson(r.id);
    const derived = findByName(state, 'Source_instance')!;
    expect(derived.pointers!['base']).toBe(findByName(state, 'Source')!.id!.replace(/^@guid:/, ''));
    const guid = (name: string) => findByName(state, name)!.id!.replace(/^@guid:/, '');
    expect(findByName(state, 'Gain')!.children_meta).toMatchObject({ [guid('Port')]: { min: 1, max: 4 } });
    const signalNode = findByName(state, 'Signal')!;
    expect(signalNode.pointer_meta).toHaveProperty('tap');
    expect(signalNode.pointer_meta).not.toHaveProperty('taps'); // sets are not pointer rules
    expect(r.out['ruleLimits']).toEqual({ tap: 1, taps: -1 });
    expect(r.out['validPointerNames']).toEqual(expect.arrayContaining(['src', 'dst', 'tap']));
    const sheets = state.registry!['MetaSheets'] as Array<{ SetID: string; title: string }>;
    expect(sheets.map((s) => s.title)).toEqual(['META', 'Blocks', 'Wiring', 'Scratch sheet']);
    const wiring = sheets.find((s) => s.title === 'Wiring')!;
    const members = Object.keys(state.member_registry![wiring.SetID]!);
    expect(members).toEqual(expect.arrayContaining([guid('Gain'), guid('Source_instance')]));
    expect((state.member_registry![wiring.SetID]![guid('Gain')] as { position: unknown }).position).toEqual({ x: 410, y: 222 });
  });

  it('renames and deletes pointer rules through the flavor actions (rule-level limits survive, empty rules are dropped)', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, viz, waitFor, sleep, settle } = window.live;
        const seed = await open('guest+SignalFlow');
        const id = await fork(seed, 'guest+SignalFlow', 'MetaRel');
        const client = await open(id);
        const flavor = viz.flavorMeta.createMetaEditorFlavor({
          onModalRequest: async (req: { kind: string }) => (req.kind === 'rename-relation' ? { name: 'dstPort' } : null),
        });
        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor,
          initialContext: { activeObjectId: '', activeTabId: 'MetaAspectSet_wiring' },
        });
        visualizer.start();
        await waitFor(() => visualizer.engine.getEdges().length === 2, 'the wiring pointers');
        const id0 = (name: string): string =>
          client.getAllMetaNodes().find((n: { getAttribute(k: string): string }) => n.getAttribute('name') === name).getId();
        const signal = id0('Signal');
        const port = id0('Port');
        const edge = (rel: string) => viz.flavorMeta.encodeMetaEdgeId('pointer', signal, port, rel);
        const names = () => client.getNode(signal).getOwnJsonMeta().pointers;

        await visualizer.invokeAction('meta:rename-relation', { edgeId: edge('dst') });
        await waitFor(() => names().dstPort && !names().dst, 'the renamed pointer', 10000);
        const renamed = { max: names().dstPort.max, items: names().dstPort.items.length, validNames: client.getNode(signal).getValidPointerNames() };
        await sleep(350);

        visualizer.engine.dispatchIntent({ type: 'deleteSelection', nodeIds: [], edgeIds: [edge('src')] });
        await waitFor(() => !names().src, 'the deleted pointer', 10000);
        await settle(client);
        return { id, renamed, left: Object.keys(names()).sort() };
      }),
    );
    expect(r.renamed.max).toBe(1);
    expect(r.renamed.items).toBe(1);
    expect(r.renamed.validNames).toContain('dstPort');
    expect(r.left).toEqual(['dstPort']);
    const state = await live.exportJson(r.id);
    expect(Object.keys(findByName(state, 'Signal')!.pointer_meta!).sort()).toEqual(['dstPort']);
  });

  it('loads a MetaSheet in 1 updateTerritory call using declarative sets patterns (PR #379)', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, viz, waitFor } = window.live;
        const seed = await open('guest+SignalFlow');
        const id = await fork(seed, 'guest+SignalFlow', 'SingleStageSets');
        const client = await open(id);
        const calls: unknown[] = [];
        const origUpdate = client.updateTerritory.bind(client);
        client.updateTerritory = (guid: string, patterns: unknown) => {
          calls.push(patterns);
          return origUpdate(guid, patterns);
        };

        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor: viz.flavorMeta.createMetaEditorFlavor(),
          initialContext: { activeObjectId: '', activeTabId: 'MetaAspectSet_blocks' },
        });
        visualizer.start();
        await waitFor(() => visualizer.engine.getNodes().length === 5, '5 blocks in 1 territory call', 15000);
        const nodes = visualizer.engine.getNodes().map((n) => n.displayName).sort();
        visualizer.destroy();
        client.updateTerritory = origUpdate;
        return { calls, nodes };
      }),
    );
    expect(r.calls).toEqual([{ '': { children: 0, sets: { MetaAspectSet_blocks: 0 } } }]);
    expect(r.nodes).toEqual(['Component', 'Gain', 'Sink', 'Source', 'System']);
  });
});

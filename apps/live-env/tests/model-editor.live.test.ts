import { describe, expect, it } from 'vitest';
import { childNames, findByName } from '../src/fixtures.mjs';
import { useLive } from './helpers/live';

/** The ModelEditor flavor (containment scope, connections, drops, clipboard) on the real client. */
describe('ModelEditor on a live webgme server', () => {
  const live = useLive();

  it('projects the Pipeline: boxes with their ports and Signal connections between ports', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, viz, waitFor, sleep, loadTerritory } = window.live;
        const client = await open('guest+SignalFlow');
        const stop = await loadTerritory(client, { '': { children: 1 } });
        const pipeline = client
          .getNode('')
          .getChildrenIds()
          .find((c: string) => client.getNode(c)?.getAttribute('name') === 'Pipeline');
        stop();
        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor: viz.flavorModel.createModelEditorFlavor(),
          initialContext: { activeObjectId: pipeline },
        });
        visualizer.start();
        await waitFor(() => visualizer.engine.getNodes().length === 3 && visualizer.engine.getEdges().length === 2, 'the pipeline scene', 15000);
        await sleep(100);
        const nm = (id: string) => String(client.getNode(id)?.getAttribute('name') ?? id);
        const out = {
          nodes: visualizer.engine.getNodes().map((n) => `${n.displayName}:${n.ports.length}`).sort(),
          edges: visualizer.engine.getEdges().map((e) => `${e.kind}:${nm(e.src.nodeId)}>${nm(e.dst.nodeId)}`).sort(),
          readOnly: visualizer.engine.readOnly,
          search: visualizer.search('gain').map(nm),
        };
        visualizer.destroy();
        return out;
      }),
    );
    expect(r.nodes).toEqual(['gain:2', 'sink:1', 'src:1']);
    expect(r.edges).toEqual(['Signal:gain>sink', 'Signal:src>gain']);
    expect(r.readOnly).toBe(false);
    expect(r.search).toEqual(['gain']);
  });

  it('edits the model through intents, drops and the clipboard; every change reaches the server', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, viz, waitFor, sleep, settle, loadTerritory } = window.live;
        const seed = await open('guest+SignalFlow');
        const id = await fork(seed, 'guest+SignalFlow', 'ModelEdit');
        const client = await open(id);
        const stop = await loadTerritory(client, { '': { children: 3 } });
        const find = (parent: string, name: string): string =>
          client.getNode(parent).getChildrenIds().find((c: string) => client.getNode(c)?.getAttribute('name') === name);
        const pipeline = find('', 'Pipeline');
        const src = find(pipeline, 'src');
        const gain = find(pipeline, 'gain');
        const sink = find(pipeline, 'sink');
        const srcOut = find(src, 'out');
        const sinkIn = find(sink, 'in');
        const gainMeta = client.getAllMetaNodes().find((n: { getAttribute(k: string): string }) => n.getAttribute('name') === 'Gain').getId();

        const flavor = viz.flavorModel.createModelEditorFlavor();
        const visualizer = new viz.visualizer.WebGMEVisualizer({ client, flavor, initialContext: { activeObjectId: pipeline } });
        visualizer.start();
        await waitFor(() => visualizer.engine.getNodes().length === 3, 'the pipeline scene', 15000);

        // The real client applies one commit per round trip: intents fired in the same tick would
        // overwrite each other, so (like a user) wait for each change to land before the next.
        const step = async (fn: () => void) => {
          fn();
          await sleep(350);
        };
        const dispatch = (intent: unknown) => step(() => visualizer.engine.dispatchIntent(intent as never));
        const out: Record<string, unknown> = {};

        await dispatch({ type: 'moveNodes', moves: [{ id: gain, x: 333, y: 222 }] });
        await dispatch({ type: 'editNodeLabel', nodeId: src, newValue: 'sensor' });

        // a new connection between two ports: the connection type comes from the meta rules
        out['connectionTypes'] = visualizer
          .getPossibleConnectionTypes({ nodeId: src, portId: srcOut }, { nodeId: sink, portId: sinkIn })
          .map((c: { label?: string }) => c.label);
        await dispatch({ type: 'createEdge', src: { nodeId: src, portId: srcOut }, dst: { nodeId: sink, portId: sinkIn } });
        await waitFor(() => visualizer.engine.getEdges().length === 3, 'the new connection', 10000);

        // part browser drop: "create instance here" of a concept
        const target = { kind: 'canvas' as const, worldPos: { x: 500, y: 400 } };
        const feedback = visualizer.evaluateDrop(
          { version: 1, items: [gainMeta], effects: ['DRAG_CREATE_INSTANCE'], sourceWidget: 'PartBrowser' },
          target,
        );
        out['dropActions'] = feedback.actions.map((a) => a.id);
        await step(() => void visualizer.executeDrop(feedback.actions[0]!, feedback.payload, target));
        await waitFor(() => visualizer.engine.getNodes().length === 4, 'the dropped instance', 10000);

        // clipboard: copy the sink (with its port) and paste it into the same container
        const scope = flavor.scope as { copySelection(n: string[], e: string[], c: unknown): unknown; pasteSelection(c: unknown, cl: unknown): string[] };
        scope.copySelection([sink], [], visualizer.getContext());
        await step(() => void scope.pasteSelection(visualizer.getContext(), client));
        await waitFor(() => visualizer.engine.getNodes().length === 5, 'the pasted copy', 10000);

        // delete the original connection src>gain
        const original = visualizer.engine.getEdges().find((e) => e.src.nodeId === src && e.dst.nodeId === gain)!;
        await dispatch({ type: 'deleteSelection', nodeIds: [], edgeIds: [original.id] });
        await waitFor(() => visualizer.engine.getEdges().length === 2, 'the connection to be deleted', 10000);

        await settle(client);
        stop();
        visualizer.destroy();
        return { id, out };
      }),
    );
    expect(r.out['dropActions']).toEqual(['create-instance']);

    const state = await live.exportJson(r.id);
    const pipeline = findByName(state, 'Pipeline')!;
    const names = childNames(pipeline);
    expect(names).toEqual(expect.arrayContaining(['sensor', 'gain', 'sink']));
    expect(names).not.toContain('src');
    expect(names.filter((n) => n === 'sink')).toHaveLength(2); // the pasted copy keeps the name
    // the dropped instance has no own name (it inherits "Gain") and derives from the Gain concept
    const gainConcept = findByName(state, 'Gain')!.id!.replace(/^@guid:/, '');
    expect((pipeline.children ?? []).filter((c) => c.pointers?.['base'] === gainConcept && !c.attributes?.['name'])).toHaveLength(1);
    expect(findByName(state, 'gain')!.registry!['position']).toEqual({ x: 333, y: 222 });
    const connections = (pipeline.children ?? []).filter((c) => c.pointers?.['src'] && c.pointers?.['dst']);
    expect(connections).toHaveLength(2); // gain>sink, plus the new sensor>sink; src>gain was deleted
  });

  it('is read-only on a selected commit: the scene shows, but intents change nothing', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, viz, waitFor, sleep, call, loadTerritory } = window.live;
        const client = await open('guest+SignalFlow');
        const commits: Array<{ _id: string }> = await call((cb) => client.getCommits('guest+SignalFlow', Date.now() + 1000, 10, cb));
        await call((cb) => client.selectCommit(commits[0]!._id, cb));
        await waitFor(() => client.getNode(''), 'the root of the selected commit');
        const stop = await loadTerritory(client, { '': { children: 1 } });
        const pipeline = client
          .getNode('')
          .getChildrenIds()
          .find((c: string) => client.getNode(c)?.getAttribute('name') === 'Pipeline');
        stop();
        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor: viz.flavorModel.createModelEditorFlavor(),
          initialContext: { activeObjectId: pipeline },
        });
        visualizer.start();
        await sleep(300);
        const nodes = visualizer.engine.getNodes();
        const first = nodes[0]!;
        const before = client.getNode(first.id).getRegistry('position');
        visualizer.engine.dispatchIntent({ type: 'moveNodes', moves: [{ id: first.id, x: 1, y: 1 }] });
        await sleep(300);
        const after = client.getNode(first.id).getRegistry('position');
        visualizer.destroy();
        return {
          commitReadOnly: client.isCommitReadOnly(),
          readOnly: visualizer.engine.readOnly,
          unchanged: JSON.stringify(before) === JSON.stringify(after),
          count: nodes.length,
        };
      }),
    );
    expect(r.commitReadOnly).toBe(true);
    expect(r.readOnly).toBe(true);
    expect(r.unchanged).toBe(true);
    expect(r.count).toBeGreaterThan(0);
  });
});

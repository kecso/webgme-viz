import { describe, expect, it } from 'vitest';
import { applyStates } from '../src/fixtures.mjs';
import { useLive } from './helpers/live';

/** `createClientLibraryService` and the read-only library viewer scope on the real client. */
describe('library manager on a live webgme server', () => {
  const live = useLive();

  it('adds libraries from a project, a URL, a file and a seed; lists, renames, refreshes and removes them', async () => {
    // A private copy of the library fixture, so the spec can change the "origin" afterwards
    const { targetId, libraryId } = await live.run((page) =>
      page.evaluate(async () => {
        const { createClient, fork } = window.live;
        const client = await createClient();
        return {
          targetId: await fork(client, 'guest+Scratch', 'LibTarget'),
          libraryId: await fork(client, 'guest+SignalLibrary', 'LibOrigin'),
        };
      }),
    );

    const first = await live.run((page) =>
      page.evaluate(
        async (target, origin) => {
          const { open, viz, waitFor, sleep } = window.live;
          const client = await open(target);
          const svc = viz.libraryManager.createClientLibraryService(client, { restBaseUrl: 'api/v1' });
          const names = () => svc.listLibraries().map((l) => l.name);
          const out: Record<string, unknown> = {};
          out['capabilities'] = viz.libraryManager.getLibraryCapabilities(svc);
          out['sourceProjects'] = (await svc.listSourceProjects!()).some((p) => p.id === origin);
          out['seeds'] = (await svc.listSeeds!()).includes('EmptyProject');

          await svc.addLibrary!('Signals', { kind: 'project', projectId: origin, branchName: 'master' });
          await waitFor(() => names().includes('Signals'), 'the library to appear');
          await sleep(300);
          const lib = svc.listLibraries().find((l) => l.name === 'Signals')!;
          const concepts = client
            .getAllMetaNodes()
            .filter((n: { getNamespace(): string }) => n.getNamespace() === 'Signals')
            .map((n: { getFullyQualifiedName(): string }) => n.getFullyQualifiedName())
            .sort();
          const rootNode = client.getNode(lib.rootId!);
          out['library'] = {
            origin: lib.origin,
            depth: lib.depth,
            concepts,
            sheets: lib.sheetCount,
            rootIsLibraryRoot: rootNode.isLibraryRoot(),
            rootNamespace: rootNode.getNamespace?.(),
            elementIsLibrary: client.getNode(lib.metaNodeIds[0]!).isLibraryElement(),
          };

          // URL source (project URL of this deployment) and seed source
          await svc.addLibrary!('ByUrl', {
            kind: 'url',
            url: `${location.origin}/?project=${encodeURIComponent(origin)}&branch=master`,
          });
          await svc.addLibrary!('Seeded', { kind: 'seed', seedName: 'EmptyProject' });
          await waitFor(() => names().includes('ByUrl') && names().includes('Seeded'), 'URL and seed libraries');

          // File source: export the origin project as a package, upload it, add it as a library
          const exported = await viz.projectManager
            .createClientProjectService(client, { restBaseUrl: 'api/v1' })
            .exportProject!({ projectId: origin, branchName: 'master' });
          const bytes = await (await fetch(`/${exported.downloadUrl}`)).arrayBuffer();
          const upload = await fetch('/rest/blob/createFile/Lib.webgmex', {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: bytes,
          });
          await svc.addLibrary!('ByFile', { kind: 'file', blobHash: Object.keys(await upload.json())[0]! });
          await waitFor(() => names().includes('ByFile'), 'file library');
          out['all'] = names().sort();
          out['byFileOrigin'] = svc.listLibraries().find((l) => l.name === 'ByFile')!.origin;
          out['duplicate'] = await svc.addLibrary!('Signals', { kind: 'seed', seedName: 'EmptyProject' }).then(
            () => 'added',
            (e: Error) => e.message,
          );
          return out;
        },
        targetId,
        libraryId,
      ),
    );
    expect(first['capabilities']).toEqual({ add: true, update: true, remove: true, rename: true, sourceProjects: true, seeds: true });
    expect(first['sourceProjects']).toBe(true);
    expect(first['seeds']).toBe(true);
    const lib = first['library'] as { origin: { projectId: string; branchName: string }; concepts: string[]; sheets: number } & Record<string, unknown>;
    expect(lib.origin).toMatchObject({ projectId: libraryId, branchName: 'master' });
    expect(lib.concepts).toEqual(
      ['Signals.Current', 'Signals.FCO', 'Signals.Meter', 'Signals.Power', 'Signals.Probe', 'Signals.Quantity', 'Signals.Voltage'].sort(),
    );
    expect(lib.sheets).toBe(3);
    expect(lib).toMatchObject({ depth: 0, rootIsLibraryRoot: true, elementIsLibrary: true });
    expect(first['all']).toEqual(['ByFile', 'ByUrl', 'Seeded', 'Signals']);
    // a package carries the info of the project it was exported from, so the origin is recorded
    expect(first['byFileOrigin']).toMatchObject({ projectId: libraryId });
    expect(first['duplicate']).not.toBe('added');

    // The origin changes on the server (authored as a JSON state) ...
    await applyStates({
      url: live.url,
      gmeConfig: live.gmeConfig(),
      projectId: libraryId,
      states: [
        {
          children: [{ id: '@name:Energy', attributes: { name: 'Energy' }, pointers: { base: '@meta:Quantity' } }],
          sets: { MetaAspectSet: ['@name:Energy'], MetaAspectSet_quantities: ['@name:Energy'] },
        },
      ],
    });

    // ... and is picked up by "refresh from origin", then rename and remove
    const second = await live.run((page) =>
      page.evaluate(
        async (target) => {
          const { open, viz, waitFor } = window.live;
          const client = await open(target);
          const svc = viz.libraryManager.createClientLibraryService(client, { restBaseUrl: 'api/v1' });
          await waitFor(() => svc.listLibraries().length === 4, 'libraries after reopening');
          const conceptCount = (name: string) => svc.listLibraries().find((l) => l.name === name)?.metaNodeIds.length;
          const before = conceptCount('Signals');
          await svc.updateLibrary!('Signals', null);
          await waitFor(() => conceptCount('Signals') === (before ?? 0) + 1, 'refreshed concept count', 15000);
          const energy = client
            .getAllMetaNodes()
            .map((n: { getFullyQualifiedName(): string }) => n.getFullyQualifiedName())
            .includes('Signals.Energy');

          await svc.renameLibrary!('Signals', 'Sig');
          await waitFor(() => svc.listLibraries().some((l) => l.name === 'Sig'), 'renamed library');
          const renamedConcepts = client
            .getAllMetaNodes()
            .filter((n: { getNamespace(): string }) => n.getNamespace() === 'Sig')
            .map((n: { getFullyQualifiedName(): string }) => n.getFullyQualifiedName());
          const oldNamespaceLeft = client.getAllMetaNodes().some((n: { getNamespace(): string }) => n.getNamespace() === 'Signals');

          await window.live.settle(client);
          await svc.removeLibrary!('Sig');
          await waitFor(() => !svc.listLibraries().some((l) => l.name === 'Sig'), 'removed library');
          await window.live.settle(client);
          return { before, energy, renamedConcepts, oldNamespaceLeft, remaining: svc.listLibraries().map((l) => l.name).sort() };
        },
        targetId,
      ),
    );
    expect(second.energy).toBe(true);
    expect(second.renamedConcepts).toContain('Sig.Energy');
    expect(second.oldNamespaceLeft).toBe(false);
    expect(second.remaining).toEqual(['ByFile', 'ByUrl', 'Seeded']);
  });

  it('shows a library metamodel read-only, sheet by sheet, through the MetaEditor flavor scoped to the library root', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, viz, waitFor, sleep } = window.live;
        const seed = await open('guest+Scratch');
        const id = await fork(seed, 'guest+Scratch', 'Viewer');
        const client = await open(id);
        const svc = viz.libraryManager.createClientLibraryService(client, { restBaseUrl: 'api/v1' });
        await svc.addLibrary!('Signals', { kind: 'project', projectId: 'guest+SignalLibrary', branchName: 'master' });
        await waitFor(() => svc.listLibraries().length === 1, 'the library');
        const lib = svc.listLibraries()[0]!;
        const sheets = viz.flavorMeta.readMetaSheets(client.getNode(lib.rootId!));

        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor: viz.flavorMeta.createMetaEditorFlavor(),
          initialContext: { activeObjectId: lib.rootId!, activeTabId: sheets[1]!.SetID, libraryRootId: lib.rootId! },
        });
        visualizer.start();
        const shape = async (sheetId: string, expectedNodes: number) => {
          if (visualizer.getContext().activeTabId !== sheetId) visualizer.setContext({ activeTabId: sheetId });
          await waitFor(() => visualizer.engine.getNodes().length === expectedNodes, `${expectedNodes} nodes on ${sheetId}`, 15000);
          await sleep(150);
          return {
            nodes: visualizer.engine.getNodes().map((n) => n.displayName).sort(),
            kinds: visualizer.engine.getEdges().map((e) => e.kind).sort(),
            readOnly: visualizer.engine.readOnly,
            tabs: visualizer.engine.getTabs().tabs.map((t) => t.title),
            editableTabs: visualizer.engine.getTabs().tabs.some((t) => t.deletable || t.renamable),
          };
        };
        const quantities = await shape(sheets[1]!.SetID, 4);
        const devices = await shape(sheets[2]!.SetID, 2);

        // a write attempt must be rejected by the read-only scope
        const rootNode = client.getNode(lib.rootId!);
        const beforeRegistry = JSON.stringify(rootNode.getMemberRegistry(sheets[2]!.SetID, rootNode.getMemberIds(sheets[2]!.SetID)[0], 'position'));
        visualizer.engine.dispatchIntent({ type: 'moveNodes', moves: [{ id: visualizer.engine.getNodes()[0]!.id, x: 999, y: 999 }] });
        await sleep(300);
        const afterRegistry = JSON.stringify(rootNode.getMemberRegistry(sheets[2]!.SetID, rootNode.getMemberIds(sheets[2]!.SetID)[0], 'position'));
        visualizer.destroy();
        return { sheetTitles: sheets.map((s) => s.title), quantities, devices, unchanged: beforeRegistry === afterRegistry };
      }),
    );
    expect(r.sheetTitles).toEqual(['META', 'Quantities', 'Devices']);
    expect(r.quantities.nodes).toEqual(['Signals.Current', 'Signals.Power', 'Signals.Quantity', 'Signals.Voltage']);
    expect(r.quantities.kinds).toEqual(['inheritance', 'inheritance', 'inheritance']);
    expect(r.devices.nodes).toEqual(['Signals.Meter', 'Signals.Probe']);
    expect(r.devices.kinds).toEqual(['containment']);
    expect(r.quantities.readOnly).toBe(true);
    expect(r.devices.readOnly).toBe(true);
    expect(r.quantities.editableTabs).toBe(false);
    expect(r.unchanged).toBe(true);
  });
});

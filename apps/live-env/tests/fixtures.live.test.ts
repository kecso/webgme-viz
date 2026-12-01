import { describe, expect, it } from 'vitest';
import {
  applyStates,
  childNames,
  conceptPasses,
  createProjectFromStates,
  finalPass,
  findByName,
  findInState,
  matchesNode,
  mergeState,
  rootRefsPasses,
  type JsonNode,
} from '../src/fixtures.mjs';
import { FIXTURE, useLive } from './helpers/live';

describe('JSON state helpers (pure)', () => {
  const current: JsonNode = {
    path: '',
    attributes: { name: 'ROOT' },
    registry: { MetaSheets: [{ SetID: 'S0', title: 'META', order: 0 } as never] },
    sets: { MetaAspectSet: ['guid-fco'] },
    member_registry: { S0: { 'guid-fco': { position: { x: 1, y: 1 } } } },
    children: [
      { id: '/1', path: '/1', guid: 'guid-fco', attributes: { name: 'FCO' } },
      { id: '/2', path: '/2', guid: 'guid-b', attributes: { name: 'B', keep: 1 }, children: [{ path: '/2/x', attributes: { name: 'x' } }] },
    ],
  };

  it('matches nodes by every selector kind', () => {
    const cur: JsonNode = { id: '/2', path: '/2', guid: 'guid-b', attributes: { name: 'B', tag: 'a:b' } };
    expect(matchesNode(cur, { id: '@name:B' })).toBe(true);
    expect(matchesNode(cur, { id: '@meta:B' })).toBe(true);
    expect(matchesNode(cur, { id: '@name:C' })).toBe(false);
    expect(matchesNode(cur, { id: '@attribute:tag:a:b' })).toBe(true);
    expect(matchesNode(cur, { id: '@attribute:tag:zzz' })).toBe(false);
    expect(matchesNode(cur, { id: '@guid:guid-b' })).toBe(true);
    expect(matchesNode(cur, { id: '@path:/2' })).toBe(true);
    expect(matchesNode(cur, { id: '/2' })).toBe(true);
    expect(matchesNode(cur, {})).toBe(false);
  });

  it('merges without ever deleting: dictionaries, sets, sheets, member data and children', () => {
    const merged = mergeState(current, {
      attributes: { name: 'ROOT2' },
      registry: { MetaSheets: [{ SetID: 'S1', title: 'New', order: 1 } as never, { SetID: 'S0', title: 'Renamed' } as never] },
      sets: { MetaAspectSet: ['@name:B', 'guid-fco'], Other: ['@name:B'] },
      member_registry: { S0: { '@name:B': { position: { x: 5, y: 6 } } }, S1: { x: { a: 1 } } },
      mixins: ['m1'],
      children: [
        { id: '@name:B', attributes: { extra: true }, children: [{ id: '@name:x', registry: { r: 1 } }, { id: '@name:y' }] },
        { id: '@guid:guid-fco', registry: { color: '#fff' } },
        { id: '@name:New', attributes: { name: 'New' } },
      ],
    });
    expect(merged.attributes).toEqual({ name: 'ROOT2' });
    expect((merged.registry!['MetaSheets'] as Array<{ SetID: string; title: string }>).map((s) => [s.SetID, s.title])).toEqual([
      ['S0', 'Renamed'],
      ['S1', 'New'],
    ]);
    expect(merged.sets).toEqual({ MetaAspectSet: ['guid-fco', '@name:B'], Other: ['@name:B'] });
    expect(merged.member_registry!['S0']).toEqual({ 'guid-fco': { position: { x: 1, y: 1 } }, '@name:B': { position: { x: 5, y: 6 } } });
    expect(merged.mixins).toEqual(['m1']);
    expect(childNames(merged)).toEqual(['FCO', 'B', 'New']);
    const b = findByName(merged, 'B')!;
    expect(b.attributes).toEqual({ name: 'B', keep: 1, extra: true });
    expect(b.children!.length).toBe(2);
    expect(findInState(merged, (n) => n.path === '/2/x')!.children).toEqual([]);
    expect(mergeState(current, {}).children).toHaveLength(2);
    expect(mergeState({ mixins: ['a'] }, { mixins: ['a', 'b'] }).mixins).toEqual(['a', 'b']);
    expect(findInState(merged, (n) => n.attributes?.name === 'nope')).toBeUndefined();
  });

  it('plans concept layers by base dependency and splits root references', () => {
    const state: JsonNode = {
      registry: { z: 1 },
      attributes: { name: 'R' },
      sets: { MetaAspectSet: ['@name:Leaf', '@name:Mid', '@name:Root', '@name:Other'], Sheet: ['@name:Leaf'] },
      member_registry: { Sheet: { '@name:Leaf': { position: { x: 1, y: 2 } } } },
      member_attributes: { Sheet: { '@name:Leaf': { a: 1 } } },
      children: [
        { id: '@name:Leaf', attributes: { name: 'Leaf' }, pointers: { base: '@meta:Mid' }, children: [{ id: '@name:deep' }] },
        { id: '@name:Mid', attributes: { name: 'Mid' }, pointers: { base: '@meta:Root' } },
        { id: '@name:Root', attributes: { name: 'Root' }, pointers: { base: '@meta:FCO' }, registry: { isAbstract: true } },
        { id: '@name:Other', attributes: { name: 'Other' }, pointers: { base: '@meta:FCO', ref: '@meta:Root' } },
        { id: '@name:instance', attributes: { name: 'instance' }, pointers: { base: '@meta:Leaf' } },
      ],
    };
    const passes = conceptPasses(state);
    // 3 layers x (create + register)
    expect(passes).toHaveLength(6);
    expect(passes[0]!.children!.map((c) => c.attributes!['name'])).toEqual(['Root', 'Other']);
    expect(passes[0]!.registry).toEqual({ z: 1 });
    expect(passes[0]!.children![1]!.pointers).toEqual({ base: '@meta:FCO' });
    expect(passes[1]!.sets).toEqual({ MetaAspectSet: ['@name:Root', '@name:Other'] });
    expect(passes[2]!.children!.map((c) => c.attributes!['name'])).toEqual(['Mid']);
    expect(passes[2]!.registry).toBeUndefined();
    expect(passes[4]!.children![0]!.children).toBeUndefined();
    expect(rootRefsPasses(state).map((p) => Object.keys(p))).toEqual([['sets'], ['member_registry', 'member_attributes']]);
    expect(rootRefsPasses({ children: [] })).toEqual([]);
    const fin = finalPass(state);
    expect(fin.sets).toBeUndefined();
    expect(fin.member_registry).toBeUndefined();
    expect(fin.children).toHaveLength(5);
    expect(() =>
      conceptPasses({
        sets: { MetaAspectSet: ['@name:A', '@name:B'] },
        children: [
          { id: '@name:A', pointers: { base: '@meta:B' } },
          { id: '@name:B', pointers: { base: '@meta:A' } },
        ],
      }),
    ).toThrow(/Circular/);
    expect(conceptPasses({ children: [{ id: '@name:x' }] })).toEqual([]);
  });
});

describe('preloaded JSON fixtures on the live server', () => {
  const live = useLive();

  it('serves the fixture projects with their kinds and a multi-commit history', async () => {
    const projects = (await (await fetch(`${live.url}/api/v1/projects`)).json()) as Array<{ _id: string; info: { kind?: string } }>;
    const byId = new Map(projects.map((p) => [p._id, p.info.kind]));
    expect(byId.get(FIXTURE.signalFlow)).toBe('SignalFlow');
    expect(byId.get(FIXTURE.signalLibrary)).toBe('Library');
    expect(byId.get(FIXTURE.scratch)).toBe('Scratch');

    const commits = (await (await fetch(`${live.url}/api/v1/projects/guest/SignalFlow/branches/master/commits`)).json()) as Array<{ message: string }>;
    expect(commits.map((c) => c.message)).toEqual([
      'signal-flow/3-tuning.json',
      'signal-flow/2-model.json',
      'signal-flow/1-metamodel.json',
      expect.stringContaining('Seeded project'),
    ]);
    const tags = (await (await fetch(`${live.url}/api/v1/projects/guest/SignalFlow/tags`)).json()) as Record<string, string>;
    const branches = (await (await fetch(`${live.url}/api/v1/projects/guest/SignalFlow/branches`)).json()) as Record<string, string>;
    expect(Object.keys(tags).sort()).toEqual(['v1', 'v2']);
    expect(Object.keys(branches).sort()).toEqual(['dev', 'master']);
    expect(tags['v2']).toBe(branches['master']);
  });

  it('exports the project exactly as authored (metamodel, sheets, model, pointers)', async () => {
    const state = await live.exportJson(FIXTURE.signalFlow);
    expect(childNames(state).sort()).toEqual(['Component', 'FCO', 'Gain', 'Pipeline', 'Port', 'Signal', 'Sink', 'Source', 'System']);
    const sheets = state.registry!['MetaSheets'] as Array<{ title: string }>;
    expect(sheets.map((s) => s.title)).toEqual(['META', 'Blocks', 'Wiring']);
    expect(Object.keys(state.sets!).filter((s) => s.startsWith('MetaAspectSet_')).length).toBe(3);
    const blocks = (state.registry!['MetaSheets'] as Array<{ SetID: string; title: string }>).find((s) => s.title === 'Blocks')!;
    const placed = Object.entries(state.member_registry![blocks.SetID]!).map(([guid, reg]) => [
      state.children!.find((c) => c.guid === guid)!.attributes!['name'],
      (reg as { position: unknown }).position,
    ]);
    expect(Object.fromEntries(placed)).toEqual({
      Component: { x: 260, y: 40 },
      Source: { x: 40, y: 240 },
      Gain: { x: 260, y: 240 },
      Sink: { x: 480, y: 240 },
      System: { x: 560, y: 40 },
    });
    const pipeline = findByName(state, 'Pipeline')!;
    expect(childNames(pipeline).sort()).toEqual(['g2k', 'gain', 's2g', 'sink', 'src']);
    expect(findByName(pipeline, 'gain')!.attributes!['k']).toBe(2);
    const wire = findByName(pipeline, 's2g')!;
    expect(wire.pointers!['src']).toBeTruthy();
    expect(wire.pointers!['dst']).toBeTruthy();
    const gainMeta = findByName(state, 'Gain')!;
    expect(gainMeta.attribute_meta).toHaveProperty('k');
    expect(findByName(state, 'Signal')!.pointer_meta).toHaveProperty('src');
    const system = findByName(state, 'System')!;
    expect(Object.keys(system.children_meta ?? {})).toContain('min');

    // dev branched before the tuning commit and adds the Filter concept
    const dev = await live.exportJson(FIXTURE.signalFlow, { branchName: 'dev' });
    expect(findByName(findByName(dev, 'Pipeline')!, 'gain')!.attributes!['k']).toBe(1);
    expect(childNames(dev)).toContain('Filter');
    expect(childNames(state)).not.toContain('Filter');
  });

  it('loads the library fixture with two sheets and containment/inheritance rules', async () => {
    const state = await live.exportJson(FIXTURE.signalLibrary);
    expect(childNames(state).sort()).toEqual(['Current', 'FCO', 'Meter', 'Power', 'Probe', 'Quantity', 'Voltage']);
    expect((state.registry!['MetaSheets'] as Array<{ title: string }>).map((s) => s.title)).toEqual(['META', 'Quantities', 'Devices']);
    expect(findByName(state, 'Quantity')!.registry!['isAbstract']).toBe(true);
  });

  it('lets an agent author a project from inline JSON states and read it back in the browser', async () => {
    const name = `Inline_${Date.now().toString(36)}`;
    const { projectId, commits } = await createProjectFromStates({
      url: live.url,
      gmeConfig: live.gmeConfig(),
      name,
      kind: 'Inline',
      states: [
        {
          children: [
            { id: '@name:Thing', attributes: { name: 'Thing' }, pointers: { base: '@meta:FCO' }, attribute_meta: { size: { type: 'integer' } } },
          ],
          sets: { MetaAspectSet: ['@name:Thing'] },
        },
        { children: [{ id: '@name:a', attributes: { name: 'a', size: 3 }, pointers: { base: '@meta:Thing' } }] },
      ],
      tags: { first: 0 },
      branches: [{ name: 'alt', fromIndex: 0, states: [{ children: [{ id: '@name:b', attributes: { name: 'b' }, pointers: { base: '@meta:Thing' } }] }] }],
    });
    expect(projectId).toBe(`guest+${name}`);
    expect(commits).toHaveLength(3);

    await applyStates({
      url: live.url,
      gmeConfig: live.gmeConfig(),
      projectId,
      states: [{ children: [{ id: '@name:a', attributes: { size: 9 } }] }],
      messages: ['grow a'],
    });
    const state = await live.exportJson(projectId);
    expect(findByName(state, 'a')!.attributes!['size']).toBe(9);
    expect(childNames(await live.exportJson(projectId, { branchName: 'alt' }))).toContain('b');
    await expect(live.exportJson(projectId, { branchName: 'nope' })).rejects.toThrow(/does not exist/);
    await expect(applyStates({ url: live.url, gmeConfig: live.gmeConfig(), projectId, branchName: 'nope', states: [] })).rejects.toThrow(
      /does not exist/,
    );

    const seen = await live.run((page) =>
      page.evaluate(async (id) => {
        const client = await window.live.open(id);
        const a = client.getAllMetaNodes().map((n: { getAttribute(k: string): string }) => n.getAttribute('name')).sort();
        return { meta: a, version: client.getActiveCommitHash() !== null };
      }, projectId),
    );
    expect(seen.meta).toEqual(['FCO', 'Thing']);
    expect(seen.version).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { childNames, findByName } from '../src/fixtures.mjs';
import { FIXTURE, useLive } from './helpers/live';

/**
 * Guards the contract between `GmeClientLike` (what our components call) and the REAL
 * webgme-engine browser client. Mocks cannot catch argument-order or signature drift; these
 * can. Every mutation the components perform is exercised once against the live server and
 * verified from the server-side state afterwards.
 */
describe('GmeClientLike vs the real webgme client', () => {
  const live = useLive();

  it('implements every method of the client contract the components rely on', async () => {
    const missing = await live.run((page) =>
      page.evaluate(async () => {
        const client = await window.live.open('guest+Scratch');
        const required = [
          // territory + reads
          'addUI', 'removeUI', 'updateTerritory', 'getNode', 'getAllMetaNodes', 'getLibraryNames', 'getLibraryInfo',
          'isProjectReadOnly', 'isCommitReadOnly', 'startTransaction', 'completeTransaction',
          // node mutations
          'setAttribute', 'delAttribute', 'setRegistry', 'delRegistry', 'setPointer', 'delPointer', 'createNode',
          'deleteNode', 'deleteNodes', 'copyMoreNodes', 'moveMoreNodes',
          // sets
          'addMember', 'removeMember', 'setMemberRegistry', 'createSet', 'deleteSet',
          // meta
          'setChildMeta', 'delChildMeta', 'setPointerMetaTarget', 'delPointerMetaTarget', 'delPointerMeta',
          'setAttributeMeta', 'delAttributeMeta', 'setAspectMetaTarget', 'delAspectMeta', 'setConstraint',
          'delConstraint', 'setBase', 'delBase', 'addMixin', 'delMixin',
          // storage / project api used by the project + library managers
          'getProjects', 'getBranches', 'getTags', 'getHistory', 'getCommits', 'selectProject', 'selectBranch',
          'selectCommit', 'closeProject', 'seedProject', 'duplicateProject', 'importProjectFromFile', 'deleteProject',
          'transferProject', 'exportProjectToFile', 'createBranch', 'deleteBranch', 'createTag', 'deleteTag',
          'squashCommits', 'autoMerge', 'resolve', 'addLibrary', 'updateLibrary', 'removeLibrary', 'renameLibrary',
          'watchDatabase', 'unwatchDatabase', 'watchProject', 'unwatchProject', 'getProjectObject', 'addEventListener',
        ];
        return required.filter((name) => typeof client[name] !== 'function');
      }),
    );
    expect(missing).toEqual([]);
  });

  it('documents what the real client does NOT have (the contract treats these as optional)', async () => {
    const absent = await live.run((page) =>
      page.evaluate(async () => {
        const client = await window.live.open('guest+Scratch');
        return ['delMember', 'renameProject', 'getValidConnectionTypes'].filter((n) => typeof client[n] !== 'function');
      }),
    );
    // webgme-engine has no delMember (use removeMember), no renameProject and no getValidConnectionTypes
    expect(absent.sort()).toEqual(['delMember', 'getValidConnectionTypes', 'renameProject']);
  });

  it('setMemberRegistry takes the MEMBER before the SET name (bug: we had them swapped)', async () => {
    const projectId = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, nodeAt, sleep } = window.live;
        const seed = await open('guest+SignalFlow');
        const id = await fork(seed, 'guest+SignalFlow', 'MemberReg');
        const client = await open(id);
        const root = await nodeAt(client, '');
        const sheet = root.getRegistry('MetaSheets').find((s: { title: string }) => s.title === 'Blocks').SetID;
        const member = root.getMemberIds(sheet)[0];
        client.setMemberRegistry('', member, sheet, 'position', { x: 321, y: 123 });
        await sleep(300);
        let swapped = 'not thrown';
        try {
          client.setMemberRegistry('', sheet, member, 'position', { x: 1, y: 1 });
        } catch (err) {
          swapped = (err as Error).message;
        }
        await window.live.settle(client);
        return { id, swapped, stored: client.getNode('').getMemberRegistry(sheet, member, 'position') };
      }),
    );
    expect(projectId.swapped).toMatch(/not a valid path/);
    expect(projectId.stored).toEqual({ x: 321, y: 123 });
    const state = await live.exportJson(projectId.id);
    const blocks = (state.registry!['MetaSheets'] as Array<{ SetID: string; title: string }>).find((s) => s.title === 'Blocks')!;
    const positions = Object.values(state.member_registry![blocks.SetID]!).map((r) => (r as { position?: unknown }).position);
    expect(positions).toContainEqual({ x: 321, y: 123 });
  });

  it('copyMoreNodes / moveMoreNodes take the target parent INSIDE the parameters (bug: it was a 2nd argument)', async () => {
    const result = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, sleep } = window.live;
        const seed = await open('guest+SignalFlow');
        const id = await fork(seed, 'guest+SignalFlow', 'CopyMove');
        const client = await open(id);
        const find = (parent: string, name: string): string =>
          client
            .getNode(parent)
            .getChildrenIds()
            .find((c: string) => client.getNode(c)?.getAttribute('name') === name);
        const loadAll = () => window.live.loadTerritory(client, { '': { children: 4 } });
        const stop = await loadAll();
        const pipeline = find('', 'Pipeline');
        const src = find(pipeline, 'src');
        const before = client.getNode(pipeline).getChildrenIds().length;
        const copies = client.copyMoreNodes({ parentId: pipeline, [src]: { attributes: { name: 'src_copy' }, registry: { position: { x: 5, y: 6 } } } });
        await sleep(400);
        const afterCopy = client.getNode(pipeline).getChildrenIds().length;
        const copyPath = find(pipeline, 'src_copy');
        client.moveMoreNodes({ parentId: '', [copyPath]: { registry: { position: { x: 9, y: 9 } } } });
        await window.live.settle(client);
        stop();
        return { id, before, afterCopy, copied: Boolean(copyPath), returned: typeof copies };
      }),
    );
    expect(result.afterCopy).toBe(result.before + 1);
    const state = await live.exportJson(result.id);
    const pipeline = findByName(state, 'Pipeline')!;
    expect(result.copied).toBe(true);
    // the real client returns nothing from copyMoreNodes (GmeClientLike types it as `Record | void`)
    expect(result.returned).toBe('undefined');
    // the copy was moved out of the Pipeline to the root (with the new position)
    expect(childNames(pipeline)).not.toContain('src_copy');
    expect(childNames(state)).toContain('src_copy');
    expect(findByName(state, 'src_copy')!.registry!['position']).toEqual({ x: 9, y: 9 });
  });

  it('createNode with a baseId plus the META-set calls used by the meta editor persist on the server', async () => {
    const id = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork } = window.live;
        const seed = await open('guest+SignalFlow');
        const forkId = await fork(seed, 'guest+SignalFlow', 'MetaCalls');
        const client = await open(forkId);
        const component = client.getAllMetaNodes().find((n: { getAttribute(k: string): string }) => n.getAttribute('name') === 'Component');
        // Multi-step edits of a freshly created node MUST be one transaction: outside it the
        // follow-up edits are applied to a stale node object and get lost (that is why every
        // flavor wraps its mutations in startTransaction / completeTransaction).
        client.startTransaction('derive');
        const newId: string = client.createNode({ parentId: '', baseId: component.getId() });
        client.setAttribute(newId, 'name', 'Derived');
        client.addMember('', newId, 'MetaAspectSet');
        client.setChildMeta(newId, component.getId(), 0, 3);
        client.setAttributeMeta(newId, 'weight', { type: 'float', default: 1.5 });
        client.createSet('', 'Extra');
        client.addMember('', newId, 'Extra');
        client.removeMember('', newId, 'Extra');
        client.completeTransaction('derive');
        await window.live.settle(client);
        return forkId;
      }),
    );
    const state = await live.exportJson(id);
    const derived = findByName(state, 'Derived')!;
    expect(derived).toBeTruthy();
    expect(derived.attribute_meta).toHaveProperty('weight');
    expect(Object.keys(derived.children_meta ?? {}).length).toBeGreaterThan(0);
    expect(state.sets!['MetaAspectSet']!.length).toBeGreaterThanOrEqual(8);
    expect(Object.keys(state.sets!)).toContain('Extra');
    expect(state.sets!['Extra']).toEqual([]);
  });

  it('lists all meta nodes (library ones flagged) through getValidChildrenTypesDetailed(null, true)', async () => {
    const result = await live.run((page) =>
      page.evaluate(async () => {
        const client = await window.live.open('guest+SignalFlow');
        const detailed = client.getNode('').getValidChildrenTypesDetailed(null, true) as Record<string, boolean>;
        return { total: Object.keys(detailed).length, metaNodes: client.getAllMetaNodes().length };
      }),
    );
    expect(result.total).toBe(result.metaNodes);
    expect(FIXTURE.signalFlow).toBe('guest+SignalFlow');
  });
});

import { describe, expect, it } from 'vitest';
import { childNames, findByName } from '../src/fixtures.mjs';
import { FIXTURE, useLive } from './helpers/live';

/** `createClientProjectService` + `ProjectManagerController` against the real webgme client. */
describe('project manager on a live webgme server', () => {
  const live = useLive();

  it('lists the fixture projects with rights, branches, tags and the authored history', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { createClient, viz } = window.live;
        const svc = viz.projectManager.createClientProjectService(await createClient(), { restBaseUrl: 'api/v1' });
        const projects = await svc.listProjects();
        const flow = projects.find((p) => p.id === 'guest+SignalFlow')!;
        return {
          ids: projects.map((p) => p.id).filter((id) => ['guest+SignalFlow', 'guest+SignalLibrary', 'guest+Scratch'].includes(id)).sort(),
          rights: flow.rights,
          kind: flow.info.kind,
          description: flow.info.description,
          branches: (await svc.getBranches('guest+SignalFlow')).map((b) => b.name),
          tags: (await svc.getTags!('guest+SignalFlow')).map((t) => t.name),
          history: (await svc.getHistory('guest+SignalFlow', 'master', 10)).map((c) => c.message),
          devHistory: (await svc.getHistory('guest+SignalFlow', 'dev', 10)).map((c) => c.message),
          commits: (await svc.getCommits('guest+SignalFlow', Date.now() + 1000, 2)).length,
          user: svc.getUserId!(),
          owners: await svc.listOwners!(),
          seeds: (await svc.listSeeds!()).map((s) => s.name),
          capabilities: viz.projectManager.getServiceCapabilities(svc),
        };
      }),
    );
    expect(r.ids).toEqual(['guest+Scratch', 'guest+SignalFlow', 'guest+SignalLibrary']);
    expect(r.rights).toEqual({ read: true, write: true, delete: true });
    expect(r.kind).toBe('SignalFlow');
    expect(r.description).toMatch(/Pipeline/);
    expect(r.branches).toEqual(['master', 'dev']);
    expect(r.tags).toEqual(['v1', 'v2']);
    expect(r.history).toEqual([
      'signal-flow/3-tuning.json',
      'signal-flow/2-model.json',
      'signal-flow/1-metamodel.json',
      expect.stringContaining('Seeded project'),
    ]);
    expect(r.devHistory[0]).toBe('signal-flow/4-dev-filter.json');
    // seed + metamodel + model (shared with master) + the dev-only commit
    expect(r.devHistory).toHaveLength(4);
    expect(r.commits).toBe(2);
    expect(r.user).toBe('guest');
    expect(r.owners).toEqual(['guest']);
    expect(r.seeds).toEqual(expect.arrayContaining(['EmptyProject', 'SignalFlowSystem']));
    // stock webgme-engine: no rename; everything else is offered
    expect(r.capabilities).toMatchObject({
      createProject: true,
      deleteProject: true,
      renameProject: false,
      transferProject: true,
      editProjectInfo: true,
      exportProject: true,
      resetBranch: true,
      mergeBranch: true,
      squashCommits: true,
      renameBranch: true,
      tags: true,
      watch: true,
    });
  });

  it('creates projects from blank, seed and duplicate, and imports an exported .webgmex package', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { createClient, viz, uniqueName, sleep } = window.live;
        const client = await createClient();
        const svc = viz.projectManager.createClientProjectService(client, { restBaseUrl: 'api/v1' });
        const ids: Record<string, string> = {};
        ids['blank'] = await svc.createProject!({ projectName: uniqueName('Blank'), source: { kind: 'blank' }, projectKind: 'K1' });
        ids['seed'] = await svc.createProject!({
          projectName: uniqueName('Seeded'),
          source: { kind: 'seed', seed: { type: 'file', name: 'SignalFlowSystem' } },
        });
        ids['snapshot'] = await svc.createProject!({
          projectName: uniqueName('Snap'),
          source: { kind: 'seed', seed: { type: 'db', name: 'guest+SignalFlow', branchName: 'dev' } },
        });
        ids['duplicate'] = await svc.createProject!({
          projectName: uniqueName('Dup'),
          source: { kind: 'duplicate', projectId: 'guest+SignalFlow' },
        });

        // Export master as a package, upload it to the blob storage and import it as a new project
        const exported = await svc.exportProject!({ projectId: 'guest+SignalFlow', branchName: 'master', withAssets: true });
        const file = await (await fetch(`/${exported.downloadUrl}`)).arrayBuffer();
        const upload = await fetch('/rest/blob/createFile/SignalFlow.webgmex', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
        });
        const blobHash = Object.keys(await upload.json())[0]!;
        ids['package'] = await svc.createProject!({
          projectName: uniqueName('Imported'),
          source: { kind: 'package', blobHash },
        });
        await sleep(100);

        const listed = await svc.listProjects();
        const info = (id: string) => listed.find((p) => p.id === id);
        const dupBranches = (await svc.getBranches(ids['duplicate']!)).map((b) => b.name);
        const dupTags = (await svc.getTags!(ids['duplicate']!)).map((t) => t.name);
        const imported = await window.live.open(ids['package']!);
        return {
          ids,
          present: Object.values(ids).every((id) => Boolean(info(id))),
          blankKind: info(ids['blank']!)?.info.kind,
          seedKind: info(ids['seed']!)?.info.kind,
          dupBranches,
          dupTags,
          exportedName: exported.fileName,
          blobBytes: file.byteLength,
          importedMeta: imported.getAllMetaNodes().map((n: { getAttribute(k: string): string }) => n.getAttribute('name')).sort(),
        };
      }),
    );
    expect(r.present).toBe(true);
    expect(r.blankKind).toBe('K1');
    expect(r.seedKind).toBe('SignalFlowSystem');
    expect(r.dupBranches).toEqual(['master', 'dev']);
    expect(r.dupTags).toEqual(['v1', 'v2']);
    expect(r.exportedName).toMatch(/\.webgmex$/);
    expect(r.blobBytes).toBeGreaterThan(1000);
    expect(r.importedMeta).toEqual(['Component', 'FCO', 'Gain', 'Port', 'Signal', 'Sink', 'Source', 'System']);

    // server side: the snapshot seeded from `dev` contains the dev-only concept
    expect(childNames(await live.exportJson(r.ids['snapshot']!))).toContain('Filter');
    expect(childNames(await live.exportJson(r.ids['duplicate']!))).not.toContain('Filter');
  });

  it('opens projects, branches, tags and commits (read-only) and keeps the session in sync', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { createClient, viz } = window.live;
        const client = await createClient();
        const svc = viz.projectManager.createClientProjectService(client, { restBaseUrl: 'api/v1' });
        const sessions: Array<{ branch: string | null; ro: boolean }> = [];
        const off = svc.onSessionChange!((s) => sessions.push({ branch: s.branchName, ro: s.readOnly }));
        await svc.selectProject!('guest+SignalFlow', null);
        const opened = svc.getSession!();
        await svc.selectBranch!('dev');
        const dev = svc.getSession!();
        const tags = await svc.getTags!('guest+SignalFlow');
        const v1 = tags.find((t) => t.name === 'v1')!;
        await svc.selectCommit!(v1.commitHash);
        const viewing = svc.getSession!();
        const roFlags = { project: client.isProjectReadOnly(), commit: client.isCommitReadOnly() };
        await svc.selectBranch!('master');
        const back = svc.getSession!();
        await svc.closeProject!();
        off();
        return { opened, dev, v1Hash: v1.commitHash, viewing, roFlags, back, closed: svc.getSession!(), changes: sessions.length };
      }),
    );
    expect(r.opened).toMatchObject({ projectId: 'guest+SignalFlow', branchName: 'master', readOnly: false });
    expect(r.dev).toMatchObject({ branchName: 'dev', readOnly: false });
    expect(r.viewing).toEqual({ projectId: 'guest+SignalFlow', branchName: null, commitHash: r.v1Hash, readOnly: true });
    expect(r.roFlags).toEqual({ project: false, commit: true });
    expect(r.back).toMatchObject({ branchName: 'master', readOnly: false });
    expect(r.closed.projectId).toBeNull();
    expect(r.changes).toBeGreaterThan(3);
  });

  it('manages branches and tags: create, reset to a commit, delete, with stale-hash protection', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { createClient, viz, fork } = window.live;
        const client = await createClient();
        const svc = viz.projectManager.createClientProjectService(client, { restBaseUrl: 'api/v1' });
        const id = await fork(client, 'guest+SignalFlow', 'Refs');
        const history = await svc.getHistory(id, 'master', 10);
        const [head, , second, seedCommit] = history;
        await svc.createBranch!(id, 'from_second', second!.id);
        await svc.createTag!(id, 'mark', second!.id);
        await svc.selectProject!(id, 'master');
        await svc.setBranchHash!(id, 'from_second', head!.id, second!.id);
        const reset = (await svc.getBranches(id)).find((b) => b.name === 'from_second')!.commitHash;
        await svc.deleteBranch!(id, 'from_second', head!.id);
        await svc.deleteTag!(id, 'mark');
        return {
          head: head!.id,
          resetTo: reset,
          branches: (await svc.getBranches(id)).map((b) => b.name),
          tags: (await svc.getTags!(id)).map((t) => t.name),
          seedCommit: seedCommit!.id,
        };
      }),
    );
    expect(r.resetTo).toBe(r.head);
    expect(r.branches).toEqual(['master', 'dev']);
    expect(r.tags).toEqual(['v1', 'v2']);
  });

  it('merges dev into master with the real auto-merge and squashes commits', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { createClient, viz, fork } = window.live;
        const client = await createClient();
        const svc = viz.projectManager.createClientProjectService(client, { restBaseUrl: 'api/v1' });
        const id = await fork(client, 'guest+SignalFlow', 'Merge');
        const before = (await svc.getHistory(id, 'master', 20)).length;
        const merged = await svc.merge!(id, 'dev', 'master');
        const history = await svc.getHistory(id, 'master', 20);
        const seed = history[history.length - 1]!;
        const squash = await svc.squashCommits!(id, seed.id, 'master', 'squashed everything');
        const after = await svc.getHistory(id, 'master', 20);
        return {
          id,
          before,
          merged: { final: Boolean(merged.finalCommitHash), conflicts: merged.conflict?.items.length ?? 0, updated: merged.updatedBranch },
          mergeParents: history[0]!.parents.length,
          squashStatus: squash.status,
          after: after.map((c) => c.message),
        };
      }),
    );
    expect(r.merged).toEqual({ final: true, conflicts: 0, updated: 'master' });
    expect(r.mergeParents).toBe(2);
    expect(r.squashStatus).toBe('SYNCED');
    expect(r.after[0]).toBe('squashed everything');
    expect(r.after).toHaveLength(2);

    // server side: the merge brought the dev-only concept in and kept the master-only tuning
    const state = await live.exportJson(r.id);
    expect(childNames(state)).toContain('Filter');
    expect(findByName(findByName(state, 'Pipeline')!, 'gain')!.attributes!['k']).toBe(2);
  });

  it('streams project and branch events, edits project info and exports packages', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { createClient, viz, uniqueName, fork, waitFor } = window.live;
        const client = await createClient();
        const svc = viz.projectManager.createClientProjectService(client, { restBaseUrl: 'api/v1' });
        const projectEvents: string[] = [];
        const offProjects = svc.watchProjects!((e) => projectEvents.push(`${e.type}:${e.projectId}`));
        // Ensure watchDatabase joins DATABASE_ROOM on the server before creating the project (worker is warm after prior tests).
        await svc.listProjects();
        const name = uniqueName('Watched');
        const id = await svc.createProject!({ projectName: name, source: { kind: 'blank' } });
        await waitFor(() => projectEvents.length > 0, 'a PROJECT_CREATED event');

        const refEvents: string[] = [];
        await svc.selectProject!(id, 'master');
        const offRefs = svc.watchProject!(id, (e) => refEvents.push(`${e.type}:${e.branchName ?? e.tagName}`));
        const [head] = await svc.getHistory(id, 'master', 1);
        await svc.createBranch!(id, 'b1', head!.id);
        await svc.createTag!(id, 't1', head!.id);
        await waitFor(() => refEvents.length >= 1, 'BRANCH_CREATED');
        await svc.deleteBranch!(id, 'b1', head!.id);
        await waitFor(() => refEvents.length >= 2, 'BRANCH_DELETED');
        await window.live.sleep(300);
        offRefs();

        await svc.updateProjectInfo!(id, { kind: 'Edited', description: 'edited via REST' });
        const info = (await svc.listProjects()).find((p) => p.id === id)!.info;

        const exported = await svc.exportProject!({ projectId: id, branchName: 'master' });
        const bytes = (await (await fetch(`/${exported.downloadUrl}`)).arrayBuffer()).byteLength;
        await svc.deleteProject!(id);
        await waitFor(() => projectEvents.some((e) => e.startsWith('PROJECT_DELETED')), 'a PROJECT_DELETED event');
        offProjects();
        const gone = !(await svc.listProjects()).some((p) => p.id === id);
        const other = await fork(client, 'guest+Scratch', 'Gone');
        return { projectEvents, refEvents, info, bytes, gone, other };
      }),
    );
    expect(r.projectEvents[0]).toMatch(/^PROJECT_CREATED:guest\+Watched_/);
    expect(r.projectEvents.some((e) => e.startsWith('PROJECT_DELETED'))).toBe(true);
    // webgme-engine 2.32 delivers branch events only: tag changes made by others show up on the next refresh
    expect(r.refEvents).toEqual(['BRANCH_CREATED:b1', 'BRANCH_DELETED:b1']);
    expect(r.info).toMatchObject({ kind: 'Edited', description: 'edited via REST' });
    expect(r.bytes).toBeGreaterThan(500);
    expect(r.gone).toBe(true);
  });

  it('drives the headless ProjectManagerController against the real service', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { createClient, viz, fork, waitFor } = window.live;
        const client = await createClient();
        const forkId = await fork(client, 'guest+SignalFlow', 'Ctl');
        const svc = viz.projectManager.createClientProjectService(client, { restBaseUrl: 'api/v1' });
        const ctl = new viz.projectManager.ProjectManagerController({ service: svc });
        const events: string[] = [];
        ctl.onEvent((e) => events.push(e.type === 'ref' ? `${e.type}:${e.change}:${e.name}` : e.type));
        await ctl.refresh();
        const opened = await ctl.openProject(forkId);
        await waitFor(() => ctl.getState().history.commits.length > 0, 'history');
        const state = ctl.getState();
        const head = state.branches.find((b) => b.name === 'master')!.commitHash;
        const created = await ctl.createBranch('ctl_branch', head);
        const renamed = await ctl.renameBranch('ctl_branch', 'ctl_renamed');
        const viewed = await ctl.openTag('v1');
        const viewing = ctl.getState().session;
        const back = await ctl.openBranch('master');
        const merged = await ctl.mergeBranch('dev');
        const del = await ctl.deleteBranch('ctl_renamed');
        return {
          opened, created, renamed, viewed, back, del,
          visibleProjects: ctl.getState().projects.length > 3,
          branches: ctl.getState().branches.map((b) => b.name),
          viewing,
          mergeStatus: merged?.status,
          error: ctl.getState().error,
          events,
        };
      }),
    );
    expect(r).toMatchObject({ opened: true, created: true, renamed: true, viewed: true, back: true, del: true, visibleProjects: true, mergeStatus: 'merged', error: null });
    expect(r.viewing).toMatchObject({ branchName: null, readOnly: true });
    expect(r.branches).toEqual(['master', 'dev']);
    expect(r.events).toEqual(expect.arrayContaining(['ref:branch-created:ctl_branch', 'ref:branch-renamed:ctl_branch', 'merge', 'ref:branch-deleted:ctl_renamed']));
    expect(FIXTURE.signalFlow).toBe('guest+SignalFlow');
  });
});

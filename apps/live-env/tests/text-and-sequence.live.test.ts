import { describe, expect, it } from 'vitest';
import { findByName } from '../src/fixtures.mjs';
import { useLive } from './helpers/live';

describe('TextEditor and SequenceEditor on a live webgme server (PR #379)', () => {
  const live = useLive();

  it('mounts <gme-text-editor> and <gme-sequence-editor> with <gme-app>, loads participants via sets, and persists edits & sync', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, viz, waitFor, settle } = window.live;
        viz.app.defineAppElement();
        viz.textEditor.defineTextEditorElement();
        viz.sequenceEditor.defineSequenceEditorElement();

        const seed = await open('guest+SignalFlow');
        const id = await fork(seed, 'guest+SignalFlow', 'TextSeq');
        const client = await open(id);

        // Locate FCO / Signal / Port / System in SignalFlow
        const allMeta = client.getAllMetaNodes();
        const fco = allMeta[0]!;
        const fcoId = fco.getId();

        // Load ROOT children briefly to grab existing nodes and create a sequence interaction node
        await new Promise<void>((resolve) => {
          let uid = '';
          uid = client.addUI({}, () => {
            client.removeUI(uid);
            resolve();
          });
          client.updateTerritory(uid, { '': { children: 2 } });
        });

        // Build an interaction container with two external participants (`participants` set) + 1 message child
        client.startTransaction('build sequence and text fixtures');
        const p1 = client.createNode({ parentId: '', baseId: fcoId }, { attributes: { name: 'Controller' } });
        const p2 = client.createNode({ parentId: '', baseId: fcoId }, { attributes: { name: 'MotorDriver' } });
        const seqNode = client.createNode(
          { parentId: '', baseId: fcoId },
          { attributes: { name: 'BrakeSequence', documentation: 'initial spec text' } },
        );
        const msg1 = client.createNode(
          { parentId: seqNode, baseId: fcoId },
          { attributes: { name: 'applyBrake()', order: 1, messageKind: 'sync', guard: 'dist < 200' } },
        );
        client.setPointer(msg1, 'src', p1);
        client.setPointer(msg1, 'dst', p2);
        client.createSet(seqNode, 'participants');
        client.addMember(seqNode, p1, 'participants');
        client.addMember(seqNode, p2, 'participants');
        client.completeTransaction('build sequence and text fixtures');
        await settle(client);

        // Create workspace host + both new web components sharing one GmeWorkspaceStore
        const appEl = document.createElement('gme-app') as HTMLElement & {
          workspace: InstanceType<typeof viz.visualizer.GmeWorkspaceStore>;
        };
        const textEl = document.createElement('gme-text-editor') as HTMLElement & {
          getController(): InstanceType<typeof viz.textEditor.TextEditorController> | null;
        };
        textEl.setAttribute('editor-id', 'sysml-text');
        textEl.setAttribute('attribute', 'documentation');
        textEl.setAttribute('language', 'sysml');

        const seqEl = document.createElement('gme-sequence-editor') as HTMLElement & {
          getController(): InstanceType<typeof viz.sequenceEditor.SequenceEditorController> | null;
        };
        seqEl.setAttribute('editor-id', 'sysml-seq');

        appEl.appendChild(textEl);
        appEl.appendChild(seqEl);
        document.body.appendChild(appEl);

        appEl.workspace.setClient(client, { projectId: id, branchName: 'master' });
        appEl.workspace.setActiveObject(seqNode);

        await waitFor(
          () => (seqEl.getController()?.getState().layout.lifelines.length ?? 0) === 2,
          '2 lifelines loaded via sets pattern',
          15000,
        );
        await waitFor(
          () => textEl.getController()?.getState().text === 'initial spec text',
          'text editor loaded attribute text',
          15000,
        );

        // Edit text in TextEditor and commit to real server
        const textCtrl = textEl.getController()!;
        textCtrl.setDraftText('updated brake specification');
        await textCtrl.commit();
        await settle(client);

        // Trigger SequenceEditor message draft + finishMessageDraft (persisted via createNode + setPointer + setAttribute)
        const seqCtrl = seqEl.getController()!;
        seqCtrl.startMessageDraft(p2);
        await seqCtrl.finishMessageDraft(p1, 'ackBrake()', 'reply');
        await settle(client);

        await waitFor(
          () => seqCtrl.getState().model.messages.length === 2,
          '2 messages in sequence layout',
          15000,
        );

        // Cross-editor reveal & selection check
        appEl.workspace.revealNode(p1);
        const seqSelection = seqCtrl.getSelection().nodeIds;
        const svgOut = seqCtrl.exportSvg();

        document.body.removeChild(appEl);
        return {
          id,
          lifelines: seqCtrl.getState().model.lifelines.map((l) => l.name).sort(),
          messages: seqCtrl.getState().model.messages.map((m) => `${m.kind}:${m.label}`),
          svgHasMarkers: svgOut.includes('seq-arrow-filled') && svgOut.includes('applyBrake()'),
          seqSelection,
        };
      }),
    );

    expect(r.lifelines).toEqual(['Controller', 'MotorDriver']);
    expect(r.messages).toEqual(['sync:applyBrake()', 'reply:ackBrake()']);
    expect(r.svgHasMarkers).toBe(true);
    expect(r.seqSelection.length).toBe(1);

    // Export project JSON from server and verify both text edit and new sequence message persisted!
    const state = await live.exportJson(r.id);
    const seqExport = findByName(state, 'BrakeSequence')!;
    expect(seqExport.attributes!['documentation']).toBe('updated brake specification');
    const ackExport = findByName(state, 'ackBrake()')!;
    expect(ackExport.attributes!['messageKind']).toBe('reply');
  });
});

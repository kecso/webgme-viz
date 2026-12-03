import { describe, expect, it, vi } from 'vitest';
import {
  GmeWorkspaceStore,
  type CascadePreviewInfo,
  type ConflictInfo,
  type DiffMergeMode,
  type GmeClientLike,
  type GmeNodeLike,
  type MergeChoice,
  type MergeCostInfo,
  type MergePerspective,
} from '@webgme-viz/visualizer';
import { MergeWorkbenchController, filterConflicts } from '../src/index.js';

function createDiffMergeMockClient() {
  let active = false;
  let mode: DiffMergeMode | null = null;
  let perspective: MergePerspective = 'tentative';
  let conflicts: ConflictInfo[] = [
    {
      conflictId: 'c1',
      kind: 'SET_SET',
      severity: 'REAL',
      vizHint: 'same-attribute',
      summary: 'Pump.status edited on both sides',
      primaryPath: '/plant/pump',
      counterparts: [{ path: '/library/comp', role: 'definition' }],
      pairEdges: [
        {
          mineOpId: 'op-m1',
          theirsOpId: 'op-t1',
          mineSummary: 'status = running',
          theirsSummary: 'status = stopped',
          mineAuthor: 'Mina',
          theirsAuthor: 'Tariq',
        },
      ],
      allowedChoices: ['mine', 'theirs', 'none'],
      currentChoice: null,
      resolved: false,
    },
    {
      conflictId: 'c2',
      kind: 'META_VIOLATION',
      severity: 'SOFT',
      vizHint: 'meta-vs-instance',
      summary: 'Soft warning on sensor',
      primaryPath: '/plant/sensor',
      pairEdges: [{ mineOpId: 'op-m2', mineSummary: 'override mode' }],
      allowedChoices: ['mine', 'both', 'none'],
      currentChoice: null,
      resolved: false,
    },
  ];
  let cost: MergeCostInfo = {
    parents: ['cMine', 'cTheirs'],
    authors: { mine: 'Mina', theirs: 'Tariq' },
    dropped: [],
    notes: [],
  };

  const nodes = new Map<string, GmeNodeLike>([
    [
      '/plant/pump',
      {
        getId: () => '/plant/pump',
        getParentId: () => '/plant',
        getChildrenIds: () => [],
        getAttribute: () => 'Pump',
        getRegistry: () => undefined,
        getConflictingNodeIds: () => ['/library/comp', '/plant/bay'],
      },
    ],
  ]);

  const client: GmeClientLike = {
    addUI: () => 't1',
    removeUI: () => {},
    updateTerritory: () => {},
    getNode: (id) => nodes.get(id) ?? null,
    isDiffMergeActive: () => active,
    getDiffMergeMode: () => mode,
    getMergePerspective: () => perspective,
    getAllConflicts: () => conflicts,
    getMergeCost: () => cost,
    startDiff: (_b, _t, _o, cb) => {
      active = true;
      mode = 'diff';
      cb?.(null, { mode: 'diff' });
    },
    startMerge: (_a, _m, _t, _o, cb) => {
      active = true;
      mode = 'merge';
      cb?.(null, { mode: 'merge', conflicts, cost });
    },
    getConflictCascadePreview: (conflictId, choice): CascadePreviewInfo => ({
      allowed: true,
      autoResolvedIds: choice === 'mine' ? ['c2'] : [],
      droppedOpsCount: 1,
      droppedSummaries: [
        {
          opId: 'op-t1',
          side: 'theirs',
          author: 'Tariq',
          path: '/plant/bay',
          summary: 'drop Bay change',
        },
      ],
    }),
    resolveConflict: (conflictId, choice, cb) => {
      conflicts = conflicts.map((c) =>
        c.conflictId === conflictId ? { ...c, resolved: true, currentChoice: choice } : c,
      );
      cost = {
        ...cost,
        dropped: [{ opId: 'op-t1', side: 'theirs', author: 'Tariq', path: '/plant/bay', summary: 'dropped' }],
      };
      cb?.(null, { conflictId, choice });
    },
    unresolveConflict: (conflictId, cb) => {
      conflicts = conflicts.map((c) =>
        c.conflictId === conflictId ? { ...c, resolved: false, currentChoice: null } : c,
      );
      cost = { ...cost, dropped: [] };
      cb?.(null, { conflictId });
    },
    setMergePerspective: (p, cb) => {
      perspective = p;
      cb?.(null, { perspective: p });
    },
    finalizeMerge: (_o, cb) => {
      active = false;
      mode = null;
      cb?.(null, { finalCommitHash: '#final123', cost });
    },
    endDiffMerge: (cb) => {
      active = false;
      mode = null;
      cb?.(null);
    },
  };

  return { client };
}

describe('MergeWorkbenchController', () => {
  it('filters conflicts by severity, side, and text query', () => {
    const { client } = createDiffMergeMockClient();
    const list = client.getAllConflicts!();
    expect(filterConflicts(list, { severity: 'all', side: 'all', query: '' })).toHaveLength(2);
    expect(filterConflicts(list, { severity: 'hard', side: 'all', query: '' }).map((c) => c.conflictId)).toEqual(['c1']);
    expect(filterConflicts(list, { severity: 'soft', side: 'all', query: '' }).map((c) => c.conflictId)).toEqual(['c2']);
    expect(filterConflicts(list, { severity: 'all', side: 'theirs', query: '' }).map((c) => c.conflictId)).toEqual(['c1']);
    expect(filterConflicts(list, { severity: 'all', side: 'mine', query: 'library' }).map((c) => c.conflictId)).toEqual(['c1']);
    expect(filterConflicts(list, { severity: 'unresolved', side: 'all', query: 'nope' })).toEqual([]);
  });

  it('coordinates protectedMode, transientHighlights, reproject, cascade previews, counterpart hook, and finalize', async () => {
    const { client } = createDiffMergeMockClient();
    const ws = new GmeWorkspaceStore();
    ws.setClient(client);
    const counterpartCalls: unknown[] = [];
    const ctl = new MergeWorkbenchController({
      client,
      workspace: ws,
      onInspectCounterpart: (ctx) => counterpartCalls.push(ctx),
    });

    const revealSpy = vi.spyOn(ws, 'revealNode');
    const reprojectSpy = vi.spyOn(ws, 'requestReproject');

    await ctl.startMerge('anc', 'mine', 'theirs');
    expect(ctl.getState().active).toBe(true);
    expect(ctl.getState().mode).toBe('merge');
    expect(ws.getState().protectedMode).toBe(true);
    expect(ws.getState().readOnly).toBe(true);
    expect(reprojectSpy).toHaveBeenCalledTimes(1);

    ctl.setFilter({ severity: 'unresolved' });
    expect(ctl.getState().filteredConflicts).toHaveLength(2);

    ctl.focusConflict('c1');
    expect(ctl.getState().focusedConflictId).toBe('c1');
    expect(ws.getState().transientHighlights['/plant/pump']).toBe('conflicted');
    expect(ws.getState().transientHighlights['/library/comp']).toBe('focus');
    expect(revealSpy).toHaveBeenCalledWith('/plant/pump');

    ctl.previewChoice('c1', 'mine');
    expect(ws.getState().transientHighlights['/plant/pump']).toBe('cascade-resolve');
    expect(ws.getState().transientHighlights['/plant/bay']).toBe('cascade-drop');

    ctl.clearChoicePreview();
    expect(ws.getState().transientHighlights['/plant/pump']).toBe('conflicted');
    expect(ws.getState().transientHighlights['/plant/bay']).toBeUndefined();

    const cp = ctl.inspectCounterpart('c1');
    expect(cp?.counterpartPaths).toEqual(['/library/comp', '/plant/bay']);
    expect(counterpartCalls).toHaveLength(1);
    expect(ctl.inspectCounterpart('missing')).toBeNull();

    await ctl.setPerspective('mine');
    expect(ctl.getState().perspective).toBe('mine');

    await ctl.resolveConflict('c1', 'mine');
    expect(ctl.getState().unresolvedCount).toBe(1);
    expect(ctl.getState().cost?.dropped).toHaveLength(1);

    await ctl.unresolveConflict('c1');
    expect(ctl.getState().unresolvedCount).toBe(2);

    await ctl.resolveConflict('c1', 'mine');
    await ctl.resolveConflict('c2', 'both' as MergeChoice);
    expect(ctl.getState().unresolvedCount).toBe(0);

    const finalized = await ctl.finalizeMerge();
    expect((finalized as { finalCommitHash: string }).finalCommitHash).toBe('#final123');
    expect(ctl.getState().active).toBe(false);
    expect(ws.getState().protectedMode).toBe(false);
    expect(ws.getState().transientHighlights).toEqual({});

    await ctl.startDiff('base', 'target');
    expect(ctl.getState().mode).toBe('diff');
    expect(ws.getState().protectedMode).toBe(true);
    await ctl.close();
    expect(ctl.getState().active).toBe(false);
    expect(ws.getState().protectedMode).toBe(false);
  });

  it('propagates client errors cleanly without leaving busy stuck true', async () => {
    const emptyClient: GmeClientLike = {
      addUI: () => 't1',
      removeUI: () => {},
      updateTerritory: () => {},
      getNode: () => null,
    };
    const ctl = new MergeWorkbenchController({ client: emptyClient });
    await expect(ctl.startMerge('a', 'b', 'c')).rejects.toThrow('startMerge');
    await expect(ctl.startDiff('a', 'b')).rejects.toThrow('startDiff');
    await expect(ctl.resolveConflict('c1', 'mine')).rejects.toThrow('resolveConflict');
    await expect(ctl.unresolveConflict('c1')).rejects.toThrow('unresolveConflict');
    await expect(ctl.setPerspective('mine')).rejects.toThrow('setMergePerspective');
    await expect(ctl.finalizeMerge()).rejects.toThrow('finalizeMerge');

    const failingClient: GmeClientLike = {
      ...emptyClient,
      isDiffMergeActive: () => true,
      startMerge: (_a, _m, _t, _o, cb) => cb?.(new Error('boom')),
      endDiffMerge: (cb) => cb?.('end failed'),
    };
    ctl.setClient(failingClient);
    await expect(ctl.startMerge('a', 'b', 'c')).rejects.toThrow('boom');
    expect(ctl.getState().error).toBe('boom');
    expect(ctl.getState().busy).toBe(false);

    await expect(ctl.close()).rejects.toThrow('end failed');
    expect(ctl.getState().error).toBe('end failed');
    expect(ctl.getState().busy).toBe(false);
  });
});

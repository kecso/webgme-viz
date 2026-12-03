import { describe, expect, it } from 'vitest';
import { useLive } from './helpers/live';

describe('Aim 2 MergeWorkbench, ElkLayout, Console, and Layer 1 hooks (live server)', () => {
  const live = useLive();

  it('lays out with ElkLayoutEngine, enforces protectedMode across components, renders Layer 1 annotations, and coordinates Console', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, viz, waitFor, loadTerritory } = window.live;
        viz.app.defineAppElement();
        viz.diagramCanvas.defineDiagramCanvasElement();
        viz.propertyEditor.definePropertyEditorElement();
        viz.partBrowser.definePartBrowserElement();
        viz.textEditor.defineTextEditorElement();
        viz.mergeWorkbench.defineMergeWorkbenchElement();
        viz.console.defineConsoleElement();

        const seed = await open('guest+SignalFlow');
        const id = await fork(seed, 'guest+SignalFlow', 'MergeAim2');
        const client = await open(id);

        // Load SignalFlow Pipeline so we have real WebGME nodes + connections
        const stopInit = await loadTerritory(client, { '': { children: 3 } });

        const rootNode = client.getNode('');
        const pipelineId = rootNode
          .getChildrenIds()
          .find((cid: string) => client.getNode(cid)?.getAttribute('name') === 'Pipeline')!;
        const pipelineChildIds = client.getNode(pipelineId).getChildrenIds() as string[];
        const gainId = pipelineChildIds.find(
          (cid) => String(client.getNode(cid)?.getAttribute('name') ?? '').toLowerCase() === 'gain',
        )!;
        const srcId = pipelineChildIds.find(
          (cid) => String(client.getNode(cid)?.getAttribute('name') ?? '').toLowerCase() === 'src',
        )!;
        stopInit();

        // Build <gme-app> + all components
        const appEl = document.createElement('gme-app') as HTMLElement & {
          workspace: InstanceType<typeof viz.visualizer.GmeWorkspaceStore>;
        };
        const canvasEl = document.createElement('gme-diagram-canvas') as InstanceType<
          typeof viz.diagramCanvas.GmeDiagramCanvasElement
        >;
        const propEl = document.createElement('gme-property-editor') as HTMLElement & {
          shadowRoot: ShadowRoot;
        };
        const partEl = document.createElement('gme-part-browser') as HTMLElement & {
          shadowRoot: ShadowRoot;
        };
        const textEl = document.createElement('gme-text-editor') as HTMLElement & {
          getController(): InstanceType<typeof viz.textEditor.TextEditorController> | null;
        };
        textEl.setAttribute('attribute', 'name');
        const mwEl = document.createElement('gme-merge-workbench') as HTMLElement & {
          getController(): InstanceType<typeof viz.mergeWorkbench.MergeWorkbenchController>;
        };
        const consoleEl = document.createElement('gme-console') as HTMLElement & {
          store: InstanceType<typeof viz.console.ConsoleStore>;
          shadowRoot: ShadowRoot;
        };

        appEl.append(canvasEl, propEl, partEl, textEl, mwEl, consoleEl);
        document.body.appendChild(appEl);

        // Augment real client with Aim 2 session surface over the real SignalFlow nodes
        let mergeActive = false;
        let perspective: 'tentative' | 'ancestor' | 'mine' | 'theirs' = 'tentative';
        let resolved = false;

        const origGetNode = client.getNode.bind(client);
        client.getNode = (nid: string) => {
          const n = origGetNode(nid);
          if (!n || !mergeActive) return n;
          if (nid === gainId) {
            return new Proxy(n, {
              get(target, prop) {
                if (prop === 'getDiffStatus') return () => (resolved ? 'modified' : 'conflicted');
                if (prop === 'getConflicts') {
                  return () =>
                    resolved
                      ? []
                      : [{ conflictId: 'c1', kind: 'SET_SET', summary: 'Gain.name clash' }];
                }
                if (prop === 'getAttributeDiff') {
                  return (attr: string) =>
                    attr === 'name'
                      ? {
                          subcategory: 'attribute',
                          propertyId: 'name',
                          status: resolved ? 'modified' : 'conflicted',
                          before: 'Gain',
                          mine: 'GainA',
                          theirs: 'GainB',
                          authors: { mine: 'Mina', theirs: 'Tariq' },
                          conflictId: resolved ? null : 'c1',
                          vizHint: 'same-attribute',
                        }
                      : { subcategory: 'attribute', propertyId: attr, status: 'unchanged' };
                }
                if (prop === 'getConflictingNodeIds') return () => [srcId];
                const v = Reflect.get(target, prop);
                return typeof v === 'function' ? v.bind(target) : v;
              },
            });
          }
          if (nid === srcId) {
            return new Proxy(n, {
              get(target, prop) {
                if (prop === 'getDiffStatus') return () => 'deleted';
                const v = Reflect.get(target, prop);
                return typeof v === 'function' ? v.bind(target) : v;
              },
            });
          }
          return n;
        };

        client.isDiffMergeActive = () => mergeActive;
        client.getDiffMergeMode = () => (mergeActive ? 'merge' : null);
        client.getMergePerspective = () => perspective;
        client.getAllConflicts = () => [
          {
            conflictId: 'c1',
            kind: 'SET_SET',
            severity: 'REAL',
            vizHint: 'same-attribute',
            summary: 'Gain.name edited concurrently',
            primaryPath: gainId,
            counterparts: [{ path: srcId, role: 'usage' }],
            allowedChoices: ['mine', 'theirs', 'none'],
            currentChoice: resolved ? 'mine' : null,
            resolved,
          },
        ];
        client.getMergeCost = () => ({
          parents: ['cM', 'cT'],
          authors: { mine: 'Mina', theirs: 'Tariq' },
          dropped: resolved
            ? [{ side: 'theirs', author: 'Tariq', path: srcId, summary: 'dropped Source edit' }]
            : [],
          notes: [],
        });
        client.startMerge = (_a: unknown, _m: unknown, _t: unknown, _o: unknown, cb: (e: unknown, r?: unknown) => void) => {
          mergeActive = true;
          cb(null, { mode: 'merge' });
        };
        client.getConflictCascadePreview = () => ({
          allowed: true,
          autoResolvedIds: [],
          droppedOpsCount: 1,
          droppedSummaries: [{ side: 'theirs', author: 'Tariq', path: srcId, summary: 'drop Source' }],
        });
        client.resolveConflict = (_cid: string, _ch: unknown, cb: (e: unknown, r?: unknown) => void) => {
          resolved = true;
          cb(null, { resolved: true });
        };
        client.setMergePerspective = (p: typeof perspective, cb: (e: unknown, r?: unknown) => void) => {
          perspective = p;
          cb(null, { perspective: p });
        };
        client.finalizeMerge = (_o: unknown, cb: (e: unknown, r?: unknown) => void) => {
          mergeActive = false;
          cb(null, { finalCommitHash: '#finalized' });
        };

        appEl.workspace.setClient(client, { projectId: id, branchName: 'master' });

        // Create layout-free ModelEditor flavor powered by ElkLayoutEngine
        const baseFlavor = viz.flavorModel.createModelEditorFlavor();
        const elkFlavor = {
          ...baseFlavor,
          id: 'model-elk',
          autoLayout: true,
          persistLayout: false,
          defaultLayout: new viz.layoutElk.ElkLayoutEngine(),
        };
        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor: elkFlavor,
          initialContext: { activeObjectId: pipelineId },
        });
        canvasEl.attachVisualizer(visualizer);
        appEl.workspace.registerEditor('main', visualizer, { canvas: canvasEl, activate: true });
        visualizer.start();

        await waitFor(
          () => visualizer.engine.getNodes().length >= 2 && visualizer.engine.getNode(gainId) !== undefined,
          'ELK-laid-out SignalFlow nodes',
          15000,
        );
        const elkPos = visualizer.engine.getNode(gainId)!;

        // Capture pluggable counterpart event
        let counterpartEventDetail: unknown = null;
        mwEl.addEventListener('gme-inspect-counterpart', (ev) => {
          counterpartEventDetail = (ev as CustomEvent).detail;
        });

        const mw = mwEl.getController();
        await mw.startMerge('anc', 'mine', 'theirs');
        await waitFor(() => visualizer.engine.getNode(gainId)?.status === 'conflicted', 'Layer 1 enrichment');

        const protectedWhileActive = appEl.workspace.getState().protectedMode;
        const canvasLocked = visualizer.engine.readOnly;
        const textLocked = textEl.getController()?.getState().readOnly ?? false;
        const partDisabled =
          partEl.shadowRoot.querySelector('.pb-item')?.getAttribute('aria-disabled') === 'true';

        // Select Gain -> PropertyEditor should show 3-way diff chips & Sets tab if present
        appEl.workspace.setSelection([gainId]);
        await waitFor(
          () => Boolean(propEl.shadowRoot.querySelector('.pe-diff-chips')),
          'PropertyEditor 3-way diff chips',
        );

        // Hover cascade preview -> temporary border highlight classes appear on canvas
        mw.previewChoice('c1', 'mine');
        const cascadeClasses = {
          gainHasResolve: Boolean(
            canvasEl.shadowRoot
              ?.querySelector(`[data-node-id="${gainId}"]`)
              ?.classList.contains('hl-cascade-resolve'),
          ),
          srcHasDrop: Boolean(
            canvasEl.shadowRoot
              ?.querySelector(`[data-node-id="${srcId}"]`)
              ?.classList.contains('hl-cascade-drop'),
          ),
          srcIsGhost: Boolean(
            canvasEl.shadowRoot
              ?.querySelector(`[data-node-id="${srcId}"]`)
              ?.classList.contains('is-ghost'),
          ),
        };
        mw.clearChoicePreview();
        mw.inspectCounterpart('c1');

        await mw.resolveConflict('c1', 'mine');
        await mw.finalizeMerge();

        const protectedAfterFinalize = appEl.workspace.getState().protectedMode;

        // Console captured workspace transitions & supports clickable nodePath reveal
        consoleEl.store.error('Budget exceeded', { source: 'z3', nodePath: gainId });
        const jumpLink = consoleEl.shadowRoot.querySelector('.cn-link') as HTMLElement | null;
        jumpLink?.click();
        const selectionAfterConsoleClick = visualizer.engine.getSelection().nodeIds;

        visualizer.destroy();
        document.body.removeChild(appEl);

        return {
          elkPositioned: elkPos.x > 0 && elkPos.y > 0,
          protectedWhileActive,
          canvasLocked,
          textLocked,
          partDisabled,
          cascadeClasses,
          counterpartCount: (counterpartEventDetail as { counterpartPaths?: string[] } | null)?.counterpartPaths?.length ?? 0,
          protectedAfterFinalize,
          consoleHasProtectedLog: consoleEl.store
            .getState()
            .entries.some((e) => e.message.includes('protectedMode -> ON')),
          selectionAfterConsoleClick,
          gainId,
        };
      }),
    );

    expect(r.elkPositioned).toBe(true);
    expect(r.protectedWhileActive).toBe(true);
    expect(r.canvasLocked).toBe(true);
    expect(r.textLocked).toBe(true);
    expect(r.partDisabled).toBe(true);
    expect(r.cascadeClasses).toEqual({
      gainHasResolve: true,
      srcHasDrop: true,
      srcIsGhost: true,
    });
    expect(r.counterpartCount).toBe(1);
    expect(r.protectedAfterFinalize).toBe(false);
    expect(r.consoleHasProtectedLog).toBe(true);
    expect(r.selectionAfterConsoleClick).toEqual([r.gainId]);
  });
});

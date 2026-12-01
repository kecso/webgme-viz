import { describe, expect, it } from 'vitest';
import { childNames, findByName } from '../src/fixtures.mjs';
import { useLive } from './helpers/live';

/** `<gme-part-browser>` with SVG previews on the real client and server. */
describe('Part Browser on a live webgme server', () => {
  const live = useLive();

  it('lists the valid parts of the container with their SVG rendering, in list and grid layout', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, viz, waitFor, sleep, loadTerritory } = window.live;
        const client = await open('guest+SignalFlow');
        const stop = await loadTerritory(client, { '': { children: 1 } });
        const pipeline = client.getNode('').getChildrenIds().find((c: string) => client.getNode(c)?.getAttribute('name') === 'Pipeline');
        stop();
        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor: viz.flavorModel.createModelEditorFlavor(),
          initialContext: { activeObjectId: pipeline },
        });
        visualizer.start();
        await waitFor(() => visualizer.engine.getNodes().length === 3, 'the pipeline scene', 15000);

        viz.partBrowser.definePartBrowserElement();
        const el = document.createElement('gme-part-browser') as HTMLElement & {
          attachVisualizer(v: unknown): void;
          getPreviewCache(): { getStats(): { size: number; hits: number; misses: number; warmRuns: number } };
        };
        el.setAttribute('auto-wire', 'false');
        document.body.appendChild(el);
        el.attachVisualizer(visualizer);
        await sleep(100);
        const statsAfterAttach = el.getPreviewCache().getStats();

        const rows = () => [...el.shadowRoot!.querySelectorAll<HTMLElement>('.pb-item')];
        const describeRows = () =>
          rows().map((row) => ({
            name: row.querySelector('.pb-item-name')!.textContent,
            hasSvg: Boolean(row.querySelector('.pb-preview svg')),
            svgText: row.querySelector('.pb-preview svg')?.textContent ?? '',
            fills: [...row.querySelectorAll('.pb-preview svg rect')].map((n) => n.getAttribute('fill')),
          }));
        const list = describeRows();
        const listIsGrid = el.shadowRoot!.querySelector('.pb-list')!.classList.contains('pb-grid');

        (el.shadowRoot!.querySelector('button[aria-label="Grid view"]') as HTMLElement).click();
        await sleep(50);
        const gridIsGrid = el.shadowRoot!.querySelector('.pb-list')!.classList.contains('pb-grid');
        const gridCount = rows().length;
        (el.shadowRoot!.querySelector('button[aria-label="List view"]') as HTMLElement).click();
        await sleep(50);
        const statsAfterToggle = el.getPreviewCache().getStats();

        el.remove();
        visualizer.destroy();
        return { list, listIsGrid, gridIsGrid, gridCount, statsAfterAttach, statsAfterToggle };
      }),
    );
    // Component is abstract and Signal is a connection: both hidden by default
    expect(r.list.map((p) => p.name)).toEqual(['Gain', 'Sink', 'Source']);
    for (const part of r.list) {
      expect(part.hasSvg).toBe(true);
      expect(part.svgText).toContain(part.name!);
    }
    expect(r.list.find((p) => p.name === 'Gain')!.fills).toContain('#dcfce7');
    expect(r.list.find((p) => p.name === 'Sink')!.fills).toContain('#fee2e2');
    expect(r.listIsGrid).toBe(false);
    expect(r.gridIsGrid).toBe(true);
    expect(r.gridCount).toBe(3);
    // All META nodes were eagerly pre-warmed on attach, and toggling list/grid served 100% cache hits
    expect(r.statsAfterAttach.warmRuns).toBeGreaterThanOrEqual(1);
    expect(r.statsAfterAttach.size).toBeGreaterThanOrEqual(5);
    expect(r.statsAfterAttach.hits).toBeGreaterThanOrEqual(3);
    expect(r.statsAfterToggle.misses).toBe(r.statsAfterAttach.misses);
    expect(r.statsAfterToggle.hits).toBeGreaterThan(r.statsAfterAttach.hits);
  });

  it('creates an instance on click, from the keyboard and by drag payload; the server stores them', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, viz, waitFor, sleep, settle, loadTerritory } = window.live;
        const seed = await open('guest+SignalFlow');
        const id = await fork(seed, 'guest+SignalFlow', 'PartBrowser');
        const client = await open(id);
        const stop = await loadTerritory(client, { '': { children: 1 } });
        const pipeline = client.getNode('').getChildrenIds().find((c: string) => client.getNode(c)?.getAttribute('name') === 'Pipeline');
        stop();
        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor: viz.flavorModel.createModelEditorFlavor(),
          initialContext: { activeObjectId: pipeline },
        });
        visualizer.start();
        await waitFor(() => visualizer.engine.getNodes().length === 3, 'the pipeline scene', 15000);

        viz.partBrowser.definePartBrowserElement();
        const el = document.createElement('gme-part-browser') as HTMLElement & { attachVisualizer(v: unknown): void };
        el.setAttribute('auto-wire', 'false');
        document.body.appendChild(el);
        el.attachVisualizer(visualizer);
        const selected: string[] = [];
        el.addEventListener('gme-part-select', (e) => selected.push((e as CustomEvent<{ item: { name: string } }>).detail.item.name));
        await sleep(100);
        const row = (name: string) =>
          [...el.shadowRoot!.querySelectorAll<HTMLElement>('.pb-item')].find((r) => r.querySelector('.pb-item-name')!.textContent === name)!;

        // Real client: one commit per round trip, so wait between creations
        row('Gain').click();
        await waitFor(() => visualizer.engine.getNodes().length === 4, 'the clicked Gain', 10000);
        await sleep(350);
        row('Sink').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await waitFor(() => visualizer.engine.getNodes().length === 5, 'the Sink created by keyboard', 10000);
        await sleep(350);

        let payload: unknown = null;
        const data = new DataTransfer();
        const drag = new DragEvent('dragstart', { bubbles: true, dataTransfer: data });
        row('Source').dispatchEvent(drag);
        payload = JSON.parse(data.getData('application/x-webgme-drag+json') || 'null');

        const positions = visualizer.engine.getNodes().map((n) => `${n.x},${n.y}`);
        await settle(client);
        el.remove();
        visualizer.destroy();
        return { id, selected, payload, positions };
      }),
    );
    expect(r.selected).toEqual(['Gain', 'Sink']);
    expect(r.payload).toMatchObject({ version: 1, sourceWidget: 'PartBrowser', effects: ['DRAG_CREATE_INSTANCE'] });
    expect(new Set(r.positions).size).toBe(r.positions.length); // successive clicks fan out

    const state = await live.exportJson(r.id);
    const pipeline = findByName(state, 'Pipeline')!;
    const instances = (pipeline.children ?? []).filter((c) => !c.attributes?.['name']);
    expect(instances).toHaveLength(2);
    expect(childNames(pipeline).filter(Boolean)).toEqual(expect.arrayContaining(['src', 'gain', 'sink']));
  });

  it('shows previews for every concept (and library concepts) in the MetaEditor flavor', async () => {
    const r = await live.run((page) =>
      page.evaluate(async () => {
        const { open, fork, viz, waitFor, sleep } = window.live;
        const seed = await open('guest+Scratch');
        const id = await fork(seed, 'guest+Scratch', 'PartBrowserMeta');
        const client = await open(id);
        const svc = viz.libraryManager.createClientLibraryService(client, { restBaseUrl: 'api/v1' });
        await svc.addLibrary!('Signals', { kind: 'project', projectId: 'guest+SignalLibrary', branchName: 'master' });
        await waitFor(() => svc.listLibraries().length === 1, 'the library');
        await sleep(300);
        const visualizer = new viz.visualizer.WebGMEVisualizer({
          client,
          flavor: viz.flavorMeta.createMetaEditorFlavor(),
          initialContext: { activeObjectId: '', activeTabId: 'MetaAspectSet' },
        });
        visualizer.start();
        viz.partBrowser.definePartBrowserElement();
        const el = document.createElement('gme-part-browser') as HTMLElement & { attachVisualizer(v: unknown): void };
        el.setAttribute('auto-wire', 'false');
        document.body.appendChild(el);
        el.attachVisualizer(visualizer);
        await waitFor(() => el.shadowRoot!.querySelectorAll('.pb-item').length > 1, 'the parts', 10000);
        const parts = [...el.shadowRoot!.querySelectorAll<HTMLElement>('.pb-item')].map((row) => ({
          name: row.querySelector('.pb-item-name')!.textContent,
          hasSvg: Boolean(row.querySelector('.pb-preview svg')),
        }));
        el.remove();
        visualizer.destroy();
        return parts;
      }),
    );
    expect(r.length).toBeGreaterThan(3);
    expect(r.map((p) => p.name)).toEqual(expect.arrayContaining(['Signals.Meter', 'Signals.Probe']));
    expect(r.every((p) => p.hasSvg)).toBe(true);
  });
});

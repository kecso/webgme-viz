import { describe, expect, it } from 'vitest';
import { GmeWorkspaceStore } from '@webgme-viz/visualizer';
import { ConsoleStore } from '../src/index.js';

describe('ConsoleStore', () => {
  it('records structured logs, enforces ring buffer, filters by level/source/query, and exports JSON', () => {
    const store = new ConsoleStore({ maxEntries: 10 });
    const unsub = store.subscribe(() => {});

    store.debug('init done', { source: 'engine' });
    store.info('loaded tree', { source: 'sylvii', nodePath: '/sys/a' });
    store.warn('port unconjugated', { source: 'arch-audit', nodePath: '/sys/p1' });
    store.error('INV_01 violated', {
      source: 'z3',
      nodePath: '/sys/req1',
      sourceSpan: { filePath: 'rover.sysml', startLine: 12 },
      data: { minRange: 250 },
    });
    store.pass('SC-01 clean', { source: 'mergme' });

    const st = store.getState();
    expect(st.entries).toHaveLength(5);
    expect(st.counts).toEqual({ debug: 1, info: 1, warn: 1, error: 1, pass: 1 });
    expect(st.sources).toEqual(['arch-audit', 'engine', 'mergme', 'sylvii', 'z3']);

    store.toggleLevelFilter('error');
    expect(store.getState().filteredEntries.map((e) => e.source)).toEqual(['z3']);
    store.toggleLevelFilter('error');
    store.setFilter({ source: 'sylvii' });
    expect(store.getState().filteredEntries).toHaveLength(1);
    store.setFilter({ source: '', query: '250' });
    expect(store.getState().filteredEntries).toHaveLength(1);
    expect(JSON.parse(store.exportJson())).toHaveLength(1);

    store.setPaused(true);
    expect(store.log({ message: 'ignored while paused' })).toBeNull();
    expect(store.logBatch([{ message: 'ignored' }])).toEqual([]);
    store.setPaused(false);

    for (let i = 0; i < 12; i++) {
      store.info(`item ${i}`);
    }
    expect(store.getState().entries).toHaveLength(10);

    store.clear();
    expect(store.getState().entries).toEqual([]);
    unsub();
  });

  it('attaches to GmeWorkspaceStore to mirror notifications, protectedMode, and reproject ticks', () => {
    const ws = new GmeWorkspaceStore();
    const store = new ConsoleStore();
    const detach = store.attachWorkspace(ws);

    ws.pushNotification({ message: 'Connected', severity: 'success', source: 'bridge' });
    ws.pushNotification({ message: 'Out of sync', severity: 'warning', source: 'bridge' });
    ws.setProtectedMode(true);
    ws.requestReproject();

    const msgs = store.getState().entries.map((e) => `${e.level}:${e.message}`);
    expect(msgs).toContain('pass:Connected');
    expect(msgs).toContain('warn:Out of sync');
    expect(msgs).toContain('debug:protectedMode -> ON');
    expect(msgs).toContain('debug:reproject revision #1');

    detach();
  });
});

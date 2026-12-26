import { describe, expect, it, vi } from 'vitest';
import {
  GmeWorkspaceStore,
  TERRITORY_EVENT_COMPLETE,
  TERRITORY_EVENT_LOAD,
  type GmeClientLike,
  type GmeNodeLike,
  type TerritoryEvent,
  type TerritoryPatterns,
} from '@webgme-viz/visualizer';
import {
  TextEditorController,
  countDecorationsBySeverity,
  createAttributeTextProvider,
  createMonacoTextEditorAdapter,
  findNodeAtPosition,
  findSpanForNode,
  isPositionInReadOnlyRange,
  mergeDecorations,
  applyTextChanges,
  mapOffsetThroughChanges,
  mergeText3,
  type ITextDocumentProvider,
  type MonacoCodeEditorLike,
  type MonacoLike,
  type MonacoModelDeltaDecoration,
  type TextChange,
  type TextEditContext,
  type TextEditorBackendAdapter,
  type TextNodeSpan,
  type TextProjection,
} from '../src/index.js';

interface NodeRecord {
  id: string;
  name: string;
  attrs: Record<string, unknown>;
}

function createTextMockClient(initialReadOnly = false) {
  const nodes = new Map<string, NodeRecord>();
  const loaded = new Set<string>();
  const callbacks = new Map<string, (events: TerritoryEvent[]) => void>();
  let nextUi = 1;
  let ro = initialReadOnly;

  const wrap = (d: NodeRecord): GmeNodeLike => ({
    getId: () => d.id,
    getParentId: () => (d.id === '' ? null : ''),
    getChildrenIds: () => [],
    getAttribute: (k) => (k === 'name' ? d.name : d.attrs[k]),
    getRegistry: () => undefined,
  });

  const client: GmeClientLike & {
    put(id: string, name: string, attrs?: Record<string, unknown>): void;
    setReadOnly(next: boolean): void;
  } = {
    put(id, name, attrs = {}) {
      nodes.set(id, { id, name, attrs: { name, ...attrs } });
    },
    setReadOnly(next) {
      ro = next;
    },
    addUI: (_ctx, cb) => {
      const id = `tu_${nextUi++}`;
      callbacks.set(id, cb);
      return id;
    },
    removeUI: (id) => {
      callbacks.delete(id);
    },
    updateTerritory: (id, patterns: TerritoryPatterns) => {
      const cb = callbacks.get(id);
      if (!cb) return;
      const events: TerritoryEvent[] = [];
      for (const nodeId of Object.keys(patterns)) {
        if (nodes.has(nodeId)) {
          loaded.add(nodeId);
          events.push({ eid: nodeId, etype: TERRITORY_EVENT_LOAD });
        }
      }
      events.push({ eid: null, etype: TERRITORY_EVENT_COMPLETE });
      cb(events);
    },
    getNode: (id) => (loaded.has(id) && nodes.has(id) ? wrap(nodes.get(id)!) : null),
    isProjectReadOnly: () => ro,
    setAttribute: (id, k, v) => {
      const d = nodes.get(id);
      if (!d) return;
      d.attrs[k] = v;
      if (k === 'name') d.name = String(v);
    },
  };
  return client;
}

describe('@webgme-viz/text-editor: spans, providers, Monaco adapter & Workspace sync', () => {
  it('resolves tightest nested span, read-only ranges, and decoration counts/merges', () => {
    const spans: TextNodeSpan[] = [
      { nodeId: '/pkg', startLine: 1, startCol: 1, endLine: 10, endCol: 2, label: 'Pkg' },
      { nodeId: '/pkg/part', startLine: 3, startCol: 3, endLine: 5, endCol: 4, label: 'Part' },
      { nodeId: '/pkg/part/port', startLine: 4, startCol: 5, endLine: 4, endCol: 22, label: 'Port' },
    ];
    expect(findNodeAtPosition(spans, 4, 10)?.nodeId).toBe('/pkg/part/port');
    expect(findNodeAtPosition(spans, 3, 4)?.nodeId).toBe('/pkg/part');
    expect(findNodeAtPosition(spans, 2, 1)?.nodeId).toBe('/pkg');
    expect(findNodeAtPosition(spans, 1, 0)).toBeNull();
    expect(findNodeAtPosition(spans, 3, 1)?.nodeId).toBe('/pkg');
    expect(findNodeAtPosition(spans, 5, 5)?.nodeId).toBe('/pkg');
    expect(findNodeAtPosition(spans, 10, 5)).toBeNull();
    expect(findNodeAtPosition(spans, 99, 1)).toBeNull();

    expect(findSpanForNode(spans, '/pkg/part')?.startLine).toBe(3);
    expect(findSpanForNode(spans, '/missing')).toBeNull();
    expect(findSpanForNode(spans, null)).toBeNull();

    const ro = [{ startLine: 1, endLine: 2, label: 'Locked Header' }];
    expect(isPositionInReadOnlyRange(ro, 1)).toBe(true);
    expect(isPositionInReadOnlyRange(ro, 2)).toBe(true);
    expect(isPositionInReadOnlyRange(ro, 3)).toBe(false);

    const merged = mergeDecorations(
      [
        {
          id: 'd1',
          startLine: 2,
          startCol: 1,
          endLine: 2,
          endCol: 8,
          severity: 'added',
        },
        {
          id: 'd2',
          startLine: 4,
          startCol: 5,
          endLine: 4,
          endCol: 12,
          severity: 'warning',
        },
      ],
      [
        {
          id: 'd2',
          startLine: 4,
          startCol: 5,
          endLine: 4,
          endCol: 12,
          severity: 'conflicted',
        },
      ],
    );
    expect(merged).toHaveLength(2);
    const counts = countDecorationsBySeverity(merged);
    expect(counts.added).toBe(1);
    expect(counts.conflicted).toBe(1);
    expect(counts.warning).toBe(0);
  });

  it('takes a projection the provider answers later and drops one that was overtaken', async () => {
    const client = createTextMockClient();
    client.put('/doc1', 'a.sysml', {});
    const answers: Array<{ resolve: (p: TextProjection) => void; reject: (e: Error) => void }> = [];
    const lateProvider: ITextDocumentProvider = {
      id: 'late',
      resolvePatterns: () => ({ '/doc1': { children: 0 } }),
      project: () =>
        new Promise<TextProjection>((resolve, reject) => {
          answers.push({ resolve, reject });
        }),
    };
    const settle = () => new Promise<void>((r) => setTimeout(r, 0));
    const projection = (text: string): TextProjection => ({
      text,
      language: 'sysml',
      spans: [{ nodeId: '/doc1', startLine: 1, startCol: 1, endLine: 1, endCol: text.length + 1 }],
    });

    const ctrl = new TextEditorController({ client, provider: lateProvider, initialActiveObjectId: '/doc1' });
    ctrl.start();
    await settle();
    expect(answers).toHaveLength(1);
    // Nothing to show until the provider answers.
    expect(ctrl.getState().text).toBe('');

    // A second projection is asked for before the first is answered; the first answers last.
    ctrl.reproject();
    expect(answers).toHaveLength(2);
    answers[1].resolve(projection('second'));
    await settle();
    expect(ctrl.getState().text).toBe('second');
    expect(ctrl.getState().spans).toHaveLength(1);
    answers[0].resolve(projection('first'));
    await settle();
    expect(ctrl.getState().text).toBe('second');

    // A provider that fails leaves the text and reports the error.
    ctrl.reproject();
    answers[2].reject(new Error('export failed'));
    await settle();
    expect(ctrl.getState().text).toBe('second');
    expect(ctrl.getState().errorMessage).toBe('export failed');

    // The next text that arrives takes the error away.
    ctrl.reproject();
    answers[3].resolve(projection('third'));
    await settle();
    expect(ctrl.getState().text).toBe('third');
    expect(ctrl.getState().errorMessage).toBeUndefined();

    // An answer that arrives after the editor is gone is dropped.
    ctrl.reproject();
    ctrl.destroy();
    answers[4].resolve(projection('too late'));
    await settle();
    expect(ctrl.getState().text).toBe('third');
  });

  it('edits WebGME string attributes via TextEditorController + createAttributeTextProvider & syncs workspace', async () => {
    const client = createTextMockClient();
    client.put('/doc1', 'controller.sysml', { code: 'part def Rover {\n  attribute mass = 2;\n}' });
    client.put('/doc2', 'empty.sysml', {});

    const provider = createAttributeTextProvider({ attributeName: 'code', language: 'sysml' });
    expect(provider.resolvePatterns(null, client)).toEqual({});
    expect((provider.project('/unloaded', client, new Set()) as TextProjection).text).toBe('');

    const ctrl = new TextEditorController({
      client,
      provider,
      initialActiveObjectId: '/doc1',
    });
    const states: string[] = [];
    const unsubState = ctrl.subscribe((s) => states.push(`${s.dirty}:${s.text.length}`));

    const ws = new GmeWorkspaceStore();
    ws.setClient(client);
    const unreg = ws.registerEditor('text-1', ctrl, { activate: true });

    ctrl.start();
    await Promise.resolve();
    expect(ctrl.getState().filePath).toBe('controller.sysml');
    expect(ctrl.getState().language).toBe('sysml');
    expect(ctrl.getState().text).toContain('Rover');
    expect(ws.getState().activeObjectId).toBe('/doc1');

    // Cursor inside span selects node -> syncs GmeWorkspaceStore.selectionNodeIds
    ctrl.handleCursorMove(2, 5);
    expect(ws.getState().selectionNodeIds).toEqual(['/doc1']);
    ctrl.handleCursorMove(99, 1); // outside all spans keeps existing selection

    // Draft, revert, draft again, commit
    ctrl.setDraftText('part def Rover2 {}');
    expect(ctrl.getState().dirty).toBe(true);
    ctrl.revert();
    expect(ctrl.getState().dirty).toBe(false);
    expect(ctrl.getState().text).toContain('Rover {');

    ctrl.setDraftText('part def UpdatedRover {}');
    ctrl.setDraftText('part def UpdatedRover {}'); // no-op repeat
    expect(await ctrl.commit()).toBe(true);
    expect(client.getNode('/doc1')?.getAttribute('code')).toBe('part def UpdatedRover {}');
    expect(ctrl.getState().dirty).toBe(false);

    // Reveal & hover coordination via GmeWorkspaceStore
    ws.revealNode('/doc1');
    expect(ctrl.getState().lastReveal?.nodeId).toBe('/doc1');
    ws.revealNode('/unknown');
    expect(ctrl.getSelection().nodeIds).toEqual(['/unknown']);
    ws.setHoveredNode('/doc1');
    ws.setHoveredNode('/doc1');
    expect(ctrl.getState().hoveredNodeId).toBe('/doc1');

    // Diagnostics & active object switch
    ctrl.setDiagnostics([
      {
        id: 'lint-1',
        nodeId: '/doc1',
        startLine: 1,
        startCol: 1,
        endLine: 1,
        endCol: 10,
        severity: 'error',
        hoverMessage: 'Check error',
      },
    ]);
    expect(ctrl.getState().decorations).toHaveLength(1);

    ws.setActiveObject('/doc2');
    await Promise.resolve();
    expect(ctrl.getState().activeObjectId).toBe('/doc2');
    expect(ctrl.getState().text).toBe('');

    // Commit failure captures errorMessage cleanly
    const failingProvider: ITextDocumentProvider = {
      id: 'fail',
      resolvePatterns: () => ({ '/doc1': { children: 0 } }),
      project: () => ({
        text: 'x',
        language: 'txt',
        spans: [{ nodeId: '/doc1', startLine: 1, startCol: 1, endLine: 1, endCol: 2 }],
      }),
      applyEdit: () => {
        throw new Error('save rejected');
      },
    };
    ctrl.setProvider(failingProvider);
    await Promise.resolve();
    expect(await ctrl.commit()).toBe(false);
    expect(ctrl.getState().errorMessage).toBe('save rejected');

    // Read-only blocks edits
    client.setReadOnly(true);
    const roProvider = createAttributeTextProvider({ attributeName: 'code', readOnly: true });
    ctrl.setProvider(roProvider);
    await Promise.resolve();
    ctrl.setDraftText('blocked');
    expect(ctrl.getState().readOnly).toBe(true);
    expect(await ctrl.commit()).toBe(false);

    unreg();
    unsubState();
    ctrl.destroy();
    ws.dispose();
    expect(states.length).toBeGreaterThan(2);
  });

  it('wires Monaco adapter decorations, readOnlyRanges, cursor, reveal, and disposal cleanly', async () => {
    const client = createTextMockClient();
    client.put('/s1', 'spec.sysml', {
      code: '// package header\npart def Engine {\n  attribute hp = 120;\n}',
    });

    let modelValue = '';
    let languageSet = '';
    let contentCb: (() => void) | null = null;
    let cursorCb: ((ev: { position: { lineNumber: number; column: number } }) => void) | null =
      null;
    let mouseMoveCb: ((ev: unknown) => void) | null = null;
    let mouseLeaveCb: (() => void) | null = null;
    const hoverEvents: unknown[] = [];
    const optionsLog: Record<string, unknown>[] = [];
    const decorationLog: MonacoModelDeltaDecoration[][] = [];
    const markersLog: Array<{ owner: string; count: number; messages: string[] }> = [];
    const revealed: unknown[] = [];
    const cursorPosLog: unknown[] = [];
    const mockModel = {
      getValue: () => modelValue,
      setValue: (v: string) => {
        modelValue = v;
      },
    };

    const mockEditor: MonacoCodeEditorLike = {
      getValue: () => modelValue,
      setValue: (v) => {
        modelValue = v;
      },
      getModel: () => mockModel,
      updateOptions: (opts) => optionsLog.push(opts),
      deltaDecorations: (_old, next) => {
        decorationLog.push(next);
        return next.map((_, i) => `dec-${i}`);
      },
      revealRangeInCenter: (r) => revealed.push(r),
      setPosition: (p) => cursorPosLog.push(p),
      focus: vi.fn(),
      onDidChangeModelContent: (cb) => {
        contentCb = cb;
        return { dispose: vi.fn() };
      },
      onDidChangeCursorPosition: (cb) => {
        cursorCb = cb;
        return { dispose: vi.fn() };
      },
      onMouseMove: (cb) => {
        mouseMoveCb = cb;
        return { dispose: vi.fn() };
      },
      onMouseLeave: (cb) => {
        mouseLeaveCb = cb;
        return { dispose: vi.fn() };
      },
      dispose: vi.fn(),
    };

    const createdOptions: Record<string, unknown>[] = [];
    const mockMonaco: MonacoLike = {
      MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
      editor: {
        create: (_el, opts) => {
          createdOptions.push(opts);
          return mockEditor;
        },
        setModelLanguage: (_m, lang) => {
          languageSet = lang;
        },
        setModelMarkers: (_m, owner, markers) => {
          markersLog.push({ owner, count: markers.length, messages: markers.map((x) => x.message) });
        },
      },
    };

    const overflowNode = {} as HTMLElement;
    const adapter = createMonacoTextEditorAdapter(mockMonaco, {} as HTMLElement, {
      theme: 'vs-dark',
      fontSize: 14,
      minimap: true,
      overflowWidgetsDomNode: overflowNode,
      onDiagnosticHover: (info) => hoverEvents.push(info),
    });
    expect(createdOptions[0]?.['fixedOverflowWidgets']).toBe(true);
    expect(createdOptions[0]?.['overflowWidgetsDomNode']).toBe(overflowNode);
    expect((createdOptions[0]?.['hover'] as Record<string, unknown>)?.['enabled']).toBe('off');

    const cslProvider: ITextDocumentProvider = {
      id: 'sysml-slice',
      resolvePatterns: (id) => (id ? { [id]: { children: 0 } } : {}),
      project: () => ({
        text: '// package header\npart def Engine {\n  attribute hp = 120;\n}',
        language: 'sysmlv2',
        spans: [
          { nodeId: '/engine', startLine: 2, startCol: 1, endLine: 4, endCol: 2 },
          { nodeId: '/engine/hp', startLine: 3, startCol: 3, endLine: 3, endCol: 22 },
        ],
        readOnlyRanges: [{ startLine: 1, endLine: 1, label: 'Context header' }],
        decorations: [
          {
            id: 'c-1',
            nodeId: '/engine/hp',
            startLine: 3,
            startCol: 3,
            endLine: 3,
            endCol: 22,
            severity: 'conflicted',
            gutterBadge: '!',
            hoverMessage: 'Concurrent redefinition conflict',
            invisibleToTextDiff: true,
          },
        ],
      }),
    };

    const ctrl = new TextEditorController({
      client,
      provider: cslProvider,
      initialActiveObjectId: '/s1',
    });
    ctrl.attachBackend(adapter);
    ctrl.start();
    await Promise.resolve();

    expect(languageSet).toBe('sysmlv2');
    expect(modelValue).toContain('Engine');
    expect(decorationLog.some((batch) => batch.some((d) => d.options.className === 'gme-text-readonly-slice'))).toBe(true);
    expect(decorationLog.some((batch) => batch.some((d) => d.options.glyphMarginClassName === 'gme-text-glyph-conflicted'))).toBe(true);
    expect(
      decorationLog.some((batch) =>
        batch.some((d) => d.options.className === 'gme-text-dec-conflicted' && d.options.hoverMessage === undefined),
      ),
    ).toBe(true);
    expect(markersLog.some((m) => m.owner === 'webgme-viz' && m.messages.includes('Concurrent redefinition conflict'))).toBe(true);

    // Move cursor into readOnly line 1 and into inner span line 3
    cursorCb?.({ position: { lineNumber: 1, column: 3 } });
    expect(optionsLog.some((o) => o['readOnly'] === true)).toBe(true);
    cursorCb?.({ position: { lineNumber: 3, column: 8 } });
    expect(ctrl.getSelection().nodeIds).toEqual(['/engine/hp']);

    // Simulate user edit inside Monaco
    modelValue = 'part def Edited {}';
    contentCb?.();
    expect(ctrl.getState().dirty).toBe(true);
    expect(ctrl.getState().text).toBe('part def Edited {}');

    // Reveal node calls Monaco revealRangeInCenter + setPosition + reveal highlight decoration
    ctrl.revealNode('/engine');
    expect(revealed).toHaveLength(1);
    expect(decorationLog.some((batch) => batch.some((d) => d.options.className === 'gme-text-reveal-line'))).toBe(true);
    expect(cursorPosLog.at(-1)).toEqual({ lineNumber: 2, column: 1 });

    // Jump directly to a diagnostic coordinate via revealPosition
    ctrl.revealPosition(3, 5);
    expect(revealed).toHaveLength(2);
    expect(cursorPosLog.at(-1)).toEqual({ lineNumber: 3, column: 5 });
    expect(mockEditor.focus).toHaveBeenCalled();

    // Mouse move over diagnostic decoration line emits onDiagnosticHover; mouse leave clears it
    mouseMoveCb?.({
      event: { browserEvent: { clientX: 200, clientY: 320 } },
      target: { position: { lineNumber: 3, column: 10 } },
    });
    const lastHover = hoverEvents.at(-1) as { decorations?: Array<{ hoverMessage?: string }> } | null;
    expect(lastHover?.decorations?.[0]?.hoverMessage).toBe('Concurrent redefinition conflict');
    mouseLeaveCb?.();
    expect(hoverEvents.at(-1)).toBeNull();

    // Custom dummy backend listener cleanup check
    const unsubDummy: TextEditorBackendAdapter = adapter;
    const u1 = unsubDummy.onDidChangeContent(() => {});
    const u2 = unsubDummy.onDidChangeCursorPosition(() => {});
    u1();
    u2();

    ctrl.destroy();
    expect(mockEditor.dispose).toHaveBeenCalled();

    // Default native hover mode (without custom onDiagnosticHover): keeps hover enabled & shields overflowWidgetsDomNode mousemove
    const listeners: Record<string, ((ev: unknown) => void) | undefined> = {};
    const overflowEl = {
      addEventListener: (type: string, cb: (ev: unknown) => void) => {
        listeners[type] = cb;
      },
      removeEventListener: (type: string, cb: (ev: unknown) => void) => {
        if (listeners[type] === cb) delete listeners[type];
      },
    } as unknown as HTMLElement;
    const nativeAdapter = createMonacoTextEditorAdapter(mockMonaco, {} as HTMLElement, {
      overflowWidgetsDomNode: overflowEl,
    });
    expect(createdOptions.at(-1)?.['hover']).toEqual({ enabled: 'on', delay: 180, sticky: true });
    const stopHoverMove = vi.fn();
    listeners['mousemove']?.({ buttons: 0, stopPropagation: stopHoverMove });
    expect(stopHoverMove).toHaveBeenCalledTimes(1);
    const stopDragMove = vi.fn();
    listeners['mousemove']?.({ buttons: 1, stopPropagation: stopDragMove });
    expect(stopDragMove).not.toHaveBeenCalled();
    nativeAdapter.dispose();
    expect(listeners['mousemove']).toBeUndefined();
  });

  it('enforces Layer 1 protectedMode, transientHighlights, reproject, and auto diff decorations', async () => {
    const client = createTextMockClient(false);
    client.put('/n1', 'BlockA', { code: 'line1\nline2' });
    const baseGetNode = client.getNode.bind(client);
    const diffClient: GmeClientLike & { isDiffMergeActive?: () => boolean } = {
      ...client,
      isDiffMergeActive: () => true,
      getNode: (id: string) => {
        const n = baseGetNode(id);
        if (!n) return null;
        return { ...n, getDiffStatus: () => 'conflicted' as const };
      },
    };

    const ws = new GmeWorkspaceStore();
    ws.setClient(diffClient);
    ws.setActiveObject('/n1');
    const ctrl = new TextEditorController({
      client: diffClient,
      provider: createAttributeTextProvider({ attributeName: 'code', language: 'text' }),
      initialActiveObjectId: '/n1',
    });
    const unreg = ws.registerEditor('text-1', ctrl, { activate: true });

    ctrl.start();
    await new Promise((r) => setTimeout(r, 0));

    expect(ctrl.getState().spans).toHaveLength(1);
    expect(ctrl.getState().decorations.some((d) => d.id.startsWith('diff:') && d.severity === 'conflicted')).toBe(true);

    ws.setProtectedMode(true);
    expect(ctrl.getState().readOnly).toBe(true);
    ctrl.setDraftText('edited while protected');
    expect(await ctrl.commit()).toBe(false);

    ws.setTransientHighlights({ '/n1': 'soft-warning' });
    expect(ctrl.getState().decorations.some((d) => d.id.startsWith('hl:') && d.severity === 'warning')).toBe(true);
    ws.requestReproject();
    ws.setProtectedMode(false);
    // Still read-only while diffClient.isDiffMergeActive() returns true
    expect(ctrl.getState().readOnly).toBe(true);

    expect(ws.getState().autoFocusOnHover).toBe(false);
    ws.setAutoFocusOnHover(true);
    expect(ws.getState().autoFocusOnHover).toBe(true);

    unreg();
    ctrl.destroy();
    ws.dispose();
  });
});

describe('@webgme-viz/text-editor: the edits of a text and a newer text of the provider', () => {
  const settle = () => new Promise<void>((r) => setTimeout(r, 0));

  /** A provider whose text is set by the test; a save is recorded with what the editor hands over. */
  function scriptedProvider(first: string) {
    let text = first;
    const saves: Array<{ text: string; edit?: TextEditContext }> = [];
    const provider: ITextDocumentProvider = {
      id: 'scripted',
      resolvePatterns: () => ({ '/doc': { children: 0 } }),
      project: () => ({
        text,
        language: 'sysml',
        spans: [{ nodeId: '/doc', startLine: 1, startCol: 1, endLine: 1, endCol: 2 }],
      }),
      applyEdit: (next, _id, _client, edit) => {
        saves.push({ text: next, edit });
        text = next;
      },
    };
    return {
      provider,
      saves,
      set: (next: string) => {
        text = next;
      },
    };
  }
  function start(first: string) {
    const client = createTextMockClient();
    client.put('/doc', 'a.sysml', {});
    const doc = scriptedProvider(first);
    const ctrl = new TextEditorController({ client, provider: doc.provider, initialActiveObjectId: '/doc' });
    ctrl.start();
    return { ctrl, ...doc };
  }
  /** The replacement of the first `from` in `text` by `to`. */
  const change = (text: string, from: string, to: string): TextChange => ({
    offset: text.indexOf(from),
    length: from.length,
    text: to,
  });

  it('applies replacements, follows a character through them, and merges by lines', () => {
    const text = 'part radio : Radio;';
    const edits: TextChange[] = [change(text, 'radio', 'r'), { offset: 6, length: 0, text: 'x' }];
    expect(applyTextChanges(text, edits)).toBe('part rx : Radio;');
    expect(applyTextChanges(text, [{ offset: 18, length: 5, text: '' }])).toBeNull();
    // The keyword stays, the first letter of the name was replaced, the type moved left.
    expect(mapOffsetThroughChanges(0, edits)).toBe(0);
    expect(mapOffsetThroughChanges(5, edits)).toBeNull();
    expect(mapOffsetThroughChanges(13, edits)).toBe(10);
    // Text put in at a character moves it to the right.
    expect(mapOffsetThroughChanges(5, [{ offset: 5, length: 0, text: 'my' }])).toBe(7);

    const base = 'a\nb\nc\nd\ne';
    expect(mergeText3(base, 'a\nB\nc\nd\ne', 'a\nb\nc\nD\ne')).toBe('a\nB\nc\nD\ne');
    expect(mergeText3(base, 'a\nb\nc\nd\ne\nf', 'b\nc\nd\ne')).toBe('b\nc\nd\ne\nf');
    expect(mergeText3(base, 'a\nx\nc\nd\ne', 'a\nx\nc\nd\ne')).toBe('a\nx\nc\nd\ne');
    // The same line changed differently, and changes at lines next to each other.
    expect(mergeText3(base, 'a\nB\nc\nd\ne', 'a\nbb\nc\nd\ne')).toBeNull();
    expect(mergeText3(base, 'a\nB\nc\nd\ne', 'a\nb\nC\nd\ne')).toBeNull();
  });

  it('hands the replacements since the provider\'s text to the save', async () => {
    const base = 'part radio : Radio;';
    const { ctrl, saves } = start(base);
    await settle();
    expect(ctrl.getState().text).toBe(base);

    const one = change(base, 'radio', 'radioB');
    ctrl.setDraftText('part radioB : Radio;', [one]);
    const two: TextChange = { offset: 0, length: 0, text: 'ref ' };
    ctrl.setDraftText('ref part radioB : Radio;', [two]);
    expect(await ctrl.commit()).toBe(true);
    expect(saves).toHaveLength(1);
    expect(saves[0].edit?.baseText).toBe(base);
    expect(saves[0].edit?.baseSpans).toHaveLength(1);
    expect(saves[0].edit?.changes).toEqual([one, two]);

    // After the save the saved text is where the next edits start from.
    await settle();
    ctrl.setDraftText('ref part radioC : Radio;', [change('ref part radioB : Radio;', 'radioB', 'radioC')]);
    expect(await ctrl.commit()).toBe(true);
    expect(saves[1].edit?.baseText).toBe('ref part radioB : Radio;');
    expect(saves[1].edit?.changes).toHaveLength(1);

    // A text set without its replacements, or with ones that do not give it: not followed.
    await settle();
    ctrl.setDraftText('part x;');
    expect(await ctrl.commit()).toBe(true);
    expect(saves[2].edit?.changes).toBeUndefined();
    await settle();
    ctrl.setDraftText('part y;', [{ offset: 0, length: 0, text: 'zzz' }]);
    expect(await ctrl.commit()).toBe(true);
    expect(saves[3].edit?.changes).toBeUndefined();

    // Back at the provider's text and on from there: followed again.
    await settle();
    ctrl.setDraftText('part z;');
    ctrl.setDraftText('part y;');
    ctrl.setDraftText('part yy;', [{ offset: 6, length: 0, text: 'y' }]);
    expect(await ctrl.commit()).toBe(true);
    expect(saves[4].edit?.changes).toEqual([{ offset: 6, length: 0, text: 'y' }]);

    // Replacements reported late, each with the text that all of them give (several characters
    // put in at once in Monaco): followed all the same.
    await settle();
    const late: TextChange[] = [
      { offset: 5, length: 2, text: 'r' },
      { offset: 6, length: 0, text: 'a' },
      { offset: 7, length: 0, text: 'd' },
    ];
    for (const c of late) ctrl.setDraftText('part rad;', [c]);
    expect(await ctrl.commit()).toBe(true);
    expect(saves[5].text).toBe('part rad;');
    expect(saves[5].edit?.changes).toEqual(late);
    // One of them missing: the rest does not give the text, and is not handed on.
    await settle();
    ctrl.setDraftText('part radio;', [{ offset: 8, length: 0, text: 'i' }]);
    expect(await ctrl.commit()).toBe(true);
    expect(saves[6].edit?.changes).toBeUndefined();
    ctrl.destroy();
  });

  it('holds the text while a save waits for its answer', async () => {
    const base = 'part radio : Radio;';
    const { ctrl, provider, saves } = start(base);
    await settle();
    // The save answers when the test lets it.
    let answer: (err?: Error) => void = () => {};
    const record = provider.applyEdit!.bind(provider);
    provider.applyEdit = (next, id, client, edit) => {
      record(next, id, client, edit);
      return new Promise<void>((resolve, reject) => {
        answer = (err) => (err ? reject(err) : resolve());
      });
    };

    ctrl.setDraftText('part radioB : Radio;');
    const first = ctrl.commit();
    expect(ctrl.getState().saving).toBe(true);
    // Not saved again, not edited, not reverted.
    expect(await ctrl.commit()).toBe(false);
    ctrl.setDraftText('part radioC : Radio;');
    ctrl.revert();
    expect(ctrl.getState().text).toBe('part radioB : Radio;');
    expect(saves).toHaveLength(1);
    answer();
    expect(await first).toBe(true);
    expect(ctrl.getState().saving).toBe(false);
    expect(ctrl.getState().dirty).toBe(false);

    // A refused save lets the text go as well, with its reason.
    await settle();
    ctrl.setDraftText('part radioC : Radio;');
    const second = ctrl.commit();
    expect(ctrl.getState().saving).toBe(true);
    answer(new Error('Not saved: the branch has moved'));
    expect(await second).toBe(false);
    expect(ctrl.getState().saving).toBe(false);
    expect(ctrl.getState().errorMessage).toBe('Not saved: the branch has moved');
    ctrl.setDraftText('part radioD : Radio;');
    expect(ctrl.getState().text).toBe('part radioD : Radio;');
    ctrl.destroy();
  });

  it('keeps edited text when the provider has a newer text', async () => {
    const base = 'package P {\n    part a;\n    part b;\n    part c;\n}';
    const { ctrl, set, saves } = start(base);
    await settle();
    const replaced: string[] = [];
    const backend: TextEditorBackendAdapter = {
      setValue: (t) => replaced.push(`set:${t}`),
      replaceValue: (t) => replaced.push(`replace:${t}`),
      getValue: () => '',
      setLanguage: () => {},
      setReadOnly: () => {},
      setDecorations: () => {},
      setReadOnlyRanges: () => {},
      revealRange: () => {},
      onDidChangeContent: () => () => {},
      onDidChangeCursorPosition: () => () => {},
      dispose: () => {},
    };
    ctrl.attachBackend(backend);
    replaced.length = 0;

    // Edited at one line, changed in the model at another: both are in the text, and it is still to be saved.
    const mine = base.replace('part a;', 'part a2;');
    ctrl.setDraftText(mine, [change(base, 'part a;', 'part a2;')]);
    replaced.length = 0;
    const theirs = base.replace('part c;', 'part c2;');
    set(theirs);
    ctrl.reproject();
    await settle();
    const merged = base.replace('part a;', 'part a2;').replace('part c;', 'part c2;');
    expect(ctrl.getState().text).toBe(merged);
    expect(ctrl.getState().savedText).toBe(theirs);
    expect(ctrl.getState().dirty).toBe(true);
    expect(ctrl.getState().outdated).toBe(false);
    // The newer text of the same document replaces the old one in place.
    expect(replaced).toEqual([`replace:${merged}`]);
    expect(await ctrl.commit()).toBe(true);
    expect(saves[0].text).toBe(merged);
    expect(saves[0].edit?.baseText).toBe(theirs);
    // The replacements were made in the older text: they are not handed over.
    expect(saves[0].edit?.changes).toBeUndefined();

    // Edited and changed at the same line: the edited text stays and cannot be saved.
    await settle();
    const mine2 = merged.replace('part b;', 'part mine;');
    ctrl.setDraftText(mine2);
    set(merged.replace('part b;', 'part theirs;'));
    ctrl.reproject();
    await settle();
    expect(ctrl.getState().text).toBe(mine2);
    expect(ctrl.getState().outdated).toBe(true);
    expect(ctrl.getState().errorMessage).toMatch(/has changed in the model/);
    expect(await ctrl.commit()).toBe(false);
    expect(saves).toHaveLength(1);
    // Typing on does not take the notice away.
    ctrl.setDraftText(mine2 + '\n');
    expect(ctrl.getState().errorMessage).toMatch(/has changed in the model/);
    // Revert shows the model's text.
    ctrl.revert();
    expect(ctrl.getState().text).toBe(merged.replace('part b;', 'part theirs;'));
    expect(ctrl.getState().dirty).toBe(false);
    expect(ctrl.getState().outdated).toBe(false);
    expect(ctrl.getState().errorMessage).toBeUndefined();
    ctrl.destroy();
  });

  it('takes the replacements of a Monaco event and replaces a text in place', () => {
    let value = 'ab\ncd';
    let contentCb: Parameters<MonacoCodeEditorLike['onDidChangeModelContent']>[0] | null = null;
    const applied: unknown[] = [];
    const positionAt = (offset: number) => {
      const before = value.slice(0, offset).split('\n');
      return { lineNumber: before.length, column: before[before.length - 1].length + 1 };
    };
    const model = {
      getValue: () => value,
      setValue: (v: string) => {
        value = v;
      },
      getPositionAt: positionAt,
      applyEdits: (edits: readonly { range: unknown; text: string }[]) => {
        applied.push(...edits);
        value = 'ab\nXd';
      },
    };
    const setValues: string[] = [];
    const editor: MonacoCodeEditorLike = {
      getValue: () => value,
      setValue: (v) => {
        setValues.push(v);
        value = v;
      },
      getModel: () => model,
      updateOptions: () => {},
      deltaDecorations: () => [],
      revealRangeInCenter: () => {},
      setPosition: () => {},
      onDidChangeModelContent: (cb) => {
        contentCb = cb;
        return { dispose: () => {} };
      },
      onDidChangeCursorPosition: () => ({ dispose: () => {} }),
      dispose: () => {},
    };
    const monaco: MonacoLike = { editor: { create: () => editor } };
    const adapter = createMonacoTextEditorAdapter(monaco, {} as HTMLElement);

    const seen: Array<{ text: string; changes?: readonly TextChange[] }> = [];
    adapter.onDidChangeContent((text, changes) => seen.push({ text, changes }));
    // Two cursors: both replacements are placed in the text before the event.
    value = 'Xab\nYcd';
    contentCb?.({
      changes: [
        { rangeOffset: 0, rangeLength: 0, text: 'X' },
        { rangeOffset: 3, rangeLength: 0, text: 'Y' },
      ],
    });
    expect(seen[0].text).toBe('Xab\nYcd');
    expect(seen[0].changes).toEqual([
      { offset: 3, length: 0, text: 'Y' },
      { offset: 0, length: 0, text: 'X' },
    ]);
    expect(applyTextChanges('ab\ncd', seen[0].changes ?? [])).toBe('Xab\nYcd');
    // An event without its changes: only the text.
    contentCb?.();
    expect(seen[1].changes).toBeUndefined();

    // A newer text: one edit of the part that differs, made on the model.
    value = 'ab\ncd';
    adapter.replaceValue?.('ab\nXd');
    expect(applied).toEqual([
      { range: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 2 }, text: 'X' },
    ]);
    expect(setValues).toEqual([]);
    adapter.dispose();
  });
});


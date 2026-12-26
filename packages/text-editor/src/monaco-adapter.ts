import { isPositionInReadOnlyRange } from './core.js';
import type {
  TextChange,
  TextDecorationItem,
  TextEditorBackendAdapter,
  TextLineRange,
  TextPosition,
} from './types.js';

export interface MonacoRangeLike {
  readonly startLineNumber: number;
  readonly startColumn: number;
  readonly endLineNumber: number;
  readonly endColumn: number;
}

export interface MonacoMarkerDataLike {
  readonly startLineNumber: number;
  readonly startColumn: number;
  readonly endLineNumber: number;
  readonly endColumn: number;
  readonly message: string;
  readonly severity: number;
  readonly source?: string;
}

export interface MonacoModelDeltaDecoration {
  readonly range: MonacoRangeLike;
  readonly options: {
    readonly isWholeLine?: boolean;
    readonly className?: string;
    readonly inlineClassName?: string;
    readonly glyphMarginClassName?: string;
    readonly hoverMessage?: { readonly value: string };
  };
}

export interface MonacoModelLike {
  getValue(): string;
  setValue(val: string): void;
  getPositionAt?(offset: number): { lineNumber: number; column: number };
  applyEdits?(edits: readonly { readonly range: MonacoRangeLike; readonly text: string }[]): unknown;
}

export interface MonacoMouseEventLike {
  readonly event?: {
    readonly browserEvent?: {
      readonly clientX?: number;
      readonly clientY?: number;
    };
  };
  readonly target?: {
    readonly position?: {
      readonly lineNumber: number;
      readonly column: number;
    } | null;
    readonly range?: MonacoRangeLike | null;
  };
}

export interface DiagnosticHoverEvent {
  readonly decorations: readonly TextDecorationItem[];
  readonly clientX: number;
  readonly clientY: number;
}

export interface MonacoCodeEditorLike {
  getValue(): string;
  setValue(val: string): void;
  getModel(): MonacoModelLike | null;
  getPosition?(): { lineNumber: number; column: number } | null;
  updateOptions(options: Record<string, unknown>): void;
  deltaDecorations(oldDecorations: string[], newDecorations: MonacoModelDeltaDecoration[]): string[];
  revealRangeInCenter(range: MonacoRangeLike): void;
  setPosition(pos: { lineNumber: number; column: number }): void;
  focus?(): void;
  addAction?(descriptor: {
    readonly id: string;
    readonly label: string;
    readonly contextMenuGroupId?: string;
    readonly contextMenuOrder?: number;
    readonly run: (editor: MonacoCodeEditorLike) => void;
  }): { dispose(): void };
  getTargetAtClientPoint?(clientX: number, clientY: number): MonacoMouseEventLike['target'] | null;
  onDidChangeModelContent(
    cb: (ev?: {
      readonly changes?: readonly {
        readonly rangeOffset: number;
        readonly rangeLength: number;
        readonly text: string;
      }[];
    }) => void,
  ): { dispose(): void };
  onDidChangeCursorPosition(
    cb: (ev: { position: { lineNumber: number; column: number } }) => void,
  ): { dispose(): void };
  onMouseMove?(cb: (ev: MonacoMouseEventLike) => void): { dispose(): void };
  onMouseLeave?(cb: () => void): { dispose(): void };
  dispose(): void;
}

export interface MonacoContextMenuAction {
  readonly id: string;
  readonly label: string;
  readonly contextMenuGroupId?: string;
  readonly contextMenuOrder?: number;
  readonly run: (position: TextPosition) => void;
}

export interface MonacoLike {
  readonly MarkerSeverity?: {
    readonly Hint?: number;
    readonly Info?: number;
    readonly Warning?: number;
    readonly Error?: number;
  };
  editor: {
    create(container: HTMLElement, options: Record<string, unknown>): MonacoCodeEditorLike;
    setModelLanguage?(model: MonacoModelLike, language: string): void;
    setModelMarkers?(
      model: MonacoModelLike,
      owner: string,
      markers: MonacoMarkerDataLike[],
    ): void;
  };
}

export interface MonacoAdapterOptions {
  readonly theme?: string;
  readonly fontSize?: number;
  readonly minimap?: boolean;
  /** Optional external Monaco CSS stylesheet injected into Shadow DOM by `<gme-text-editor>`. */
  readonly stylesheetUrl?: string;
  /** Optional inline Monaco CSS rules injected into Shadow DOM by `<gme-text-editor>`. */
  readonly cssText?: string;
  /** Optional Shadow DOM host container for fixedOverflowWidgets (prevents clipping hovers). */
  readonly overflowWidgetsDomNode?: HTMLElement;
  /** Optional callback fired when hovering over diagnostic markers in Monaco. */
  readonly onDiagnosticHover?: (info: DiagnosticHoverEvent | null) => void;
  /** Optional context-menu actions registered via `editor.addAction`. */
  readonly contextMenuActions?: readonly MonacoContextMenuAction[];
  /** Optional diagnostic source label shown in Monaco markers (defaults to `'webgme-viz'`). */
  readonly diagnosticSource?: string;
}

function clampRange(span: {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}): MonacoRangeLike {
  const startLineNumber = Math.max(1, Math.floor(span.startLine || 1));
  const startColumn = Math.max(1, Math.floor(span.startCol || 1));
  const endLineNumber = Math.max(startLineNumber, Math.floor(span.endLine || startLineNumber));
  const rawEndCol = Math.max(1, Math.floor(span.endCol || startColumn + 1));
  const endColumn =
    endLineNumber === startLineNumber && rawEndCol <= startColumn ? startColumn + 1 : rawEndCol;
  return { startLineNumber, startColumn, endLineNumber, endColumn };
}

/**
 * Wraps an externally loaded Monaco editor instance without adding a hard dependency
 * on `monaco-editor`, mapping decorations, markers, read-only slice guards, and span reveals.
 */
export function createMonacoTextEditorAdapter(
  monaco: MonacoLike,
  container: HTMLElement,
  options: MonacoAdapterOptions = {},
): TextEditorBackendAdapter {
  const editor = monaco.editor.create(container, {
    value: '',
    language: 'plaintext',
    theme: options.theme ?? 'vs',
    fontSize: options.fontSize ?? 13,
    lineHeight: 20,
    automaticLayout: true,
    glyphMargin: true,
    fixedOverflowWidgets: true,
    ...(options.overflowWidgetsDomNode ? { overflowWidgetsDomNode: options.overflowWidgetsDomNode } : {}),
    contextmenu: !(Array.isArray(options.contextMenuActions) && options.contextMenuActions.length > 0),
    hover: options.onDiagnosticHover ? { enabled: 'off' } : { enabled: 'on', delay: 180, sticky: true },
    minimap: { enabled: options.minimap ?? false },
  });

  let decorationIds: string[] = [];
  let readOnlyDecorationIds: string[] = [];
  let revealDecorationIds: string[] = [];
  let readOnlyRanges: readonly TextLineRange[] = [];
  let latestDecorations: readonly TextDecorationItem[] = [];
  let contentListener: ((text: string, changes?: readonly TextChange[]) => void) | null = null;
  let cursorListener: ((pos: TextPosition) => void) | null = null;
  let lastValidText = '';

  const actionDisposables: Array<{ dispose(): void }> = [];
  if (Array.isArray(options.contextMenuActions) && typeof editor.addAction === 'function') {
    for (const act of options.contextMenuActions) {
      const disp = editor.addAction({
        id: act.id,
        label: act.label,
        contextMenuGroupId: act.contextMenuGroupId ?? 'navigation',
        contextMenuOrder: act.contextMenuOrder ?? 1.5,
        run: (ed) => {
          const pos = ed?.getPosition?.();
          act.run({ line: pos?.lineNumber ?? 1, col: pos?.column ?? 1 });
        },
      });
      if (disp) actionDisposables.push(disp);
    }
  }

  const contentSub = editor.onDidChangeModelContent((ev) => {
    lastValidText = editor.getValue();
    // The changes of one event are all placed in the text before it: made from the end, each fits.
    const changes = ev?.changes
      ? [...ev.changes]
          .sort((x, y) => y.rangeOffset - x.rangeOffset)
          .map((c) => ({ offset: c.rangeOffset, length: c.rangeLength, text: c.text }))
      : undefined;
    contentListener?.(lastValidText, changes);
  });

  const cursorSub = editor.onDidChangeCursorPosition((ev) => {
    const pos = { line: ev.position.lineNumber, col: ev.position.column };
    if (isPositionInReadOnlyRange(readOnlyRanges, pos.line)) {
      editor.updateOptions({ readOnly: true });
    }
    cursorListener?.(pos);
  });

  const matchDecorationsAt = (line: number, col: number): TextDecorationItem[] => {
    return latestDecorations.filter((d) => {
      if (
        d.severity !== 'error' &&
        d.severity !== 'conflicted' &&
        d.severity !== 'warning' &&
        d.severity !== 'info'
      ) {
        return false;
      }
      const r = clampRange(d);
      if (line < r.startLineNumber || line > r.endLineNumber) return false;
      if (line === r.startLineNumber && col + 1 < r.startColumn) return false;
      if (line === r.endLineNumber && col - 1 > r.endColumn) return false;
      return true;
    });
  };

  const handleHoverAtPosition = (
    pos: { readonly lineNumber: number; readonly column: number } | null | undefined,
    clientX: number,
    clientY: number,
  ) => {
    if (!options.onDiagnosticHover) return;
    if (!pos) {
      options.onDiagnosticHover(null);
      return;
    }
    const matches = matchDecorationsAt(pos.lineNumber, pos.column);
    if (matches.length === 0) {
      options.onDiagnosticHover(null);
      return;
    }
    options.onDiagnosticHover({
      decorations: matches,
      clientX,
      clientY,
    });
  };

  const mouseMoveSub = editor.onMouseMove?.((ev) => {
    handleHoverAtPosition(
      ev?.target?.position,
      ev.event?.browserEvent?.clientX ?? 0,
      ev.event?.browserEvent?.clientY ?? 0,
    );
  });

  const mouseLeaveSub = editor.onMouseLeave?.(() => {
    options.onDiagnosticHover?.(null);
  });

  // Prevent Shadow DOM mousemove retargeting at document level from tricking
  // Monaco's MouseHandler._mouseLeaveMonitor into firing _onMouseLeave on hover.
  const domMouseMove = (rawEv: Event) => {
    const ev = rawEv as MouseEvent;
    if ((ev.buttons ?? 0) === 0) {
      ev.stopPropagation();
    }
    if (options.onDiagnosticHover && typeof editor.getTargetAtClientPoint === 'function') {
      const target = editor.getTargetAtClientPoint(ev.clientX, ev.clientY);
      handleHoverAtPosition(target?.position, ev.clientX, ev.clientY);
    }
  };
  const domMouseLeave = () => {
    options.onDiagnosticHover?.(null);
  };
  if (typeof container?.addEventListener === 'function') {
    container.addEventListener('mousemove', domMouseMove);
    container.addEventListener('mouseleave', domMouseLeave);
  }
  const overflowMouseMove = (rawEv: Event) => {
    const ev = rawEv as MouseEvent;
    if ((ev.buttons ?? 0) === 0) {
      ev.stopPropagation();
    }
  };
  if (typeof options.overflowWidgetsDomNode?.addEventListener === 'function') {
    options.overflowWidgetsDomNode.addEventListener('mousemove', overflowMouseMove);
  }

  return {
    setValue(text: string): void {
      if (editor.getValue() === text) return;
      lastValidText = text;
      editor.setValue(text);
    },
    replaceValue(text: string): void {
      const before = editor.getValue();
      if (before === text) return;
      const model = editor.getModel();
      if (!model?.applyEdits || !model.getPositionAt) {
        lastValidText = text;
        editor.setValue(text);
        return;
      }
      // One edit of the part that differs: the cursor and the view outside it stay where they are.
      let start = 0;
      const max = Math.min(before.length, text.length);
      while (start < max && before[start] === text[start]) start += 1;
      let end = 0;
      while (end < max - start && before[before.length - 1 - end] === text[text.length - 1 - end]) {
        end += 1;
      }
      const from = model.getPositionAt(start);
      const to = model.getPositionAt(before.length - end);
      lastValidText = text;
      model.applyEdits([
        {
          range: {
            startLineNumber: from.lineNumber,
            startColumn: from.column,
            endLineNumber: to.lineNumber,
            endColumn: to.column,
          },
          text: text.slice(start, text.length - end),
        },
      ]);
      if (editor.getValue() !== text) editor.setValue(text);
    },
    getValue(): string {
      return editor.getValue();
    },
    setLanguage(language: string): void {
      const model = editor.getModel();
      if (model && monaco.editor.setModelLanguage) {
        monaco.editor.setModelLanguage(model, language);
      }
    },
    setReadOnly(readOnly: boolean): void {
      editor.updateOptions({ readOnly });
    },
    setDecorations(decorations: readonly TextDecorationItem[]): void {
      latestDecorations = [...decorations];
      if (decorations.length === 0) {
        options.onDiagnosticHover?.(null);
      }
      const next: MonacoModelDeltaDecoration[] = decorations.map((d) => {
        const isDiag =
          d.severity === 'error' ||
          d.severity === 'conflicted' ||
          d.severity === 'warning' ||
          d.severity === 'info';
        return {
          range: clampRange(d),
          options: {
            className: `gme-text-dec-${d.severity}`,
            inlineClassName: d.inlineClass ?? `gme-text-inline-${d.severity}`,
            glyphMarginClassName: d.gutterBadge ? `gme-text-glyph-${d.severity}` : undefined,
            hoverMessage: !isDiag && d.hoverMessage ? { value: d.hoverMessage } : undefined,
          },
        };
      });
      decorationIds = editor.deltaDecorations(decorationIds, next);

      const model = editor.getModel();
      if (model && monaco.editor.setModelMarkers) {
        const sevMap = {
          error: monaco.MarkerSeverity?.Error ?? 8,
          conflicted: monaco.MarkerSeverity?.Error ?? 8,
          warning: monaco.MarkerSeverity?.Warning ?? 4,
          info: monaco.MarkerSeverity?.Info ?? 2,
        } as const;
        const markers: MonacoMarkerDataLike[] = [];
        for (const d of decorations) {
          if (
            d.severity === 'error' ||
            d.severity === 'conflicted' ||
            d.severity === 'warning' ||
            d.severity === 'info'
          ) {
            const range = clampRange(d);
            markers.push({
              ...range,
              message: d.hoverMessage ?? `${d.severity}: ${d.id}`,
              severity: sevMap[d.severity],
              source: options.diagnosticSource ?? 'webgme-viz',
            });
          }
        }
        monaco.editor.setModelMarkers(model, 'webgme-viz', markers);
      }
    },
    setReadOnlyRanges(ranges: readonly TextLineRange[]): void {
      readOnlyRanges = [...ranges];
      const next: MonacoModelDeltaDecoration[] = ranges.map((r) => ({
        range: {
          startLineNumber: Math.max(1, r.startLine),
          startColumn: 1,
          endLineNumber: Math.max(Math.max(1, r.startLine), r.endLine),
          endColumn: 1,
        },
        options: {
          isWholeLine: true,
          className: 'gme-text-readonly-slice',
          hoverMessage: r.label ? { value: r.label } : undefined,
        },
      }));
      readOnlyDecorationIds = editor.deltaDecorations(readOnlyDecorationIds, next);
    },
    revealRange(span): void {
      const range = clampRange(span);
      revealDecorationIds = editor.deltaDecorations(revealDecorationIds, [
        {
          range: {
            startLineNumber: range.startLineNumber,
            startColumn: 1,
            endLineNumber: range.endLineNumber,
            endColumn: 1,
          },
          options: {
            isWholeLine: true,
            className: 'gme-text-reveal-line',
          },
        },
      ]);
      editor.revealRangeInCenter(range);
      editor.setPosition({ lineNumber: range.startLineNumber, column: range.startColumn });
    },
    revealPosition(line: number, col = 1): void {
      const lineNumber = Math.max(1, Math.floor(line || 1));
      const column = Math.max(1, Math.floor(col || 1));
      const range = {
        startLineNumber: lineNumber,
        startColumn: column,
        endLineNumber: lineNumber,
        endColumn: column + 1,
      };
      revealDecorationIds = editor.deltaDecorations(revealDecorationIds, [
        {
          range: {
            startLineNumber: lineNumber,
            startColumn: 1,
            endLineNumber: lineNumber,
            endColumn: 1,
          },
          options: {
            isWholeLine: true,
            className: 'gme-text-reveal-line',
          },
        },
      ]);
      editor.revealRangeInCenter(range);
      editor.setPosition({ lineNumber, column });
      editor.focus?.();
    },
    focus(): void {
      editor.focus?.();
    },
    getPositionAtClientPoint(clientX: number, clientY: number): TextPosition | null {
      const target = editor.getTargetAtClientPoint?.(clientX, clientY);
      const p = target?.position;
      return p ? { line: p.lineNumber, col: p.column } : null;
    },
    onDidChangeContent(
      listener: (text: string, changes?: readonly TextChange[]) => void,
    ): () => void {
      contentListener = listener;
      return () => {
        if (contentListener === listener) contentListener = null;
      };
    },
    onDidChangeCursorPosition(listener: (pos: TextPosition) => void): () => void {
      cursorListener = listener;
      return () => {
        if (cursorListener === listener) cursorListener = null;
      };
    },
    dispose(): void {
      options.onDiagnosticHover?.(null);
      if (typeof container?.removeEventListener === 'function') {
        container.removeEventListener('mousemove', domMouseMove);
        container.removeEventListener('mouseleave', domMouseLeave);
      }
      if (typeof options.overflowWidgetsDomNode?.removeEventListener === 'function') {
        options.overflowWidgetsDomNode.removeEventListener('mousemove', overflowMouseMove);
      }
      mouseMoveSub?.dispose();
      mouseLeaveSub?.dispose();
      for (const disp of actionDisposables) disp.dispose();
      contentSub.dispose();
      cursorSub.dispose();
      editor.dispose();
    },
  };
}

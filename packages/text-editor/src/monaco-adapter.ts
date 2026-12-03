import { isPositionInReadOnlyRange } from './core.js';
import type {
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
}

export interface MonacoCodeEditorLike {
  getValue(): string;
  setValue(val: string): void;
  getModel(): MonacoModelLike | null;
  updateOptions(options: Record<string, unknown>): void;
  deltaDecorations(oldDecorations: string[], newDecorations: MonacoModelDeltaDecoration[]): string[];
  revealRangeInCenter(range: MonacoRangeLike): void;
  setPosition(pos: { lineNumber: number; column: number }): void;
  focus?(): void;
  onDidChangeModelContent(cb: () => void): { dispose(): void };
  onDidChangeCursorPosition(
    cb: (ev: { position: { lineNumber: number; column: number } }) => void,
  ): { dispose(): void };
  dispose(): void;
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
    hover: { enabled: true, delay: 180, sticky: true },
    minimap: { enabled: options.minimap ?? false },
  });

  let decorationIds: string[] = [];
  let readOnlyDecorationIds: string[] = [];
  let revealDecorationIds: string[] = [];
  let readOnlyRanges: readonly TextLineRange[] = [];
  let contentListener: ((text: string) => void) | null = null;
  let cursorListener: ((pos: TextPosition) => void) | null = null;
  let lastValidText = '';

  const contentSub = editor.onDidChangeModelContent(() => {
    lastValidText = editor.getValue();
    contentListener?.(lastValidText);
  });

  const cursorSub = editor.onDidChangeCursorPosition((ev) => {
    const pos = { line: ev.position.lineNumber, col: ev.position.column };
    if (isPositionInReadOnlyRange(readOnlyRanges, pos.line)) {
      editor.updateOptions({ readOnly: true });
    }
    cursorListener?.(pos);
  });

  return {
    setValue(text: string): void {
      if (editor.getValue() === text) return;
      lastValidText = text;
      editor.setValue(text);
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
      const next: MonacoModelDeltaDecoration[] = decorations.map((d) => ({
        range: clampRange(d),
        options: {
          className: `gme-text-dec-${d.severity}`,
          inlineClassName: d.inlineClass ?? `gme-text-inline-${d.severity}`,
          glyphMarginClassName: d.gutterBadge ? `gme-text-glyph-${d.severity}` : undefined,
          hoverMessage: d.hoverMessage ? { value: d.hoverMessage } : undefined,
        },
      }));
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
              source: 'sylvii',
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
            endLineNumber: range.startLineNumber,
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
    onDidChangeContent(listener: (text: string) => void): () => void {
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
      contentSub.dispose();
      cursorSub.dispose();
      editor.dispose();
    },
  };
}

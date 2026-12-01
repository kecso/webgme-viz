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
  onDidChangeModelContent(cb: () => void): { dispose(): void };
  onDidChangeCursorPosition(
    cb: (ev: { position: { lineNumber: number; column: number } }) => void,
  ): { dispose(): void };
  dispose(): void;
}

export interface MonacoLike {
  editor: {
    create(container: HTMLElement, options: Record<string, unknown>): MonacoCodeEditorLike;
    setModelLanguage?(model: MonacoModelLike, language: string): void;
  };
}

export interface MonacoAdapterOptions {
  readonly theme?: string;
  readonly fontSize?: number;
  readonly minimap?: boolean;
}

/**
 * Wraps an externally loaded Monaco editor instance without adding a hard dependency
 * on `monaco-editor`, mapping decorations, read-only slice guards, and span reveals.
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
    automaticLayout: true,
    glyphMargin: true,
    minimap: { enabled: options.minimap ?? false },
  });

  let decorationIds: string[] = [];
  let readOnlyDecorationIds: string[] = [];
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
        range: {
          startLineNumber: d.startLine,
          startColumn: d.startCol,
          endLineNumber: d.endLine,
          endColumn: d.endCol,
        },
        options: {
          className: `gme-text-dec-${d.severity}`,
          inlineClassName: d.inlineClass ?? `gme-text-inline-${d.severity}`,
          glyphMarginClassName: d.gutterBadge ? `gme-text-glyph-${d.severity}` : undefined,
          hoverMessage: d.hoverMessage ? { value: d.hoverMessage } : undefined,
        },
      }));
      decorationIds = editor.deltaDecorations(decorationIds, next);
    },
    setReadOnlyRanges(ranges: readonly TextLineRange[]): void {
      readOnlyRanges = [...ranges];
      const next: MonacoModelDeltaDecoration[] = ranges.map((r) => ({
        range: {
          startLineNumber: r.startLine,
          startColumn: 1,
          endLineNumber: r.endLine,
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
      const range: MonacoRangeLike = {
        startLineNumber: span.startLine,
        startColumn: span.startCol,
        endLineNumber: span.endLine,
        endColumn: span.endCol,
      };
      editor.revealRangeInCenter(range);
      editor.setPosition({ lineNumber: span.startLine, column: span.startCol });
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

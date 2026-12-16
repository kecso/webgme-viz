import type { GmeClientLike, TerritoryPatterns } from '@webgme-viz/visualizer';

/** 1-based cursor coordinate inside a text document. */
export interface TextPosition {
  readonly line: number;
  readonly col: number;
}

/** 1-based inclusive line range marked read-only (e.g., surrounding package context). */
export interface TextLineRange {
  readonly startLine: number;
  readonly endLine: number;
  readonly label?: string;
}

/** 1-based inclusive character span linking a text region back to a WebGME node ID. */
export interface TextNodeSpan {
  readonly nodeId: string;
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
  readonly label?: string;
  readonly kind?: string;
}

export type TextDecorationSeverity =
  | 'error'
  | 'warning'
  | 'info'
  | 'added'
  | 'modified'
  | 'deleted'
  | 'conflicted';

export interface TextDecorationItem {
  readonly id: string;
  readonly nodeId?: string;
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
  readonly severity: TextDecorationSeverity;
  readonly gutterBadge?: string;
  readonly hoverMessage?: string;
  readonly inlineClass?: string;
  readonly invisibleToTextDiff?: boolean;
}

export interface TextProjection {
  readonly text: string;
  readonly language: string;
  readonly filePath?: string;
  readonly readOnly?: boolean;
  readonly spans: readonly TextNodeSpan[];
  readonly readOnlyRanges?: readonly TextLineRange[];
  readonly decorations?: readonly TextDecorationItem[];
}

export interface ITextDocumentProvider {
  readonly id: string;
  resolvePatterns(activeObjectId: string | null, client: GmeClientLike): TerritoryPatterns;
  /**
   * The document for the active object. A provider that cannot answer at once returns a promise:
   * the editor keeps what it shows until the answer arrives, and drops an answer that a later
   * projection has overtaken.
   */
  project(
    activeObjectId: string | null,
    client: GmeClientLike,
    loadedIds: ReadonlySet<string>,
  ): TextProjection | Promise<TextProjection>;
  applyEdit?(
    nextText: string,
    activeObjectId: string | null,
    client: GmeClientLike,
  ): Promise<void> | void;
}

export interface TextEditorBackendAdapter {
  setValue(text: string): void;
  getValue(): string;
  setLanguage(language: string): void;
  setReadOnly(readOnly: boolean): void;
  setDecorations(decorations: readonly TextDecorationItem[]): void;
  setReadOnlyRanges(ranges: readonly TextLineRange[]): void;
  revealRange(span: { startLine: number; startCol: number; endLine: number; endCol: number }): void;
  revealPosition?(line: number, col?: number): void;
  getPositionAtClientPoint?(clientX: number, clientY: number): TextPosition | null;
  focus?(): void;
  onDidChangeContent(listener: (text: string) => void): () => void;
  onDidChangeCursorPosition(listener: (pos: TextPosition) => void): () => void;
  dispose(): void;
}

export interface TextEditorState {
  readonly activeObjectId: string | null;
  readonly text: string;
  readonly savedText: string;
  readonly dirty: boolean;
  readonly language: string;
  readonly filePath?: string;
  readonly readOnly: boolean;
  readonly spans: readonly TextNodeSpan[];
  readonly readOnlyRanges: readonly TextLineRange[];
  readonly decorations: readonly TextDecorationItem[];
  readonly selectionNodeIds: readonly string[];
  readonly hoveredNodeId: string | null;
  readonly cursor: TextPosition;
  readonly lastReveal: TextNodeSpan | null;
  readonly errorMessage?: string;
}

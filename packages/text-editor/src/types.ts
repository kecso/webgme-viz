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

/** One replacement: `length` characters from `offset` (0-based, in the text before it) became `text`. */
export interface TextChange {
  readonly offset: number;
  readonly length: number;
  readonly text: string;
}

/** What the editor knows about a text it saves, next to the text itself. */
export interface TextEditContext {
  /** The provider's text the editing started from. */
  readonly baseText: string;
  /** The places of the nodes in `baseText`. */
  readonly baseSpans: readonly TextNodeSpan[];
  /**
   * The replacements that led from `baseText` to the saved text, in the order they were made.
   * Absent when the editor could not follow them (a backend that reports only the text, a text
   * set by a program, a merge with a newer text of the provider).
   */
  readonly changes?: readonly TextChange[];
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
    edit?: TextEditContext,
  ): Promise<void> | void;
}

export interface TextEditorBackendAdapter {
  setValue(text: string): void;
  /** A newer text of the document shown: cursor and view stay where they are, when the backend can. */
  replaceValue?(text: string): void;
  getValue(): string;
  setLanguage(language: string): void;
  setReadOnly(readOnly: boolean): void;
  setDecorations(decorations: readonly TextDecorationItem[]): void;
  setReadOnlyRanges(ranges: readonly TextLineRange[]): void;
  revealRange(span: { startLine: number; startCol: number; endLine: number; endCol: number }): void;
  revealPosition?(line: number, col?: number): void;
  getPositionAtClientPoint?(clientX: number, clientY: number): TextPosition | null;
  focus?(): void;
  /** `changes`: the replacements that gave `text`, in order, when the backend knows them. */
  onDidChangeContent(listener: (text: string, changes?: readonly TextChange[]) => void): () => void;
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
  /**
   * The provider's text changed at the places edited here: the edited text is kept and cannot
   * be saved; reverting shows the provider's text.
   */
  readonly outdated?: boolean;
  /** A save is waiting for its answer: until then the text is not edited, saved or reverted. */
  readonly saving?: boolean;
}

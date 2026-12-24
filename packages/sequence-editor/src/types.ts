export type SequenceDiffStatus = 'unchanged' | 'added' | 'modified' | 'deleted' | 'conflicted';
export type DiffStatus = SequenceDiffStatus;

/** A badge of a merge on a lifeline or a message (the diagrams' badges: conflicts, inside, opposing). `action` makes it a button. */
export interface SequenceBadge {
  readonly text: string;
  readonly tone?: string;
  readonly title?: string;
  readonly action?: string;
  readonly strong?: boolean;
}

/** What a merge says about a drawn element: which side changed it, a ghost (a side removed it), its badges, and the values. */
export interface SequenceDiffMarks {
  readonly side?: 'mine' | 'theirs' | 'both';
  readonly ghost?: boolean;
  readonly dropped?: boolean;
  readonly badges?: readonly SequenceBadge[];
}

export type SequenceMessageKind =
  | 'sync'
  | 'async'
  | 'reply'
  | 'create'
  | 'destroy'
  | 'lost'
  | 'found';

export type SequenceFragmentOperator =
  | 'alt'
  | 'opt'
  | 'loop'
  | 'par'
  | 'ref'
  | 'break'
  | 'critical';

export interface SequenceLifeline {
  readonly id: string;
  readonly nodeId?: string;
  readonly name: string;
  readonly typeLabel?: string;
  readonly order?: number;
  readonly isActor?: boolean;
  readonly tooltip?: string;
  readonly status?: DiffStatus;
  readonly diff?: SequenceDiffMarks;
}

export interface SequenceMessage {
  readonly id: string;
  readonly nodeId?: string;
  readonly fromLifelineId: string | null;
  readonly toLifelineId: string | null;
  readonly label: string;
  readonly guard?: string;
  readonly kind: SequenceMessageKind;
  readonly order: number;
  readonly tooltip?: string;
  readonly status?: DiffStatus;
  readonly diff?: SequenceDiffMarks;
}

export interface SequenceActivation {
  readonly id: string;
  readonly lifelineId: string;
  readonly startOrder: number;
  readonly endOrder: number;
  readonly depth?: number;
  readonly status?: DiffStatus;
}

export interface SequenceFragmentOperand {
  readonly id: string;
  readonly guard?: string;
  readonly startOrder: number;
  readonly endOrder: number;
}

export interface SequenceFragment {
  readonly id: string;
  readonly nodeId?: string;
  readonly operator: SequenceFragmentOperator;
  readonly guard?: string;
  readonly lifelineIds: readonly string[];
  readonly startOrder: number;
  readonly endOrder: number;
  readonly operands?: readonly SequenceFragmentOperand[];
  readonly status?: DiffStatus;
}

export interface SequenceNote {
  readonly id: string;
  readonly nodeId?: string;
  readonly text: string;
  readonly lifelineIds: readonly string[];
  readonly order: number;
  readonly placement?: 'left' | 'right' | 'over';
  readonly status?: DiffStatus;
}

export interface SequenceDiagramModel {
  readonly title?: string;
  readonly diagramKind?: string;
  readonly metaLabel?: string;
  readonly emptyMessage?: string;
  readonly readOnly?: boolean;
  readonly lifelines: readonly SequenceLifeline[];
  readonly messages: readonly SequenceMessage[];
  readonly activations?: readonly SequenceActivation[];
  readonly fragments?: readonly SequenceFragment[];
  readonly notes?: readonly SequenceNote[];
}

export type SequenceIntent =
  | {
      readonly type: 'addMessage';
      readonly fromLifelineId: string;
      readonly toLifelineId: string;
      readonly label: string;
      readonly kind?: SequenceMessageKind;
      readonly afterOrder?: number;
    }
  | {
      readonly type: 'editMessageLabel';
      readonly messageId: string;
      readonly label: string;
    }
  | {
      readonly type: 'reorderMessage';
      readonly messageId: string;
      readonly newOrder: number;
    }
  | {
      readonly type: 'deleteMessage';
      readonly messageId: string;
    }
  | {
      readonly type: 'addLifeline';
      readonly nodeId: string;
    }
  | {
      readonly type: 'reorderLifeline';
      readonly lifelineId: string;
      readonly newOrder: number;
    }
  | {
      readonly type: 'editLifelineName';
      readonly lifelineId: string;
      readonly name: string;
    }
  | {
      readonly type: 'removeLifeline';
      readonly lifelineId: string;
    };

export interface SequenceLayoutOptions {
  readonly paddingX?: number;
  readonly paddingY?: number;
  readonly headerHeight?: number;
  readonly headerWidth?: number;
  readonly minColumnGap?: number;
  readonly rowHeight?: number;
  readonly selfCallHeight?: number;
  readonly selfCallWidth?: number;
  readonly bottomMargin?: number;
  readonly activationWidth?: number;
}

export interface PositionedLifeline {
  readonly lifeline: SequenceLifeline;
  readonly x: number;
  readonly headerY: number;
  readonly headerWidth: number;
  readonly headerHeight: number;
  readonly footerY: number;
  readonly lineTopY: number;
  readonly lineBottomY: number;
  readonly destroyedAtY?: number;
}

export interface PositionedMessage {
  readonly message: SequenceMessage;
  readonly y: number;
  readonly fromX: number;
  readonly toX: number;
  readonly isSelf: boolean;
  readonly loopWidth: number;
  readonly loopHeight: number;
  readonly labelX: number;
  readonly labelY: number;
}

export interface PositionedActivation {
  readonly activation: SequenceActivation;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PositionedFragment {
  readonly fragment: SequenceFragment;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly operandSplitYs: readonly { readonly y: number; readonly guard?: string }[];
}

export interface PositionedNote {
  readonly note: SequenceNote;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SequenceLayout {
  readonly width: number;
  readonly height: number;
  readonly title?: string;
  readonly diagramKind?: string;
  readonly metaLabel?: string;
  readonly emptyMessage?: string;
  readonly lifelines: readonly PositionedLifeline[];
  readonly messages: readonly PositionedMessage[];
  readonly activations: readonly PositionedActivation[];
  readonly fragments: readonly PositionedFragment[];
  readonly notes: readonly PositionedNote[];
}

export interface SequenceHitTarget {
  readonly kind: 'lifeline' | 'message' | 'fragment' | 'note';
  readonly id: string;
  readonly nodeId?: string;
}

export interface SequenceRenderState {
  readonly selectedNodeIds?: readonly string[];
  readonly hoveredNodeId?: string | null;
  readonly draftFromLifelineId?: string | null;
}

export interface SequenceEditorState {
  readonly activeObjectId: string | null;
  readonly readOnly: boolean;
  readonly model: SequenceDiagramModel;
  readonly layout: SequenceLayout;
  readonly selectionNodeIds: readonly string[];
  readonly hoveredNodeId: string | null;
  readonly draftFromLifelineId: string | null;
  readonly lastReveal: { readonly nodeId: string; readonly x: number; readonly y: number } | null;
}

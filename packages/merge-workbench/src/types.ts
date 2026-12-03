import type {
  CascadePreviewInfo,
  ConflictInfo,
  DiffMergeMode,
  MergeChoice,
  MergeCostInfo,
  MergePerspective,
} from '@webgme-viz/visualizer';

export type ConflictSeverityFilter = 'all' | 'unresolved' | 'hard' | 'soft';
export type ConflictSideFilter = 'all' | 'mine' | 'theirs';

export interface MergeConflictFilter {
  readonly severity: ConflictSeverityFilter;
  readonly side: ConflictSideFilter;
  readonly query: string;
}

export interface HoveredCascadeState {
  readonly conflictId: string;
  readonly choice: MergeChoice;
  readonly preview: CascadePreviewInfo;
}

export interface CounterpartInspectContext {
  readonly conflict: ConflictInfo;
  readonly primaryPath: string;
  readonly counterpartPaths: readonly string[];
}

export interface MergeWorkbenchState {
  readonly active: boolean;
  readonly mode: DiffMergeMode | null;
  readonly perspective: MergePerspective;
  readonly conflicts: readonly ConflictInfo[];
  readonly filteredConflicts: readonly ConflictInfo[];
  readonly unresolvedCount: number;
  readonly cost: MergeCostInfo | null;
  readonly filter: MergeConflictFilter;
  readonly focusedConflictId: string | null;
  readonly hoveredCascade: HoveredCascadeState | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly lastFinalized: unknown | null;
}

import {
  createContextKey,
  type GmeNotificationSeverity,
  type GmeWorkspaceStore,
} from '@webgme-viz/visualizer';

export type ConsoleLogLevel = 'debug' | 'info' | 'warn' | 'error' | 'pass';

export interface ConsoleSourceSpan {
  readonly filePath?: string;
  readonly startLine: number;
  readonly startCol?: number;
  readonly endLine?: number;
  readonly endCol?: number;
}

export interface ConsoleLogEntry {
  readonly id: string;
  readonly timestamp: number;
  readonly level: ConsoleLogLevel;
  readonly source: string;
  readonly message: string;
  readonly nodePath?: string;
  readonly sourceSpan?: ConsoleSourceSpan;
  readonly data?: unknown;
}

export interface ConsoleLogInput {
  readonly level?: ConsoleLogLevel;
  readonly source?: string;
  readonly message: string;
  readonly timestamp?: number;
  readonly nodePath?: string;
  readonly sourceSpan?: ConsoleSourceSpan;
  readonly data?: unknown;
}

export interface ConsoleFilter {
  readonly levels: readonly ConsoleLogLevel[];
  readonly source: string;
  readonly query: string;
}

export interface ConsoleState {
  readonly entries: readonly ConsoleLogEntry[];
  readonly filteredEntries: readonly ConsoleLogEntry[];
  readonly sources: readonly string[];
  readonly paused: boolean;
  readonly filter: ConsoleFilter;
  readonly counts: Record<ConsoleLogLevel, number>;
}

export type ConsoleListener = (state: ConsoleState) => void;

const ALL_LEVELS: readonly ConsoleLogLevel[] = ['debug', 'info', 'warn', 'error', 'pass'];

function severityToLevel(sev: GmeNotificationSeverity): ConsoleLogLevel {
  if (sev === 'warning') return 'warn';
  if (sev === 'success') return 'pass';
  return sev;
}

function emptyCounts(): Record<ConsoleLogLevel, number> {
  return { debug: 0, info: 0, warn: 0, error: 0, pass: 0 };
}

function matchesFilter(entry: ConsoleLogEntry, filter: ConsoleFilter): boolean {
  if (filter.levels.length > 0 && !filter.levels.includes(entry.level)) {
    return false;
  }
  if (filter.source && entry.source !== filter.source) {
    return false;
  }
  const q = filter.query.trim().toLowerCase();
  if (q) {
    const hay = [
      entry.source,
      entry.message,
      entry.nodePath ?? '',
      entry.sourceSpan?.filePath ?? '',
      entry.data !== undefined ? safeJson(entry.data) : '',
    ]
      .join(' ')
      .toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export interface ConsoleStoreOptions {
  readonly maxEntries?: number;
}

/**
 * Ring-buffered structured logger, debugger, and analyzer diagnostics store.
 * Optionally attaches to `GmeWorkspaceStore` to record notifications, `protectedMode`
 * transitions, and `reprojectRevision` ticks.
 */
export class ConsoleStore {
  private readonly maxEntries: number;
  private seq = 0;
  private readonly listeners = new Set<ConsoleListener>();
  private state: ConsoleState = {
    entries: [],
    filteredEntries: [],
    sources: [],
    paused: false,
    filter: { levels: [], source: '', query: '' },
    counts: emptyCounts(),
  };

  constructor(options: ConsoleStoreOptions = {}) {
    this.maxEntries = Math.max(10, options.maxEntries ?? 500);
  }

  getState(): ConsoleState {
    return this.state;
  }

  subscribe(listener: ConsoleListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  log(input: ConsoleLogInput): ConsoleLogEntry | null {
    if (this.state.paused) return null;
    const entry: ConsoleLogEntry = {
      id: `log-${++this.seq}`,
      timestamp: input.timestamp ?? Date.now(),
      level: input.level ?? 'info',
      source: input.source ?? 'app',
      message: input.message,
      ...(input.nodePath !== undefined ? { nodePath: input.nodePath } : {}),
      ...(input.sourceSpan !== undefined ? { sourceSpan: input.sourceSpan } : {}),
      ...(input.data !== undefined ? { data: input.data } : {}),
    };
    this.commitEntries([...this.state.entries, entry]);
    return entry;
  }

  logBatch(inputs: readonly ConsoleLogInput[]): ConsoleLogEntry[] {
    if (this.state.paused || inputs.length === 0) return [];
    const created = inputs.map((input) => ({
      id: `log-${++this.seq}`,
      timestamp: input.timestamp ?? Date.now(),
      level: input.level ?? 'info',
      source: input.source ?? 'app',
      message: input.message,
      ...(input.nodePath !== undefined ? { nodePath: input.nodePath } : {}),
      ...(input.sourceSpan !== undefined ? { sourceSpan: input.sourceSpan } : {}),
      ...(input.data !== undefined ? { data: input.data } : {}),
    }));
    this.commitEntries([...this.state.entries, ...created]);
    return created;
  }

  debug(message: string, extra: Omit<ConsoleLogInput, 'message' | 'level'> = {}): ConsoleLogEntry | null {
    return this.log({ ...extra, level: 'debug', message });
  }

  info(message: string, extra: Omit<ConsoleLogInput, 'message' | 'level'> = {}): ConsoleLogEntry | null {
    return this.log({ ...extra, level: 'info', message });
  }

  warn(message: string, extra: Omit<ConsoleLogInput, 'message' | 'level'> = {}): ConsoleLogEntry | null {
    return this.log({ ...extra, level: 'warn', message });
  }

  error(message: string, extra: Omit<ConsoleLogInput, 'message' | 'level'> = {}): ConsoleLogEntry | null {
    return this.log({ ...extra, level: 'error', message });
  }

  pass(message: string, extra: Omit<ConsoleLogInput, 'message' | 'level'> = {}): ConsoleLogEntry | null {
    return this.log({ ...extra, level: 'pass', message });
  }

  clear(): void {
    this.commitEntries([]);
  }

  setPaused(paused: boolean): void {
    if (this.state.paused === paused) return;
    this.state = { ...this.state, paused };
    this.emit();
  }

  setFilter(patch: Partial<ConsoleFilter>): void {
    const filter: ConsoleFilter = { ...this.state.filter, ...patch };
    const filteredEntries = this.state.entries.filter((e) => matchesFilter(e, filter));
    this.state = { ...this.state, filter, filteredEntries };
    this.emit();
  }

  toggleLevelFilter(level: ConsoleLogLevel): void {
    const cur = this.state.filter.levels;
    const next = cur.includes(level) ? cur.filter((l) => l !== level) : [...cur, level];
    this.setFilter({ levels: next });
  }

  exportJson(): string {
    return JSON.stringify(this.state.filteredEntries, null, 2);
  }

  /**
   * Mirrors `GmeWorkspaceStore` notifications, `protectedMode` transitions, and
   * `reprojectRevision` ticks into the console log stream.
   */
  attachWorkspace(workspace: GmeWorkspaceStore): () => void {
    const seenNotificationIds = new Set<string>(
      workspace.getState().notifications.map((n) => n.id),
    );
    let prevProtected = workspace.getState().protectedMode;
    let prevReproject = workspace.getState().reprojectRevision;

    return workspace.subscribe((wsState) => {
      const batch: ConsoleLogInput[] = [];
      for (const note of wsState.notifications) {
        if (!seenNotificationIds.has(note.id)) {
          seenNotificationIds.add(note.id);
          batch.push({
            level: severityToLevel(note.severity),
            source: note.source ?? 'workspace',
            message: note.message,
            timestamp: note.timestamp,
            data: note.details,
          });
        }
      }
      if (wsState.protectedMode !== prevProtected) {
        prevProtected = wsState.protectedMode;
        batch.push({
          level: 'debug',
          source: 'workspace',
          message: `protectedMode -> ${wsState.protectedMode ? 'ON' : 'OFF'}`,
        });
      }
      if (wsState.reprojectRevision !== prevReproject) {
        prevReproject = wsState.reprojectRevision;
        batch.push({
          level: 'debug',
          source: 'workspace',
          message: `reproject revision #${wsState.reprojectRevision}`,
        });
      }
      if (batch.length > 0) {
        this.logBatch(batch);
      }
    });
  }

  private commitEntries(nextAll: ConsoleLogEntry[]): void {
    const trimmed =
      nextAll.length > this.maxEntries
        ? nextAll.slice(nextAll.length - this.maxEntries)
        : nextAll;
    const counts = emptyCounts();
    const sourceSet = new Set<string>();
    for (const e of trimmed) {
      counts[e.level] += 1;
      sourceSet.add(e.source);
    }
    const sources = Array.from(sourceSet).sort();
    const filteredEntries = trimmed.filter((e) => matchesFilter(e, this.state.filter));
    this.state = {
      ...this.state,
      entries: trimmed,
      filteredEntries,
      sources,
      counts,
    };
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l(this.state);
  }
}

export { ALL_LEVELS as CONSOLE_LOG_LEVELS };

/** W3C Context key providing an optional shared `ConsoleStore`. */
export const GME_CONSOLE_CONTEXT = createContextKey<ConsoleStore>('webgme-viz:console');

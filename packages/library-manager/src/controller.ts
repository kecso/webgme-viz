import {
  canRefreshFromOrigin,
  errorMessage,
  getLibraryCapabilities,
  isLibraryActionAvailable,
  isTopLevelLibrary,
  toClientLibraryArgument,
  validateLibraryName,
  type LibraryManagerActionId,
  type LibraryManagerConfig,
  type LibraryServiceCapabilities,
  type LibraryServiceLike,
  type LibrarySource,
  type LibrarySourceProject,
  type LibrarySummary,
} from './core.js';

export interface LibraryManagerState {
  readonly capabilities: LibraryServiceCapabilities;
  readonly libraries: readonly LibrarySummary[];
  readonly sourceProjects: readonly LibrarySourceProject[];
  readonly seeds: readonly string[];
  /** Library whose metamodel is shown in the read-only viewer */
  readonly viewing: string | null;
  readonly busy: string | null;
  readonly error: string | null;
  readonly notice: string | null;
}

export type LibraryManagerEvent =
  | { readonly type: 'added'; readonly name: string; readonly source: LibrarySource }
  | { readonly type: 'updated'; readonly name: string; readonly source: LibrarySource | null }
  | { readonly type: 'removed'; readonly name: string }
  | { readonly type: 'renamed'; readonly name: string; readonly newName: string };

export interface LibraryManagerControllerOptions {
  readonly service?: LibraryServiceLike | null;
  readonly config?: LibraryManagerConfig;
  /** Treat the open project as read-only (e.g. viewing a commit) */
  readonly readOnly?: boolean;
}

/**
 * Headless state machine behind `<gme-library-manager>`, mirroring classic
 * WebGME library management (AddOrUpdateLibraryDialog, tree-browser library
 * context menu). Nested libraries are read-only: they are managed by updating
 * the library that contains them.
 *
 * Operations never throw: failures land in `state.error`.
 */
export class LibraryManagerController {
  private service: LibraryServiceLike | null = null;
  private config: LibraryManagerConfig;
  private readOnly: boolean;
  private state: LibraryManagerState;
  private readonly listeners = new Set<(state: LibraryManagerState) => void>();
  private readonly eventListeners = new Set<(event: LibraryManagerEvent) => void>();
  private unsubService: (() => void) | null = null;
  private busyToken = 0;

  constructor(options: LibraryManagerControllerOptions = {}) {
    this.config = options.config ?? {};
    this.readOnly = options.readOnly ?? false;
    this.state = this.initialState(null);
    if (options.service) this.setService(options.service);
  }

  getState(): LibraryManagerState {
    return this.state;
  }

  getService(): LibraryServiceLike | null {
    return this.service;
  }

  getConfig(): LibraryManagerConfig {
    return this.config;
  }

  setConfig(config: LibraryManagerConfig): void {
    this.config = { ...config };
    this.emit();
  }

  setReadOnly(readOnly: boolean): void {
    if (this.readOnly === readOnly) return;
    this.readOnly = readOnly;
    this.emit();
  }

  isReadOnly(): boolean {
    return this.readOnly;
  }

  subscribe(listener: (state: LibraryManagerState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onEvent(listener: (event: LibraryManagerEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  setService(service: LibraryServiceLike | null): void {
    if (service === this.service) return;
    this.unsubService?.();
    this.unsubService = null;
    this.service = service;
    this.state = this.initialState(service);
    if (service?.onChange) this.unsubService = service.onChange(() => this.refresh());
    this.refresh();
  }

  dispose(): void {
    this.unsubService?.();
    this.unsubService = null;
    this.service = null;
    this.listeners.clear();
    this.eventListeners.clear();
  }

  getLibrary(name: string | null | undefined): LibrarySummary | null {
    if (!name) return null;
    return this.state.libraries.find((l) => l.name === name) ?? null;
  }

  can(action: LibraryManagerActionId, name: string | null = null): boolean {
    return isLibraryActionAvailable(action, {
      capabilities: this.state.capabilities,
      config: this.config,
      library: this.getLibrary(name),
      readOnly: this.readOnly,
    });
  }

  /** Re-reads libraries from the service (synchronous on the classic client). */
  refresh(): void {
    const svc = this.service;
    if (!svc) return;
    try {
      const libraries = svc.listLibraries();
      const viewing = this.state.viewing && libraries.some((l) => l.name === this.state.viewing) ? this.state.viewing : null;
      this.patch({ libraries, viewing });
    } catch (err) {
      this.patch({ error: errorMessage(err) });
    }
  }

  clearMessages(): void {
    if (this.state.error || this.state.notice) this.patch({ error: null, notice: null });
  }

  /** Loads server projects and seeds for the add / update forms. */
  async loadSources(): Promise<void> {
    const svc = this.service;
    if (!svc) return;
    await this.run(null, async () => {
      const [sourceProjects, seeds] = await Promise.all([
        svc.listSourceProjects ? svc.listSourceProjects() : Promise.resolve([] as LibrarySourceProject[]),
        svc.listSeeds ? svc.listSeeds() : Promise.resolve([] as string[]),
      ]);
      this.patch({ sourceProjects, seeds });
    });
  }

  async addLibrary(name: string, source: LibrarySource): Promise<boolean> {
    const svc = this.service;
    if (!svc?.addLibrary || !this.can('add')) return this.fail('Adding libraries is not available.');
    const invalid =
      validateLibraryName(name, this.state.libraries.filter((l) => isTopLevelLibrary(l.name)).map((l) => l.name)) ??
      this.validateSource(source);
    if (invalid) return this.fail(invalid);
    const libName = name.trim();
    const ok = await this.run(`Adding library ${libName}…`, async () => {
      await svc.addLibrary!(libName, source);
      this.refresh();
      this.emitEvent({ type: 'added', name: libName, source });
      this.patch({ notice: `Library "${libName}" added.` });
      return true;
    });
    return Boolean(ok);
  }

  /** Replaces a library with a new version from `source`. */
  async updateLibrary(name: string, source: LibrarySource): Promise<boolean> {
    const svc = this.service;
    if (!svc?.updateLibrary || !this.can('update', name)) return this.fail(`Library "${name}" cannot be updated.`);
    const invalid = this.validateSource(source);
    if (invalid) return this.fail(invalid);
    const ok = await this.run(`Updating library ${name}…`, async () => {
      await svc.updateLibrary!(name, source);
      this.refresh();
      this.emitEvent({ type: 'updated', name, source });
      this.patch({ notice: `Library "${name}" updated.` });
      return true;
    });
    return Boolean(ok);
  }

  /** Classic "Refresh from branch": re-imports the latest commit of the recorded origin branch. */
  async refreshFromOrigin(name: string): Promise<boolean> {
    const svc = this.service;
    const lib = this.getLibrary(name);
    if (!svc?.updateLibrary || !this.can('update', name)) return this.fail(`Library "${name}" cannot be updated.`);
    if (!canRefreshFromOrigin(lib?.origin)) {
      return this.fail(`Library "${name}" has no origin branch to refresh from.`);
    }
    const ok = await this.run(`Refreshing ${name} from ${lib!.origin!.branchName}…`, async () => {
      await svc.updateLibrary!(name, null);
      this.refresh();
      this.emitEvent({ type: 'updated', name, source: null });
      this.patch({ notice: `Library "${name}" refreshed from ${lib!.origin!.projectId} / ${lib!.origin!.branchName}.` });
      return true;
    });
    return Boolean(ok);
  }

  async removeLibrary(name: string): Promise<boolean> {
    const svc = this.service;
    if (!svc?.removeLibrary || !this.can('remove', name)) return this.fail(`Library "${name}" cannot be removed.`);
    const ok = await this.run(`Removing library ${name}…`, async () => {
      await svc.removeLibrary!(name);
      if (this.state.viewing === name) this.patch({ viewing: null });
      this.refresh();
      this.emitEvent({ type: 'removed', name });
      return true;
    });
    return Boolean(ok);
  }

  /** Renames the library namespace (every concept's fully qualified name changes). */
  async renameLibrary(name: string, newName: string): Promise<boolean> {
    const svc = this.service;
    if (!svc?.renameLibrary || !this.can('rename', name)) return this.fail(`Library "${name}" cannot be renamed.`);
    const target = newName.trim();
    if (target === name) return true;
    const invalid = validateLibraryName(
      target,
      this.state.libraries.filter((l) => isTopLevelLibrary(l.name) && l.name !== name).map((l) => l.name),
    );
    if (invalid) return this.fail(invalid);
    const ok = await this.run(`Renaming library ${name} → ${target}…`, async () => {
      await svc.renameLibrary!(name, target);
      if (this.state.viewing === name) this.patch({ viewing: target });
      this.refresh();
      this.emitEvent({ type: 'renamed', name, newName: target });
      return true;
    });
    return Boolean(ok);
  }

  /** Opens the read-only metamodel viewer for `name` (or closes it with `null`). */
  view(name: string | null): boolean {
    if (name !== null && !this.can('view', name)) return this.fail(`Library "${name}" has no loaded root to view.`);
    this.patch({ viewing: name });
    return true;
  }

  private validateSource(source: LibrarySource): string | null {
    if (this.config.sources && !this.config.sources.includes(source.kind)) {
      return `Library source "${source.kind}" is disabled.`;
    }
    try {
      toClientLibraryArgument(source);
      return null;
    } catch (err) {
      return errorMessage(err);
    }
  }

  private async run<T>(label: string | null, fn: () => Promise<T>): Promise<T | undefined> {
    const token = label ? ++this.busyToken : 0;
    if (label) this.patch({ busy: label, error: null, notice: null });
    try {
      return await fn();
    } catch (err) {
      this.patch({ error: errorMessage(err) });
      return undefined;
    } finally {
      if (label && token === this.busyToken) this.patch({ busy: null });
    }
  }

  private fail(message: string): false {
    this.patch({ error: message, notice: null });
    return false;
  }

  private initialState(service: LibraryServiceLike | null): LibraryManagerState {
    return {
      capabilities: getLibraryCapabilities(service),
      libraries: [],
      sourceProjects: [],
      seeds: [],
      viewing: null,
      busy: null,
      error: null,
      notice: null,
    };
  }

  private patch(patch: Partial<LibraryManagerState>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l(this.state);
  }

  private emitEvent(event: LibraryManagerEvent): void {
    for (const l of this.eventListeners) l(event);
  }
}

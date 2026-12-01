import {
  ToolbarRegistry,
  createMultiEditorToolbarCoordinator,
  type ToolbarConfig,
} from '@webgme-viz/toolbar';
import {
  GME_CLIENT_CONTEXT,
  GME_TOOLBAR_REGISTRY_CONTEXT,
  GME_WORKSPACE_CONTEXT,
  GmeWorkspaceStore,
  provideContext,
  type GmeClientConnector,
  type GmeClientLike,
  type GmeWorkspaceState,
} from '@webgme-viz/visualizer';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Declarative WebGME Application & Session Host (`<gme-app>`).
 *
 * Uses `display: contents` by default so wrapping an existing CSS Grid or Flex
 * page layout preserves layout tracks untouched. Provides isolated per-app
 * W3C contexts (`GME_WORKSPACE_CONTEXT`, `GME_CLIENT_CONTEXT`,
 * `GME_TOOLBAR_REGISTRY_CONTEXT`) so nested components (`<gme-diagram-canvas>`,
 * `<gme-toolbar>`, `<gme-property-editor>`, `<gme-create-widget>`,
 * `<gme-object-browser>`, `<gme-project-manager>`) auto-wire with zero boilerplate.
 *
 * Multiple `<gme-app>` instances can coexist on the same page (e.g., comparing
 * two branches/projects side-by-side) with completely isolated clients, editors,
 * and toolbars.
 */
export class GmeAppElement extends BaseHTMLElement {
  static observedAttributes = ['project', 'branch', 'server', 'active-object'];

  public readonly workspace: GmeWorkspaceStore;
  public readonly toolbarRegistry: ToolbarRegistry;

  private _connector: GmeClientConnector | null = null;
  private _onNavigate: ((nodeId: string, workspace: GmeWorkspaceStore) => void) | null = null;
  private providerUnsubs: Array<() => void> = [];
  private unsubWorkspace: (() => void) | null = null;
  private objectOpenHandler: ((ev: Event) => void) | null = null;
  private editorFocusHandler: ((ev: Event) => void) | null = null;
  private reflectingSession = false;

  constructor() {
    super();
    this.workspace = new GmeWorkspaceStore();
    this.toolbarRegistry = new ToolbarRegistry();
    const coordinator = createMultiEditorToolbarCoordinator(this.toolbarRegistry);
    this.workspace.setToolbarRegistry(this.toolbarRegistry, coordinator);
  }

  connectedCallback(): void {
    if (!this.style.display) {
      this.style.display = 'contents';
    }

    this.teardownProviders();
    this.providerUnsubs = [
      provideContext(this, GME_WORKSPACE_CONTEXT, () => this.workspace),
      provideContext(
        this,
        GME_CLIENT_CONTEXT,
        () => this.workspace.getClient(),
        (notify) => this.workspace.subscribe(() => notify()),
      ),
      provideContext(
        this,
        GME_TOOLBAR_REGISTRY_CONTEXT,
        () => this.workspace.getToolbarRegistry(),
        (notify) => this.workspace.subscribe(() => notify()),
      ),
    ];

    this.unsubWorkspace?.();
    this.unsubWorkspace = this.workspace.subscribe((state) => {
      this.reflectSessionAttributes(state);
      this.dispatchEvent(
        new CustomEvent<GmeWorkspaceState>('gme-workspace-change', {
          detail: state,
          bubbles: true,
          composed: true,
        }),
      );
    });

    this.objectOpenHandler = (ev: Event) => {
      const nodeId = (ev as CustomEvent<{ nodeId?: string }>).detail?.nodeId;
      if (typeof nodeId !== 'string') return;
      if (this._onNavigate) {
        this._onNavigate(nodeId, this.workspace);
      } else {
        this.workspace.setActiveObject(nodeId);
      }
    };
    this.addEventListener('gme-object-open', this.objectOpenHandler);

    this.editorFocusHandler = (ev: Event) => {
      const editorId = (ev as CustomEvent<{ editorId?: string }>).detail?.editorId;
      if (typeof editorId === 'string') {
        this.workspace.setActiveEditor(editorId);
      }
    };
    this.addEventListener('gme-editor-focus', this.editorFocusHandler);

    const activeAttr = this.getAttribute('active-object');
    if (activeAttr !== null && this.workspace.getState().activeObjectId === null) {
      this.workspace.setActiveObject(activeAttr);
    }

    if (this._connector && this.workspace.getState().status === 'disconnected') {
      void this.connect();
    }
  }

  disconnectedCallback(): void {
    this.teardownProviders();
    this.unsubWorkspace?.();
    this.unsubWorkspace = null;
    if (this.objectOpenHandler) {
      this.removeEventListener('gme-object-open', this.objectOpenHandler);
      this.objectOpenHandler = null;
    }
    if (this.editorFocusHandler) {
      this.removeEventListener('gme-editor-focus', this.editorFocusHandler);
      this.editorFocusHandler = null;
    }
  }

  attributeChangedCallback(name: string, oldVal: string | null, newVal: string | null): void {
    if (oldVal === newVal) return;
    if (name === 'active-object' && newVal !== null) {
      this.workspace.setActiveObject(newVal);
      return;
    }
    if (this.reflectingSession && (name === 'project' || name === 'branch')) return;
    if ((name === 'project' || name === 'branch' || name === 'server') && this._connector) {
      void this.connect();
    }
  }

  get client(): GmeClientLike | null {
    return this.workspace.getClient();
  }

  set client(value: GmeClientLike | null) {
    this.workspace.setClient(value, {
      projectId: this.getAttribute('project'),
      branchName: this.getAttribute('branch'),
    });
  }

  get connector(): GmeClientConnector | null {
    return this._connector;
  }

  set connector(value: GmeClientConnector | null) {
    this._connector = value;
    if (value && this.isConnected) {
      void this.connect();
    }
  }

  get toolbarConfig(): ToolbarConfig {
    return this.toolbarRegistry.getConfig();
  }

  set toolbarConfig(config: ToolbarConfig) {
    this.toolbarRegistry.configure(config);
  }

  get onNavigate(): ((nodeId: string, workspace: GmeWorkspaceStore) => void) | null {
    return this._onNavigate;
  }

  set onNavigate(fn: ((nodeId: string, workspace: GmeWorkspaceStore) => void) | null) {
    this._onNavigate = fn;
  }

  async connect(): Promise<void> {
    if (!this._connector) return;
    await this.workspace.connect(this._connector, {
      serverUrl: this.getAttribute('server') ?? undefined,
      projectId: this.getAttribute('project'),
      branchName: this.getAttribute('branch'),
    });
  }

  async disconnect(): Promise<void> {
    await this.workspace.disconnect();
  }

  /**
   * Mirrors in-place session switches (e.g. a `<gme-project-manager>` calling
   * `selectProject` / `selectBranch` on the live client) into the `project` /
   * `branch` attributes without triggering a connector reconnect.
   */
  private reflectSessionAttributes(state: GmeWorkspaceState): void {
    this.reflectingSession = true;
    try {
      if (state.projectId && this.getAttribute('project') !== state.projectId) {
        this.setAttribute('project', state.projectId);
      }
      if (state.branchName && this.getAttribute('branch') !== state.branchName) {
        this.setAttribute('branch', state.branchName);
      }
    } finally {
      this.reflectingSession = false;
    }
  }

  private teardownProviders(): void {
    for (const u of this.providerUnsubs) u();
    this.providerUnsubs = [];
  }
}

export function defineAppElement(tagName = 'gme-app'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeAppElement);
  }
}

defineAppElement();

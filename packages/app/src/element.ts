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
import { attachLiveClientBridge, attachWorkspaceStatusHouse } from './live-bridge.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

function isTextInputTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Declarative WebGME Application & Session Host (`<gme-app>`).
 *
 * Uses `display: contents` by default so wrapping an existing CSS Grid or Flex
 * page layout preserves layout tracks untouched. Provides isolated per-app
 * W3C contexts (`GME_WORKSPACE_CONTEXT`, `GME_CLIENT_CONTEXT`,
 * `GME_TOOLBAR_REGISTRY_CONTEXT`) so nested components (`<gme-diagram-canvas>`,
 * `<gme-toolbar>`, `<gme-footer>`, `<gme-property-editor>`, `<gme-part-browser>`,
 * `<gme-object-browser>`, `<gme-project-manager>`) auto-wire with zero boilerplate.
 *
 * Automatically bridges live `webgme-engine` client events (network status,
 * branch sync status, project/branch switches, undo/redo, notifications) into
 * `workspace` and publishes footer status badges + toolbar undo/redo buttons
 * on `toolbarRegistry` (opt out via `status-bar="false"`).
 *
 * Multiple `<gme-app>` instances can coexist on the same page (e.g., comparing
 * two branches/projects side-by-side) with completely isolated clients, editors,
 * toolbars, and footers.
 */
export class GmeAppElement extends BaseHTMLElement {
  static observedAttributes = ['project', 'branch', 'server', 'active-object', 'auto-focus'];

  public readonly workspace: GmeWorkspaceStore;
  public readonly toolbarRegistry: ToolbarRegistry;

  private _connector: GmeClientConnector | null = null;
  private _onNavigate: ((nodeId: string, workspace: GmeWorkspaceStore) => void) | null = null;
  private providerUnsubs: Array<() => void> = [];
  private unsubWorkspace: (() => void) | null = null;
  private unsubLiveBridge: (() => void) | null = null;
  private bridgedClient: GmeClientLike | null = null;
  private unsubStatusHouse: (() => void) | null = null;
  private objectOpenHandler: ((ev: Event) => void) | null = null;
  private editorFocusHandler: ((ev: Event) => void) | null = null;
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;
  private reflectingSession = false;

  constructor() {
    super();
    this.workspace = new GmeWorkspaceStore();
    this.toolbarRegistry = new ToolbarRegistry();
    const coordinator = createMultiEditorToolbarCoordinator(this.toolbarRegistry);
    this.workspace.setToolbarRegistry(this.toolbarRegistry, coordinator);
  }

  private syncLiveClientBridge(): void {
    const client = this.workspace.getClient();
    if (client === this.bridgedClient) return;
    this.unsubLiveBridge?.();
    this.unsubLiveBridge = null;
    this.bridgedClient = client;
    if (client) {
      this.unsubLiveBridge = attachLiveClientBridge(client, this.workspace);
    }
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

    this.unsubStatusHouse?.();
    this.unsubStatusHouse =
      this.getAttribute('status-bar') === 'false'
        ? null
        : attachWorkspaceStatusHouse(this.workspace, this.toolbarRegistry);

    this.syncLiveClientBridge();

    this.unsubWorkspace?.();
    this.unsubWorkspace = this.workspace.subscribe((state) => {
      this.syncLiveClientBridge();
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

    this.keydownHandler = (ev: KeyboardEvent) => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
      if (isTextInputTarget(ev.target)) return;
      const key = ev.key.toLowerCase();
      if (key === 'z' && !ev.shiftKey) {
        if (this.workspace.getState().canUndo) {
          ev.preventDefault();
          void this.workspace.undo();
        }
      } else if (key === 'y' || (key === 'z' && ev.shiftKey)) {
        if (this.workspace.getState().canRedo) {
          ev.preventDefault();
          void this.workspace.redo();
        }
      }
    };
    this.addEventListener('keydown', this.keydownHandler);

    const activeAttr = this.getAttribute('active-object');
    if (activeAttr !== null && this.workspace.getState().activeObjectId === null) {
      this.workspace.setActiveObject(activeAttr);
    }

    const autoFocusAttr = this.getAttribute('auto-focus');
    if (autoFocusAttr !== null) {
      this.workspace.setAutoFocusOnHover(autoFocusAttr === 'hover' || autoFocusAttr === 'true' || autoFocusAttr === '');
    }

    if (this._connector && this.workspace.getState().status === 'disconnected') {
      void this.connect();
    }
  }

  disconnectedCallback(): void {
    this.teardownProviders();
    this.unsubWorkspace?.();
    this.unsubWorkspace = null;
    this.unsubLiveBridge?.();
    this.unsubLiveBridge = null;
    this.bridgedClient = null;
    this.unsubStatusHouse?.();
    this.unsubStatusHouse = null;
    if (this.objectOpenHandler) {
      this.removeEventListener('gme-object-open', this.objectOpenHandler);
      this.objectOpenHandler = null;
    }
    if (this.editorFocusHandler) {
      this.removeEventListener('gme-editor-focus', this.editorFocusHandler);
      this.editorFocusHandler = null;
    }
    if (this.keydownHandler) {
      this.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
  }

  attributeChangedCallback(name: string, oldVal: string | null, newVal: string | null): void {
    if (oldVal === newVal) return;
    if (name === 'active-object' && newVal !== null) {
      this.workspace.setActiveObject(newVal);
      return;
    }
    if (name === 'auto-focus') {
      this.workspace.setAutoFocusOnHover(newVal === 'hover' || newVal === 'true' || newVal === '');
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

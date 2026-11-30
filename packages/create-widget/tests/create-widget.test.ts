import { describe, expect, it, vi } from 'vitest';
import type {
  FlavorModalRequest,
  GmeClientLike,
  GmeNodeLike,
  ModalHostLike,
  RegisteredModalHandler,
  WebGMEVisualizer,
} from '@webgme-viz/visualizer';
import {
  createOpenCreateWidgetAction,
  resolveCreatableItems,
  wireCreateWidget,
  type CreateWidgetElementLike,
} from '../src/index.js';

interface FakeNode {
  id: string;
  name?: string;
  validChildrenTypes?: string[];
  ownJsonMetaChildren?: string[];
  isAbstract?: boolean;
  isConnection?: boolean;
  registry?: Record<string, unknown>;
}

class FakeCreateClient implements GmeClientLike {
  public nodes = new Map<string, FakeNode>();
  public metaIds: string[] = [];
  public readOnly = false;
  public commitReadOnly = false;

  put(n: FakeNode): void {
    this.nodes.set(n.id, n);
  }
  addUI(): string {
    return 't1';
  }
  removeUI(): void {}
  updateTerritory(): void {}
  isProjectReadOnly(): boolean {
    return this.readOnly;
  }
  isCommitReadOnly(): boolean {
    return this.commitReadOnly;
  }
  getAllMetaNodes(): GmeNodeLike[] {
    return this.metaIds.map((id) => this.getNode(id)).filter((n): n is GmeNodeLike => Boolean(n));
  }
  getNode(id: string): GmeNodeLike | null {
    const d = this.nodes.get(id);
    if (!d) return null;
    const base: GmeNodeLike = {
      getId: () => d.id,
      getParentId: () => null,
      getBaseId: () => null,
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? d.name : undefined),
      getRegistry: (k) => d.registry?.[k],
      isAbstract: () => Boolean(d.isAbstract),
      isConnection: () => Boolean(d.isConnection),
    };
    if (d.validChildrenTypes) {
      return { ...base, getValidChildrenTypes: () => d.validChildrenTypes! };
    }
    if (d.ownJsonMetaChildren) {
      return {
        ...base,
        getOwnJsonMeta: () => ({
          children: { items: d.ownJsonMetaChildren!.map((cid) => ({ id: cid })) },
        }),
      };
    }
    return base;
  }
}

describe('@webgme-viz/create-widget: Core & Wiring', () => {
  it('resolves creatable items via getValidChildrenTypes, ownJsonMeta, getAllMetaNodes, custom resolver, and filters', () => {
    const client = new FakeCreateClient();
    client.put({ id: '/meta/Block', name: 'Block', registry: { color: '#eff6ff', borderColor: '#2563eb' } });
    client.put({ id: '/meta/Port', name: 'Port' });
    client.put({ id: '/meta/AbstractBase', name: 'AbstractBase', isAbstract: true });
    client.put({ id: '/meta/RegAbstract', name: 'RegAbstract', registry: { isAbstract: true } });
    client.put({ id: '/meta/Signal', name: 'Signal', isConnection: true });
    client.metaIds = ['/meta/Block', '/meta/Port', '/meta/AbstractBase', '/meta/Signal'];

    client.put({
      id: '/model',
      name: 'Model',
      validChildrenTypes: [
        '/meta/Port',
        '/meta/Block',
        '/meta/Block',
        '/meta/AbstractBase',
        '/meta/RegAbstract',
        '/meta/Signal',
        '/meta/Missing',
      ],
    });
    const defaultItems = resolveCreatableItems(client, { activeObjectId: '/model', activeTabId: null });
    expect(defaultItems.map((i) => i.id)).toEqual(['/meta/Block', '/meta/Missing', '/meta/Port']);
    expect(defaultItems[0]?.color).toBe('#eff6ff');
    expect(defaultItems[0]?.borderColor).toBe('#2563eb');

    const allItems = resolveCreatableItems(
      client,
      { activeObjectId: '/model', activeTabId: null },
      { hideAbstract: false, hideConnections: false, hiddenIds: ['/meta/Missing'] },
    );
    expect(allItems.some((i) => i.id === '/meta/Signal' && i.category === 'Connections')).toBe(true);
    expect(allItems.some((i) => i.id === '/meta/AbstractBase' && i.isAbstract)).toBe(true);
    expect(allItems.some((i) => i.id === '/meta/RegAbstract' && i.isAbstract)).toBe(true);
    expect(allItems.some((i) => i.id === '/meta/Missing')).toBe(false);

    const whitelisted = resolveCreatableItems(
      client,
      { activeObjectId: '/model', activeTabId: null },
      { allowedIds: ['/meta/Block'] },
    );
    expect(whitelisted.map((i) => i.id)).toEqual(['/meta/Block']);

    client.put({
      id: '/metaContainer',
      name: 'MetaContainer',
      ownJsonMetaChildren: ['/meta/Port', '/meta/Block'],
    });
    expect(
      resolveCreatableItems(client, { activeObjectId: '/metaContainer', activeTabId: null }).map((i) => i.id),
    ).toEqual(['/meta/Block', '/meta/Port']);

    expect(resolveCreatableItems(client, { activeObjectId: null, activeTabId: null }).map((i) => i.id)).toEqual([
      '/meta/Block',
      '/meta/Port',
    ]);

    const custom = resolveCreatableItems(
      client,
      { activeObjectId: '/model', activeTabId: null },
      {
        resolveItems: () => [
          { id: 'c2', name: 'Zeta' },
          { id: 'c1', name: 'Alpha', category: 'Custom' },
          { id: 'c3', name: 'HiddenOne' },
        ],
        hiddenIds: ['c3'],
      },
    );
    expect(custom.map((i) => i.id)).toEqual(['c2', 'c1']);
  });

  it('createOpenCreateWidgetAction opens create-widget modal and respects read-only state', async () => {
    const client = new FakeCreateClient();
    const action = createOpenCreateWidgetAction({ id: 'custom:create', label: 'Add...', surfaces: ['toolbar'] });
    expect(action.id).toBe('custom:create');
    expect(action.isEnabled?.({ activeObjectId: '/m', activeTabId: null }, client)).toBe(true);

    client.readOnly = true;
    expect(action.isEnabled?.({ activeObjectId: '/m', activeTabId: null }, client)).toBe(false);
    client.readOnly = false;
    client.commitReadOnly = true;
    expect(action.isEnabled?.({ activeObjectId: '/m', activeTabId: null }, client)).toBe(false);

    const defAction = createOpenCreateWidgetAction();
    const seen: FlavorModalRequest[] = [];
    await defAction.run({
      client,
      context: { activeObjectId: '/m', activeTabId: null },
      setContext: () => {},
      hasModalHandler: true,
      requestModal: (req) => {
        seen.push(req);
        return Promise.resolve(null);
      },
    });
    expect(seen).toEqual([{ kind: 'create-widget', title: 'Create Element' }]);
  });

  it('wireCreateWidget connects to one or more editor canvases in popup and panel modes', async () => {
    expect(() => wireCreateWidget()).toThrow();

    const handlers = new Map<string, RegisteredModalHandler>();
    const vizA = { id: 'A' } as unknown as WebGMEVisualizer;
    const vizB = { id: 'B' } as unknown as WebGMEVisualizer;
    const makeCanvas = (viz: WebGMEVisualizer): ModalHostLike => ({
      getVisualizer: () => viz,
      registerModalHandler: (kind, handler) => {
        handlers.set(kind, handler);
        return () => {
          handlers.delete(kind);
        };
      },
    });

    const el: CreateWidgetElementLike = {
      mode: 'panel',
      config: {},
      setClient: vi.fn(),
      attachVisualizer: vi.fn(),
      detachVisualizer: vi.fn(),
      openPopup: vi.fn().mockResolvedValue({ id: '/meta/Block', name: 'Block' }),
      close: vi.fn(),
      render: vi.fn(),
    };
    const onFocusPanel = vi.fn();
    const client = new FakeCreateClient();

    const wired = wireCreateWidget({
      element: el,
      mode: 'panel',
      config: { hideAbstract: true },
      client,
      visualizer: vizA,
      canvases: [makeCanvas(vizA)],
      onFocusPanel,
    });

    expect(el.setClient).toHaveBeenCalledWith(client);
    expect(el.attachVisualizer).toHaveBeenCalledWith(vizA);

    // Panel mode focuses panel instead of opening popup
    const panelRes = await handlers.get('create-widget')!(
      { kind: 'create-widget', title: 'Create' },
      { worldPos: { x: 10, y: 20 } },
    );
    expect(panelRes).toBeNull();
    expect(onFocusPanel).toHaveBeenCalledWith({ x: 10, y: 20 });

    // Switch to popup mode and trigger from second canvas (auto-rebinds to vizB)
    wired.setMode('popup');
    wired.setConfig({ hideAbstract: false });
    const unsubB = wired.attachCanvas(makeCanvas(vizB));
    const popupRes = await handlers.get('create-widget')!(
      { kind: 'create-widget', title: 'Create' },
      { worldPos: { x: 50, y: 60 }, host: makeCanvas(vizB) },
    );
    expect(el.attachVisualizer).toHaveBeenCalledWith(vizB);
    expect(popupRes).toEqual({ itemId: '/meta/Block', item: { id: '/meta/Block', name: 'Block' } });

    // Cancel popup returns null
    vi.mocked(el.openPopup).mockResolvedValueOnce(null);
    const cancelRes = await handlers.get('create-widget')!(
      { kind: 'create-widget', title: 'Create' },
      {},
    );
    expect(cancelRes).toBeNull();

    wired.setVisualizer(vizA);
    await wired.openPopup({ worldPos: { x: 1, y: 2 } });
    wired.refresh();
    unsubB();
    wired.dispose();
    expect(el.close).toHaveBeenCalledWith(null);
    expect(el.detachVisualizer).toHaveBeenCalled();
  });
});

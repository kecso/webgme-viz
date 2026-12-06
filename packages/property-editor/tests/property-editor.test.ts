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
  applyPropertyChange,
  createPropertiesAction,
  inspectNodeProperties,
  isPointerReadOnly,
  resetPropertyValue,
  resolveEffectivePropertyGroups,
  wirePropertyEditor,
  type PropertyEditorElementLike,
} from '../src/index.js';

interface MockPropNode {
  id: string;
  guid?: string;
  libraryGuid?: string;
  metaTypeId?: string | null;
  baseId?: string | null;
  isMeta?: boolean;
  isAbstract?: boolean;
  isLibraryElement?: boolean;
  attrs: Record<string, unknown>;
  ownAttrs?: Record<string, unknown>;
  attrMeta?: Record<string, Record<string, unknown>>;
  registry: Record<string, unknown>;
  ownRegistry?: Record<string, unknown>;
  pointers: Record<string, string | null>;
  ownPointers?: string[];
  validPointerNames?: string[];
  validPointerTargets?: Record<string, string[]>;
}

class MockPropClient implements GmeClientLike {
  public nodes = new Map<string, MockPropNode>();
  public projectReadOnly = false;
  public txLog: string[] = [];
  public baseCalls: string[] = [];

  put(n: MockPropNode): void {
    this.nodes.set(n.id, n);
  }

  addUI(): string {
    return 't1';
  }
  removeUI(): void {}
  updateTerritory(): void {}

  isProjectReadOnly(): boolean {
    return this.projectReadOnly;
  }

  startTransaction(msg?: string): void {
    this.txLog.push(`start:${msg ?? ''}`);
  }

  completeTransaction(msg?: string): void {
    this.txLog.push(`end:${msg ?? ''}`);
  }

  getNode(id: string): GmeNodeLike | null {
    const d = this.nodes.get(id);
    if (!d) return null;
    return {
      getId: () => d.id,
      getGuid: () => d.guid ?? `guid-${d.id}`,
      getLibraryGuid: () => d.libraryGuid ?? null,
      getMetaTypeId: () => d.metaTypeId ?? null,
      getParentId: () => '',
      getBaseId: () => d.baseId ?? null,
      getChildrenIds: () => [],
      getAttribute: (k) => d.attrs[k],
      getOwnAttribute: d.ownAttrs ? (k) => d.ownAttrs![k] : undefined,
      getAttributeNames: () => Object.keys(d.attrs),
      getOwnAttributeNames: d.ownAttrs ? () => Object.keys(d.ownAttrs!) : undefined,
      getValidAttributeNames: () => Object.keys(d.attrMeta ?? d.attrs),
      getAttributeMeta: (k) => d.attrMeta?.[k],
      getRegistry: (k) => d.registry[k],
      getOwnRegistry: d.ownRegistry ? (k) => d.ownRegistry![k] : undefined,
      getOwnRegistryNames: d.ownRegistry ? () => Object.keys(d.ownRegistry!) : undefined,
      getPointerNames: () => Object.keys(d.pointers),
      getOwnPointerNames: d.ownPointers ? () => d.ownPointers! : undefined,
      getValidPointerNames: d.validPointerNames ? () => d.validPointerNames! : undefined,
      getValidPointerTarget: d.validPointerTargets
        ? (ptr) => d.validPointerTargets![ptr] ?? []
        : undefined,
      getPointerId: (k) => d.pointers[k] ?? null,
      isMetaNode: () => Boolean(d.isMeta),
      isAbstract: () => Boolean(d.isAbstract),
      isLibraryElement: () => Boolean(d.isLibraryElement),
    };
  }

  setAttribute(id: string, name: string, value: unknown): void {
    const d = this.nodes.get(id);
    if (!d) return;
    d.attrs[name] = value;
    if (d.ownAttrs) d.ownAttrs[name] = value;
  }

  delAttribute(id: string, name: string): void {
    const d = this.nodes.get(id);
    if (!d) return;
    if (d.ownAttrs) delete d.ownAttrs[name];
    else delete d.attrs[name];
  }

  setRegistry(id: string, name: string, value: unknown): void {
    const d = this.nodes.get(id);
    if (!d) return;
    d.registry[name] = value;
    if (d.ownRegistry) d.ownRegistry[name] = value;
  }

  delRegistry(id: string, name: string): void {
    const d = this.nodes.get(id);
    if (!d) return;
    if (d.ownRegistry) delete d.ownRegistry[name];
    else delete d.registry[name];
  }

  setPointer(id: string, name: string, targetId: string): void {
    const d = this.nodes.get(id);
    if (d) d.pointers[name] = targetId;
  }

  delPointer(id: string, name: string): void {
    const d = this.nodes.get(id);
    if (d) d.pointers[name] = null;
  }

  setBase(id: string, baseId: string): void {
    const d = this.nodes.get(id);
    if (d) {
      d.baseId = baseId;
      d.pointers['base'] = baseId;
      this.baseCalls.push(`setBase:${id}->${baseId}`);
    }
  }

  delBase(id: string): void {
    const d = this.nodes.get(id);
    if (d) {
      d.baseId = null;
      d.pointers['base'] = null;
      this.baseCalls.push(`delBase:${id}`);
    }
  }
}

describe('@webgme-viz/visualizer: Property Editor Core (Attributes, Pointers, Meta, Preferences)', () => {
  it('inspects single & multi-selected nodes across all 4 groups with inherited/own, hidden, readonly, and mixed states', () => {
    const client = new MockPropClient();
    client.put({
      id: '/meta/Block',
      attrs: { name: 'Block' },
      registry: {},
      pointers: {},
      isMeta: true,
    });
    client.put({
      id: '/target',
      attrs: { name: 'TargetNode' },
      registry: {},
      pointers: {},
    });
    client.put({
      id: '/a',
      metaTypeId: '/meta/Block',
      attrs: {
        name: 'Alpha',
        gain: 2.5,
        count: 3,
        active: true,
        mode: 'auto',
        code: 'return 1',
        secret: 'pw',
        internal: 'hidden-val',
        locked: 'meta-only',
        blob: 'hash123',
      },
      ownAttrs: { name: 'Alpha', gain: 2.5 },
      attrMeta: {
        name: { type: 'string', desc: 'Node name' },
        gain: { type: 'float', min: 0, max: 10 },
        count: { type: 'integer', min: 1, max: 5 },
        active: { type: 'boolean' },
        mode: { type: 'string', enum: ['auto', 'manual'] },
        code: { type: 'string', multiline: true, multilineType: 'python', regexp: '^[a-z0-9 ]+$' },
        secret: { type: 'string', isPassword: true },
        internal: { type: 'string', hidden: true },
        locked: { type: 'string', readonly: true },
        blob: { type: 'asset' },
      },
      registry: { color: '#ff0000', isAbstract: true, lineWidth: 2 },
      ownRegistry: { color: '#ff0000' },
      pointers: { base: '/meta/Block', ref: '/target' },
    });
    client.put({
      id: '/b',
      metaTypeId: '/meta/Block',
      attrs: { name: 'Beta', gain: 2.5, count: 4, extraOnlyOnB: 'x' },
      ownAttrs: { name: 'Beta' },
      attrMeta: {
        name: { type: 'string' },
        gain: { type: 'float', min: 0, max: 10 },
        count: { type: 'integer', min: 1, max: 5 },
      },
      registry: { color: '#00ff00', isAbstract: true },
      ownRegistry: { color: '#00ff00' },
      pointers: { base: '/meta/Block', ref: null },
    });
    client.put({
      id: '/lib',
      isLibraryElement: true,
      libraryGuid: 'lib-guid-1',
      attrs: { name: 'LibFCO' },
      registry: {},
      pointers: {},
    });

    // Empty selection
    const empty = inspectNodeProperties(client, []);
    expect(empty.nodeIds).toEqual([]);
    expect(empty.groups.attributes).toEqual([]);

    // Single selection
    const single = inspectNodeProperties(client, ['/a']);
    expect(single.summary).toEqual({
      id: '/a',
      name: 'Alpha',
      guid: 'guid-/a',
      libraryGuid: undefined,
      metaTypeId: '/meta/Block',
      metaTypeName: 'Block',
    });
    expect(single.readOnly).toBe(false);
    // `internal` hidden by default
    expect(single.groups.attributes.some((a) => a.name === 'internal')).toBe(false);
    expect(inspectNodeProperties(client, ['/a'], { showHidden: true }).groups.attributes.some((a) => a.name === 'internal')).toBe(true);

    const nameProp = single.groups.attributes.find((a) => a.name === 'name')!;
    const countProp = single.groups.attributes.find((a) => a.name === 'count')!;
    const lockedProp = single.groups.attributes.find((a) => a.name === 'locked')!;
    const codeProp = single.groups.attributes.find((a) => a.name === 'code')!;
    expect(nameProp.isInherited).toBe(false);
    expect(countProp.isInherited).toBe(true);
    expect(lockedProp.readOnly).toBe(true); // readonly attribute on non-meta instance
    expect(codeProp.multiline).toBe(true);
    expect(codeProp.multilineType).toBe('python');

    // Pointers
    const basePtr = single.groups.pointers.find((p) => p.name === 'base')!;
    const refPtr = single.groups.pointers.find((p) => p.name === 'ref')!;
    expect(basePtr.readOnly).toBe(true);
    expect(refPtr.readOnly).toBe(false);
    expect(refPtr.targetName).toBe('TargetNode');

    // Meta & Preferences
    const absMeta = single.groups.meta.find((m) => m.name === 'isAbstract')!;
    expect(absMeta.value).toBe(true);
    expect(absMeta.isInherited).toBe(true);
    const colorPref = single.groups.preferences.find((p) => p.name === 'color')!;
    expect(colorPref.value).toBe('#ff0000');
    expect(colorPref.subGroup).toBe('Color');
    expect(colorPref.isInherited).toBe(false);

    // Library element is read-only & exposes libraryGuid
    const libInsp = inspectNodeProperties(client, ['/lib']);
    expect(libInsp.readOnly).toBe(true);
    expect(libInsp.summary?.libraryGuid).toBe('lib-guid-1');

    // Multi-selection computes common intersection + mixed value flag
    const multi = inspectNodeProperties(client, ['/a', '/b']);
    expect(multi.summary).toBeUndefined();
    expect(multi.groups.attributes.map((a) => a.name)).toEqual(['name', 'count', 'gain']);
    expect(multi.groups.attributes.find((a) => a.name === 'gain')?.isCommon).toBe(true);
    expect(multi.groups.attributes.find((a) => a.name === 'name')?.isCommon).toBe(false);
    expect(multi.groups.preferences.find((p) => p.name === 'color')?.isCommon).toBe(false);
    expect(multi.groups.meta.find((m) => m.name === 'isAbstract')?.isCommon).toBe(true);
    expect(multi.groups.pointers.find((p) => p.name === 'ref')?.isCommon).toBe(false);

    // Custom ordered attributeSections grouping (e.g. Model vs Inherited vs Technical)
    const sectioned = inspectNodeProperties(client, ['/a'], {
      attributeSections: [
        { title: 'Technical', keys: ['code'] },
        { title: 'Own Model', match: ({ isInherited }) => !isInherited },
        { title: 'Inherited', match: ({ isInherited }) => isInherited },
      ],
    });
    expect(sectioned.groups.attributes[0]?.name).toBe('code');
    expect(sectioned.groups.attributes[0]?.subGroup).toBe('Technical');
    expect(sectioned.groups.attributes.find((a) => a.name === 'name')?.subGroup).toBe('Own Model');
    expect(sectioned.groups.attributes.find((a) => a.name === 'count')?.subGroup).toBe('Inherited');
  });

  it('validates, applies, and resets property values across all groups and exposes createPropertiesAction', async () => {
    const client = new MockPropClient();
    client.put({
      id: '/n1',
      attrs: { name: 'Node1', count: 2, gain: 1.5, active: false, mode: 'auto', code: 'abc' },
      ownAttrs: { name: 'Node1', count: 2 },
      attrMeta: {
        name: { type: 'string' },
        count: { type: 'integer', min: 1, max: 5 },
        gain: { type: 'float', min: 0, max: 10 },
        active: { type: 'boolean' },
        mode: { type: 'string', enum: ['auto', 'manual'] },
        code: { type: 'string', regexp: '^[a-z]+$' },
      },
      registry: { color: '#112233', isAbstract: false },
      ownRegistry: { color: '#112233' },
      pointers: { ref: '/other', base: '/meta/FCO' },
    });

    const insp = inspectNodeProperties(client, ['/n1']);
    const countItem = insp.groups.attributes.find((a) => a.name === 'count')!;
    const gainItem = insp.groups.attributes.find((a) => a.name === 'gain')!;
    const activeItem = insp.groups.attributes.find((a) => a.name === 'active')!;
    const modeItem = insp.groups.attributes.find((a) => a.name === 'mode')!;
    const codeItem = insp.groups.attributes.find((a) => a.name === 'code')!;
    const colorItem = insp.groups.preferences.find((p) => p.name === 'color')!;
    const absItem = insp.groups.meta.find((m) => m.name === 'isAbstract')!;
    const refItem = insp.groups.pointers.find((p) => p.name === 'ref')!;
    const baseItem = insp.groups.pointers.find((p) => p.name === 'base')!;

    // Validation errors
    expect(applyPropertyChange(client, ['/n1'], countItem, 'abc').ok).toBe(false);
    expect(applyPropertyChange(client, ['/n1'], countItem, 0).ok).toBe(false);
    expect(applyPropertyChange(client, ['/n1'], countItem, 99).ok).toBe(false);
    expect(applyPropertyChange(client, ['/n1'], modeItem, 'invalid').ok).toBe(false);
    expect(applyPropertyChange(client, ['/n1'], codeItem, '123!').ok).toBe(false);
    expect(applyPropertyChange(client, ['/n1'], baseItem, '/x').ok).toBe(false);
    expect(resetPropertyValue(client, ['/n1'], baseItem).ok).toBe(false);

    // Valid edits across all 4 groups
    expect(applyPropertyChange(client, ['/n1'], countItem, '4').ok).toBe(true);
    expect(client.nodes.get('/n1')?.attrs['count']).toBe(4);
    expect(applyPropertyChange(client, ['/n1'], gainItem, '3.25').ok).toBe(true);
    expect(client.nodes.get('/n1')?.attrs['gain']).toBe(3.25);
    expect(applyPropertyChange(client, ['/n1'], activeItem, 'true').ok).toBe(true);
    expect(client.nodes.get('/n1')?.attrs['active']).toBe(true);
    expect(applyPropertyChange(client, ['/n1'], modeItem, 'manual').ok).toBe(true);
    expect(client.nodes.get('/n1')?.attrs['mode']).toBe('manual');
    expect(applyPropertyChange(client, ['/n1'], codeItem, 'xyz').ok).toBe(true);
    expect(client.nodes.get('/n1')?.attrs['code']).toBe('xyz');
    expect(applyPropertyChange(client, ['/n1'], colorItem, '#abcdef').ok).toBe(true);
    expect(client.nodes.get('/n1')?.registry['color']).toBe('#abcdef');
    expect(applyPropertyChange(client, ['/n1'], absItem, true).ok).toBe(true);
    expect(client.nodes.get('/n1')?.registry['isAbstract']).toBe(true);
    expect(applyPropertyChange(client, ['/n1'], refItem, '/newTarget').ok).toBe(true);
    expect(client.nodes.get('/n1')?.pointers['ref']).toBe('/newTarget');
    expect(applyPropertyChange(client, ['/n1'], refItem, null).ok).toBe(true);
    expect(client.nodes.get('/n1')?.pointers['ref']).toBeNull();

    // Resets back to inherited
    expect(resetPropertyValue(client, ['/n1'], countItem).ok).toBe(true);
    expect(client.nodes.get('/n1')?.ownAttrs?.['count']).toBeUndefined();
    expect(resetPropertyValue(client, ['/n1'], colorItem).ok).toBe(true);
    expect(client.nodes.get('/n1')?.ownRegistry?.['color']).toBeUndefined();
    expect(resetPropertyValue(client, ['/n1'], refItem).ok).toBe(true);

    // createPropertiesAction dispatches property-editor modal request
    const propAction = createPropertiesAction();
    const seen: FlavorModalRequest[] = [];
    await propAction.run({
      client,
      context: { activeObjectId: '' },
      nodeId: '/n1',
      setContext: () => {},
      hasModalHandler: true,
      requestModal: (req) => {
        seen.push(req);
        return Promise.resolve(null);
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.kind).toBe('property-editor');
    expect(seen[0]?.title).toBe('Properties: Node1');
    expect(seen[0]?.initialData?.['nodeIds']).toEqual(['/n1']);

    // No-op when neither nodeId nor edgeId is supplied
    await propAction.run({
      client,
      context: { activeObjectId: '' },
      setContext: () => {},
      hasModalHandler: true,
      requestModal: (req) => {
        seen.push(req);
        return Promise.resolve(null);
      },
    });
    expect(seen).toHaveLength(1);
  });

  it('supports configurable PropertyEditorConfig blacklisting tabs, subgroups, keys, and readOnlyKeys', () => {
    const client = new MockPropClient();
    client.put({
      id: '/n1',
      attrs: { name: 'Node1', count: 2, gain: 1.5 },
      ownAttrs: { name: 'Node1', count: 2 },
      attrMeta: {
        name: { type: 'string' },
        count: { type: 'integer' },
        gain: { type: 'float' },
      },
      registry: { color: '#112233', isAbstract: false, SVGIcon: 'icon.svg' },
      pointers: { ref: '/other', base: '/meta/FCO' },
    });

    expect(resolveEffectivePropertyGroups()).toEqual(['attributes', 'pointers', 'meta', 'preferences']);
    expect(resolveEffectivePropertyGroups({ hiddenGroups: ['meta'] })).toEqual([
      'attributes',
      'pointers',
      'preferences',
    ]);
    expect(
      resolveEffectivePropertyGroups({ groups: ['preferences', 'attributes'], hiddenGroups: ['attributes'] }),
    ).toEqual(['preferences']);

    const filtered = inspectNodeProperties(client, ['/n1'], {
      hiddenGroups: ['meta'],
      hiddenSubGroups: ['Icon'],
      hiddenKeys: ['gain', 'pointers.ref', 'preferences.boxDecoration'],
      readOnlyKeys: ['name', 'preferences.color'],
    });

    expect(filtered.groups.meta).toEqual([]);
    expect(filtered.groups.attributes.map((a) => a.name)).toEqual(['name', 'count']);
    expect(filtered.groups.attributes.find((a) => a.name === 'name')?.readOnly).toBe(true);
    expect(filtered.groups.attributes.find((a) => a.name === 'count')?.readOnly).toBe(false);
    expect(filtered.groups.pointers.map((p) => p.name)).toEqual(['base']);
    expect(filtered.groups.preferences.some((p) => p.subGroup === 'Icon')).toBe(false);
    expect(filtered.groups.preferences.some((p) => p.name === 'boxDecoration')).toBe(false);
    expect(filtered.groups.preferences.find((p) => p.name === 'color')?.readOnly).toBe(true);

    // Also test meta key filtering & readOnlyKeys when meta group is enabled
    const metaFiltered = inspectNodeProperties(client, ['/n1'], {
      groups: ['meta'],
      hiddenKeys: ['usedAddOns'],
      readOnlyKeys: ['meta.isPort'],
    });
    expect(metaFiltered.groups.attributes).toEqual([]);
    expect(metaFiltered.groups.pointers).toEqual([]);
    expect(metaFiltered.groups.preferences).toEqual([]);
    expect(metaFiltered.groups.meta.some((m) => m.name === 'usedAddOns')).toBe(false);
    expect(metaFiltered.groups.meta.find((m) => m.name === 'isPort')?.readOnly).toBe(true);
    expect(metaFiltered.groups.meta.find((m) => m.name === 'isAbstract')?.readOnly).toBe(false);
  });

  it('wirePropertyEditor connects to multiple editor canvases in popup and panel modes', async () => {
    expect(() => wirePropertyEditor()).toThrow();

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

    const el: PropertyEditorElementLike = {
      mode: 'popup',
      config: {},
      setClient: vi.fn(),
      attachVisualizer: vi.fn(),
      detachVisualizer: vi.fn(),
      setNodeIds: vi.fn(),
      openForNodes: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      render: vi.fn(),
    };
    const client = new MockPropClient();
    const onFocusPanel = vi.fn();

    const wired = wirePropertyEditor({
      element: el,
      mode: 'popup',
      config: { hiddenGroups: ['meta'] },
      client,
      visualizer: vizA,
      canvases: [makeCanvas(vizA)],
      onFocusPanel,
    });

    expect(el.setClient).toHaveBeenCalledWith(client);
    expect(el.attachVisualizer).toHaveBeenCalledWith(vizA, {
      followSelection: false,
      fallbackToActiveObject: false,
    });

    // Trigger popup from second canvas -> auto-binds vizB & opens popup
    const canvasB = makeCanvas(vizB);
    const unsubB = wired.attachCanvas(canvasB);
    await handlers.get('property-editor')!(
      {
        kind: 'property-editor',
        title: 'Properties: X',
        initialData: { nodeIds: ['/x'], groups: ['attributes'] },
      },
      { host: canvasB },
    );
    expect(el.openForNodes).toHaveBeenCalledWith(['/x'], { groups: ['attributes'] });

    // Switch to panel mode -> sets nodes and invokes onFocusPanel
    wired.setMode('panel');
    wired.setConfig({ hiddenGroups: [] });
    await handlers.get('property-editor')!(
      {
        kind: 'property-editor',
        title: 'Properties: Y',
        nodeId: '/y',
      },
      {},
    );
    expect(el.setNodeIds).toHaveBeenCalledWith(['/y']);
    expect(onFocusPanel).toHaveBeenCalledWith(['/y']);

    wired.setVisualizer(vizA);
    await wired.openPopup(['/z']);
    wired.refresh();
    unsubB();
    wired.dispose();
    expect(el.close).toHaveBeenCalled();
    expect(el.detachVisualizer).toHaveBeenCalled();
  });

  it('visualizes base pointer read-only by default, supports allowBasePointerEdit/readOnlyPointers, and validates pointer targets', () => {
    const client = new MockPropClient();
    client.put({ id: '/meta/Block', attrs: { name: 'Block' }, registry: {}, pointers: {}, isMeta: true });
    client.put({ id: '/meta/Special', baseId: '/meta/Block', attrs: { name: 'Special' }, registry: {}, pointers: {}, isMeta: true });
    client.put({ id: '/meta/Other', attrs: { name: 'Other' }, registry: {}, pointers: {}, isMeta: true });
    client.put({ id: '/validTarget', baseId: '/meta/Block', metaTypeId: '/meta/Block', attrs: { name: 'ValidB' }, registry: {}, pointers: {} });
    client.put({ id: '/invalidTarget', baseId: '/meta/Other', metaTypeId: '/meta/Other', attrs: { name: 'InvalidO' }, registry: {}, pointers: {} });
    client.put({
      id: '/n1',
      baseId: '/meta/Block',
      attrs: { name: 'Instance1' },
      registry: {},
      pointers: { ref: null },
      ownPointers: ['base'],
      validPointerNames: ['ref', 'unsetPtr'],
      validPointerTargets: { ref: ['/meta/Block'] },
    });

    // Helper checks
    expect(isPointerReadOnly('base')).toBe(true);
    expect(isPointerReadOnly('base', { allowBasePointerEdit: false })).toBe(true);
    expect(isPointerReadOnly('base', { allowBasePointerEdit: true })).toBe(false);
    expect(isPointerReadOnly('base', { allowBasePointerEdit: true }, true)).toBe(true);
    expect(isPointerReadOnly('ref', { readOnlyPointers: ['ref'] })).toBe(true);
    expect(isPointerReadOnly('ref', { readOnlyKeys: ['pointers.ref'] })).toBe(true);
    expect(isPointerReadOnly('ref')).toBe(false);

    // Default config: base is visualized (first in list, with targetName) and read-only; unsetPtr surfaced from validPointerNames
    const def = inspectNodeProperties(client, ['/n1']);
    expect(def.groups.pointers.map((p) => p.name)).toEqual(['base', 'ref', 'unsetPtr']);
    const baseDefault = def.groups.pointers[0]!;
    expect(baseDefault.value).toBe('/meta/Block');
    expect(baseDefault.targetName).toBe('Block');
    expect(baseDefault.readOnly).toBe(true);
    expect(baseDefault.isInherited).toBe(false);
    expect(def.groups.pointers[1]?.readOnly).toBe(false);
    expect(def.groups.pointers[1]?.isInherited).toBe(true);
    expect(applyPropertyChange(client, ['/n1'], baseDefault, '/meta/Special').ok).toBe(false);

    // Pointer target validation rejects invalid meta target, accepts valid meta target
    const refItem = def.groups.pointers[1]!;
    expect(applyPropertyChange(client, ['/n1'], refItem, '/invalidTarget').ok).toBe(false);
    expect(applyPropertyChange(client, ['/n1'], refItem, '/validTarget').ok).toBe(true);
    expect(client.nodes.get('/n1')?.pointers['ref']).toBe('/validTarget');

    // readOnlyPointers locks specific pointers while leaving others editable
    const lockedRef = inspectNodeProperties(client, ['/n1'], { readOnlyPointers: ['ref'] });
    expect(lockedRef.groups.pointers.find((p) => p.name === 'ref')?.readOnly).toBe(true);
    expect(lockedRef.groups.pointers.find((p) => p.name === 'unsetPtr')?.readOnly).toBe(false);

    // allowBasePointerEdit: true makes base editable and routes mutations through setBase / delBase
    const editableBase = inspectNodeProperties(client, ['/n1'], { allowBasePointerEdit: true });
    const baseItem = editableBase.groups.pointers.find((p) => p.name === 'base')!;
    expect(baseItem.readOnly).toBe(false);
    // Self-inheritance is still blocked by pointer validation
    expect(applyPropertyChange(client, ['/n1'], baseItem, '/n1').ok).toBe(false);
    expect(applyPropertyChange(client, ['/n1'], baseItem, '/meta/Special').ok).toBe(true);
    expect(client.baseCalls).toContain('setBase:/n1->/meta/Special');
    expect(applyPropertyChange(client, ['/n1'], baseItem, null).ok).toBe(true);
    expect(client.baseCalls).toContain('delBase:/n1');
    expect(resetPropertyValue(client, ['/n1'], baseItem).ok).toBe(true);
  });

  it('surfaces Aim 2 3-way diff metadata, mixins/sets, and protectedMode lock', () => {
    const nodes = new Map<string, GmeNodeLike>();
    nodes.set('/m1', {
      getId: () => '/m1',
      getParentId: () => '',
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? 'Mixin1' : undefined),
    });
    nodes.set('/mem1', {
      getId: () => '/mem1',
      getParentId: () => '',
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? 'Member1' : undefined),
    });
    nodes.set('/n1', {
      getId: () => '/n1',
      getParentId: () => '',
      getChildrenIds: () => [],
      getAttributeNames: () => ['name', 'speed'],
      getAttribute: (k) => (k === 'name' ? 'Wheel' : k === 'speed' ? 42 : undefined),
      getRegistryNames: () => ['validVisualizers', 'color'],
      getRegistry: (k) => (k === 'color' ? '#ff0000' : 'ModelEditor'),
      getPointerNames: () => ['ref'],
      getPointerId: () => '/mem1',
      getMixinPaths: () => ['/m1'],
      getSetNames: () => ['pins', '_mixins'],
      getMemberIds: (s) => (s === 'pins' ? ['/mem1'] : []),
      getDiffStatus: () => 'conflicted',
      getAttributeDiff: (k) =>
        k === 'speed'
          ? { status: 'conflicted', before: 10, mine: 42, theirs: 99, conflictId: 'c-attr-speed' }
          : undefined,
      getPointerDiff: (k) =>
        k === 'ref' ? { status: 'modified', before: '/old', mine: '/mem1', theirs: '/mem1' } : undefined,
      getRegistryDiff: (k) =>
        k === 'color' || k === 'validVisualizers'
          ? { status: 'modified', before: '#000000', mine: '#ff0000', theirs: '#ff0000' }
          : undefined,
      getMetaDiff: () => ({ status: 'modified', before: [], mine: ['/m1'], theirs: ['/m1'] }),
      getSetDiff: (s) =>
        s === 'pins'
          ? {
              status: 'conflicted',
              entries: [{ key: '/mem1', status: 'conflicted', before: null, mine: '/mem1', theirs: null, conflictId: 'c-set-pins' }],
            }
          : undefined,
    });

    const diffClient: GmeClientLike & { isDiffMergeActive?: () => boolean } = {
      addUI: () => 'u',
      removeUI: () => {},
      updateTerritory: () => {},
      isDiffMergeActive: () => true,
      getNode: (id) => nodes.get(id) ?? null,
    };

    const res = inspectNodeProperties(diffClient, ['/n1'], { protectedMode: true });
    expect(res.readOnly).toBe(true);
    expect(res.summary.diffStatus).toBe('conflicted');
    const speedItem = res.groups.attributes.find((a) => a.name === 'speed');
    expect(speedItem?.diff).toMatchObject({ status: 'conflicted', before: 10, mine: 42, theirs: 99, conflictId: 'c-attr-speed' });
    expect(res.groups.pointers.find((p) => p.name === 'ref')?.diff?.status).toBe('modified');
    expect(res.groups.meta.find((p) => p.name === 'validVisualizers')?.diff?.status).toBe('modified');
    expect(res.groups.preferences.find((p) => p.name === 'color')?.diff?.status).toBe('modified');
    expect(res.sets?.map((s) => s.name)).toEqual(['_mixins', 'pins']);
    expect(res.sets?.find((s) => s.name === 'pins')?.diff?.status).toBe('conflicted');
  });

  it('filters hiddenPointerPrefixes and hiddenSetPrefixes unless showHiddenInternals is enabled', () => {
    const nodes = new Map<string, GmeNodeLike>();
    nodes.set('/target', {
      getId: () => '/target',
      getParentId: () => '',
      getChildrenIds: () => [],
      getAttribute: (k) => (k === 'name' ? 'TargetPort' : undefined),
      getRegistry: () => undefined,
    });
    nodes.set('/n1', {
      getId: () => '/n1',
      getParentId: () => '',
      getChildrenIds: () => [],
      getAttributeNames: () => ['name'],
      getAttribute: (k) => (k === 'name' ? 'PowerLink' : undefined),
      getRegistry: () => undefined,
      getPointerNames: () => ['src', 't-src', 't-target'],
      getPointerId: () => '/target',
      getSetNames: () => ['pins', 't-redefines', 't-subsets'],
      getMemberIds: () => ['/target'],
    });
    const client: GmeClientLike = {
      addUI: () => 'u',
      removeUI: () => {},
      updateTerritory: () => {},
      getNode: (id) => nodes.get(id) ?? null,
    };

    const hiddenRes = inspectNodeProperties(client, ['/n1'], {
      hiddenPointerPrefixes: ['t-'],
      hiddenSetPrefixes: ['t-'],
    });
    expect(hiddenRes.groups.pointers.map((p) => p.name)).toEqual(['src']);
    expect(hiddenRes.sets?.map((s) => s.name)).toEqual(['pins']);

    const rawRes = inspectNodeProperties(client, ['/n1'], {
      hiddenPointerPrefixes: ['t-'],
      hiddenSetPrefixes: ['t-'],
      showHiddenInternals: true,
    });
    expect(rawRes.groups.pointers.map((p) => p.name)).toEqual(['src', 't-src', 't-target']);
    expect(rawRes.sets?.map((s) => s.name)).toEqual(['pins', 't-redefines', 't-subsets']);
  });

  it('supports internalKeys, visiblePointers exemptions, and pointerLabels', () => {
    const client = new MockPropClient();
    client.put({
      id: '/s1',
      attrs: { name: 'S1' },
      registry: {},
    });
    client.put({
      id: '/s2',
      attrs: { name: 'S2' },
      registry: {},
    });
    client.put({
      id: '/tr',
      attrs: { name: 'Go', srcPath: 'S1', dstPath: 'S2', triggerExpr: 'Go' },
      ownAttrs: { name: 'Go', srcPath: 'S1', dstPath: 'S2', triggerExpr: 'Go' },
      registry: {},
      pointers: { base: '/meta/TransitionUsage', 't-src': '/s1', 't-dst': '/s2', 't-internal': '/s1' },
    });

    const cfg = {
      internalKeys: ['pointers.base', 'attributes.srcPath', 'attributes.dstPath'],
      hiddenPointerPrefixes: ['t-'],
      visiblePointers: ['t-src', 't-dst'],
      pointerLabels: { 't-src': 'src', 't-dst': 'dst' },
    };

    const userInsp = inspectNodeProperties(client, ['/tr'], cfg);
    expect(userInsp.groups.attributes.map((a) => a.name)).toEqual(['name', 'triggerExpr']);
    expect(userInsp.groups.pointers.map((p) => [p.name, p.label, p.targetName])).toEqual([
      ['t-dst', 'dst', 'S2'],
      ['t-src', 'src', 'S1'],
    ]);

    const rawInsp = inspectNodeProperties(client, ['/tr'], { ...cfg, showHiddenInternals: true });
    expect(rawInsp.groups.attributes.map((a) => a.name)).toEqual(['name', 'dstPath', 'srcPath', 'triggerExpr']);
    expect(rawInsp.groups.pointers.map((p) => [p.name, p.label])).toEqual([
      ['base', undefined],
      ['t-dst', undefined],
      ['t-internal', undefined],
      ['t-src', undefined],
    ]);

    // Context-aware formatPointerLabel + formatPointerTarget (with qualified names) + hidePointerTargetPath
    client.put({ id: '/unnamed', attrs: {}, registry: {} });
    client.put({
      id: '/tr2',
      attrs: { name: 'Go2' },
      registry: {},
      pointers: { base: '/meta/TransitionUsage', 't-src': '/s1', 't-dst': '/unnamed', 't-other': '/unloaded' },
    });
    const qualCfg = {
      ...cfg,
      visiblePointers: ['t-src', 't-dst', 't-other'],
      hidePointerTargetPath: true,
      formatPointerLabel: ({ name }: { name: string }) =>
        name === 't-src' ? 'source' : name === 't-dst' ? 'target' : undefined,
      formatPointerTarget: ({ targetId, targetNode }: { targetId: string; targetNode: GmeNodeLike | null }) =>
        targetNode?.getAttribute('name') ? `Pkg::${String(targetNode.getAttribute('name'))}` : undefined,
    };
    const qualInsp = inspectNodeProperties(client, ['/tr2'], qualCfg);
    expect(qualInsp.groups.pointers.map((p) => [p.name, p.label, p.targetName, p.value])).toEqual([
      ['t-src', 'source', 'Pkg::S1', '/s1'],
      ['t-other', undefined, undefined, '/unloaded'],
      ['t-dst', 'target', undefined, '/unnamed'],
    ]);

    // Show raw target labels and WebGME pointer names again when showHiddenInternals: true
    const rawQual = inspectNodeProperties(client, ['/tr2'], { ...qualCfg, showHiddenInternals: true });
    expect(rawQual.groups.pointers.find((p) => p.name === 't-src')?.label).toBeUndefined();
    expect(rawQual.groups.pointers.find((p) => p.name === 't-src')?.targetName).toBe('S1');
  });

  it('registers toolbar button only while client/visualizer is attached via bindToolbarRegistry', async () => {
    const { GmePropertyEditorElement } = await import('../src/element.js');
    const regCalls: Array<{ op: string; sourceId: string; ids?: string[] }> = [];
    const mockRegistry = {
      registerSource(sourceId: string, items: readonly { id: string }[]) {
        regCalls.push({ op: 'register', sourceId, ids: items.map((i) => i.id) });
        return () => {
          regCalls.push({ op: 'unregister', sourceId });
        };
      },
      updateSource() {},
      unregisterSource() {},
      setSourceActive() {},
    };

    const el = Object.assign(Object.create(GmePropertyEditorElement.prototype), {
      client: null,
      visualizer: null,
      unsubs: [],
      _mode: 'popup',
      isOpen: false,
      nodeIds: ['/n1'],
      toolbarRegistry: null,
      toolbarButtonOptions: {},
      unsubToolbar: null,
      render() {},
    }) as InstanceType<typeof GmePropertyEditorElement>;

    const disposeBind = el.bindToolbarRegistry(mockRegistry, { id: 'custom:props', sourceId: 'src:pe' });
    expect(regCalls).toEqual([]); // not registered without active client/visualizer

    const client = new MockPropClient();
    el.setClient(client);
    expect(regCalls.at(-1)).toEqual({ op: 'register', sourceId: 'src:pe', ids: ['custom:props'] });

    el.setClient(null);
    expect(regCalls.at(-1)).toEqual({ op: 'unregister', sourceId: 'src:pe' });

    disposeBind();
  });
});

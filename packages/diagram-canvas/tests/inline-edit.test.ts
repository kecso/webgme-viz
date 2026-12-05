import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiagramEngine, type DiagramIntent } from '@webgme-viz/diagram-core';

class MockDOMElement {
  tagName: string;
  attrs = new Map<string, string>();
  children: MockDOMElement[] = [];
  parentNode: MockDOMElement | null = null;
  style: Record<string, string> = {};
  classList = {
    classes: new Set<string>(),
    add: (...names: string[]) => names.forEach((n) => this.classList.classes.add(n)),
    remove: (...names: string[]) => names.forEach((n) => this.classList.classes.delete(n)),
    toggle: (name: string, force?: boolean) => {
      if (force === undefined) {
        if (this.classList.classes.has(name)) this.classList.classes.delete(name);
        else this.classList.classes.add(name);
      } else if (force) {
        this.classList.classes.add(name);
      } else {
        this.classList.classes.delete(name);
      }
    },
    contains: (name: string) => this.classList.classes.has(name),
  };
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  value = '';
  placeholder = '';
  type = '';
  autocomplete = '';
  spellcheck = false;
  clientWidth = 800;
  clientHeight = 600;
  private _innerHTML = '';
  private _textContent = '';

  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
  }

  set innerHTML(val: string) {
    this._innerHTML = val;
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set textContent(val: string) {
    this._textContent = val;
  }

  get textContent(): string {
    if (this._textContent) return this._textContent;
    return this.children.map((c) => c.textContent).join('');
  }

  attachShadow(): MockDOMElement {
    return new MockDOMElement('shadow-root');
  }

  get childNodes(): MockDOMElement[] {
    return this.children;
  }

  get firstChild(): MockDOMElement | null {
    return this.children[0] ?? null;
  }

  get attributes(): Array<{ name: string; value: string }> {
    return Array.from(this.attrs.entries()).map(([name, value]) => ({ name, value }));
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
    if (k === 'class') {
      this.classList.classes = new Set(String(v).split(/\s+/).filter(Boolean));
    }
  }

  setAttributeNS(_ns: string | null, k: string, v: string): void {
    this.setAttribute(k, v);
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }

  toggleAttribute(k: string, force?: boolean): void {
    if (force) this.attrs.set(k, '');
    else this.attrs.delete(k);
  }

  appendChild(child: MockDOMElement): MockDOMElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(newNode: MockDOMElement, refNode: MockDOMElement | null): MockDOMElement {
    if (!refNode) return this.appendChild(newNode);
    const idx = this.children.indexOf(refNode);
    if (idx === -1) return this.appendChild(newNode);
    newNode.parentNode = this;
    this.children.splice(idx, 0, newNode);
    return newNode;
  }

  removeChild(child: MockDOMElement): MockDOMElement {
    this.children = this.children.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }

  append(...nodes: MockDOMElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  replaceChildren(...nodes: MockDOMElement[]): void {
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }

  addEventListener(type: string, cb: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(cb);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, cb: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      arr.filter((fn) => fn !== cb),
    );
  }

  dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev['type'] ?? '');
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      ...ev,
    };
    for (const cb of [...(this.listeners.get(type) ?? [])]) {
      cb(event);
    }
    return !event.defaultPrevented;
  }

  matchesSelector(selector: string): boolean {
    const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const val = this.getAttribute(attrMatch[1]!);
      if (attrMatch[2] !== undefined) return val === attrMatch[2];
      return val !== null;
    }
    const tagAttrMatch = selector.match(/^([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)$/);
    if (tagAttrMatch) {
      return (
        this.tagName.toLowerCase() === tagAttrMatch[1]!.toLowerCase() &&
        this.classList.contains(tagAttrMatch[2]!)
      );
    }
    if (selector.startsWith('.')) {
      return this.classList.contains(selector.slice(1));
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  closest(selector: string): MockDOMElement | null {
    const parts = selector.split(',').map((s) => s.trim());
    let cur: MockDOMElement | null = this;
    while (cur) {
      if (parts.some((p) => cur!.matchesSelector(p))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector(selector: string): MockDOMElement | null {
    for (const child of this.children) {
      if (child.matchesSelector(selector)) return child;
      const deep = child.querySelector(selector);
      if (deep) return deep;
    }
    return null;
  }

  getBoundingClientRect() {
    return { left: 20, top: 30, width: 120, height: 18, right: 140, bottom: 48 };
  }

  focus(): void {}
  select(): void {}
  setPointerCapture(): void {}
}

describe('diagram-canvas generic inline editor', () => {
  const origDocument = globalThis.document;
  const origHTMLElement = globalThis.HTMLElement;
  const origElement = globalThis.Element;
  const origCustomElements = globalThis.customElements;

  afterEach(() => {
    globalThis.document = origDocument;
    globalThis.HTMLElement = origHTMLElement;
    globalThis.Element = origElement;
    globalThis.customElements = origCustomElements;
    vi.resetModules();
  });

  async function setupCanvas() {
    (globalThis as Record<string, unknown>)['HTMLElement'] = MockDOMElement;
    (globalThis as Record<string, unknown>)['Element'] = MockDOMElement;
    (globalThis as Record<string, unknown>)['customElements'] = {
      get: () => undefined,
      define: () => {},
    };
    (globalThis as Record<string, unknown>)['document'] = {
      createElement: (tag: string) => new MockDOMElement(tag),
      createElementNS: (_ns: string, tag: string) => new MockDOMElement(tag),
      createTextNode: (txt: string) => {
        const el = new MockDOMElement('#text');
        el.textContent = txt;
        return el;
      },
    };

    vi.resetModules();
    const { GmeDiagramCanvasElement } = await import('../src/canvas-element.js');
    const canvas = new GmeDiagramCanvasElement() as unknown as MockDOMElement & {
      attachEngine(e: DiagramEngine): void;
      inlineEditorEl: MockDOMElement;
      svg: MockDOMElement;
      nodesLayer: MockDOMElement;
    };

    const engine = new DiagramEngine({
      gridSize: 10,
      snapToGrid: true,
      nodeDragMode: 'disabled',
    });
    const intents: DiagramIntent[] = [];
    engine.on('intent', (intent) => intents.push(intent));
    engine.setScene(
      [
        {
          id: 'n1',
          name: 'battery',
          x: 10,
          y: 10,
          w: 180,
          h: 90,
          ports: [{ id: 'p1', name: 'pwrOut', localX: 180, localY: 45, angleDeg: 0, sideMask: 2 }],
        },
      ],
      [],
    );
    canvas.attachEngine(engine);

    const internal = canvas as unknown as {
      svg: MockDOMElement;
      inlineEditorEl: MockDOMElement;
      nodesLayer: MockDOMElement;
    };

    // Build mock rendered node group matching SVG markup structure inside nodesLayer
    const nodeGroup = internal.nodesLayer.querySelector('[data-node-id="n1"]') ?? (() => {
      const g = new MockDOMElement('g');
      g.setAttribute('data-node-id', 'n1');
      internal.nodesLayer.appendChild(g);
      return g;
    })();

    const labelEdit = new MockDOMElement('g');
    labelEdit.setAttribute('data-gme-inline-edit', 'label');
    labelEdit.setAttribute('data-gme-inline-value', 'battery');
    const labelHit = new MockDOMElement('rect');
    labelHit.setAttribute('class', 'inline-edit-hit');
    const labelText = new MockDOMElement('text');
    labelText.setAttribute('font-size', '11.5');
    labelText.setAttribute('text-anchor', 'middle');
    labelText.textContent = 'battery';
    labelEdit.append(labelHit, labelText);

    const attrEdit = new MockDOMElement('g');
    attrEdit.setAttribute('data-gme-inline-edit', 'sylvii:edit-inline-attr');
    attrEdit.setAttribute('data-gme-inline-value', '5.2');
    attrEdit.setAttribute('data-gme-inline-payload', JSON.stringify({ attrName: 'mass', bindingKind: '=' }));
    const attrHit = new MockDOMElement('rect');
    attrHit.setAttribute('class', 'inline-edit-hit');
    const attrText = new MockDOMElement('text');
    attrText.textContent = 'mass: Real = 5.2';
    attrEdit.append(attrHit, attrText);

    const portPin = new MockDOMElement('circle');
    portPin.setAttribute('data-node-id', 'n1');
    portPin.setAttribute('data-port-id', 'p1');

    nodeGroup.append(labelEdit, attrEdit, portPin);

    return { canvas: internal, engine, intents, labelText, attrText, portPin };
  }

  it('commits editNodeLabel on dblclick + Enter without firing openNode', async () => {
    const { canvas, intents, labelText } = await setupCanvas();

    canvas.svg.dispatchEvent({ type: 'dblclick', target: labelText });
    expect(canvas.inlineEditorEl.style['display']).toBe('block');
    expect(canvas.inlineEditorEl.value).toBe('battery');

    canvas.inlineEditorEl.value = 'powerPack';
    canvas.inlineEditorEl.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await Promise.resolve();

    expect(canvas.inlineEditorEl.style['display']).toBe('none');
    expect(intents).toEqual([{ type: 'editNodeLabel', nodeId: 'n1', newValue: 'powerPack' }]);
  });

  it('dispatches nodeAction with merged inline payload and value for custom inline fields', async () => {
    const { canvas, intents, attrText } = await setupCanvas();

    canvas.svg.dispatchEvent({ type: 'dblclick', target: attrText });
    expect(canvas.inlineEditorEl.value).toBe('5.2');

    canvas.inlineEditorEl.value = '7.5';
    canvas.inlineEditorEl.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await Promise.resolve();

    expect(intents).toEqual([
      {
        type: 'nodeAction',
        nodeId: 'n1',
        action: 'sylvii:edit-inline-attr',
        payload: { attrName: 'mass', bindingKind: '=', value: '7.5' },
        trigger: 'action',
      },
    ]);
  });

  it('cancels on Escape without dispatching an intent', async () => {
    const { canvas, intents, labelText } = await setupCanvas();

    canvas.svg.dispatchEvent({ type: 'dblclick', target: labelText });
    canvas.inlineEditorEl.value = 'changed';
    canvas.inlineEditorEl.dispatchEvent({ type: 'keydown', key: 'Escape' });
    await Promise.resolve();

    expect(canvas.inlineEditorEl.style['display']).toBe('none');
    expect(intents).toEqual([]);
  });

  it('ignores inline edit triggers when canvas is read-only and falls through to openNode', async () => {
    const { canvas, engine, intents, labelText } = await setupCanvas();
    engine.readOnly = true;

    canvas.svg.dispatchEvent({ type: 'dblclick', target: labelText });
    await Promise.resolve();

    expect(canvas.inlineEditorEl.style['display']).not.toBe('block');
    expect(intents).toEqual([{ type: 'openNode', nodeId: 'n1' }]);
  });

  it('edits boundary port name on dblclick and dispatches edit-port-label nodeAction', async () => {
    const { canvas, intents, portPin } = await setupCanvas();

    canvas.svg.dispatchEvent({ type: 'dblclick', target: portPin });
    expect(canvas.inlineEditorEl.value).toBe('pwrOut');

    canvas.inlineEditorEl.value = 'dcOut';
    canvas.inlineEditorEl.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await Promise.resolve();

    expect(intents).toEqual([
      {
        type: 'nodeAction',
        nodeId: 'n1',
        action: 'edit-port-label',
        payload: { portId: 'p1', value: 'dcOut' },
        trigger: 'action',
      },
    ]);
  });

  it('opens inline label editor on F2 when a single node is selected', async () => {
    const { canvas, engine, intents } = await setupCanvas();
    engine.setSelection(['n1'], []);

    canvas.svg.dispatchEvent({ type: 'keydown', key: 'F2' });
    expect(canvas.inlineEditorEl.style['display']).toBe('block');
    expect(canvas.inlineEditorEl.value).toBe('battery');

    canvas.inlineEditorEl.value = 'packV2';
    canvas.inlineEditorEl.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await Promise.resolve();

    expect(intents).toEqual([{ type: 'editNodeLabel', nodeId: 'n1', newValue: 'packV2' }]);
  });

  it('places endpoint cardinality badges without overlap and renders editable 7.5px pills', async () => {
    (globalThis as Record<string, unknown>)['HTMLElement'] = MockDOMElement;
    (globalThis as Record<string, unknown>)['Element'] = MockDOMElement;
    (globalThis as Record<string, unknown>)['customElements'] = {
      get: () => undefined,
      define: () => {},
    };
    (globalThis as Record<string, unknown>)['document'] = {
      createElement: (tag: string) => new MockDOMElement(tag),
      createElementNS: (_ns: string, tag: string) => new MockDOMElement(tag),
      createTextNode: (txt: string) => {
        const el = new MockDOMElement('#text');
        el.textContent = txt;
        return el;
      },
    };

    vi.resetModules();
    const { GmeDiagramCanvasElement, placeEndpointBadgeRect } = await import('../src/canvas-element.js');

    // Pure placement collision check
    const r1 = placeEndpointBadgeRect(
      [
        { x: 0, y: 100 },
        { x: 200, y: 100 },
      ],
      'dst',
      28,
      12,
      [],
    );
    const r2 = placeEndpointBadgeRect(
      [
        { x: 0, y: 100 },
        { x: 200, y: 100 },
      ],
      'dst',
      28,
      12,
      [r1],
    );
    const overlapX = Math.max(0, Math.min(r1.x + r1.w, r2.x + r2.w) - Math.max(r1.x, r2.x));
    const overlapY = Math.max(0, Math.min(r1.y + r1.h, r2.y + r2.h) - Math.max(r1.y, r2.y));
    expect(overlapX * overlapY).toBe(0);

    const canvas = new GmeDiagramCanvasElement() as unknown as {
      attachEngine(e: DiagramEngine): void;
      inlineEditorEl: MockDOMElement;
      svg: MockDOMElement;
      edgesLayer: MockDOMElement;
    };
    const engine = new DiagramEngine({ gridSize: 10, snapToGrid: true, nodeDragMode: 'disabled' });
    const intents: DiagramIntent[] = [];
    engine.on('intent', (intent) => intents.push(intent));
    engine.setScene(
      [
        { id: 'src1', name: 'Quadrotor', x: 20, y: 40, w: 140, h: 60, ports: [] },
        { id: 'dst1', name: 'Rotor', x: 340, y: 40, w: 140, h: 60, ports: [] },
      ],
      [
        {
          id: 'e1',
          src: { nodeId: 'src1' },
          dst: { nodeId: 'dst1' },
          routedPoints: [
            { x: 160, y: 70 },
            { x: 340, y: 70 },
          ],
          labels: { dstText: '0..4' },
        },
        {
          id: 'e2',
          src: { nodeId: 'src1' },
          dst: { nodeId: 'dst1' },
          routedPoints: [
            { x: 160, y: 74 },
            { x: 340, y: 74 },
          ],
          labels: { dstText: '0..*' },
        },
      ],
    );
    canvas.attachEngine(engine);

    const e1Group = canvas.edgesLayer.querySelector('[data-edge-id="e1"]')!;
    const e2Group = canvas.edgesLayer.querySelector('[data-edge-id="e2"]')!;
    const badge1 = e1Group.querySelector('[data-gme-inline-edit="edit-cardinality"]')!;
    const badge2 = e2Group.querySelector('[data-gme-inline-edit="edit-cardinality"]')!;
    expect(badge1).toBeTruthy();
    expect(badge2).toBeTruthy();

    const text1 = badge1.querySelector('text.edge-cardinality')!;
    expect(text1.getAttribute('font-size')).toBe('7.5');
    expect(text1.textContent).toBe('0..4');

    const hit1 = badge1.querySelector('rect.inline-edit-hit')!;
    const hit2 = badge2.querySelector('rect.inline-edit-hit')!;
    const b1 = {
      x: Number(hit1.getAttribute('x')),
      y: Number(hit1.getAttribute('y')),
      w: Number(hit1.getAttribute('width')),
      h: Number(hit1.getAttribute('height')),
    };
    const b2 = {
      x: Number(hit2.getAttribute('x')),
      y: Number(hit2.getAttribute('y')),
      w: Number(hit2.getAttribute('width')),
      h: Number(hit2.getAttribute('height')),
    };
    const domOverlapX = Math.max(0, Math.min(b1.x + b1.w, b2.x + b2.w) - Math.max(b1.x, b2.x));
    const domOverlapY = Math.max(0, Math.min(b1.y + b1.h, b2.y + b2.h) - Math.max(b1.y, b2.y));
    expect(domOverlapX * domOverlapY).toBe(0);

    // Double-click edge badge commits edit-cardinality edgeAction
    canvas.svg.dispatchEvent({ type: 'dblclick', target: text1 });
    expect(canvas.inlineEditorEl.style['display']).toBe('block');
    expect(canvas.inlineEditorEl.value).toBe('0..4');
    expect(Number(canvas.inlineEditorEl.style['fontSize']?.replace('px', ''))).toBeGreaterThanOrEqual(10);

    canvas.inlineEditorEl.value = '2..4';
    canvas.inlineEditorEl.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await Promise.resolve();

    expect(intents).toEqual([
      {
        type: 'edgeAction',
        edgeId: 'e1',
        action: 'edit-cardinality',
        payload: { field: 'dstText', value: '2..4' },
        trigger: 'action',
      },
    ]);
  });

  it('dispatches nodeAction on pointerdown for [data-gme-action] button and blocks dblclick from firing openNode', async () => {
    const { canvas, intents } = await setupCanvas();
    const nodeGroup = (canvas as unknown as { nodesLayer: MockDOMElement }).nodesLayer.querySelector('[data-node-id="n1"]')!;

    const expandBtn = new MockDOMElement('g');
    expandBtn.setAttribute('data-gme-action', 'sylvii:toggle-state-expand');
    const expandRect = new MockDOMElement('rect');
    expandBtn.appendChild(expandRect);
    nodeGroup.appendChild(expandBtn);

    // pointerdown dispatches nodeAction
    canvas.svg.dispatchEvent({ type: 'pointerdown', button: 0, target: expandRect });
    expect(intents).toEqual([
      { type: 'nodeAction', nodeId: 'n1', action: 'sylvii:toggle-state-expand', payload: undefined, trigger: 'action' },
    ]);

    // dblclick on the same button must NOT fall through to openNode
    canvas.svg.dispatchEvent({ type: 'dblclick', target: expandRect });
    await Promise.resolve();
    expect(intents).toHaveLength(1);
  });

  it('renders clickable edge.badges with 7.5px text and supports hover/pinned/hidden zoomHudMode', async () => {
    (globalThis as Record<string, unknown>)['HTMLElement'] = MockDOMElement;
    (globalThis as Record<string, unknown>)['Element'] = MockDOMElement;
    (globalThis as Record<string, unknown>)['customElements'] = {
      get: () => undefined,
      define: () => {},
    };
    (globalThis as Record<string, unknown>)['document'] = {
      createElement: (tag: string) => new MockDOMElement(tag),
      createElementNS: (_ns: string, tag: string) => new MockDOMElement(tag),
      createTextNode: (txt: string) => {
        const el = new MockDOMElement('#text');
        el.textContent = txt;
        return el;
      },
    };

    vi.resetModules();
    const { GmeDiagramCanvasElement } = await import('../src/canvas-element.js');
    const canvas = new GmeDiagramCanvasElement() as unknown as {
      attachEngine(e: DiagramEngine): void;
      zoomHudMode: 'hover' | 'pinned' | 'hidden';
      zoomHudEl: MockDOMElement & { hidden: boolean };
      zoomTriggerBtn: MockDOMElement;
      svg: MockDOMElement;
      edgesLayer: MockDOMElement;
    };
    const engine = new DiagramEngine({ gridSize: 10, snapToGrid: true, nodeDragMode: 'disabled' });
    const intents: DiagramIntent[] = [];
    engine.on('intent', (intent) => intents.push(intent));
    engine.setScene(
      [
        { id: 's1', name: 'Disarmed', x: 20, y: 40, w: 120, h: 60, ports: [] },
        { id: 's2', name: 'Armed', x: 300, y: 40, w: 120, h: 60, ports: [] },
      ],
      [
        {
          id: 'tr1',
          src: { nodeId: 's1' },
          dst: { nodeId: 's2' },
          routedPoints: [
            { x: 140, y: 70 },
            { x: 300, y: 70 },
          ],
          labels: { name: 'ArmCmd' },
          badges: [{ text: '⋯', tone: 'info', title: 'ArmCmd [preflightOk]' }],
        },
      ],
    );
    canvas.attachEngine(engine);

    const edgeGroup = canvas.edgesLayer.querySelector('[data-edge-id="tr1"]')!;
    const metaBadge = edgeGroup.querySelector('[data-gme-action="inspect-edge"]')!;
    expect(metaBadge).toBeTruthy();
    const badgeText = metaBadge.querySelector('text')!;
    expect(badgeText.getAttribute('font-size')).toBe('7.5');
    expect(badgeText.textContent).toBe('⋯');

    canvas.svg.dispatchEvent({ type: 'pointerdown', button: 0, target: metaBadge.querySelector('rect')! });
    expect(intents).toEqual([
      {
        type: 'edgeAction',
        edgeId: 'tr1',
        action: 'inspect-edge',
        payload: { badgeText: '⋯' },
        trigger: 'action',
      },
    ]);

    // Zoom HUD defaults to 'hover', toggle pin button pins/unpins, 'hidden' hides HUD
    expect(canvas.zoomHudMode).toBe('hover');
    expect(canvas.zoomHudEl.classList.contains('is-pinned')).toBe(false);
    canvas.zoomTriggerBtn.dispatchEvent({ type: 'click' });
    expect(canvas.zoomHudEl.classList.contains('is-pinned')).toBe(true);
    canvas.zoomTriggerBtn.dispatchEvent({ type: 'click' });
    expect(canvas.zoomHudEl.classList.contains('is-pinned')).toBe(false);

    canvas.zoomHudMode = 'pinned';
    expect(canvas.zoomHudEl.classList.contains('is-pinned')).toBe(true);
    canvas.zoomHudMode = 'hidden';
    expect(canvas.zoomHudEl.hidden).toBe(true);
  });
});

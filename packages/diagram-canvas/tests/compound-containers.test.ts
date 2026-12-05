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
  clientWidth = 800;
  clientHeight = 600;
  value = '';
  placeholder = '';
  type = '';
  autocomplete = '';
  spellcheck = false;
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
    if (child.parentNode && child.parentNode !== this) {
      child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(newNode: MockDOMElement, refNode: MockDOMElement | null): MockDOMElement {
    if (newNode.parentNode && newNode.parentNode !== this) {
      newNode.parentNode.children = newNode.parentNode.children.filter((c) => c !== newNode);
    } else if (newNode.parentNode === this) {
      this.children = this.children.filter((c) => c !== newNode);
    }
    if (!refNode) {
      newNode.parentNode = this;
      this.children.push(newNode);
      return newNode;
    }
    const idx = this.children.indexOf(refNode);
    if (idx === -1) {
      newNode.parentNode = this;
      this.children.push(newNode);
      return newNode;
    }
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
    for (const c of this.children) c.parentNode = null;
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
    return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };
  }

  focus(): void {}
  setPointerCapture(): void {}
}

describe('diagram-canvas layered compound containers', () => {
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
      svg: MockDOMElement;
    };

    const engine = new DiagramEngine({
      gridSize: 10,
      snapToGrid: true,
      nodeDragMode: 'disabled',
    });
    const intents: DiagramIntent[] = [];
    engine.on('intent', (intent) => intents.push(intent));
    canvas.attachEngine(engine);

    return { canvas, engine, intents };
  }

  it('orders layers as containers-layer -> edges-layer -> nodes-layer and sorts containers shallow-to-deep', async () => {
    const { canvas, engine, intents } = await setupCanvas();

    engine.setScene(
      [
        // Intentionally pass child leaf and deep inner container BEFORE outer container
        {
          id: 'leaf',
          parentId: 'inner',
          name: 'leaf',
          displayName: 'Leaf',
          x: 160,
          y: 190,
          w: 90,
          h: 44,
          ports: [],
        },
        {
          id: 'inner',
          parentId: 'outer',
          isContainer: true,
          containerHeaderHeight: 32,
          name: 'inner',
          displayName: 'Inner',
          x: 130,
          y: 140,
          w: 180,
          h: 120,
          ports: [],
        },
        {
          id: 'outer',
          isContainer: true,
          containerHeaderHeight: 36,
          name: 'outer',
          displayName: 'Outer',
          x: 100,
          y: 80,
          w: 280,
          h: 220,
          svgTemplate:
            '<svg width="280" height="36" viewBox="0 0 280 36"><rect x="0" y="0" width="280" height="36" fill="transparent" /><g data-gme-action="toggle-expand"><rect x="250" y="6" width="20" height="20" /><text x="260" y="20">−</text></g></svg>',
          ports: [],
        },
      ],
      [
        {
          id: 'e1',
          kind: 't',
          src: { nodeId: 'leaf' },
          dst: { nodeId: 'outer' },
          routedPoints: [
            { x: 250, y: 212 },
            { x: 380, y: 212 },
          ],
        },
      ],
    );

    const vp = canvas.svg.querySelector('.viewport-group')!;
    const layerClasses = vp.children.map((c) => c.getAttribute('class'));
    expect(layerClasses).toEqual(['containers-layer', 'edges-layer', 'nodes-layer', 'overlay-layer']);

    const containersLayer = canvas.svg.querySelector('.containers-layer')!;
    const nodesLayer = canvas.svg.querySelector('.nodes-layer')!;
    expect(containersLayer.children.map((c) => c.getAttribute('data-node-id'))).toEqual([
      'outer',
      'inner',
    ]);
    expect(nodesLayer.children.map((c) => c.getAttribute('data-node-id'))).toEqual(['leaf']);

    const outerGroup = containersLayer.children[0]!;
    expect(outerGroup.classList.contains('node-container')).toBe(true);
    const frameRect = outerGroup.querySelector('.frame-border')!;
    expect(frameRect.getAttribute('width')).toBe('280');
    expect(frameRect.getAttribute('height')).toBe('220');
    expect(frameRect.getAttribute('rx')).toBe('12');

    const toggleEl = outerGroup.querySelector('[data-gme-action="toggle-expand"]')!;
    canvas.svg.dispatchEvent({
      type: 'pointerdown',
      button: 0,
      clientX: 360,
      clientY: 96,
      pointerId: 1,
      target: toggleEl,
    });

    expect(intents).toContainEqual({
      type: 'nodeAction',
      nodeId: 'outer',
      action: 'toggle-expand',
      payload: undefined,
      trigger: 'action',
    });
  });
});

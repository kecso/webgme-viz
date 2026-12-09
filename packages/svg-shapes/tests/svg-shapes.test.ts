import { describe, expect, it, vi } from 'vitest';
import { SideMask, portAcceptsEdgeKind, type SceneNode } from '@webgme-viz/diagram-core';
import {
  DirectiveSvgShapeEngine,
  PRESET_DEFAULT_MODEL_BOX,
  PRESET_META_CARD,
  PRESET_META_DOC_NOTE,
  RenderFnShapeEngine,
  ServerAssetShapeProvider,
  ShapeEngineRegistry,
  ShapeResolver,
  XLINK_NS,
  applyMatrixToPoint,
  cloneSvgVNode,
  computeViewBoxMatrix,
  createDefaultShapeResolver,
  createNodeRenderContextFromSceneNode,
  evaluateExpression,
  exportSceneToSvg,
  extractSvgPorts,
  h,
  markupKey,
  ModelRegistryShapeProvider,
  mountSvgVNode,
  parseAndSanitizeSvg,
  parseSvgTransform,
  patchSvgDom,
  renderDefaultModelBoxSvg,
  renderMetaClassCardSvg,
  resolveShapeAndPorts,
  sampleNativeSvgGeometry,
  sampleSvgElementGeometry,
  sampleSvgPathD,
  serializeSvgVNode,
  svg,
  type IShapeProvider,
  type IShapeTemplateEngine,
  type NodeRenderContext,
  type SvgElementNode,
} from '../src/index.js';

function findElement(
  root: SvgElementNode,
  predicate: (el: SvgElementNode) => boolean,
): SvgElementNode | null {
  if (predicate(root)) return root;
  for (const child of root.children) {
    if (child.kind === 'element') {
      const found = findElement(child, predicate);
      if (found) return found;
    }
  }
  return null;
}

function findAllElements(
  root: SvgElementNode,
  predicate: (el: SvgElementNode) => boolean,
  out: SvgElementNode[] = [],
): SvgElementNode[] {
  if (predicate(root)) out.push(root);
  for (const child of root.children) {
    if (child.kind === 'element') {
      findAllElements(child, predicate, out);
    }
  }
  return out;
}

function textContent(el: SvgElementNode | null): string {
  if (!el) return '';
  return el.children
    .map((c) => (c.kind === 'text' ? c.text : textContent(c)))
    .join('');
}

function makeSampleCtx(overrides?: Partial<SceneNode>): NodeRenderContext {
  const node: SceneNode = {
    id: '/n/ctrl',
    name: 'Controller',
    displayName: 'PID Controller',
    x: 0,
    y: 0,
    w: 160,
    h: 100,
    metaType: 'Block',
    isAbstract: false,
    isConnectionType: false,
    isReplaceable: false,
    color: '#eef2ff',
    borderColor: '#4338ca',
    textColor: '#1e1b4b',
    ports: [
      {
        id: '/n/ctrl/p1',
        ownerNodeId: '/n/ctrl',
        name: 'in0',
        localX: 0,
        localY: 50,
        angleDeg: 180,
        sideMask: SideMask.W,
        kind: 'dynamic',
        metaType: 'InputPort',
        data: { attributes: { width: 8 }, registry: { tag: 'bus' } },
      },
    ],
    data: {
      attributes: { load: 85, mode: 'auto' },
      registry: { color: '#eef2ff', borderColor: '#4338ca' },
      pointers: { target: '/n/motor' },
      sets: { members: ['/n/a', '/n/b'] },
      children: [
        {
          id: '/n/ctrl/sub',
          name: 'Sub',
          displayName: 'Sub',
          x: 0,
          y: 0,
          w: 40,
          h: 20,
          ports: [],
        },
      ],
      meta: {
        attributes: [
          { name: 'gain', type: 'float' },
          { name: 'enabled', type: 'boolean' },
        ],
        pointers: ['target'],
        sets: ['members'],
        aspects: ['Control'],
        constraints: ['PositiveGain'],
      },
    },
    ...overrides,
  };
  return createNodeRenderContextFromSceneNode(node);
}

// Minimal pure-TS DOM mock for testing mountSvgVNode & keyed patchSvgDom in Node
function createMockSvgDocument() {
  class MockNode {
    nodeType = 1;
    parentNode: MockElement | null = null;
    childNodes: MockNode[] = [];
    textContent = '';
    get ownerDocument() {
      return doc;
    }
  }
  class MockText extends MockNode {
    constructor(text: string) {
      super();
      this.nodeType = 3;
      this.textContent = text;
    }
  }
  class MockElement extends MockNode {
    tagName: string;
    private attrMap = new Map<string, string>();
    constructor(tag: string) {
      super();
      this.tagName = tag;
    }
    get attributes(): Array<{ name: string; value: string }> {
      return Array.from(this.attrMap.entries()).map(([name, value]) => ({ name, value }));
    }
    get firstElementChild(): MockElement | null {
      return (this.childNodes.find((c) => c.nodeType === 1) as MockElement | undefined) ?? null;
    }
    getAttribute(name: string): string | null {
      return this.attrMap.get(name) ?? null;
    }
    setAttribute(name: string, val: string): void {
      this.attrMap.set(name, val);
    }
    removeAttribute(name: string): void {
      this.attrMap.delete(name);
    }
    getAttributeNS(ns: string, local: string): string | null {
      return this.attrMap.get(ns === XLINK_NS ? `xlink:${local}` : local) ?? null;
    }
    setAttributeNS(_ns: string, name: string, val: string): void {
      this.attrMap.set(name, val);
    }
    removeAttributeNS(ns: string, local: string): void {
      this.attrMap.delete(ns === XLINK_NS ? `xlink:${local}` : local);
    }
    appendChild(child: MockNode): MockNode {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    removeChild(child: MockNode): MockNode {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    insertBefore(child: MockNode, ref: MockNode | null): MockNode {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
      return child;
    }
    replaceChildren(...nodes: MockNode[]): void {
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
      for (const n of nodes) this.appendChild(n);
    }
  }
  const doc = {
    createElementNS: (_ns: string, tag: string) => new MockElement(tag),
    createTextNode: (text: string) => new MockText(text),
  };
  return { doc: doc as unknown as Document, MockElement };
}

describe('@webgme-viz/svg-shapes: CSP-Safe AST Expression Evaluator & Context', () => {
  it('evaluates arithmetic, comparisons, unary, arrays, safe methods, and built-in node helpers', () => {
    const ctx = makeSampleCtx();
    expect(evaluateExpression("clamp(attr('load'), 0, 100) * 1.2", ctx)).toBeCloseTo(102, 5);
    expect(evaluateExpression("clamp('NaN', 5, 10)", ctx)).toBe(5);
    expect(evaluateExpression("attr('load') > 80 ? '#ef4444' : '#22c55e'", ctx)).toBe('#ef4444');
    expect(evaluateExpression("attr('missing') ?? 'fallback'", ctx)).toBe('fallback');
    expect(evaluateExpression("reg('color') || '#ffffff'", ctx)).toBe('#eef2ff');
    expect(evaluateExpression("pointer('target')", ctx)).toBe('/n/motor');
    expect(evaluateExpression("len(setMembers('members'))", ctx)).toBe(2);
    expect(evaluateExpression('len(children())', ctx)).toBe(1);
    expect(evaluateExpression('len(ports())', ctx)).toBe(1);
    expect(evaluateExpression("ports()[0].attr('width')", ctx)).toBeUndefined(); // method not exposed on plain ctx
    expect(ctx.ports()[0]!.attr('width')).toBe(8);
    expect(ctx.ports()[0]!.reg('tag')).toBe('bus');
    expect(ctx.ports()[0]!.pointer('x')).toBeNull();
    expect(ctx.ports()[0]!.setMembers('x')).toEqual([]);
    expect(ctx.ports()[0]!.children()).toEqual([]);
    expect(ctx.ports()[0]!.ports()).toEqual([]);
    expect(ctx.ports()[0]!.meta().attributes).toEqual([]);
    expect(ctx.attr('name')).toBe('Controller');
    expect(ctx.reg('textColor')).toBe('#1e1b4b');

    // Operators & math/string/array helpers
    expect(evaluateExpression('10 + 5 - 3 * 2 / 3 % 2', ctx)).toBe(15);
    expect(evaluateExpression('10 / 0', ctx)).toBe(0);
    expect(evaluateExpression('10 % 0', ctx)).toBe(0);
    expect(evaluateExpression('!false && true && (1 < 2) && (2 <= 2) && (3 >= 3) && (1 == 1) && (1 != 2) && (1 !== 2) && (1 === 1)', ctx)).toBe(true);
    expect(evaluateExpression('-5 + +10', ctx)).toBe(5);
    expect(evaluateExpression("min(3, 1, 2) + max(4, 9) + abs(-2) + floor(1.9) + ceil(1.1) + round(1.234, 1)", ctx)).toBeCloseTo(16.2, 5);
    expect(evaluateExpression("num('42', 0) + num('bad', 7)", ctx)).toBe(49);
    expect(evaluateExpression("str(null) + concat('a', '-', 'b')", ctx)).toBe('a-b');
    expect(evaluateExpression("bool(1) && !bool(0)", ctx)).toBe(true);
    expect(evaluateExpression("lower('HI') + ':' + coalesce('', null, 'ok')", ctx)).toBe('hi:ok');
    expect(evaluateExpression("format('{0} ({1}%)', upper(name), attr('load'))", ctx)).toBe('CONTROLLER (85%)');
    expect(evaluateExpression("truncate(displayName, 8)", ctx)).toBe('PID Con…');
    expect(evaluateExpression("truncate('short', 10)", ctx)).toBe('short');
    expect(evaluateExpression("['x', 'y'].join(',')", ctx)).toBe('x,y');
    expect(evaluateExpression("name.toLowerCase().slice(0, 4)", ctx)).toBe('cont');
    expect(evaluateExpression("(3.14159).toFixed(2)", ctx)).toBe('3.14');
    expect(evaluateExpression('meta()?.attributes[0]?.name', ctx)).toBe('gain');
    expect(evaluateExpression('len(meta())', ctx)).toBe(5);
    expect(evaluateExpression('len(123)', ctx)).toBe(0);
    expect(evaluateExpression("'line\\n\\t\\r\\\"ok'", ctx)).toBe('line\n\t\r"ok');
    expect(evaluateExpression('id + metaType + isConnection + isReplaceable + width + height + color + borderColor + textColor', ctx)).toContain('/n/ctrl');

    // Syntax errors throw cleanly
    expect(() => evaluateExpression("'unterminated", ctx)).toThrow();
    expect(() => evaluateExpression('@invalid', ctx)).toThrow();
    expect(() => evaluateExpression('1 2', ctx)).toThrow();
  });

  it('blocks prototype traversal and global object escapes cleanly', () => {
    const ctx = makeSampleCtx();
    expect(evaluateExpression('constructor', ctx)).toBeUndefined();
    expect(evaluateExpression('__proto__', ctx)).toBeUndefined();
    expect(evaluateExpression('name.constructor', ctx)).toBeUndefined();
    expect(evaluateExpression('meta().__proto__', ctx)).toBeUndefined();
    expect(evaluateExpression('window', ctx)).toBeUndefined();
    expect(evaluateExpression('globalThis', ctx)).toBeUndefined();
    expect(evaluateExpression('process', ctx)).toBeUndefined();
  });
});

describe('@webgme-viz/svg-shapes: SVG Parser, Sanitizer & Keyed DOM Reconciler', () => {
  it('strips script, foreignObject, inline event handlers, and javascript: URIs, and handles CDATA/comments/entities', () => {
    const dirty = `
      <?xml version="1.0"?>
      <!DOCTYPE svg>
      <!-- comment -->
      <svg viewBox="0 0 100 100" onload="alert(1)" xmlns="http://www.w3.org/2000/svg">
        <script>alert('xss')</script>
        <foreignObject width="100" height="100"><div>bad</div></foreignObject>
        <style>@import url("http://evil.example/x.css");</style>
        <style>.ok { fill: red; }</style>
        <a href="javascript:alert(2)" xlink:href="javascript:void(0)">
          <rect x="0" y="0" width="80" height="40" onclick="steal()" style="background: expression(1)" fill="#fff" />
        </a>
        <text>&amp;&lt;&gt;&quot;&apos;&#65;&#x42;<![CDATA[raw]]></text>
      </svg>
    `;
    const clean = parseAndSanitizeSvg(dirty)!;
    expect(clean).not.toBeNull();
    expect(clean.attrs['onload']).toBeUndefined();
    expect(findElement(clean, (e) => e.tag === 'script')).toBeNull();
    expect(findElement(clean, (e) => e.tag === 'foreignObject')).toBeNull();

    const a = findElement(clean, (e) => e.tag === 'a')!;
    expect(a.attrs['href']).toBeUndefined();
    expect(a.attrs['xlink:href']).toBeUndefined();

    const rect = findElement(clean, (e) => e.tag === 'rect')!;
    expect(rect.attrs['onclick']).toBeUndefined();
    expect(rect.attrs['style']).toBeUndefined();
    expect(rect.attrs['fill']).toBe('#fff');

    const txt = findElement(clean, (e) => e.tag === 'text')!;
    expect(textContent(txt)).toBe('&<>"\'ABraw');

    const cloned = cloneSvgVNode(clean);
    expect(serializeSvgVNode(cloned)).toBe(serializeSvgVNode(clean));
    expect(parseAndSanitizeSvg('<script>x</script>')).toBeNull();
  });

  it('mounts and performs fine-grained keyed DOM patching on SVG elements', () => {
    const { doc, MockElement } = createMockSvgDocument();
    const container = new MockElement('g') as unknown as Element;

    const v1 = svg`
      <svg viewBox="0 0 100 50" width="100" height="50">
        <use key="icon" xlink:href="#sym1" x="5" />
        <text key="a" x="10">Alpha</text>
        <text key="b" x="10">Beta</text>
        <rect x="0" y="0" width="20" />
      </svg>
    `;
    const mounted = patchSvgDom(container, v1, doc) as unknown as InstanceType<typeof MockElement>;
    const origAlpha = mounted.childNodes[1];
    const origBeta = mounted.childNodes[2];
    expect(mounted.tagName).toBe('svg');

    // Reorder keyed children, update text & attributes, remove stale attribute & rect
    const v2 = svg`
      <svg viewBox="0 0 100 50" width="120" height="50">
        <use key="icon" xlink:href="#sym2" />
        <text key="b" x="12">Beta Updated</text>
        <text key="a" x="10">Alpha</text>
      </svg>
    `;
    const patched = patchSvgDom(container, v2, doc) as unknown as InstanceType<typeof MockElement>;
    expect(patched).toBe(mounted); // root reused in place!
    expect(patched.getAttribute('width')).toBe('120');
    expect(patched.childNodes[1]).toBe(origBeta); // keyed DOM node reused & reordered!
    expect(patched.childNodes[2]).toBe(origAlpha);
    expect(patched.childNodes[1]!.childNodes[0]!.textContent).toBe('Beta Updated');
    expect(patched.childNodes.length).toBe(3);

    // Replacing root with different tag swaps cleanly
    const v3 = h('g', { class: 'swapped', flag: true, off: false }, 'hello');
    const swapped = patchSvgDom(container, v3, doc) as unknown as InstanceType<typeof MockElement>;
    expect(swapped.tagName).toBe('g');
    expect(mountSvgVNode(v3, doc).tagName).toBe('g');
  });
});

describe('@webgme-viz/svg-shapes: Tier 1 Declarative Directives (data-gme-*)', () => {
  const sampleSvg = `
    <svg viewBox="0 0 160 100" width="160" height="100" xmlns="http://www.w3.org/2000/svg">
      <rect id="body" x="10" y="10" width="140" height="80" rx="6"
            data-gme-stretch="xy"
            data-gme-attr="fill: reg('color') || '#f8fafc';
                           stroke: reg('borderColor') || '#334155';
                           stroke-dasharray: isAbstract ? '5,3' : 'none';
                           data-flag: !isAbstract;
                           onclick: 'alert(1)'"
            data-gme-class="is-abstract: isAbstract; high-load: attr('load') > 80"
            data-gme-style="opacity: isAbstract ? 0.6 : 1"
            stroke-width="1.5" />

      <rect id="gauge" x="20" y="72" height="8" rx="3"
            data-gme-if="attr('load') != null"
            data-gme-show="attr('load') > 0"
            data-gme-attr="width: clamp(attr('load'), 0, 100) * 1.2;
                           fill: attr('load') > 80 ? '#ef4444' : '#22c55e'" />

      <text id="title" x="80" y="30" text-anchor="middle" font-size="12"
            data-gme-pin="right bottom"
            data-gme-text="displayName"
            data-gme-attr="fill: reg('textColor') || '#0f172a'">Block</text>

      <g id="attr-list">
        <text class="attr-row"
              data-gme-for="(a, i) in meta().attributes"
              data-gme-key="a.name"
              data-gme-attr="y: 44 + i * 12"
              data-gme-text="format('{0}: {1}', a.name, a.type)" />
      </g>
    </svg>
  `;

  it('evaluates all directives including show, style, stretch, pin, and error-safe fallbacks', () => {
    const engine = new DirectiveSvgShapeEngine();
    expect(engine.canCompile({ kind: 'svg-markup', markup: '<svg/>' })).toBe(true);
    expect(() => engine.compile({ kind: 'preset', presetId: 'x' })).toThrow();
    expect(() => engine.compile({ kind: 'svg-markup', markup: '' })).toThrow();

    const compiled = engine.compile({ kind: 'svg-markup', markup: sampleSvg });

    const tree1 = compiled.render(makeSampleCtx({ w: 200, h: 140 }));
    expect(tree1.attrs['width']).toBe('200');
    expect(tree1.attrs['height']).toBe('140');

    const body = findElement(tree1, (e) => e.attrs['id'] === 'body')!;
    expect(body.attrs['width']).toBe('180');
    expect(body.attrs['height']).toBe('120');
    expect(body.attrs['fill']).toBe('#eef2ff');
    expect(body.attrs['onclick']).toBeUndefined();
    expect(body.attrs['class']).toBe('high-load');
    expect(body.attrs['style']).toContain('opacity: 1');

    const title = findElement(tree1, (e) => e.attrs['id'] === 'title')!;
    expect(title.attrs['transform']).toContain('translate(40 40)');
    expect(textContent(title)).toBe('PID Controller');

    const rows = findAllElements(tree1, (e) => e.attrs['class'] === 'attr-row');
    expect(rows.length).toBe(2);
    expect(rows[0]!.key).toBe('gain');

    // data-gme-show hides element when load === 0
    const zeroTree = compiled.render(makeSampleCtx({ data: { attributes: { load: 0 } } }));
    const gaugeZero = findElement(zeroTree, (e) => e.attrs['id'] === 'gauge')!;
    expect(gaugeZero.attrs['style']).toContain('display: none');

    // Non-tuple data-gme-for, non-array loop, style clearing, class removal, null/false attr removal, line stretch
    const edgeCaseSvg = `
      <svg viewBox="0 0 100 50" width="100" height="50" xmlns="http://www.w3.org/2000/svg">
        <line x1="0" y1="0" x2="100" y2="50" data-gme-stretch="xy" />
        <rect id="r" class="keep drop" style="opacity: 0.5; stroke: red" data-old="1"
              data-gme-attr="data-old: null; data-on: true; data-bad: missingFn()"
              data-gme-class="drop: false; added: true"
              data-gme-style="opacity: false; fill: '#000'" />
        <text id="nulltxt" data-gme-text="null" />
        <text class="simple-row" data-gme-for="x in ['one', 'two']" data-gme-text="x" />
        <text class="bad-loop" data-gme-for="x in 42" data-gme-text="x" />
      </svg>
    `;
    const edgeTree = engine.compile({ kind: 'svg-markup', markup: edgeCaseSvg }).render(makeSampleCtx({ w: 140, h: 90 }));
    const r = findElement(edgeTree, (e) => e.attrs['id'] === 'r')!;
    expect(r.attrs['data-old']).toBeUndefined();
    expect(r.attrs['data-on']).toBe('');
    expect(r.attrs['class']).toBe('keep added');
    expect(r.attrs['style']).toBe('stroke: red; fill: #000');
    const stretchedLine = findElement(edgeTree, (e) => e.tag === 'line')!;
    expect(stretchedLine.attrs['x2']).toBe('140');
    expect(stretchedLine.attrs['y2']).toBe('90');
    expect(findAllElements(edgeTree, (e) => e.attrs['class'] === 'simple-row').length).toBe(2);
    expect(findAllElements(edgeTree, (e) => e.attrs['class'] === 'bad-loop').length).toBe(0);

    // Unquoted XML attributes, data:image/svg+xml rejection, and array-style SceneNode data context
    const unquoted = parseAndSanitizeSvg('<svg><rect x=5 y=10 /><a href="data:image/svg+xml,<svg/>" /></svg>')!;
    expect(findElement(unquoted, (e) => e.tag === 'rect')?.attrs['x']).toBe('5');
    expect(findElement(unquoted, (e) => e.tag === 'a')?.attrs['href']).toBeUndefined();

    const metaDataCtx = createNodeRenderContextFromSceneNode({
      id: '/m',
      name: 'M',
      displayName: 'M',
      x: 0,
      y: 0,
      w: 100,
      h: 50,
      color: '#111',
      borderColor: '#222',
      textColor: '#333',
      svgTemplate: 'preset:meta-card',
      ports: [],
      data: {
        attributes: [{ name: 'a', type: 'string' }],
        pointers: ['p1'],
        sets: ['s1'],
        aspects: ['asp1'],
        constraints: ['c1'],
      },
    });
    expect(metaDataCtx.meta()).toEqual({
      attributes: [{ name: 'a', type: 'string' }],
      pointers: ['p1'],
      sets: ['s1'],
      aspects: ['asp1'],
      constraints: ['c1'],
    });
    expect(metaDataCtx.reg('color')).toBe('#111');
    expect(metaDataCtx.reg('borderColor')).toBe('#222');
    expect(metaDataCtx.reg('textColor')).toBe('#333');
    expect(metaDataCtx.reg('SVGIcon')).toBe('preset:meta-card');
    expect(metaDataCtx.reg('unknown')).toBeUndefined();

    // Root omitted by data-gme-if returns empty <g>
    const hiddenRoot = engine.compile({ kind: 'svg-markup', markup: '<svg data-gme-if="false"></svg>' });
    expect(hiddenRoot.render(makeSampleCtx()).tag).toBe('g');
  });
});

describe('@webgme-viz/svg-shapes: Tier 2 Keyed svg`` Templates & Extensible Registry', () => {
  it('compiles keyed svg`` templates with mixed interpolation and supports custom plugin engines', () => {
    const items = ['alpha', 'beta'];
    const tree = svg`
      <g class="custom-node" key=${'root-key'}>
        <rect x="0" y="0" width=${120} height=${60} fill=${'#fff'} data-extra="prefix-${42}-suffix" />
        ${items.map((name, i) => svg`<text key=${`k-${name}`} x="10" y=${20 + i * 15}>Item: ${name}!</text>`)}
        ${false ? svg`<circle r="5" />` : null}
      </g>
    `;
    expect(tree.key).toBe('root-key');
    const texts = findAllElements(tree, (e) => e.tag === 'text');
    expect(texts.length).toBe(2);
    expect(texts[0]!.key).toBe('k-alpha');
    expect(textContent(texts[0]!)).toBe('Item: alpha!');

    const fnEngine = new RenderFnShapeEngine();
    expect(() => fnEngine.compile({ kind: 'preset', presetId: 'x' })).toThrow();

    const customEngine: IShapeTemplateEngine = {
      id: 'custom-ejs-mock',
      canCompile: (src) => src.kind === 'custom' && src.engineId === 'custom-ejs-mock',
      compile: (src) => ({
        engineId: 'custom-ejs-mock',
        sourceKey: src.kind === 'custom' ? (src.key ?? 'custom') : 'custom',
        render: (ctx) => svg`<g><text>${ctx.displayName}</text></g>`,
      }),
    };
    const registry = new ShapeEngineRegistry([customEngine]);
    registry.register(customEngine); // replace existing
    expect(registry.get('custom-ejs-mock')).toBe(customEngine);
    expect(textContent(registry.compile({ kind: 'custom', engineId: 'custom-ejs-mock', payload: {} }).render(makeSampleCtx()))).toBe(
      'PID Controller',
    );
    expect(() => registry.compile({ kind: 'url', url: '/x.svg' })).toThrow();
  });
});

describe('@webgme-viz/svg-shapes: Analytical Transforms, Path Sampler & SVG Port Discovery', () => {
  it('computes SVG transforms, viewBox modes, primitive geometries, and all SVG path commands', () => {
    const m = parseSvgTransform('translate(10, 20) rotate(90) scale(2)');
    const pt = applyMatrixToPoint(m, { x: 1, y: 0 });
    expect(pt.x).toBeCloseTo(10, 5);
    expect(pt.y).toBeCloseTo(22, 5);

    // rotate(angle, cx, cy), matrix, skewX, skewY
    const rotCenter = parseSvgTransform('rotate(180, 10, 10)');
    const rotated = applyMatrixToPoint(rotCenter, { x: 20, y: 10 });
    expect(rotated.x).toBeCloseTo(0, 5);
    expect(rotated.y).toBeCloseTo(10, 5);
    expect(applyMatrixToPoint(parseSvgTransform('matrix(1 0 0 1 5 6) skewX(0) skewY(0)'), { x: 1, y: 2 })).toEqual({
      x: 6,
      y: 8,
    });

    // viewBox mapping: none, meet, slice, xMaxYMax
    expect(applyMatrixToPoint(computeViewBoxMatrix('0 0 100 50', 200, 100, 'none'), { x: 50, y: 25 })).toEqual({
      x: 100,
      y: 50,
    });
    const meet = applyMatrixToPoint(computeViewBoxMatrix('0 0 100 100', 200, 100, 'xMidYMid meet'), { x: 0, y: 0 });
    expect(meet).toEqual({ x: 50, y: 0 });
    const slice = applyMatrixToPoint(computeViewBoxMatrix('0 0 100 100', 200, 100, 'xMaxYMax slice'), { x: 100, y: 100 });
    expect(slice).toEqual({ x: 200, y: 100 });

    // All path commands (absolute AND relative m/l/h/v/c/s/q/t/a/z + degenerate arcs)
    const pathPts = sampleSvgPathD(
      'M 0 0 L 10 0 h 10 v 10 H 30 V 20 C 30 30 40 30 50 20 c 5 5 10 5 15 0 S 80 10 90 20 s 10 10 20 0 Q 120 30 130 20 q 5 5 10 0 T 150 20 t 10 0 A 10 10 0 1 1 170 20 a 10 10 0 0 0 20 0 A 0 0 0 0 0 190 20 Z',
      4,
    );
    expect(pathPts.length).toBeGreaterThan(30);
    expect(pathPts[0]).toEqual({ x: 0, y: 0 });
    expect(pathPts.at(-1)).toEqual({ x: 0, y: 0 });

    // Primitives: polyline, polygon, rect, circle, ellipse, unknown tag
    expect(sampleSvgElementGeometry(h('polyline', { points: '0,0 10,10 20,0' }), [1, 0, 0, 1, 0, 0]).length).toBe(3);
    expect(sampleSvgElementGeometry(h('polygon', { points: '0,0 10,0 10,10' }), [1, 0, 0, 1, 0, 0]).length).toBe(4);
    expect(sampleSvgElementGeometry(h('rect', { x: 0, y: 0, width: 10, height: 10 }), [1, 0, 0, 1, 0, 0]).length).toBe(5);
    expect(sampleSvgElementGeometry(h('circle', { cx: 10, cy: 10, r: 5 }), [1, 0, 0, 1, 0, 0]).length).toBeGreaterThan(10);
    expect(sampleSvgElementGeometry(h('ellipse', { cx: 10, cy: 10, rx: 8, ry: 4 }), [1, 0, 0, 1, 0, 0]).length).toBeGreaterThan(10);
    expect(sampleSvgElementGeometry(h('g', {}), [1, 0, 0, 1, 0, 0])).toEqual([]);

    // Invalid/empty viewBox & cardinal/diagonal port directions & shorthand matchers
    expect(computeViewBoxMatrix(undefined, 100, 100)).toEqual([1, 0, 0, 1, 0, 0]);
    expect(computeViewBoxMatrix('0 0 0 0', 100, 100)).toEqual([1, 0, 0, 1, 0, 0]);
    const dirSvg = parseAndSanitizeSvg(`
      <svg width="100" height="100" xmlns="http://www.w3.org/2000/svg">
        <g data-gme-port="e1" data-gme-port-dir="E" data-gme-port-match="metaType=A|B; attr.role=tx; name=^tx">
          <line x1="100" y1="20" x2="90" y2="20" />
        </g>
        <g data-gme-port="s1" data-gme-port-dir="S" data-gme-port-match="{bad-json" />
        <g data-gme-port="n1" data-gme-port-dir="N" data-gme-port-anchor="50,0" />
        <g data-gme-port="diag" data-gme-port-dir="45" data-gme-port-anchor="100,100" data-gme-port-unused="keep" />
        <line data-gme-port-area="explicitE" data-gme-port-dir="E" x1="100" y1="10" x2="100" y2="90" />
      </svg>
    `)!;
    const dirExtracted = extractSvgPorts(dirSvg, 100, 100);
    expect(dirExtracted.intrinsicSize).toEqual({ w: 100, h: 100 });
    expect(dirExtracted.fixedSlots.find((s) => s.slotId === 'e1')?.direction).toBe('E');
    expect(dirExtracted.fixedSlots.find((s) => s.slotId === 's1')?.direction).toBe('S');
    expect(dirExtracted.fixedSlots.find((s) => s.slotId === 'n1')?.direction).toBe('N');
    expect(dirExtracted.fixedSlots.find((s) => s.slotId === 'diag')?.direction).toBeCloseTo(45, 2);
    expect(dirExtracted.dynamicAreas[0]?.direction).toBe('E');

    // Native SVGGeometryElement bridge
    const fakeGeom = {
      getTotalLength: () => 100,
      getPointAtLength: (d: number) => ({ x: d, y: 0 }),
    } as unknown as SVGGeometryElement;
    expect(sampleNativeSvgGeometry(fakeGeom, 5).length).toBe(5);
    expect(sampleNativeSvgGeometry({ getTotalLength: () => 0 } as unknown as SVGGeometryElement)).toEqual([]);
  });

  it('extracts fixed slots & curved dynamic port areas and applies expand / compress / cluster policies', () => {
    const engine = new DirectiveSvgShapeEngine();
    const stretchableSvg = `
      <svg viewBox="0 0 160 80" width="160" height="80" xmlns="http://www.w3.org/2000/svg">
        <rect x="0" y="0" width="160" height="80" data-gme-stretch="y" />
        <g data-gme-port="clk" data-gme-port-dir="W" data-gme-port-anchor="0,70" data-gme-port-unused="dim" data-gme-port-match="metaType=ClockPort">
          <text data-gme-port-label x="8" y="72">CLK</text>
        </g>
        <circle data-gme-port="unused_hide" cx="0" cy="40" r="4" data-gme-port-dir="180" data-gme-port-unused="hide" data-gme-port-match='{"metaType":"Reset"}' />
        <rect data-gme-port="unused_dim" x="0" y="10" width="8" height="8" data-gme-port-dir="270" data-gme-port-unused="dim" />
        <line data-gme-port-area="outputs"
              data-gme-port-layout="distribute"
              data-gme-port-dir="normal"
              data-gme-port-spacing="20"
              data-gme-port-overflow="expand"
              data-gme-port-template="#pin-tpl"
              data-gme-stretch="y"
              x1="160" y1="10" x2="160" y2="70" />
      </svg>
    `;
    const compiled = engine.compile({ kind: 'svg-markup', markup: stretchableSvg });
    const ctx = makeSampleCtx({ w: 160, h: 80 });

    const children = [
      { id: '/n/clk', name: 'SYS_CLK', metaType: 'ClockPort' },
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `/n/out_${i}`,
        name: `out_${i}`,
        metaType: 'OutputPort',
      })),
    ];

    const solved = resolveShapeAndPorts({
      template: compiled,
      ctx,
      children,
      rules: {
        areas: [{ area: 'outputs', match: { metaType: 'OutputPort' }, sortBy: 'name' }],
      },
    });

    expect(solved.size.h).toBe(120);
    expect(solved.svgTree.attrs['height']).toBe('120');

    const clkEl = findElement(solved.svgTree, (e) => e.attrs['data-gme-port'] === 'clk')!;
    expect(clkEl.attrs['data-gme-port-bound-id']).toBe('/n/clk');
    expect(textContent(clkEl)).toBe('SYS_CLK');

    const hiddenUnused = findElement(solved.svgTree, (e) => e.attrs['data-gme-port'] === 'unused_hide')!;
    expect(hiddenUnused.attrs['display']).toBe('none');
    const dimUnused = findElement(solved.svgTree, (e) => e.attrs['data-gme-port'] === 'unused_dim')!;
    expect(dimUnused.attrs['opacity']).toBe('0.35');

    // Compress & cluster on curved <path> area
    const curvedSvg = `
      <svg viewBox="0 0 120 80" width="120" height="80" xmlns="http://www.w3.org/2000/svg">
        <path data-gme-port-area="arc"
              data-gme-port-layout="distribute"
              data-gme-port-dir="normal"
              data-gme-port-spacing="18"
              data-gme-port-min-label-spacing="14"
              data-gme-port-overflow="compress"
              d="M 10 10 Q 60 0 110 10" />
      </svg>
    `;
    const manyChildren = Array.from({ length: 8 }, (_, i) => ({ id: `/c/p${i}`, name: `p${i}` }));
    const compressed = resolveShapeAndPorts({
      template: engine.compile({ kind: 'svg-markup', markup: curvedSvg }),
      ctx: makeSampleCtx({ w: 120, h: 80 }),
      children: manyChildren,
    });
    expect(compressed.portResult.ports[0]!.hideLabel).toBe(true);
    expect(compressed.portResult.ports[3]!.sideMask).toBe(SideMask.N);

    const clusterSvg = curvedSvg.replace('compress', 'cluster').replace('min-label-spacing="14"', 'min-spacing="35"');
    const clustered = resolveShapeAndPorts({
      template: engine.compile({ kind: 'svg-markup', markup: clusterSvg }),
      ctx: makeSampleCtx({ w: 120, h: 80 }),
      children: manyChildren,
    });
    expect(clustered.overflowBadges.length).toBe(1);
    expect(clustered.overflowBadges[0]!.count).toBeGreaterThan(0);
  });
});

describe('@webgme-viz/svg-shapes: IShapeProvider Chain, Async Server Loader & Presets', () => {
  it('deduplicates concurrent async server fetches, caches LRU, handles failures, and fires onShapeLoaded', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes('broken')) throw new Error('404');
      return `<svg viewBox="0 0 100 60" width="100" height="60"><text data-gme-text="displayName">${url}</text></svg>`;
    });

    const resolver = createDefaultShapeResolver({
      mode: 'model-first',
      serverAssets: { baseUrl: 'https://assets.example/', maxCacheSize: 2, fetcher },
      extraPresets: {
        'preset:custom': { kind: 'render-fn', key: 'preset:custom', render: () => svg`<svg />` },
      },
    });

    const loadedEvents: string[] = [];
    const unsub = resolver.onShapeLoaded((key) => loadedEvents.push(key));

    const nodeWithUrl: SceneNode = {
      id: '/n/valve',
      name: 'Valve',
      displayName: 'Valve A',
      x: 0,
      y: 0,
      w: 100,
      h: 60,
      svgTemplate: '/shapes/valve.svg',
      ports: [],
    };
    const ctx = createNodeRenderContextFromSceneNode(nodeWithUrl);

    const firstSync = resolver.resolveSync(ctx, nodeWithUrl)!;
    expect(firstSync.providerId).toBe('preset');
    expect(firstSync.sourceKey).toBe(PRESET_DEFAULT_MODEL_BOX);

    const [a, b] = await Promise.all([
      resolver.resolveAsync(ctx, nodeWithUrl),
      resolver.resolveAsync(ctx, nodeWithUrl),
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(a?.providerId).toBe('server-asset');
    expect(b?.providerId).toBe('server-asset');
    expect(loadedEvents.length).toBeGreaterThan(0);

    const warmSync = resolver.resolveSync(ctx, nodeWithUrl)!;
    expect(warmSync.providerId).toBe('server-asset');
    expect(textContent(warmSync.template.render(ctx))).toBe('Valve A');

    // Broken URL falls back cleanly to preset
    const brokenNode = { ...nodeWithUrl, svgTemplate: '/shapes/broken.svg' };
    const brokenRes = await resolver.resolveAsync(createNodeRenderContextFromSceneNode(brokenNode), brokenNode);
    expect(brokenRes?.providerId).toBe('preset');

    // ServerAssetShapeProvider prime + LRU eviction + resolveUrl
    const sp = new ServerAssetShapeProvider({
      maxCacheSize: 1,
      resolveUrl: (c) => `/by-meta/${c.metaType}.svg`,
    });
    sp.prime('/by-meta/Block.svg', '<svg><rect/></svg>');
    sp.prime('/by-meta/Other.svg', '<svg><circle/></svg>');
    expect(sp.resolveSync(makeSampleCtx({ svgTemplate: undefined }))).toBeNull(); // evicted!
    sp.prime('/by-meta/Block.svg', '<svg><rect/></svg>');
    expect(sp.resolveSync(makeSampleCtx({ svgTemplate: undefined }))?.kind).toBe('svg-markup');

    unsub();
  });

  it('provides stretchable DefaultModelBox, MetaClassCard (empty & full), MetaDocNote, and merges extra territory patterns', async () => {
    const fullCtx = makeSampleCtx({ isAbstract: true, isConnectionType: true, isReplaceable: true });
    const boxTree = renderDefaultModelBoxSvg(fullCtx);
    const boxPorts = extractSvgPorts(boxTree, fullCtx.width, fullCtx.height);
    expect(boxPorts.dynamicAreas.map((a) => a.areaId)).toEqual(['inputs', 'outputs', 'N', 'S']);
    expect(boxPorts.stretch).toEqual({ x: true, y: true });

    const cardTree = renderMetaClassCardSvg(fullCtx);
    const cardH = Number(cardTree.attrs['height']);
    const cardPorts = extractSvgPorts(cardTree, fullCtx.width, cardH);
    const northArea = cardPorts.dynamicAreas.find((a) => a.areaId === 'N')!;
    const southArea = cardPorts.dynamicAreas.find((a) => a.areaId === 'S')!;
    expect(northArea.acceptEdgeKinds).toContain('inheritance:src');
    expect(southArea.acceptEdgeKinds).toContain('inheritance:dst');
    expect(
      portAcceptsEdgeKind(
        {
          id: 'n',
          ownerNodeId: fullCtx.id,
          name: 'N',
          localX: 0,
          localY: 0,
          angleDeg: 270,
          sideMask: SideMask.N,
          kind: 'area',
          acceptEdgeKinds: northArea.acceptEdgeKinds,
        },
        'inheritance',
        'src',
      ),
    ).toBe(true);

    // Empty MetaClassCard (no attributes/aspects/constraints) renders '(none)'
    const emptyCard = renderMetaClassCardSvg(makeSampleCtx({ data: {} }));
    expect(textContent(emptyCard)).toContain('(none)');

    // Library concepts: LIB badge instead of the abstract toggle, no add-attribute affordance
    const libCtx = makeSampleCtx({ data: { libraryNamespace: 'SignalLib' } });
    expect(libCtx.libraryNamespace).toBe('SignalLib');
    expect(makeSampleCtx({ data: { libraryNamespace: '' } }).libraryNamespace).toBeUndefined();
    const libCard = renderMetaClassCardSvg(libCtx);
    const libJson = JSON.stringify(libCard);
    expect(textContent(libCard)).toContain('LIB');
    expect(libJson).not.toContain('add-attribute');
    expect(libJson).not.toContain('meta-header-abstract');
    expect(libJson).toContain('gme-meta-library-header-fill');
    const ownJson = JSON.stringify(renderMetaClassCardSvg(fullCtx));
    expect(ownJson).toContain('add-attribute');
    expect(ownJson).toContain('meta-header-abstract');

    const metaResolver = createDefaultShapeResolver({ mode: 'preset-first' });
    const noteNode: SceneNode = {
      id: '/meta/doc1',
      name: 'Doc1',
      displayName: 'Line 1\nLine 2',
      x: 0,
      y: 0,
      w: 140,
      h: 70,
      svgTemplate: PRESET_META_DOC_NOTE,
      ports: [],
    };
    const noteCtx = createNodeRenderContextFromSceneNode(noteNode);
    const noteResolved = metaResolver.resolveSync(noteCtx, noteNode)!;
    expect(noteResolved.sourceKey).toBe(PRESET_META_DOC_NOTE);
    const noteTree = noteResolved.template.render(noteCtx);
    expect(findAllElements(noteTree, (e) => e.tag === 'text').length).toBe(2);

    // Multi-provider extra territory pattern merging + compiled LRU eviction + custom async provider
    const p1: IShapeProvider = {
      id: 'p1',
      getExtraPatterns: () => ({ '/shared': { children: 1 }, '/only1': { children: 0 } }),
    };
    const p2: IShapeProvider = {
      id: 'p2',
      resolveAsync: async () => ({ kind: 'svg-markup', markup: '<svg><circle/></svg>', key: 'async:1' }),
      getExtraPatterns: () => ({ '/shared': { children: 3 }, '/only2': { children: 2 } }),
    };
    const multi = new ShapeResolver({ providers: [p1, p2], maxCompiledCacheSize: 1 });
    expect(multi.getExtraPatterns(new Set(), null)).toEqual({
      '/shared': { children: 3 },
      '/only1': { children: 0 },
      '/only2': { children: 2 },
    });
    expect(multi.resolveSync(fullCtx)).toBeNull();
    const asyncRes = await multi.resolveAsync(fullCtx);
    expect(asyncRes?.providerId).toBe('p2');
    // Hit compiled cache then trigger eviction
    expect((await multi.resolveAsync(fullCtx))?.sourceKey).toBe('async:1');
    const evictor = new ShapeResolver({
      providers: [
        {
          id: 'dyn',
          resolveSync: (c) => ({ kind: 'svg-markup', markup: `<svg><text>${c.id}</text></svg>`, key: c.id }),
        },
      ],
      maxCompiledCacheSize: 1,
    });
    expect(evictor.resolveSync(makeSampleCtx({ id: '/k1' }))?.sourceKey).toBe('/k1');
    expect(evictor.resolveSync(makeSampleCtx({ id: '/k2' }))?.sourceKey).toBe('/k2');
    expect(evictor.resolveSync(makeSampleCtx({ id: '/k2' }))?.sourceKey).toBe('/k2');

    // h() nested arrays + key + expression indexing & quoted semicolons in bindings
    const nested = h('g', { key: 'nested' }, [null, true, false, [h('rect', { width: 5 }), 'txt']]);
    expect(nested.key).toBe('nested');
    expect(nested.children.length).toBe(2);
    expect(evaluateExpression("name[0] + ['a', 'b'][1] + (null)?.foo", fullCtx)).toBe('Cb');
    const semiEngine = new DirectiveSvgShapeEngine();
    const semiTree = semiEngine
      .compile({ kind: 'svg-markup', markup: `<svg><rect data-gme-attr="data-v: 'a;b'; data-n: (1 + 2)" /></svg>` })
      .render(fullCtx);
    expect(findElement(semiTree, (e) => e.tag === 'rect')?.attrs['data-v']).toBe('a;b');

    expect(createDefaultShapeResolver().resolveSync(fullCtx, { ...noteNode, svgTemplate: PRESET_META_CARD })?.sourceKey).toBe(
      PRESET_META_CARD,
    );
  });

  it('keys inline markup on its full content: same-length edits past the prefix get new keys and re-render', () => {
    // Regression: keys used length + the first 48/64 chars, so an inline value edit that kept the
    // label length (1040.0 -> 1050.0) hit the stale compiled template and never redrew.
    const pad = 'x'.repeat(80);
    const markupA = `<svg viewBox="0 0 100 60" width="100" height="60" data-pad="${pad}"><text>mass = 1040.0</text></svg>`;
    const markupB = `<svg viewBox="0 0 100 60" width="100" height="60" data-pad="${pad}"><text>mass = 1050.0</text></svg>`;
    expect(markupA.length).toBe(markupB.length);
    expect(markupA.slice(0, 64)).toBe(markupB.slice(0, 64));

    expect(markupKey('svg', markupA)).not.toBe(markupKey('svg', markupB));
    expect(markupKey('svg', markupA)).toBe(markupKey('svg', `${markupA}`));

    const nodeA: SceneNode = {
      id: '/ibd/attr', name: 'mass', displayName: 'mass', x: 0, y: 0, w: 100, h: 60, svgTemplate: markupA, ports: [],
    };
    const nodeB: SceneNode = { ...nodeA, svgTemplate: markupB };
    const ctxA = createNodeRenderContextFromSceneNode(nodeA);
    const ctxB = createNodeRenderContextFromSceneNode(nodeB);

    const provider = new ModelRegistryShapeProvider();
    const srcA = provider.resolveSync(ctxA, nodeA);
    const srcB = provider.resolveSync(ctxB, nodeB);
    expect(srcA?.kind).toBe('svg-markup');
    expect(srcA && 'key' in srcA ? srcA.key : undefined).not.toBe(srcB && 'key' in srcB ? srcB.key : undefined);

    const resolver = createDefaultShapeResolver({ mode: 'model-first' });
    const resA = resolver.resolveSync(ctxA, nodeA)!;
    expect(textContent(resA.template.render(ctxA))).toBe('mass = 1040.0');
    const resB = resolver.resolveSync(ctxB, nodeB)!;
    expect(resB.sourceKey).not.toBe(resA.sourceKey);
    expect(textContent(resB.template.render(ctxB))).toBe('mass = 1050.0');

    // Without an explicit key the engine's own fallback key also covers the full markup.
    const engine = new DirectiveSvgShapeEngine();
    expect(engine.compile({ kind: 'svg-markup', markup: markupA }).sourceKey).not.toBe(
      engine.compile({ kind: 'svg-markup', markup: markupB }).sourceKey,
    );
  });
});

describe('@webgme-viz/svg-shapes: Headless Print-Ready SVG Export', () => {
  it('exports tightly framed standalone SVGs with markers, ports, overflow badges, print styles, and Bezier/orthogonal edges', () => {
    const emptySvg = exportSceneToSvg([], [], {
      fitContent: false,
      background: 'none',
      embedPrintStyles: false,
    });
    expect(emptySvg).toContain('viewBox="0 0 400 300"');
    expect(emptySvg).not.toContain('@media print');

    const nodes: SceneNode[] = [
      {
        id: '/n1',
        name: 'Source',
        displayName: 'Source',
        x: 100,
        y: 80,
        w: 120,
        h: 60,
        rotation: 90,
        svgTemplate:
          '<svg viewBox="0 0 120 60" width="120" height="60"><rect x="0" y="0" width="120" height="60"/><g data-gme-port="clk" data-gme-port-anchor="0,30" data-gme-port-dir="W"><text data-gme-port-label>CLK</text></g></svg>',
        ports: [
          {
            id: '/n1/clk',
            ownerNodeId: '/n1',
            name: 'CLK',
            localX: 0,
            localY: 30,
            angleDeg: 180,
            sideMask: SideMask.W,
            kind: 'fixed',
            slotOrAreaId: 'clk',
          },
          {
            id: '/n1/out',
            ownerNodeId: '/n1',
            name: 'out',
            localX: 120,
            localY: 30,
            angleDeg: 0,
            sideMask: SideMask.E,
            kind: 'dynamic',
          },
          {
            id: '/n1/top',
            ownerNodeId: '/n1',
            name: 'top',
            localX: 60,
            localY: 0,
            angleDeg: 270,
            sideMask: SideMask.N,
            kind: 'dynamic',
            unused: true,
          },
        ],
        data: {
          portOverflowBadges: [{ areaId: 'outputs', count: 3, anchor: { x: 120, y: 55 } }],
        },
      },
      {
        id: '/n2',
        name: 'Sink',
        displayName: 'Sink',
        x: 320,
        y: 80,
        w: 120,
        h: 60,
        ports: [],
      },
    ];

    const out = exportSceneToSvg(
      nodes,
      [
        {
          id: '/e1',
          kind: 'signal',
          src: { nodeId: '/n1', portId: '/n1/out' },
          dst: { nodeId: '/n2' },
          style: {
            color: '#2563eb',
            width: 2,
            startMarker: 'diamond-filled',
            endMarker: 'arrow-classic',
            lineType: 'bezier',
          },
          routedPoints: [
            { x: 220, y: 110 },
            { x: 250, y: 110 },
            { x: 290, y: 110 },
            { x: 320, y: 110 },
          ],
          labels: { name: 'bus', dstText: '1..*' },
        },
        {
          id: '/e2',
          kind: 'fallback',
          src: { nodeId: '/n1' },
          dst: { nodeId: '/n2' },
          waypoints: [{ x: 260, y: 40 }],
        },
        {
          id: '/e_missing',
          kind: 'bad',
          src: { nodeId: '/missing' },
          dst: { nodeId: '/n2' },
        },
      ],
      { title: 'System Architecture', padding: 20 },
    );

    expect(out).toContain('<title>System Architecture</title>');
    expect(out).toContain('@media print');
    expect(out).toContain('marker-end="url(#marker-arrow-classic)"');
    expect(out).toContain('marker-start="url(#marker-diamond-filled)"');
    expect(out).toContain(' C 250 110, 290 110, 320 110');
    expect(out).toContain('L 260 40');
    expect(out).toContain('+3');
    expect(out).toContain('bus');
    expect(out).toContain('1..*');
    expect(out).toContain('rotate(90 60 30)');
  });

  it('renders labelPlacement="above" boundary ports above square pins on N/E/S/W sides', () => {
    const out = exportSceneToSvg(
      [
        {
          id: 'frame:sys',
          name: 'Sys',
          displayName: 'Sys',
          x: 20,
          y: 20,
          w: 320,
          h: 220,
          data: { isDiagramFrame: true },
          ports: [
            {
              id: 'pW',
              ownerNodeId: 'frame:sys',
              name: 'powerIn',
              displayName: 'powerIn',
              labelPlacement: 'above',
              localX: 0,
              localY: 110,
              angleDeg: 0,
              sideMask: SideMask.E,
              kind: 'fixed',
              data: { frameSide: 'W', shape: 'square' },
            },
            {
              id: 'pE',
              ownerNodeId: 'frame:sys',
              name: 'videoOut',
              displayName: 'videoOut',
              labelPlacement: 'above',
              localX: 320,
              localY: 110,
              angleDeg: 180,
              sideMask: SideMask.W,
              kind: 'fixed',
              data: { frameSide: 'E', shape: 'square' },
            },
            {
              id: 'pS',
              ownerNodeId: 'frame:sys',
              name: 'telemetry',
              displayName: 'telemetry',
              labelPlacement: 'above',
              localX: 160,
              localY: 220,
              angleDeg: 270,
              sideMask: SideMask.N,
              kind: 'fixed',
              data: { frameSide: 'S', shape: 'square' },
            },
          ],
        },
      ],
      [],
    );

    expect(out).toContain('class="port-label"');
    expect(out).toContain('x="6" y="-9" text-anchor="start"');
    expect(out).toContain('>powerIn<');
    expect(out).toContain('x="-6" y="-9" text-anchor="end"');
    expect(out).toContain('>videoOut<');
    expect(out).toContain('x="0" y="-10" text-anchor="middle"');
    expect(out).toContain('>telemetry<');
  });

  it('places labels cleanly outside West/East action pins (labelPlacement: "outside")', () => {
    const out = exportSceneToSvg(
      [
        {
          id: 'act:preflight',
          name: 'preflight',
          x: 60,
          y: 40,
          w: 160,
          h: 56,
          ports: [
            {
              id: 'pIn',
              ownerNodeId: 'act:preflight',
              name: 'plan',
              displayName: 'plan',
              labelPlacement: 'outside',
              localX: 0,
              localY: 28,
              angleDeg: 180,
              sideMask: SideMask.W,
              kind: 'fixed',
            },
            {
              id: 'pOut',
              ownerNodeId: 'act:preflight',
              name: 'health',
              displayName: 'health',
              labelPlacement: 'outside',
              localX: 160,
              localY: 28,
              angleDeg: 0,
              sideMask: SideMask.E,
              kind: 'fixed',
            },
          ],
        },
      ],
      [],
    );

    expect(out).toContain('x="-7" y="-6" text-anchor="end"');
    expect(out).toContain('>plan<');
    expect(out).toContain('x="7" y="-6" text-anchor="start"');
    expect(out).toContain('>health<');
  });
});


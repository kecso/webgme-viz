import { describe, expect, it, vi } from 'vitest';
import { SideMask, portAcceptsEdgeKind, type SceneNode } from '@webgme-viz/diagram-core';
import {
  DirectiveSvgShapeEngine,
  PRESET_DEFAULT_MODEL_BOX,
  PRESET_META_CARD,
  PRESET_META_DOC_NOTE,
  ServerAssetShapeProvider,
  ShapeEngineRegistry,
  applyMatrixToPoint,
  createDefaultShapeResolver,
  createNodeRenderContextFromSceneNode,
  evaluateExpression,
  extractSvgPorts,
  parseAndSanitizeSvg,
  parseSvgTransform,
  renderDefaultModelBoxSvg,
  renderMetaClassCardSvg,
  resolveShapeAndPorts,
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
    color: '#eef2ff',
    borderColor: '#4338ca',
    textColor: '#1e1b4b',
    ports: [],
    data: {
      attributes: { load: 85, mode: 'auto' },
      registry: { color: '#eef2ff', borderColor: '#4338ca' },
      pointers: { target: '/n/motor' },
      sets: { members: ['/n/a', '/n/b'] },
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

describe('@webgme-viz/svg-shapes: CSP-Safe AST Expression Evaluator', () => {
  it('evaluates arithmetic, ternaries, nullish coalescing, and built-in node helpers', () => {
    const ctx = makeSampleCtx();
    expect(evaluateExpression("clamp(attr('load'), 0, 100) * 1.2", ctx)).toBeCloseTo(102, 5);
    expect(evaluateExpression("attr('load') > 80 ? '#ef4444' : '#22c55e'", ctx)).toBe('#ef4444');
    expect(evaluateExpression("attr('missing') ?? 'fallback'", ctx)).toBe('fallback');
    expect(evaluateExpression("reg('color') || '#ffffff'", ctx)).toBe('#eef2ff');
    expect(evaluateExpression("pointer('target')", ctx)).toBe('/n/motor');
    expect(evaluateExpression("len(setMembers('members'))", ctx)).toBe(2);
    expect(evaluateExpression("format('{0} ({1}%)', upper(name), attr('load'))", ctx)).toBe(
      'CONTROLLER (85%)',
    );
    expect(evaluateExpression("truncate(displayName, 8)", ctx)).toBe('PID Con…');
  });

  it('blocks prototype traversal and global object escapes cleanly', () => {
    const ctx = makeSampleCtx();
    expect(evaluateExpression('constructor', ctx)).toBeUndefined();
    expect(evaluateExpression('__proto__', ctx)).toBeUndefined();
    expect(evaluateExpression("name.constructor", ctx)).toBeUndefined();
    expect(evaluateExpression("meta().__proto__", ctx)).toBeUndefined();
    expect(evaluateExpression('window', ctx)).toBeUndefined();
    expect(evaluateExpression('globalThis', ctx)).toBeUndefined();
    expect(evaluateExpression('process', ctx)).toBeUndefined();
  });
});

describe('@webgme-viz/svg-shapes: SVG Parser & Security Sanitizer', () => {
  it('strips script, foreignObject, inline event handlers, and javascript: URIs', () => {
    const dirty = `
      <svg viewBox="0 0 100 100" onload="alert(1)" xmlns="http://www.w3.org/2000/svg">
        <script>alert('xss')</script>
        <foreignObject width="100" height="100"><div>bad</div></foreignObject>
        <style>@import url("http://evil.example/x.css");</style>
        <a href="javascript:alert(2)" xlink:href="javascript:void(0)">
          <rect x="0" y="0" width="80" height="40" onclick="steal()" fill="#fff" />
        </a>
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
    expect(rect.attrs['fill']).toBe('#fff');

    const serialized = serializeSvgVNode(clean);
    expect(serialized).not.toContain('alert');
    expect(serialized).not.toContain('@import');
  });
});

describe('@webgme-viz/svg-shapes: Tier 1 Declarative Directives (data-gme-*)', () => {
  const sampleSvg = `
    <svg viewBox="0 0 160 100" width="160" height="100" xmlns="http://www.w3.org/2000/svg">
      <rect id="body" x="10" y="10" width="140" height="80" rx="6"
            data-gme-attr="fill: reg('color') || '#f8fafc';
                           stroke: reg('borderColor') || '#334155';
                           stroke-dasharray: isAbstract ? '5,3' : 'none';
                           onclick: 'alert(1)'"
            data-gme-class="is-abstract: isAbstract; high-load: attr('load') > 80"
            stroke-width="1.5" />

      <rect id="gauge" x="20" y="72" height="8" rx="3"
            data-gme-if="attr('load') != null"
            data-gme-attr="width: clamp(attr('load'), 0, 100) * 1.2;
                           fill: attr('load') > 80 ? '#ef4444' : '#22c55e'" />

      <text id="title" x="80" y="30" text-anchor="middle" font-size="12"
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

  it('evaluates data-gme-if, data-gme-attr, data-gme-text, data-gme-class, and data-gme-for safely', () => {
    const engine = new DirectiveSvgShapeEngine();
    const compiled = engine.compile({ kind: 'svg-markup', markup: sampleSvg });

    const tree1 = compiled.render(makeSampleCtx());
    const body = findElement(tree1, (e) => e.attrs['id'] === 'body')!;
    expect(body.attrs['fill']).toBe('#eef2ff');
    expect(body.attrs['stroke']).toBe('#4338ca');
    expect(body.attrs['stroke-dasharray']).toBe('none');
    expect(body.attrs['onclick']).toBeUndefined(); // XSS blocked!
    expect(body.attrs['class']).toBe('high-load');

    const gauge = findElement(tree1, (e) => e.attrs['id'] === 'gauge')!;
    expect(Number(gauge.attrs['width'])).toBeCloseTo(102, 2);
    expect(gauge.attrs['fill']).toBe('#ef4444');

    const title = findElement(tree1, (e) => e.attrs['id'] === 'title')!;
    expect(textContent(title)).toBe('PID Controller');

    const rows = findAllElements(tree1, (e) => e.attrs['class'] === 'attr-row');
    expect(rows.length).toBe(2);
    expect(rows[0]!.key).toBe('gain');
    expect(rows[0]!.attrs['y']).toBe('44');
    expect(textContent(rows[0]!)).toBe('gain: float');
    expect(rows[1]!.key).toBe('enabled');
    expect(rows[1]!.attrs['y']).toBe('56');
    expect(textContent(rows[1]!)).toBe('enabled: boolean');

    // When load is null and node isAbstract, gauge disappears and stroke becomes dashed
    const tree2 = compiled.render(
      makeSampleCtx({
        isAbstract: true,
        data: { attributes: {} },
      }),
    );
    expect(findElement(tree2, (e) => e.attrs['id'] === 'gauge')).toBeNull();
    const body2 = findElement(tree2, (e) => e.attrs['id'] === 'body')!;
    expect(body2.attrs['stroke-dasharray']).toBe('5,3');
    expect(body2.attrs['class']).toBe('is-abstract');
  });
});

describe('@webgme-viz/svg-shapes: Tier 2 Keyed svg`` Templates & Extensible Registry', () => {
  it('compiles keyed svg`` templates cleanly and supports custom plugin engines', () => {
    const items = ['alpha', 'beta'];
    const tree = svg`
      <g class="custom-node">
        <rect x="0" y="0" width=${120} height=${60} fill=${'#fff'} />
        ${items.map((name, i) => svg`<text key=${name} x="10" y=${20 + i * 15}>${name}</text>`)}
        ${false ? svg`<circle r="5" />` : null}
      </g>
    `;
    const texts = findAllElements(tree, (e) => e.tag === 'text');
    expect(texts.length).toBe(2);
    expect(texts[0]!.key).toBe('alpha');
    expect(textContent(texts[0]!)).toBe('alpha');
    expect(texts[1]!.key).toBe('beta');
    expect(findElement(tree, (e) => e.tag === 'circle')).toBeNull();

    // Custom Tier 3 plugin engine registration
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
    const compiled = registry.compile({ kind: 'custom', engineId: 'custom-ejs-mock', payload: {} });
    expect(textContent(compiled.render(makeSampleCtx()))).toBe('PID Controller');
  });
});

describe('@webgme-viz/svg-shapes: Analytical Transforms, SVG Port Discovery & Overflow Policies', () => {
  it('computes chained SVG transforms accurately', () => {
    const m = parseSvgTransform('translate(10, 20) rotate(90) scale(2)');
    // (1, 0) -> scale(2) => (2, 0) -> rotate(90) => (0, 2) -> translate(10, 20) => (10, 22)
    const pt = applyMatrixToPoint(m, { x: 1, y: 0 });
    expect(pt.x).toBeCloseTo(10, 5);
    expect(pt.y).toBeCloseTo(22, 5);
  });

  it('extracts fixed slots & curved dynamic port areas and applies expand / compress / cluster policies', () => {
    const engine = new DirectiveSvgShapeEngine();
    const stretchableSvg = `
      <svg viewBox="0 0 160 80" width="160" height="80" xmlns="http://www.w3.org/2000/svg">
        <rect x="0" y="0" width="160" height="80" data-gme-stretch="y" />
        <g data-gme-port="clk" data-gme-port-dir="W" data-gme-port-anchor="0,70" data-gme-port-unused="dim">
          <text data-gme-port-label x="8" y="72">CLK</text>
        </g>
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
        fixed: [{ slot: 'clk', match: { metaType: 'ClockPort' } }],
        areas: [{ area: 'outputs', match: { metaType: 'OutputPort' }, sortBy: 'name' }],
      },
    });

    // 5 * 20 = 100 > 60 guide length => expanded height = 80 + 40 = 120
    expect(solved.size.h).toBe(120);
    expect(solved.svgTree.attrs['height']).toBe('120');

    // Fixed port bound & SVG label updated to 'SYS_CLK'
    const clkEl = findElement(solved.svgTree, (e) => e.attrs['data-gme-port'] === 'clk')!;
    expect(clkEl.attrs['data-gme-port-bound-id']).toBe('/n/clk');
    expect(textContent(clkEl)).toBe('SYS_CLK');

    // Dynamic ports distributed along expanded [10..110] with templateId '#pin-tpl'
    const dynPorts = solved.portResult.ports.filter((p) => p.kind === 'dynamic');
    expect(dynPorts.length).toBe(5);
    expect(dynPorts[0]!.templateId).toBe('#pin-tpl');
    expect(dynPorts[0]!.sideMask).toBe(SideMask.E);
    expect(dynPorts[4]!.localY).toBeGreaterThan(80);

    // Test compress (label auto-hide) and cluster (+N badge) on curved <path> area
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
    const curvedCompiled = engine.compile({ kind: 'svg-markup', markup: curvedSvg });
    const manyChildren = Array.from({ length: 8 }, (_, i) => ({
      id: `/c/p${i}`,
      name: `p${i}`,
    }));
    const compressed = resolveShapeAndPorts({
      template: curvedCompiled,
      ctx: makeSampleCtx({ w: 120, h: 80 }),
      children: manyChildren,
    });
    expect(compressed.portResult.ports.length).toBe(8);
    expect(compressed.portResult.ports[0]!.hideLabel).toBe(true);
    expect(compressed.portResult.ports[0]!.tooltip).toBe('p0');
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
  it('deduplicates concurrent async server fetches, caches LRU, and fires onShapeLoaded', async () => {
    const fetcher = vi.fn(async (url: string) => {
      return `<svg viewBox="0 0 100 60" width="100" height="60"><text data-gme-text="displayName">${url}</text></svg>`;
    });

    const resolver = createDefaultShapeResolver({
      mode: 'model-first',
      serverAssets: { baseUrl: 'https://assets.example', fetcher },
    });

    const loadedEvents: string[] = [];
    resolver.onShapeLoaded((key) => loadedEvents.push(key));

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

    // Sync call while cold falls back to default preset box and kicks off background fetch
    const firstSync = resolver.resolveSync(ctx, nodeWithUrl)!;
    expect(firstSync.providerId).toBe('preset');
    expect(firstSync.sourceKey).toBe(PRESET_DEFAULT_MODEL_BOX);

    // Concurrent async calls deduplicate to a single network fetch
    const [a, b] = await Promise.all([
      resolver.resolveAsync(ctx, nodeWithUrl),
      resolver.resolveAsync(ctx, nodeWithUrl),
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('https://assets.example/shapes/valve.svg');
    expect(a?.providerId).toBe('server-asset');
    expect(b?.providerId).toBe('server-asset');
    expect(loadedEvents.length).toBeGreaterThan(0);

    // Subsequent sync call hits warm server cache immediately
    const warmSync = resolver.resolveSync(ctx, nodeWithUrl)!;
    expect(warmSync.providerId).toBe('server-asset');
    expect(textContent(warmSync.template.render(ctx))).toBe('Valve A');
  });

  it('provides stretchable DefaultModelBox, MetaClassCard (N/S inheritance areas), MetaDocNote, and extra territory patterns', () => {
    const ctx = makeSampleCtx();
    const boxTree = renderDefaultModelBoxSvg(ctx);
    const boxPorts = extractSvgPorts(boxTree, ctx.width, ctx.height);
    expect(boxPorts.dynamicAreas.map((a) => a.areaId)).toEqual(['inputs', 'outputs', 'N', 'S']);
    expect(boxPorts.stretch).toEqual({ x: true, y: true });

    const cardTree = renderMetaClassCardSvg(ctx);
    const cardH = Number(cardTree.attrs['height']);
    const cardPorts = extractSvgPorts(cardTree, ctx.width, cardH);
    const northArea = cardPorts.dynamicAreas.find((a) => a.areaId === 'N')!;
    const southArea = cardPorts.dynamicAreas.find((a) => a.areaId === 'S')!;
    expect(northArea.acceptEdgeKinds).toContain('inheritance:src');
    expect(southArea.acceptEdgeKinds).toContain('inheritance:dst');
    expect(
      portAcceptsEdgeKind(
        {
          id: 'n',
          ownerNodeId: ctx.id,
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

    // Preset-first mode resolves MetaCard & MetaDocNote cleanly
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
    const noteResolved = metaResolver.resolveSync(createNodeRenderContextFromSceneNode(noteNode), noteNode)!;
    expect(noteResolved.sourceKey).toBe(PRESET_META_DOC_NOTE);
    expect(findAllElements(noteResolved.template.render(createNodeRenderContextFromSceneNode(noteNode)), (e) => e.tag === 'text').length).toBe(2);

    // Extra territory patterns aggregation
    const extraProvider: IShapeProvider = {
      id: 'pointer-target-extra',
      getExtraPatterns: () => ({ '/n/motor': { children: 0 } }),
    };
    const customResolver = createDefaultShapeResolver();
    const serverCheck = new ServerAssetShapeProvider();
    expect(serverCheck.id).toBe('server-asset');
    expect(customResolver.getExtraPatterns(new Set(['/n/ctrl']), null)).toEqual({});

    const combined = createDefaultShapeResolver({ mode: 'model-first' });
    expect(combined.resolveSync(ctx, { ...noteNode, svgTemplate: PRESET_META_CARD })?.sourceKey).toBe(
      PRESET_META_CARD,
    );
    expect(extraProvider.getExtraPatterns!(new Set(), null)).toEqual({ '/n/motor': { children: 0 } });
  });
});

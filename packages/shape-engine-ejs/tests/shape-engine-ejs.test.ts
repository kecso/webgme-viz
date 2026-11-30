import { describe, expect, it, vi } from 'vitest';
import type { SceneNode } from '@webgme-viz/diagram-core';
import {
  createDefaultShapeResolver,
  createNodeRenderContextFromSceneNode,
  serializeSvgVNode,
} from '@webgme-viz/svg-shapes';
import {
  LegacyEjsShapeEngine,
  compileMinimalEjs,
  registerLegacyEjsEngine,
} from '../src/index.js';

function makeNode(svgTemplate?: string): SceneNode {
  return {
    id: '/n/valve',
    name: 'Valve',
    displayName: 'Valve <A & B>',
    x: 0,
    y: 0,
    w: 140,
    h: 80,
    color: '#dbeafe',
    svgTemplate,
    ports: [],
    data: {
      attributes: { open: true, pressure: 42 },
      registry: { color: '#dbeafe' },
      pointers: { next: '/n/pump' },
      sets: { group: ['/n/a'] },
    },
  };
}

describe('@webgme-viz/shape-engine-ejs: Legacy EJS Opt-In Plugin', () => {
  it('compiles <% code %>, <%= escaped %>, <%- raw %>, and <%# comments %> and sanitizes rendered SVG', () => {
    const template = `
      <svg viewBox="0 0 140 80" width="140" height="80" xmlns="http://www.w3.org/2000/svg">
        <%# legacy comment ignored %>
        <rect x="0" y="0" width="<%= width %>" height="<%= height %>" fill="<%= reg('color') %>" onclick="alert(1)" />
        <% if (attr('open')) { %>
          <circle cx="20" cy="20" r="6" fill="#22c55e" />
        <% } %>
        <text x="70" y="45"><%= displayName %></text>
        <text x="70" y="65"><%- '<tspan>' + attr('pressure') + ' psi</tspan>' %></text>
        <script>evil()</script>
      </svg>
    `;

    const resolver = createDefaultShapeResolver({ mode: 'model-first' });
    const engine = registerLegacyEjsEngine(resolver);
    expect(engine.id).toBe('gme-ejs-legacy');

    const node = makeNode(template);
    const ctx = createNodeRenderContextFromSceneNode(node);

    const resolved = resolver.resolveSync(ctx, node)!;
    expect(resolved.template.engineId).toBe('gme-ejs-legacy');

    const rendered = resolved.template.render(ctx);
    const serialized = serializeSvgVNode(rendered);

    expect(serialized).toContain('fill="#dbeafe"');
    expect(serialized).toContain('fill="#22c55e"');
    expect(serialized).toContain('Valve &lt;A &amp; B&gt;');
    expect(serialized).toContain('42 psi');
    // Mandatory SVG sanitization strips script & onclick even from EJS output!
    expect(serialized).not.toContain('<script');
    expect(serialized).not.toContain('onclick');

    // Non-EJS SVG still routes cleanly to Tier 1 DirectiveSvgShapeEngine
    const tier1Node = makeNode('<svg viewBox="0 0 100 50"><text data-gme-text="name">X</text></svg>');
    const tier1Resolved = resolver.resolveSync(createNodeRenderContextFromSceneNode(tier1Node), tier1Node)!;
    expect(tier1Resolved.template.engineId).toBe('gme-directives');
  });

  it('supports explicit custom source, custom compiler hook, context helpers, and error handling', () => {
    const customCompiler = vi.fn((tpl: string) => compileMinimalEjs(tpl));
    const engine = new LegacyEjsShapeEngine({ compiler: customCompiler });

    expect(engine.canCompile({ kind: 'svg-markup', markup: '<svg/>' })).toBe(false);
    expect(engine.canCompile({ kind: 'custom', engineId: 'gme-ejs-legacy', payload: '<svg/>' })).toBe(true);
    expect(() => engine.compile({ kind: 'preset', presetId: 'x' })).toThrow();

    const compiled = engine.compile({
      kind: 'custom',
      engineId: 'gme-ejs-legacy',
      key: 'custom:1',
      payload:
        '<svg><text><%= pointer("next") %>|<%= setMembers("group").length %>|<%= children().length %>|<%= ports().length %>|<%= meta().attributes.length %></text><%- null %></svg>',
    });
    expect(customCompiler).toHaveBeenCalledTimes(1);

    const ctx = createNodeRenderContextFromSceneNode(makeNode());
    const xml = serializeSvgVNode(compiled.render(ctx));
    expect(xml).toContain('/n/pump|1|0|0|0');

    // Invalid SVG output throws cleanly
    const broken = engine.compile({ kind: 'svg-markup', markup: '<%= "not svg" %>' });
    expect(() => broken.render(ctx)).toThrow('invalid SVG markup');
  });
});

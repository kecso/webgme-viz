import { describe, expect, it } from 'vitest';
import { createDefaultShapeResolver, serializeSvgVNode, type SvgElementNode } from '@webgme-viz/svg-shapes';
import type { GmeClientLike, GmeNodeLike, PartBrowserItem } from '@webgme-viz/visualizer';
import {
  DEFAULT_PREVIEW_NODE_SIZE,
  buildPreviewSceneNode,
  getDefaultPreviewResolver,
  getPreviewSize,
  renderPartPreviewTree,
  resolvePartBrowserItems,
  resolvePreviewShapeResolver,
} from '../src/index.js';

const item = (extra: Partial<PartBrowserItem> = {}): PartBrowserItem => ({ id: '/p/Gain', name: 'Gain', ...extra });
const markup = (tree: SvgElementNode | null): string => (tree ? serializeSvgVNode(tree) : '');

describe('@webgme-viz/part-browser: SVG previews', () => {
  it('draws a part with the default model box (name, color, abstract and connection styling)', () => {
    const tree = renderPartPreviewTree(item({ color: '#dcfce7', borderColor: '#14532d' }));
    const svg = markup(tree);
    expect(svg).toContain('gme-default-box');
    expect(svg).toContain('Gain');
    expect(svg).toContain('#dcfce7');
    expect(svg).toContain('#14532d');
    expect(svg).toContain(`viewBox="0 0 ${DEFAULT_PREVIEW_NODE_SIZE.w} ${DEFAULT_PREVIEW_NODE_SIZE.h}"`);

    expect(markup(renderPartPreviewTree(item({ isAbstract: true })))).toContain('5,3');
    expect(markup(renderPartPreviewTree(item({ isConnection: true, name: 'Wire' })))).toContain('Connection');
  });

  it("uses the part's own SVGIcon (inline markup) and falls back to the box for presets it does not know", () => {
    const icon = '<svg width="30" height="20" xmlns="http://www.w3.org/2000/svg"><circle id="mine" cx="10" cy="10" r="8"/></svg>';
    const tree = renderPartPreviewTree(item({ svgIcon: icon }));
    expect(markup(tree)).toContain('id="mine"');

    expect(markup(renderPartPreviewTree(item({ svgIcon: 'preset:unknown' })))).toContain('gme-default-box');
    expect(markup(renderPartPreviewTree(item({ svgIcon: 'preset:meta-card' })))).not.toContain('gme-default-box');
  });

  it('hides the unused fixed port slots of a custom shape', () => {
    const icon =
      '<svg width="60" height="30" xmlns="http://www.w3.org/2000/svg"><rect width="60" height="30"/><circle data-gme-port="in" cx="0" cy="15" r="3" id="slot"/></svg>';
    const svg = markup(renderPartPreviewTree(item({ svgIcon: icon })));
    expect(svg).toContain('id="slot"');
    expect(svg).toMatch(/visibility="hidden"|display="none"/);
  });

  it('lets the integrator take over: renderPreview markup is sanitized, null falls through', () => {
    const custom = renderPartPreviewTree(
      item(),
      { renderPreview: () => '<svg width="10" height="10" xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect id="r" width="10" height="10"/></svg>' },
    );
    expect(markup(custom)).toContain('id="r"');
    expect(markup(custom)).not.toContain('script');

    expect(markup(renderPartPreviewTree(item(), { renderPreview: () => null }))).toContain('gme-default-box');
    expect(markup(renderPartPreviewTree(item(), { renderPreview: () => 'not svg at all' }))).toContain('gme-default-box');
  });

  it('honors previewNodeSize and a custom shape resolver', () => {
    const tree = renderPartPreviewTree(item(), { previewNodeSize: { w: 200, h: 100 } })!;
    expect(getPreviewSize(tree)).toEqual({ w: 200, h: 100 });

    const resolver = createDefaultShapeResolver({
      mode: 'model-first',
      extraPresets: {
        'preset:dsml': {
          kind: 'svg-markup',
          markup: '<svg width="50" height="50" xmlns="http://www.w3.org/2000/svg"><ellipse id="dsml" cx="25" cy="25" rx="20" ry="10"/></svg>',
        },
      },
    });
    const fromDsml = renderPartPreviewTree(item({ svgIcon: 'preset:dsml' }), { shapeResolver: resolver });
    expect(markup(fromDsml)).toContain('id="dsml"');
    expect(resolvePreviewShapeResolver({ shapeResolver: resolver })).toBe(resolver);
    expect(resolvePreviewShapeResolver({})).toBe(getDefaultPreviewResolver());
  });

  it('returns null instead of throwing when the resolver fails', () => {
    const broken = { resolveSync: () => { throw new Error('boom'); } };
    expect(renderPartPreviewTree(item(), { shapeResolver: broken as never })).toBeNull();
  });

  it('measures a rendered tree from width/height, viewBox or the fallback', () => {
    const el = (attrs: Record<string, string>): SvgElementNode => ({ kind: 'element', tag: 'svg', attrs, children: [] });
    expect(getPreviewSize(el({ width: '30', height: '20' }))).toEqual({ w: 30, h: 20 });
    expect(getPreviewSize(el({ viewBox: '0 0 80 40' }))).toEqual({ w: 80, h: 40 });
    expect(getPreviewSize(el({}), { w: 9, h: 8 })).toEqual({ w: 9, h: 8 });
  });

  it('builds a scene node that mirrors the part', () => {
    const node = buildPreviewSceneNode(item({ svgIcon: 'preset:x', namespace: 'Lib', textColor: '#111' }), { w: 10, h: 20 });
    expect(node).toMatchObject({ id: '/p/Gain', w: 10, h: 20, svgTemplate: 'preset:x', textColor: '#111', ports: [] });
    expect(node.data).toEqual({ libraryNamespace: 'Lib' });
  });

  it('resolvePartBrowserItems carries SVGIcon and text color of the meta type', () => {
    const meta = {
      getId: () => '/m/Gain',
      getAttribute: () => 'Gain',
      getRegistry: (k: string) => ({ SVGIcon: '<svg/>', textColor: '#222', color: '#eee' })[k],
      getChildrenIds: () => [],
    } as unknown as GmeNodeLike;
    const client = {
      getNode: () => meta,
      getAllMetaNodes: () => [meta],
    } as unknown as GmeClientLike;
    const [gain] = resolvePartBrowserItems(client, { activeObjectId: null, activeTabId: null });
    expect(gain).toMatchObject({ svgIcon: '<svg/>', textColor: '#222', color: '#eee' });
    const blank = { ...meta, getRegistry: () => '   ' } as unknown as GmeNodeLike;
    const [empty] = resolvePartBrowserItems(
      { getNode: () => blank, getAllMetaNodes: () => [blank] } as unknown as GmeClientLike,
      { activeObjectId: null, activeTabId: null },
    );
    expect(empty!.svgIcon).toBeUndefined();
  });
});

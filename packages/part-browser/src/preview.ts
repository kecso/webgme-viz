import type { SceneNode, ScenePort } from '@webgme-viz/diagram-core';
import {
  applyFixedPortsToSvgTree,
  createDefaultShapeResolver,
  createNodeRenderContextFromSceneNode,
  extractSvgPorts,
  parseAndSanitizeSvg,
  renderDefaultModelBoxSvg,
  resolveShapeAndPorts,
  type ShapeResolver,
  type SvgElementNode,
  type SvgVNode,
} from '@webgme-viz/svg-shapes';
import type {
  PartBrowserConfig,
  PartBrowserItem,
  PartPreviewStructure,
} from '@webgme-viz/visualizer';

/** Size a part is rendered at before it is scaled into its thumbnail (matches the editors' default box). */
export const DEFAULT_PREVIEW_NODE_SIZE: { readonly w: number; readonly h: number } = { w: 140, h: 72 };

/** Result of rendering a single part preview (cached by `PartPreviewCache`). */
export interface RenderedPartPreview {
  readonly tree: SvgElementNode;
  readonly size: { readonly w: number; readonly h: number };
  /** Solved prototype ports when `PartPreviewStructure.ports` was provided; empty otherwise. */
  readonly ports: readonly ScenePort[];
}

let defaultResolver: ShapeResolver | null = null;

/** Stock resolver used when neither the config nor the flavor supplies one (`SVGIcon` > asset > default box). */
export function getDefaultPreviewResolver(): ShapeResolver {
  defaultResolver ??= createDefaultShapeResolver({ mode: 'model-first' });
  return defaultResolver;
}

/** The resolver previews are drawn with: `config.shapeResolver`, else the stock model resolver. */
export function resolvePreviewShapeResolver(config: PartBrowserConfig): ShapeResolver {
  return (config.shapeResolver as ShapeResolver | undefined) ?? getDefaultPreviewResolver();
}

/**
 * A scene node standing in for an instance of the part, so the canvas' shape pipeline can draw it.
 * When `structure` is supplied (prototype ports, nested children, or custom data), its children
 * and data are exposed on `node.data` so Tier 1/2/3 dynamic SVG templates can inspect `ctx.children()`.
 */
export function buildPreviewSceneNode(
  item: PartBrowserItem,
  size = DEFAULT_PREVIEW_NODE_SIZE,
  structure?: PartPreviewStructure | null,
): SceneNode {
  const effectiveStructure = structure ?? item.structure ?? null;
  let data: Record<string, unknown> | undefined;
  if (effectiveStructure?.data) {
    data = { ...effectiveStructure.data };
  }
  if (item.namespace) {
    data ??= {};
    if (!('libraryNamespace' in data)) data['libraryNamespace'] = item.namespace;
  }
  if (effectiveStructure?.children && effectiveStructure.children.length > 0) {
    data ??= {};
    data['children'] = [...effectiveStructure.children];
  }

  return {
    id: item.id,
    name: item.name,
    displayName: item.name,
    x: 0,
    y: 0,
    w: size.w,
    h: size.h,
    metaType: item.name,
    isAbstract: item.isAbstract,
    isConnectionType: item.isConnection,
    color: item.color,
    borderColor: item.borderColor,
    textColor: item.textColor,
    svgTemplate: item.svgIcon,
    ports: [],
    data,
  };
}

/** Appends lightweight SVG markers for solved prototype ports that are not already embedded fixed slots. */
function appendNonEmbeddedPortMarkers(
  svgTree: SvgElementNode,
  ports: readonly ScenePort[],
  embeddedSlots: ReadonlySet<string>,
): void {
  const markers: SvgVNode[] = [];
  for (const port of ports) {
    if (port.unused) continue;
    const isEmbedded =
      port.kind === 'fixed' && port.slotOrAreaId !== undefined && embeddedSlots.has(port.slotOrAreaId);
    if (isEmbedded) continue;
    markers.push({
      kind: 'element',
      tag: 'circle',
      attrs: {
        cx: String(port.localX),
        cy: String(port.localY),
        r: '4',
        fill: port.kind === 'fixed' ? '#fef08a' : '#ffffff',
        stroke: '#1f2937',
        'stroke-width': '1.5',
        'data-gme-preview-port': port.id,
      },
      children: [],
    });
  }
  if (markers.length > 0) {
    svgTree.children.push({
      kind: 'element',
      tag: 'g',
      attrs: { class: 'gme-preview-ports' },
      children: markers,
    });
  }
}

/**
 * Renders a part preview (SVG tree, natural size, and any solved prototype ports):
 * `config.renderPreview` first, then the resolver's shape for the part's `SVGIcon` / colors,
 * then the default model box.
 *
 * When `structure.ports` is supplied (via `item.structure` or `config.resolveStructure`),
 * runs `@webgme-viz/svg-shapes`' `resolveShapeAndPorts` pipeline so fixed port slots bind and
 * dynamic prototype ports render cleanly; otherwise hides unused fixed port slots with zero extra work.
 *
 * Returns `null` only when rendering throws (callers fall back to a color swatch).
 */
export function renderPartPreview(
  item: PartBrowserItem,
  config: PartBrowserConfig = {},
  resolver: ShapeResolver = resolvePreviewShapeResolver(config),
  structure?: PartPreviewStructure | null,
): RenderedPartPreview | null {
  try {
    const size = config.previewNodeSize ?? DEFAULT_PREVIEW_NODE_SIZE;
    const effectiveStructure = structure !== undefined ? structure : (item.structure ?? null);

    const custom = config.renderPreview?.(item, effectiveStructure);
    if (custom) {
      const parsed = parseAndSanitizeSvg(custom);
      if (parsed) {
        return { tree: parsed, size: getPreviewSize(parsed, size), ports: [] };
      }
    }

    const node = buildPreviewSceneNode(item, size, effectiveStructure);
    const ctx = createNodeRenderContextFromSceneNode(node);
    const resolved = resolver.resolveSync(ctx, node);

    if (resolved && effectiveStructure?.ports && effectiveStructure.ports.length > 0) {
      const solved = resolveShapeAndPorts({
        template: resolved.template,
        ctx,
        children: [...effectiveStructure.ports],
        rules: effectiveStructure.portLayoutRules,
      });
      const embeddedSlots = new Set(solved.extracted.fixedSlots.map((s) => s.slotId));
      appendNonEmbeddedPortMarkers(solved.svgTree, solved.portResult.ports, embeddedSlots);
      return {
        tree: solved.svgTree,
        size: getPreviewSize(solved.svgTree, solved.size),
        ports: solved.portResult.ports,
      };
    }

    const tree = resolved ? resolved.template.render(ctx) : renderDefaultModelBoxSvg(ctx);

    // No prototype ports supplied: hide unused fixed port slots of custom shapes
    const extracted = extractSvgPorts(tree, node.w, node.h);
    if (extracted.fixedSlots.length > 0) applyFixedPortsToSvgTree(tree, [], extracted.fixedSlots);
    return { tree, size: getPreviewSize(tree, size), ports: [] };
  } catch {
    return null;
  }
}

/**
 * Convenience wrapper returning only the rendered SVG tree (or `null` on failure).
 */
export function renderPartPreviewTree(
  item: PartBrowserItem,
  config: PartBrowserConfig = {},
  resolver: ShapeResolver = resolvePreviewShapeResolver(config),
  structure?: PartPreviewStructure | null,
): SvgElementNode | null {
  return renderPartPreview(item, config, resolver, structure)?.tree ?? null;
}

/** Natural size of a rendered tree (`width`/`height` attributes, else its viewBox, else the node size). */
export function getPreviewSize(
  tree: SvgElementNode,
  fallback: { w: number; h: number } = DEFAULT_PREVIEW_NODE_SIZE,
): { w: number; h: number } {
  const width = Number.parseFloat(tree.attrs['width'] ?? '');
  const height = Number.parseFloat(tree.attrs['height'] ?? '');
  if (width > 0 && height > 0) return { w: width, h: height };
  const box = (tree.attrs['viewBox'] ?? '').split(/[\s,]+/).map(Number);
  if (box.length === 4 && box[2]! > 0 && box[3]! > 0) return { w: box[2]!, h: box[3]! };
  return { ...fallback };
}

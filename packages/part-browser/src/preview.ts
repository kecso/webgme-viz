import type { SceneNode } from '@webgme-viz/diagram-core';
import {
  applyFixedPortsToSvgTree,
  createDefaultShapeResolver,
  createNodeRenderContextFromSceneNode,
  extractSvgPorts,
  parseAndSanitizeSvg,
  renderDefaultModelBoxSvg,
  type ShapeResolver,
  type SvgElementNode,
} from '@webgme-viz/svg-shapes';
import type { PartBrowserConfig, PartBrowserItem } from '@webgme-viz/visualizer';

/** Size a part is rendered at before it is scaled into its thumbnail (matches the editors' default box). */
export const DEFAULT_PREVIEW_NODE_SIZE: { readonly w: number; readonly h: number } = { w: 140, h: 72 };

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

/** A scene node standing in for an instance of the part, so the canvas' shape pipeline can draw it. */
export function buildPreviewSceneNode(item: PartBrowserItem, size = DEFAULT_PREVIEW_NODE_SIZE): SceneNode {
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
    data: item.namespace ? { libraryNamespace: item.namespace } : undefined,
  };
}

/**
 * The SVG of a part, drawn like an instance on the canvas: `config.renderPreview` first, then
 * the resolver's shape for the part's `SVGIcon` / colors, then the default model box.
 * Returns `null` only when even the default rendering fails (callers show a color swatch).
 */
export function renderPartPreviewTree(
  item: PartBrowserItem,
  config: PartBrowserConfig = {},
  resolver: ShapeResolver = resolvePreviewShapeResolver(config),
): SvgElementNode | null {
  try {
    const custom = config.renderPreview?.(item);
    if (custom) {
      const parsed = parseAndSanitizeSvg(custom);
      if (parsed) return parsed;
    }

    const size = config.previewNodeSize ?? DEFAULT_PREVIEW_NODE_SIZE;
    const node = buildPreviewSceneNode(item, size);
    const ctx = createNodeRenderContextFromSceneNode(node);
    const resolved = resolver.resolveSync(ctx, node);
    const tree = resolved ? resolved.template.render(ctx) : renderDefaultModelBoxSvg(ctx);

    // A part has no ports yet: hide the unused fixed port slots of custom shapes
    const extracted = extractSvgPorts(tree, node.w, node.h);
    if (extracted.fixedSlots.length > 0) applyFixedPortsToSvgTree(tree, [], extracted.fixedSlots);
    return tree;
  } catch {
    return null;
  }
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

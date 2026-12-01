import type { Point, SceneNode, ScenePort } from '@webgme-viz/diagram-core';

export interface MetaAttrDesc {
  name: string;
  type: string;
  defaultValue?: unknown;
  enumValues?: string[];
}

export interface NodeMetaInfo {
  attributes: MetaAttrDesc[];
  pointers: string[];
  sets: string[];
  aspects: string[];
  constraints: string[];
}

/**
 * Node-aware render context exposed to both Tier 1 (`data-gme-*` expressions)
 * and Tier 2 (programmable `svg` render functions).
 */
export interface NodeRenderContext {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly metaType: string;
  readonly isAbstract: boolean;
  readonly isConnection: boolean;
  readonly isReplaceable: boolean;
  readonly width: number;
  readonly height: number;
  readonly color?: string;
  readonly borderColor?: string;
  readonly textColor?: string;
  /** Library namespace when the node is a (read-only) library element */
  readonly libraryNamespace?: string;
  attr(name: string): unknown;
  reg(key: string): unknown;
  pointer(name: string): string | null;
  setMembers(name: string): readonly string[];
  children(): readonly NodeRenderContext[];
  ports(): readonly NodeRenderContext[];
  meta(): NodeMetaInfo;
}

export interface SvgTextNode {
  kind: 'text';
  text: string;
}

export interface SvgElementNode {
  kind: 'element';
  tag: string;
  attrs: Record<string, string>;
  children: SvgVNode[];
  key?: string;
}

export type SvgVNode = SvgElementNode | SvgTextNode;

export type ShapeSource =
  | { kind: 'svg-markup'; markup: string; key?: string }
  | { kind: 'render-fn'; render: (ctx: NodeRenderContext) => SvgElementNode; key?: string }
  | { kind: 'preset'; presetId: string }
  | { kind: 'url'; url: string }
  | { kind: 'custom'; engineId: string; payload: unknown; key?: string };

export interface CompiledShapeTemplate {
  readonly engineId: string;
  readonly sourceKey: string;
  render(ctx: NodeRenderContext): SvgElementNode;
}

export interface IShapeTemplateEngine {
  readonly id: string;
  canCompile(source: ShapeSource): boolean;
  compile(source: ShapeSource): CompiledShapeTemplate;
}

export interface ShapeTerritoryRule {
  children: number;
  [key: string]: unknown;
}

export interface IShapeProvider {
  readonly id: string;
  /** Synchronous resolution for inline SVGs, presets, and warm cache hits. */
  resolveSync?(ctx: NodeRenderContext, node?: SceneNode): ShapeSource | null;
  /** Asynchronous resolution (e.g. server SVG fetch with LRU cache). */
  resolveAsync?(ctx: NodeRenderContext, node?: SceneNode): Promise<ShapeSource | null>;
  /** Optional extra WebGME territory patterns required by dynamic SVGs (e.g. pointer targets). */
  getExtraPatterns?(
    nodeIds: ReadonlySet<string>,
    client: unknown,
  ): Record<string, ShapeTerritoryRule>;
}

export interface ResolvedShape {
  readonly sourceKey: string;
  readonly providerId: string;
  readonly template: CompiledShapeTemplate;
}

export interface PortOverflowBadge {
  areaId: string;
  count: number;
  anchor: Point;
}

function createPortContext(port: ScenePort): NodeRenderContext {
  const attrs = (port.data?.['attributes'] as Record<string, unknown> | undefined) ?? {};
  const registry = (port.data?.['registry'] as Record<string, unknown> | undefined) ?? {};
  return {
    id: port.id,
    name: port.name,
    displayName: port.displayName ?? port.name,
    metaType: port.metaType ?? 'Port',
    isAbstract: false,
    isConnection: false,
    isReplaceable: false,
    width: 0,
    height: 0,
    attr: (name) => attrs[name],
    reg: (key) => registry[key],
    pointer: () => null,
    setMembers: () => [],
    children: () => [],
    ports: () => [],
    meta: () => ({ attributes: [], pointers: [], sets: [], aspects: [], constraints: [] }),
  };
}

/**
 * Builds a `NodeRenderContext` directly from a `SceneNode`, extracting any
 * optional `attributes`, `registry`, `pointers`, `sets`, `aspects`, `constraints`,
 * or `children` stored on `node.data`.
 */
export function createNodeRenderContextFromSceneNode(
  node: SceneNode,
  overrides?: { width?: number; height?: number },
): NodeRenderContext {
  const data = node.data ?? {};
  const attrsObj =
    data['attributes'] && !Array.isArray(data['attributes'])
      ? (data['attributes'] as Record<string, unknown>)
      : {};
  const registryObj =
    data['registry'] && typeof data['registry'] === 'object'
      ? (data['registry'] as Record<string, unknown>)
      : {};
  const pointersObj =
    data['pointers'] && typeof data['pointers'] === 'object'
      ? (data['pointers'] as Record<string, string | null>)
      : {};
  const setsObj =
    data['sets'] && typeof data['sets'] === 'object'
      ? (data['sets'] as Record<string, string[]>)
      : {};

  const metaAttrs: MetaAttrDesc[] = Array.isArray(data['attributes'])
    ? (data['attributes'] as MetaAttrDesc[])
    : Array.isArray((data['meta'] as NodeMetaInfo | undefined)?.attributes)
      ? (data['meta'] as NodeMetaInfo).attributes
      : [];

  const metaInfo: NodeMetaInfo = {
    attributes: metaAttrs,
    pointers:
      (data['meta'] as NodeMetaInfo | undefined)?.pointers ??
      (Array.isArray(data['pointers']) ? (data['pointers'] as string[]) : Object.keys(pointersObj)),
    sets:
      (data['meta'] as NodeMetaInfo | undefined)?.sets ??
      (Array.isArray(data['sets']) ? (data['sets'] as string[]) : Object.keys(setsObj)),
    aspects:
      (data['meta'] as NodeMetaInfo | undefined)?.aspects ??
      (Array.isArray(data['aspects']) ? (data['aspects'] as string[]) : []),
    constraints:
      (data['meta'] as NodeMetaInfo | undefined)?.constraints ??
      (Array.isArray(data['constraints']) ? (data['constraints'] as string[]) : []),
  };

  let cachedPorts: readonly NodeRenderContext[] | null = null;
  let cachedChildren: readonly NodeRenderContext[] | null = null;

  return {
    id: node.id,
    name: node.name,
    displayName: node.displayName,
    metaType: node.metaType ?? 'FCO',
    isAbstract: Boolean(node.isAbstract),
    isConnection: Boolean(node.isConnectionType),
    isReplaceable: Boolean(node.isReplaceable),
    width: overrides?.width ?? node.w,
    height: overrides?.height ?? node.h,
    color: node.color,
    borderColor: node.borderColor,
    textColor: node.textColor,
    libraryNamespace:
      typeof data['libraryNamespace'] === 'string' && data['libraryNamespace']
        ? (data['libraryNamespace'] as string)
        : undefined,
    attr(name: string): unknown {
      if (name === 'name' && !(name in attrsObj)) return node.name;
      return attrsObj[name];
    },
    reg(key: string): unknown {
      if (key in registryObj) return registryObj[key];
      if (key === 'color') return node.color;
      if (key === 'borderColor') return node.borderColor;
      if (key === 'textColor') return node.textColor;
      if (key === 'SVGIcon') return node.svgTemplate;
      return undefined;
    },
    pointer(name: string): string | null {
      return pointersObj[name] ?? null;
    },
    setMembers(name: string): readonly string[] {
      return setsObj[name] ?? [];
    },
    children(): readonly NodeRenderContext[] {
      if (!cachedChildren) {
        const rawChildren = Array.isArray(data['children'])
          ? (data['children'] as SceneNode[])
          : [];
        cachedChildren = rawChildren.map((c) => createNodeRenderContextFromSceneNode(c));
      }
      return cachedChildren;
    },
    ports(): readonly NodeRenderContext[] {
      if (!cachedPorts) {
        cachedPorts = node.ports.map((p) => createPortContext(p));
      }
      return cachedPorts;
    },
    meta(): NodeMetaInfo {
      return metaInfo;
    },
  };
}

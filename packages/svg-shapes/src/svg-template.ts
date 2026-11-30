import { isSafeSvgAttribute, parseSvgMarkup } from './svg-xml.js';
import type {
  CompiledShapeTemplate,
  IShapeTemplateEngine,
  NodeRenderContext,
  ShapeSource,
  SvgElementNode,
  SvgVNode,
} from './types.js';

export type SvgChildValue =
  | SvgVNode
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly SvgChildValue[];

/**
 * Direct hyperscript helper for constructing keyed `SvgElementNode` trees.
 */
export function h(
  tag: string,
  attrs?: Record<string, string | number | boolean | null | undefined>,
  ...children: SvgChildValue[]
): SvgElementNode {
  const cleanAttrs: Record<string, string> = {};
  let key: string | undefined;

  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'key') {
        key = String(v);
        continue;
      }
      const strVal = v === true ? '' : String(v);
      if (isSafeSvgAttribute(k, strVal)) {
        cleanAttrs[k] = strVal;
      }
    }
  }

  const flatChildren: SvgVNode[] = [];
  const append = (val: SvgChildValue) => {
    if (val === null || val === undefined || val === false || val === true) return;
    if (Array.isArray(val)) {
      for (const item of val) append(item);
      return;
    }
    if (typeof val === 'object' && 'kind' in val) {
      flatChildren.push(val);
      return;
    }
    flatChildren.push({ kind: 'text', text: String(val) });
  };

  for (const child of children) append(child);

  return {
    kind: 'element',
    tag,
    attrs: cleanAttrs,
    children: flatChildren,
    key,
  };
}

// ---- Keyed `svg\`...\`` Tagged Template Compiler ----

const SLOT_PREFIX = '__GME_SLOT_';
const SLOT_SUFFIX = '__';
const SLOT_REGEX = /__GME_SLOT_(\d+)__/g;
const EXACT_SLOT_REGEX = /^__GME_SLOT_(\d+)__$/;

const templateBlueprintCache = new WeakMap<TemplateStringsArray, SvgElementNode>();

function buildBlueprint(strings: TemplateStringsArray): SvgElementNode {
  const cached = templateBlueprintCache.get(strings);
  if (cached) return cached;

  let combined = '';
  for (let i = 0; i < strings.length; i++) {
    combined += strings[i]!;
    if (i < strings.length - 1) {
      const marker = `${SLOT_PREFIX}${i}${SLOT_SUFFIX}`;
      // If placeholder immediately follows `=` without quotes, quote it for clean XML parsing
      const trimmedEnd = combined.trimEnd();
      if (trimmedEnd.endsWith('=')) {
        combined += `"${marker}"`;
      } else {
        combined += marker;
      }
    }
  }

  const parsed = parseSvgMarkup(combined.trim());
  if (!parsed) {
    throw new Error('svg`` template must contain a valid root SVG element');
  }
  templateBlueprintCache.set(strings, parsed);
  return parsed;
}

function hydrateBlueprint(node: SvgVNode, values: readonly unknown[], out: SvgVNode[]): void {
  if (node.kind === 'text') {
    const exact = EXACT_SLOT_REGEX.exec(node.text.trim());
    if (exact) {
      const val = values[Number(exact[1])];
      appendValue(val as SvgChildValue, out);
      return;
    }
    if (!node.text.includes(SLOT_PREFIX)) {
      out.push(node);
      return;
    }
    // Mixed text + embedded slots
    let lastIndex = 0;
    SLOT_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SLOT_REGEX.exec(node.text)) !== null) {
      if (match.index > lastIndex) {
        out.push({ kind: 'text', text: node.text.slice(lastIndex, match.index) });
      }
      appendValue(values[Number(match[1])] as SvgChildValue, out);
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < node.text.length) {
      out.push({ kind: 'text', text: node.text.slice(lastIndex) });
    }
    return;
  }

  const attrs: Record<string, string> = {};
  let key = node.key;
  if (key !== undefined && key.includes(SLOT_PREFIX)) {
    const m = EXACT_SLOT_REGEX.exec(key);
    if (m) {
      const v = values[Number(m[1])];
      key = v == null ? undefined : String(v);
    } else {
      key = key.replace(SLOT_REGEX, (_all, idx: string) => String(values[Number(idx)] ?? ''));
    }
  }

  for (const [k, rawVal] of Object.entries(node.attrs)) {
    const exact = EXACT_SLOT_REGEX.exec(rawVal);
    if (exact) {
      const val = values[Number(exact[1])];
      if (val === null || val === undefined || val === false) continue;
      const strVal = val === true ? '' : String(val);
      if (isSafeSvgAttribute(k, strVal)) attrs[k] = strVal;
    } else if (rawVal.includes(SLOT_PREFIX)) {
      const interpolated = rawVal.replace(SLOT_REGEX, (_all, idx: string) => {
        const v = values[Number(idx)];
        return v == null ? '' : String(v);
      });
      if (isSafeSvgAttribute(k, interpolated)) attrs[k] = interpolated;
    } else if (isSafeSvgAttribute(k, rawVal)) {
      attrs[k] = rawVal;
    }
  }

  const children: SvgVNode[] = [];
  for (const child of node.children) {
    hydrateBlueprint(child, values, children);
  }

  out.push({
    kind: 'element',
    tag: node.tag,
    attrs,
    children,
    key,
  });
}

function appendValue(val: SvgChildValue, out: SvgVNode[]): void {
  if (val === null || val === undefined || val === false || val === true) return;
  if (Array.isArray(val)) {
    for (const item of val) appendValue(item, out);
    return;
  }
  if (typeof val === 'object' && 'kind' in val) {
    out.push(val);
    return;
  }
  out.push({ kind: 'text', text: String(val) });
}

/**
 * Tier 2 Programmable Keyed `svg` Tagged Template Literal.
 * Compiles static SVG template structure once per call-site (`WeakMap`-cached)
 * and builds an `SvgElementNode` tree ready for fine-grained keyed DOM patching.
 */
export function svg(strings: TemplateStringsArray, ...values: unknown[]): SvgElementNode {
  const blueprint = buildBlueprint(strings);
  const out: SvgVNode[] = [];
  hydrateBlueprint(blueprint, values, out);
  const first = out[0];
  if (!first || first.kind !== 'element') {
    throw new Error('svg`` template did not produce an element root');
  }
  return first;
}

/**
 * Tier 2 Programmable SVG Render Function Engine:
 * Wraps `(ctx: NodeRenderContext) => SvgElementNode` functions (typically authored
 * using `svg\`...\`` or `h(...)`) for server/flavor preset shapes.
 */
export class RenderFnShapeEngine implements IShapeTemplateEngine {
  public readonly id = 'gme-render-fn';

  canCompile(source: ShapeSource): boolean {
    return source.kind === 'render-fn';
  }

  compile(source: ShapeSource): CompiledShapeTemplate {
    if (source.kind !== 'render-fn') {
      throw new Error(`RenderFnShapeEngine cannot compile source kind '${source.kind}'`);
    }
    return {
      engineId: this.id,
      sourceKey: source.key ?? `fn:${source.render.name || 'anonymous'}`,
      render: source.render,
    };
  }
}

/**
 * Pluggable registry of `IShapeTemplateEngine`s (ships with Tier 1 `data-gme-*`
 * directives + Tier 2 `svg` render functions, and accepts opt-in Tier 3 plugins
 * such as `@webgme-viz/shape-engine-ejs`).
 */
export class ShapeEngineRegistry {
  private readonly engines: IShapeTemplateEngine[] = [];

  constructor(initialEngines: IShapeTemplateEngine[] = []) {
    for (const engine of initialEngines) {
      this.register(engine);
    }
  }

  register(engine: IShapeTemplateEngine, options?: { prepend?: boolean }): void {
    const idx = this.engines.findIndex((e) => e.id === engine.id);
    if (idx >= 0) {
      this.engines[idx] = engine;
    } else if (options?.prepend) {
      this.engines.unshift(engine);
    } else {
      this.engines.push(engine);
    }
  }

  get(engineId: string): IShapeTemplateEngine | undefined {
    return this.engines.find((e) => e.id === engineId);
  }

  compile(source: ShapeSource): CompiledShapeTemplate {
    for (const engine of this.engines) {
      if (engine.canCompile(source)) {
        return engine.compile(source);
      }
    }
    throw new Error(`No registered IShapeTemplateEngine can compile shape source kind '${source.kind}'`);
  }
}

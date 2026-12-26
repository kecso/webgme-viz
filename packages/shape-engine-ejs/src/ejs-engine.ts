import {
  parseAndSanitizeSvg,
  templateTextKey,
  type CompiledShapeTemplate,
  type IShapeTemplateEngine,
  type NodeRenderContext,
  type ShapeResolver,
  type ShapeSource,
  type SvgElementNode,
} from '@webgme-viz/svg-shapes';

export type EjsTemplateFn = (locals: Record<string, unknown>) => string;
export type EjsCompiler = (template: string) => EjsTemplateFn;

export interface LegacyEjsShapeEngineOptions {
  /** Optional external compiler (e.g. `ejs.compile`). Defaults to built-in zero-dep EJS compiler. */
  compiler?: EjsCompiler;
}

function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Lightweight zero-dependency EJS compiler supporting standard `<% code %>`,
 * `<%= escaped %>`, `<%- raw %>`, and `<%# comment %>` tags.
 * NOTE: Opt-in legacy migration tier — uses `new Function` (not CSP-safe).
 * Prefer Tier 1 `data-gme-*` directives or Tier 2 `svg` templates for new assets.
 */
export function compileMinimalEjs(template: string): EjsTemplateFn {
  const chunks: string[] = ['let __out = "";'];
  const tagRegex = /<%([=#-])?([\s\S]*?)%>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(template)) !== null) {
    if (match.index > lastIndex) {
      chunks.push(`__out += ${JSON.stringify(template.slice(lastIndex, match.index))};`);
    }
    const mode = match[1];
    const body = match[2] ?? '';

    if (mode === '#') {
      // Comment tag — ignored
    } else if (mode === '=') {
      chunks.push(`__out += __esc(${body});`);
    } else if (mode === '-') {
      chunks.push(`__out += (${body}) ?? "";`);
    } else {
      chunks.push(body);
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < template.length) {
    chunks.push(`__out += ${JSON.stringify(template.slice(lastIndex))};`);
  }
  chunks.push('return __out;');

  const bodyCode = chunks.join('\n');
  const rawFn = new Function('__locals', '__esc', `with (__locals) {\n${bodyCode}\n}`) as (
    locals: Record<string, unknown>,
    esc: (v: unknown) => string,
  ) => string;

  return (locals: Record<string, unknown>) => rawFn(locals, escapeXml);
}

function buildEjsLocals(ctx: NodeRenderContext): Record<string, unknown> {
  return {
    node: ctx,
    id: ctx.id,
    name: ctx.name,
    displayName: ctx.displayName,
    metaType: ctx.metaType,
    isAbstract: ctx.isAbstract,
    isConnection: ctx.isConnection,
    isReplaceable: ctx.isReplaceable,
    width: ctx.width,
    height: ctx.height,
    color: ctx.color,
    borderColor: ctx.borderColor,
    textColor: ctx.textColor,
    attr: (name: string) => ctx.attr(name),
    reg: (key: string) => ctx.reg(key),
    pointer: (name: string) => ctx.pointer(name),
    setMembers: (name: string) => ctx.setMembers(name),
    children: () => ctx.children(),
    ports: () => ctx.ports(),
    meta: () => ctx.meta(),
  };
}

/**
 * Tier 3 Opt-In Legacy EJS Shape Engine (`gme-ejs-legacy`).
 * Intercepts `svg-markup` templates containing `<% ... %>` EJS tags (or explicit
 * `{ kind: 'custom', engineId: 'gme-ejs-legacy', payload }`), executes the EJS
 * template against `NodeRenderContext`, and ALWAYS sanitizes the rendered SVG
 * through `parseAndSanitizeSvg`.
 */
export class LegacyEjsShapeEngine implements IShapeTemplateEngine {
  public readonly id = 'gme-ejs-legacy';
  private readonly compiler: EjsCompiler;

  constructor(options: LegacyEjsShapeEngineOptions = {}) {
    this.compiler = options.compiler ?? compileMinimalEjs;
  }

  canCompile(source: ShapeSource): boolean {
    if (source.kind === 'custom' && source.engineId === this.id && typeof source.payload === 'string') {
      return true;
    }
    return source.kind === 'svg-markup' && source.markup.includes('<%');
  }

  compile(source: ShapeSource): CompiledShapeTemplate {
    const rawTemplate =
      source.kind === 'svg-markup'
        ? source.markup
        : source.kind === 'custom' && source.engineId === this.id && typeof source.payload === 'string'
          ? source.payload
          : null;

    if (rawTemplate === null) {
      throw new Error(`LegacyEjsShapeEngine cannot compile source kind '${source.kind}'`);
    }

    const compiledFn = this.compiler(rawTemplate);
    const explicitKey =
      source.kind === 'svg-markup' || source.kind === 'custom' ? source.key : undefined;
    const sourceKey =
      explicitKey ?? `ejs:${templateTextKey(rawTemplate)}`;

    return {
      engineId: this.id,
      sourceKey,
      render: (ctx: NodeRenderContext): SvgElementNode => {
        const renderedMarkup = compiledFn(buildEjsLocals(ctx));
        const sanitized = parseAndSanitizeSvg(renderedMarkup);
        if (!sanitized) {
          throw new Error(`Legacy EJS template '${sourceKey}' produced invalid SVG markup`);
        }
        return sanitized;
      },
    };
  }
}

/**
 * Convenience helper registering `LegacyEjsShapeEngine` at the front of a
 * `ShapeResolver`'s engine registry so EJS SVGs are handled automatically while
 * standard SVGs continue using the CSP-safe Tier 1 `DirectiveSvgShapeEngine`.
 */
export function registerLegacyEjsEngine(
  resolver: ShapeResolver,
  options?: LegacyEjsShapeEngineOptions,
): LegacyEjsShapeEngine {
  const engine = new LegacyEjsShapeEngine(options);
  resolver.engines.register(engine, { prepend: true });
  return engine;
}

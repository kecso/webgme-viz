import {
  evaluateExpression,
  parseDirectiveBindings,
  parseExpression,
  type CompiledBinding,
  type ExprNode,
} from './expression.js';
import { isSafeSvgAttribute, parseAndSanitizeSvg } from './svg-xml.js';
import { templateTextKey } from './template-key.js';
import type {
  CompiledShapeTemplate,
  IShapeTemplateEngine,
  NodeRenderContext,
  ShapeSource,
  SvgElementNode,
  SvgVNode,
} from './types.js';

interface CompiledLoop {
  itemVar: string;
  indexVar: string;
  listExpr: ExprNode;
}

interface CompiledDirectiveElement {
  kind: 'element';
  tag: string;
  staticAttrs: Record<string, string>;
  keyExpr?: ExprNode;
  staticKey?: string;
  ifExpr?: ExprNode;
  showExpr?: ExprNode;
  forLoop?: CompiledLoop;
  textExpr?: ExprNode;
  attrBindings?: CompiledBinding[];
  classBindings?: CompiledBinding[];
  styleBindings?: CompiledBinding[];
  children: CompiledDirectiveNode[];
}

type CompiledDirectiveNode = CompiledDirectiveElement | { kind: 'text'; text: string };

const DIRECTIVE_ATTRS = new Set([
  'data-gme-if',
  'data-gme-for',
  'data-gme-key',
  'data-gme-show',
  'data-gme-text',
  'data-gme-attr',
  'data-gme-class',
  'data-gme-style',
]);

function parseForDirective(raw: string): CompiledLoop | undefined {
  const trimmed = raw.trim();
  const inIdx = trimmed.indexOf(' in ');
  if (inIdx <= 0) return undefined;
  const lhs = trimmed.slice(0, inIdx).trim();
  const rhs = trimmed.slice(inIdx + 4).trim();
  if (!rhs) return undefined;

  let itemVar = lhs;
  let indexVar = 'index';
  if (lhs.startsWith('(') && lhs.endsWith(')')) {
    const parts = lhs
      .slice(1, -1)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length >= 1) itemVar = parts[0]!;
    if (parts.length >= 2) indexVar = parts[1]!;
  }
  return {
    itemVar,
    indexVar,
    listExpr: parseExpression(rhs),
  };
}

function compileDirectiveTree(node: SvgVNode): CompiledDirectiveNode {
  if (node.kind === 'text') return { kind: 'text', text: node.text };

  const staticAttrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(node.attrs)) {
    if (!DIRECTIVE_ATTRS.has(k)) {
      staticAttrs[k] = v;
    }
  }

  const compiled: CompiledDirectiveElement = {
    kind: 'element',
    tag: node.tag,
    staticAttrs,
    staticKey: node.key,
    children: node.children.map(compileDirectiveTree),
  };

  if (node.attrs['data-gme-if']) {
    compiled.ifExpr = parseExpression(node.attrs['data-gme-if']);
  }
  if (node.attrs['data-gme-show']) {
    compiled.showExpr = parseExpression(node.attrs['data-gme-show']);
  }
  if (node.attrs['data-gme-for']) {
    compiled.forLoop = parseForDirective(node.attrs['data-gme-for']);
  }
  if (node.attrs['data-gme-key']) {
    compiled.keyExpr = parseExpression(node.attrs['data-gme-key']);
  }
  if (node.attrs['data-gme-text']) {
    compiled.textExpr = parseExpression(node.attrs['data-gme-text']);
  }
  if (node.attrs['data-gme-attr']) {
    compiled.attrBindings = parseDirectiveBindings(node.attrs['data-gme-attr']);
  }
  if (node.attrs['data-gme-class']) {
    compiled.classBindings = parseDirectiveBindings(node.attrs['data-gme-class']);
  }
  if (node.attrs['data-gme-style']) {
    compiled.styleBindings = parseDirectiveBindings(node.attrs['data-gme-style']);
  }

  return compiled;
}

function mergeStyleString(existing: string | undefined, updates: Record<string, string>): string {
  const map = new Map<string, string>();
  if (existing) {
    for (const part of existing.split(';')) {
      const idx = part.indexOf(':');
      if (idx > 0) {
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k && v) map.set(k, v);
      }
    }
  }
  for (const [k, v] of Object.entries(updates)) {
    if (v === '') map.delete(k);
    else map.set(k, v);
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
}

function renderSingleElement(
  node: CompiledDirectiveElement,
  ctx: NodeRenderContext,
  locals: Record<string, unknown>,
  fallbackKey?: string,
): SvgElementNode | null {
  if (node.ifExpr) {
    try {
      if (!evaluateExpression(node.ifExpr, ctx, locals)) return null;
    } catch {
      return null;
    }
  }

  const attrs: Record<string, string> = { ...node.staticAttrs };

  // Dynamic attribute bindings
  if (node.attrBindings) {
    for (const b of node.attrBindings) {
      try {
        const val = evaluateExpression(b.expr, ctx, locals);
        if (val === null || val === undefined || val === false) {
          delete attrs[b.name];
        } else {
          const strVal = val === true ? '' : String(val);
          if (isSafeSvgAttribute(b.name, strVal)) {
            attrs[b.name] = strVal;
          }
        }
      } catch {
        // Keep static fallback attribute if expression evaluation fails
      }
    }
  }

  // Dynamic CSS class toggles
  if (node.classBindings) {
    const classes = new Set((attrs['class'] ?? '').split(/\s+/).filter(Boolean));
    for (const b of node.classBindings) {
      try {
        if (evaluateExpression(b.expr, ctx, locals)) {
          classes.add(b.name);
        } else {
          classes.delete(b.name);
        }
      } catch {
        // ignore failed class binding
      }
    }
    if (classes.size > 0) attrs['class'] = Array.from(classes).join(' ');
    else delete attrs['class'];
  }

  // Dynamic style bindings + data-gme-show
  const styleUpdates: Record<string, string> = {};
  if (node.styleBindings) {
    for (const b of node.styleBindings) {
      try {
        const val = evaluateExpression(b.expr, ctx, locals);
        styleUpdates[b.name] = val == null || val === false ? '' : String(val);
      } catch {
        // ignore
      }
    }
  }
  if (node.showExpr) {
    try {
      const visible = Boolean(evaluateExpression(node.showExpr, ctx, locals));
      if (!visible) styleUpdates['display'] = 'none';
    } catch {
      // ignore
    }
  }
  if (Object.keys(styleUpdates).length > 0) {
    const merged = mergeStyleString(attrs['style'], styleUpdates);
    if (merged && isSafeSvgAttribute('style', merged)) {
      attrs['style'] = merged;
    }
  }

  // Key evaluation
  let key = node.staticKey ?? fallbackKey;
  if (node.keyExpr) {
    try {
      const evaluated = evaluateExpression(node.keyExpr, ctx, locals);
      if (evaluated != null) key = String(evaluated);
    } catch {
      // keep fallback key
    }
  }

  // Children or data-gme-text
  let children: SvgVNode[];
  if (node.textExpr) {
    let text = '';
    try {
      const val = evaluateExpression(node.textExpr, ctx, locals);
      text = val == null ? '' : String(val);
    } catch {
      text = '';
    }
    children = [{ kind: 'text', text }];
  } else {
    children = [];
    for (const child of node.children) {
      renderDirectiveNode(child, ctx, locals, children);
    }
  }

  return {
    kind: 'element',
    tag: node.tag,
    attrs,
    children,
    key,
  };
}

function renderDirectiveNode(
  node: CompiledDirectiveNode,
  ctx: NodeRenderContext,
  locals: Record<string, unknown>,
  out: SvgVNode[],
): void {
  if (node.kind === 'text') {
    out.push({ kind: 'text', text: node.text });
    return;
  }

  if (node.forLoop) {
    let items: unknown;
    try {
      items = evaluateExpression(node.forLoop.listExpr, ctx, locals);
    } catch {
      items = [];
    }
    if (!Array.isArray(items)) return;
    const count = items.length;
    for (let idx = 0; idx < count; idx++) {
      const childLocals: Record<string, unknown> = {
        ...locals,
        [node.forLoop.itemVar]: items[idx],
        [node.forLoop.indexVar]: idx,
        count,
      };
      const rendered = renderSingleElement(node, ctx, childLocals, String(idx));
      if (rendered) out.push(rendered);
    }
    return;
  }

  const rendered = renderSingleElement(node, ctx, locals);
  if (rendered) out.push(rendered);
}

/**
 * Applies `data-gme-stretch` ("x" | "y" | "xy") expansion when the node's target
 * `(ctx.width, ctx.height)` exceeds the SVG's intrinsic `viewBox` dimensions.
 */
function applyStretchExpansion(root: SvgElementNode, ctx: NodeRenderContext): void {
  const vbRaw = root.attrs['viewBox'];
  const baseW = Number(root.attrs['width']) || 0;
  const baseH = Number(root.attrs['height']) || 0;

  let vbX = 0;
  let vbY = 0;
  let vbW = baseW;
  let vbH = baseH;
  if (vbRaw) {
    const nums = vbRaw
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite)) {
      [vbX, vbY, vbW, vbH] = nums as [number, number, number, number];
    }
  }

  if (vbW <= 0 || vbH <= 0) return;

  const dx = ctx.width > vbW ? ctx.width - vbW : 0;
  const dy = ctx.height > vbH ? ctx.height - vbH : 0;
  if (dx === 0 && dy === 0) return;

  // Check if any element inside opts into stretch expansion
  let hasStretchX = false;
  let hasStretchY = false;

  const walkCheck = (el: SvgElementNode) => {
    const s = el.attrs['data-gme-stretch'];
    if (s) {
      if (s.includes('x')) hasStretchX = true;
      if (s.includes('y')) hasStretchY = true;
    }
    for (const c of el.children) {
      if (c.kind === 'element') walkCheck(c);
    }
  };
  walkCheck(root);

  const applyDx = hasStretchX ? dx : 0;
  const applyDy = hasStretchY ? dy : 0;
  if (applyDx === 0 && applyDy === 0) return;

  const nextW = vbW + applyDx;
  const nextH = vbH + applyDy;
  root.attrs['viewBox'] = `${vbX} ${vbY} ${nextW} ${nextH}`;
  root.attrs['width'] = String(nextW);
  root.attrs['height'] = String(nextH);

  const walkStretch = (el: SvgElementNode) => {
    const s = el.attrs['data-gme-stretch'];
    if (s) {
      if (applyDx > 0 && s.includes('x')) {
        if (el.attrs['width'] !== undefined) {
          el.attrs['width'] = String(Number(el.attrs['width']) + applyDx);
        }
        if (el.attrs['x2'] !== undefined) {
          el.attrs['x2'] = String(Number(el.attrs['x2']) + applyDx);
        }
      }
      if (applyDy > 0 && s.includes('y')) {
        if (el.attrs['height'] !== undefined) {
          el.attrs['height'] = String(Number(el.attrs['height']) + applyDy);
        }
        if (el.attrs['y2'] !== undefined) {
          el.attrs['y2'] = String(Number(el.attrs['y2']) + applyDy);
        }
      }
    }
    // Pin elements anchored to the bottom/right when stretched
    const pin = el.attrs['data-gme-pin'];
    if (pin) {
      let tx = 0;
      let ty = 0;
      if (applyDx > 0 && pin.includes('right')) tx = applyDx;
      if (applyDy > 0 && pin.includes('bottom')) ty = applyDy;
      if (tx !== 0 || ty !== 0) {
        const prev = el.attrs['transform'];
        el.attrs['transform'] = prev ? `${prev} translate(${tx} ${ty})` : `translate(${tx} ${ty})`;
      }
    }
    for (const c of el.children) {
      if (c.kind === 'element') walkStretch(c);
    }
  };
  for (const c of root.children) {
    if (c.kind === 'element') walkStretch(c);
  }
}

/**
 * Tier 1 Default Shape Template Engine:
 * Compiles valid Inkscape/Figma-editable SVGs with declarative `data-gme-*`
 * directives (`data-gme-if`, `data-gme-for`, `data-gme-text`, `data-gme-attr`,
 * `data-gme-class`, `data-gme-style`, `data-gme-show`, `data-gme-stretch`)
 * evaluated inside a 100% CSP-safe sandboxed AST interpreter.
 */
export class DirectiveSvgShapeEngine implements IShapeTemplateEngine {
  public readonly id = 'gme-directives';

  canCompile(source: ShapeSource): boolean {
    return source.kind === 'svg-markup';
  }

  compile(source: ShapeSource): CompiledShapeTemplate {
    if (source.kind !== 'svg-markup') {
      throw new Error(`DirectiveSvgShapeEngine cannot compile source kind '${source.kind}'`);
    }

    const sanitized = parseAndSanitizeSvg(source.markup);
    if (!sanitized) {
      throw new Error('Invalid or empty SVG markup');
    }

    const compiledRoot = compileDirectiveTree(sanitized);
    if (compiledRoot.kind !== 'element') {
      throw new Error('SVG template root must be an element');
    }

    const sourceKey = source.key ?? `svg:${templateTextKey(source.markup)}`;

    return {
      engineId: this.id,
      sourceKey,
      render: (ctx: NodeRenderContext): SvgElementNode => {
        const rendered = renderSingleElement(compiledRoot, ctx, {});
        if (!rendered) {
          return {
            kind: 'element',
            tag: 'g',
            attrs: {},
            children: [],
          };
        }
        if (rendered.tag.toLowerCase() === 'svg') {
          applyStretchExpansion(rendered, ctx);
        }
        return rendered;
      },
    };
  }
}

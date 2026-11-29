import type { NodeRenderContext } from './types.js';

export type ExprNode =
  | { type: 'literal'; value: unknown }
  | { type: 'ident'; name: string }
  | { type: 'array'; elements: ExprNode[] }
  | { type: 'unary'; op: '!' | '-' | '+'; arg: ExprNode }
  | { type: 'binary'; op: string; left: ExprNode; right: ExprNode }
  | { type: 'ternary'; test: ExprNode; consequent: ExprNode; alternate: ExprNode }
  | { type: 'member'; object: ExprNode; property: ExprNode; computed: boolean; optional: boolean }
  | { type: 'call'; callee: ExprNode; args: ExprNode[] };

interface Token {
  kind: 'num' | 'str' | 'ident' | 'op' | 'punct' | 'eof';
  value: string;
}

const BLOCKED_PROPS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

const SAFE_STRING_METHODS = new Set([
  'toUpperCase',
  'toLowerCase',
  'trim',
  'slice',
  'substring',
  'includes',
  'startsWith',
  'endsWith',
  'replace',
  'split',
  'padStart',
  'padEnd',
]);

const SAFE_ARRAY_METHODS = new Set(['join', 'slice', 'includes', 'indexOf']);
const SAFE_NUMBER_METHODS = new Set(['toFixed', 'toPrecision']);

const MULTI_CHAR_OPS = ['===', '!==', '==', '!=', '<=', '>=', '&&', '||', '??', '?.'];

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i]!;
    if (ch <= ' ') {
      i++;
      continue;
    }

    // String literal ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let out = '';
      while (i < len && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < len) {
          const esc = src[++i]!;
          if (esc === 'n') out += '\n';
          else if (esc === 't') out += '\t';
          else if (esc === 'r') out += '\r';
          else out += esc;
          i++;
        } else {
          out += src[i++];
        }
      }
      if (src[i] !== quote) {
        throw new Error(`Unterminated string literal in expression: ${src}`);
      }
      i++;
      tokens.push({ kind: 'str', value: out });
      continue;
    }

    // Number literal
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && src[i + 1]! >= '0' && src[i + 1]! <= '9')) {
      let start = i;
      let sawDot = false;
      while (i < len) {
        const c = src[i]!;
        if (c >= '0' && c <= '9') {
          i++;
        } else if (c === '.' && !sawDot) {
          sawDot = true;
          i++;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'num', value: src.slice(start, i) });
      continue;
    }

    // Identifier
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$') {
      let start = i;
      while (i < len) {
        const c = src[i]!;
        if (
          (c >= 'a' && c <= 'z') ||
          (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') ||
          c === '_' ||
          c === '$'
        ) {
          i++;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'ident', value: src.slice(start, i) });
      continue;
    }

    // Multi-char operators
    let matchedOp: string | null = null;
    for (const op of MULTI_CHAR_OPS) {
      if (src.startsWith(op, i)) {
        matchedOp = op;
        break;
      }
    }
    if (matchedOp) {
      tokens.push({ kind: matchedOp === '?.' ? 'punct' : 'op', value: matchedOp });
      i += matchedOp.length;
      continue;
    }

    // Single-char operators & punctuation
    if ('+-*/%<>!'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i++;
      continue;
    }
    if ('()[].,?:'.includes(ch)) {
      tokens.push({ kind: 'punct', value: ch });
      i++;
      continue;
    }

    throw new Error(`Unexpected character '${ch}' in expression: ${src}`);
  }

  tokens.push({ kind: 'eof', value: '' });
  return tokens;
}

class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.pos]!;
  }

  private next(): Token {
    return this.tokens[this.pos++]!;
  }

  private match(kind: Token['kind'], value?: string): boolean {
    const t = this.peek();
    if (t.kind === kind && (value === undefined || t.value === value)) {
      this.pos++;
      return true;
    }
    return false;
  }

  private expect(kind: Token['kind'], value?: string): Token {
    const t = this.peek();
    if (t.kind !== kind || (value !== undefined && t.value !== value)) {
      throw new Error(`Expected ${value ?? kind}, got '${t.value}' (${t.kind})`);
    }
    return this.next();
  }

  parse(): ExprNode {
    const node = this.parseTernary();
    if (this.peek().kind !== 'eof') {
      throw new Error(`Unexpected token '${this.peek().value}'`);
    }
    return node;
  }

  private parseTernary(): ExprNode {
    const test = this.parseNullish();
    if (this.match('punct', '?')) {
      const consequent = this.parseTernary();
      this.expect('punct', ':');
      const alternate = this.parseTernary();
      return { type: 'ternary', test, consequent, alternate };
    }
    return test;
  }

  private parseNullish(): ExprNode {
    let left = this.parseOr();
    while (this.match('op', '??')) {
      left = { type: 'binary', op: '??', left, right: this.parseOr() };
    }
    return left;
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.match('op', '||')) {
      left = { type: 'binary', op: '||', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseEquality();
    while (this.match('op', '&&')) {
      left = { type: 'binary', op: '&&', left, right: this.parseEquality() };
    }
    return left;
  }

  private parseEquality(): ExprNode {
    let left = this.parseRelational();
    while (
      this.peek().kind === 'op' &&
      (this.peek().value === '===' ||
        this.peek().value === '!==' ||
        this.peek().value === '==' ||
        this.peek().value === '!=')
    ) {
      const op = this.next().value;
      left = { type: 'binary', op, left, right: this.parseRelational() };
    }
    return left;
  }

  private parseRelational(): ExprNode {
    let left = this.parseAdditive();
    while (
      this.peek().kind === 'op' &&
      (this.peek().value === '<' ||
        this.peek().value === '<=' ||
        this.peek().value === '>' ||
        this.peek().value === '>=')
    ) {
      const op = this.next().value;
      left = { type: 'binary', op, left, right: this.parseAdditive() };
    }
    return left;
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    while (this.peek().kind === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.next().value;
      left = { type: 'binary', op, left, right: this.parseMultiplicative() };
    }
    return left;
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    while (
      this.peek().kind === 'op' &&
      (this.peek().value === '*' || this.peek().value === '/' || this.peek().value === '%')
    ) {
      const op = this.next().value;
      left = { type: 'binary', op, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    if (
      this.peek().kind === 'op' &&
      (this.peek().value === '!' || this.peek().value === '-' || this.peek().value === '+')
    ) {
      const op = this.next().value as '!' | '-' | '+';
      return { type: 'unary', op, arg: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): ExprNode {
    let expr = this.parsePrimary();
    while (true) {
      if (this.match('punct', '.') || this.match('punct', '?.')) {
        const optional = this.tokens[this.pos - 1]!.value === '?.';
        const prop = this.expect('ident');
        expr = {
          type: 'member',
          object: expr,
          property: { type: 'literal', value: prop.value },
          computed: false,
          optional,
        };
      } else if (this.match('punct', '[')) {
        const prop = this.parseTernary();
        this.expect('punct', ']');
        expr = { type: 'member', object: expr, property: prop, computed: true, optional: false };
      } else if (this.match('punct', '(')) {
        const args: ExprNode[] = [];
        if (!this.match('punct', ')')) {
          do {
            args.push(this.parseTernary());
          } while (this.match('punct', ','));
          this.expect('punct', ')');
        }
        expr = { type: 'call', callee: expr, args };
      } else {
        break;
      }
    }
    return expr;
  }

  private parsePrimary(): ExprNode {
    const t = this.peek();
    if (t.kind === 'num') {
      this.next();
      return { type: 'literal', value: Number(t.value) };
    }
    if (t.kind === 'str') {
      this.next();
      return { type: 'literal', value: t.value };
    }
    if (t.kind === 'ident') {
      this.next();
      if (t.value === 'true') return { type: 'literal', value: true };
      if (t.value === 'false') return { type: 'literal', value: false };
      if (t.value === 'null') return { type: 'literal', value: null };
      if (t.value === 'undefined') return { type: 'literal', value: undefined };
      return { type: 'ident', name: t.value };
    }
    if (this.match('punct', '(')) {
      const inner = this.parseTernary();
      this.expect('punct', ')');
      return inner;
    }
    if (this.match('punct', '[')) {
      const elements: ExprNode[] = [];
      if (!this.match('punct', ']')) {
        do {
          elements.push(this.parseTernary());
        } while (this.match('punct', ','));
        this.expect('punct', ']');
      }
      return { type: 'array', elements };
    }
    throw new Error(`Unexpected token '${t.value}' (${t.kind})`);
  }
}

const AST_CACHE_MAX = 512;
const astCache = new Map<string, ExprNode>();

export function parseExpression(source: string): ExprNode {
  const key = source.trim();
  const cached = astCache.get(key);
  if (cached) {
    // Refresh LRU order
    astCache.delete(key);
    astCache.set(key, cached);
    return cached;
  }
  const ast = new Parser(tokenize(key)).parse();
  if (astCache.size >= AST_CACHE_MAX) {
    const firstKey = astCache.keys().next().value;
    if (firstKey !== undefined) astCache.delete(firstKey);
  }
  astCache.set(key, ast);
  return ast;
}

type EvalFn = (...args: unknown[]) => unknown;

function buildHelpers(ctx: NodeRenderContext): Record<string, EvalFn> {
  return {
    attr: (name) => ctx.attr(String(name ?? '')),
    reg: (key) => ctx.reg(String(key ?? '')),
    pointer: (name) => ctx.pointer(String(name ?? '')),
    setMembers: (name) => ctx.setMembers(String(name ?? '')),
    children: () => ctx.children(),
    ports: () => ctx.ports(),
    meta: () => ctx.meta(),
    clamp: (v, lo, hi) => {
      const n = Number(v);
      const min = Number(lo);
      const max = Number(hi);
      if (Number.isNaN(n)) return min;
      return Math.min(max, Math.max(min, n));
    },
    min: (...vals) => Math.min(...vals.map(Number)),
    max: (...vals) => Math.max(...vals.map(Number)),
    abs: (v) => Math.abs(Number(v)),
    round: (v, decimals) => {
      const n = Number(v);
      if (decimals === undefined) return Math.round(n);
      const factor = 10 ** Number(decimals);
      return Math.round(n * factor) / factor;
    },
    floor: (v) => Math.floor(Number(v)),
    ceil: (v) => Math.ceil(Number(v)),
    len: (v) => {
      if (typeof v === 'string' || Array.isArray(v)) return v.length;
      if (v && typeof v === 'object') return Object.keys(v as object).length;
      return 0;
    },
    num: (v, fallback = 0) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : Number(fallback);
    },
    str: (v) => (v == null ? '' : String(v)),
    bool: (v) => Boolean(v),
    upper: (v) => String(v ?? '').toUpperCase(),
    lower: (v) => String(v ?? '').toLowerCase(),
    concat: (...vals) => vals.map((v) => (v == null ? '' : String(v))).join(''),
    truncate: (v, maxLen, suffix = '…') => {
      const s = String(v ?? '');
      const limit = Math.max(1, Number(maxLen) || 20);
      if (s.length <= limit) return s;
      const suf = String(suffix);
      return s.slice(0, Math.max(0, limit - suf.length)) + suf;
    },
    coalesce: (...vals) => {
      for (const v of vals) {
        if (v !== null && v !== undefined && v !== '') return v;
      }
      return undefined;
    },
    format: (tpl, ...args) => {
      let s = String(tpl ?? '');
      args.forEach((arg, idx) => {
        s = s.replaceAll(`{${idx}}`, arg == null ? '' : String(arg));
      });
      return s;
    },
  };
}

function getSafeProperty(obj: unknown, key: unknown): unknown {
  if (obj === null || obj === undefined) return undefined;
  const prop = String(key);
  if (BLOCKED_PROPS.has(prop)) return undefined;

  if (typeof obj === 'string') {
    if (prop === 'length') return obj.length;
    if (SAFE_STRING_METHODS.has(prop)) {
      const method = (obj as unknown as Record<string, (...a: unknown[]) => unknown>)[prop];
      return (...args: unknown[]) => method!.apply(obj, args);
    }
    const idx = Number(prop);
    if (Number.isInteger(idx) && idx >= 0 && idx < obj.length) return obj[idx];
    return undefined;
  }

  if (Array.isArray(obj)) {
    if (prop === 'length') return obj.length;
    if (SAFE_ARRAY_METHODS.has(prop)) {
      const method = (obj as unknown as Record<string, (...a: unknown[]) => unknown>)[prop];
      return (...args: unknown[]) => method!.apply(obj, args);
    }
    const idx = Number(prop);
    if (Number.isInteger(idx) && idx >= 0 && idx < obj.length) return obj[idx];
    return undefined;
  }

  if (typeof obj === 'number') {
    if (SAFE_NUMBER_METHODS.has(prop)) {
      const method = (obj as unknown as Record<string, (...a: unknown[]) => unknown>)[prop];
      return (...args: unknown[]) => method!.apply(obj, args);
    }
    return undefined;
  }

  if (typeof obj === 'object') {
    if (!Object.prototype.hasOwnProperty.call(obj, prop)) return undefined;
    const val = (obj as Record<string, unknown>)[prop];
    if (typeof val === 'function') return undefined; // Never expose arbitrary object methods
    return val;
  }

  return undefined;
}

function evalAst(
  node: ExprNode,
  ctx: NodeRenderContext,
  locals: Record<string, unknown>,
  helpers: Record<string, EvalFn>,
): unknown {
  switch (node.type) {
    case 'literal':
      return node.value;

    case 'ident': {
      if (BLOCKED_PROPS.has(node.name)) return undefined;
      if (Object.prototype.hasOwnProperty.call(locals, node.name)) {
        return locals[node.name];
      }
      if (Object.prototype.hasOwnProperty.call(helpers, node.name)) {
        return helpers[node.name];
      }
      switch (node.name) {
        case 'id':
          return ctx.id;
        case 'name':
          return ctx.name;
        case 'displayName':
          return ctx.displayName;
        case 'metaType':
          return ctx.metaType;
        case 'isAbstract':
          return ctx.isAbstract;
        case 'isConnection':
          return ctx.isConnection;
        case 'isReplaceable':
          return ctx.isReplaceable;
        case 'width':
          return ctx.width;
        case 'height':
          return ctx.height;
        case 'color':
          return ctx.color;
        case 'borderColor':
          return ctx.borderColor;
        case 'textColor':
          return ctx.textColor;
        default:
          return undefined;
      }
    }

    case 'array':
      return node.elements.map((el) => evalAst(el, ctx, locals, helpers));

    case 'unary': {
      const v = evalAst(node.arg, ctx, locals, helpers);
      if (node.op === '!') return !v;
      if (node.op === '-') return -Number(v);
      return +Number(v);
    }

    case 'binary': {
      if (node.op === '&&') {
        const l = evalAst(node.left, ctx, locals, helpers);
        return l ? evalAst(node.right, ctx, locals, helpers) : l;
      }
      if (node.op === '||') {
        const l = evalAst(node.left, ctx, locals, helpers);
        return l ? l : evalAst(node.right, ctx, locals, helpers);
      }
      if (node.op === '??') {
        const l = evalAst(node.left, ctx, locals, helpers);
        return l !== null && l !== undefined ? l : evalAst(node.right, ctx, locals, helpers);
      }
      const l = evalAst(node.left, ctx, locals, helpers);
      const r = evalAst(node.right, ctx, locals, helpers);
      switch (node.op) {
        case '===':
          return l === r;
        case '!==':
          return l !== r;
        case '==':
          return l == r;
        case '!=':
          return l != r;
        case '<':
          return Number(l) < Number(r);
        case '<=':
          return Number(l) <= Number(r);
        case '>':
          return Number(l) > Number(r);
        case '>=':
          return Number(l) >= Number(r);
        case '+':
          if (typeof l === 'string' || typeof r === 'string') {
            return `${l ?? ''}${r ?? ''}`;
          }
          return Number(l) + Number(r);
        case '-':
          return Number(l) - Number(r);
        case '*':
          return Number(l) * Number(r);
        case '/': {
          const denom = Number(r);
          return denom === 0 ? 0 : Number(l) / denom;
        }
        case '%': {
          const denom = Number(r);
          return denom === 0 ? 0 : Number(l) % denom;
        }
        default:
          return undefined;
      }
    }

    case 'ternary':
      return evalAst(node.test, ctx, locals, helpers)
        ? evalAst(node.consequent, ctx, locals, helpers)
        : evalAst(node.alternate, ctx, locals, helpers);

    case 'member': {
      const obj = evalAst(node.object, ctx, locals, helpers);
      if (obj === null || obj === undefined) {
        return undefined;
      }
      const prop = node.computed
        ? evalAst(node.property, ctx, locals, helpers)
        : (node.property as { type: 'literal'; value: string }).value;
      return getSafeProperty(obj, prop);
    }

    case 'call': {
      const fn = evalAst(node.callee, ctx, locals, helpers);
      if (typeof fn !== 'function') return undefined;
      const args = node.args.map((a) => evalAst(a, ctx, locals, helpers));
      return (fn as EvalFn)(...args);
    }
  }
}

/**
 * Evaluates a CSP-safe AST expression against a `NodeRenderContext` and optional
 * loop local variables (e.g. `item`, `index`). Never uses `eval` or `new Function`.
 */
export function evaluateExpression(
  sourceOrAst: string | ExprNode,
  ctx: NodeRenderContext,
  locals: Record<string, unknown> = {},
): unknown {
  const ast = typeof sourceOrAst === 'string' ? parseExpression(sourceOrAst) : sourceOrAst;
  const helpers = buildHelpers(ctx);
  return evalAst(ast, ctx, locals, helpers);
}

export interface CompiledBinding {
  name: string;
  expr: ExprNode;
}

/**
 * Parses semicolon-separated `key: expr; key2: expr2` directive strings
 * (e.g. `data-gme-attr`, `data-gme-class`, `data-gme-style`), respecting
 * string literals, nested parentheses/brackets, and ternary `:` operators.
 */
export function parseDirectiveBindings(raw: string): CompiledBinding[] {
  const entries: string[] = [];
  let current = '';
  let quote: string | null = null;
  let depth = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < raw.length) {
        current += raw[++i]!;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === '(' || ch === '[') {
      depth++;
      current += ch;
    } else if (ch === ')' || ch === ']') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === ';' && depth === 0) {
      if (current.trim()) entries.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) entries.push(current.trim());

  const bindings: CompiledBinding[] = [];
  for (const entry of entries) {
    const colonIdx = entry.indexOf(':');
    if (colonIdx <= 0) continue;
    const name = entry.slice(0, colonIdx).trim();
    const exprSrc = entry.slice(colonIdx + 1).trim();
    if (!name || !exprSrc) continue;
    bindings.push({ name, expr: parseExpression(exprSrc) });
  }
  return bindings;
}

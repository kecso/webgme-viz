import type { SvgElementNode, SvgTextNode, SvgVNode } from './types.js';

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const XLINK_NS = 'http://www.w3.org/1999/xlink';

const DISALLOWED_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'meta',
  'link',
  'base',
]);

const URL_ATTRS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction']);

function decodeXmlEntities(str: string): string {
  return str.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, entity: string) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity.startsWith('#x')) return String.fromCodePoint(parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return String.fromCodePoint(parseInt(entity.slice(1), 10));
    return `&${entity};`;
  });
}

function escapeXmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeXmlText(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Checks whether an attribute name and value are safe against XSS / script injection.
 */
export function isSafeSvgAttribute(name: string, value: string): boolean {
  const lowerName = name.toLowerCase().trim();
  if (!lowerName) return false;
  if (lowerName.startsWith('on')) return false;

  const trimmed = value.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (URL_ATTRS.has(lowerName)) {
    if (
      trimmed.startsWith('javascript:') ||
      trimmed.startsWith('vbscript:') ||
      trimmed.startsWith('data:text/html') ||
      trimmed.startsWith('data:image/svg+xml')
    ) {
      return false;
    }
  }

  if (lowerName === 'style' || value.includes('url(') || value.includes('expression(')) {
    if (
      trimmed.includes('javascript:') ||
      trimmed.includes('vbscript:') ||
      trimmed.includes('expression(') ||
      trimmed.includes('@import')
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Lightweight zero-dependency SVG/XML parser that works identically in Node.js
 * and browsers. Returns the root `SvgElementNode` (or `null` if invalid).
 */
export function parseSvgMarkup(markup: string): SvgElementNode | null {
  let i = 0;
  const len = markup.length;
  const stack: SvgElementNode[] = [];
  let root: SvgElementNode | null = null;

  const skipWhitespace = () => {
    while (i < len && markup[i]! <= ' ') i++;
  };

  while (i < len) {
    const lt = markup.indexOf('<', i);
    if (lt === -1) {
      const text = decodeXmlEntities(markup.slice(i));
      if (stack.length > 0 && text.length > 0) {
        stack[stack.length - 1]!.children.push({ kind: 'text', text });
      }
      break;
    }

    if (lt > i) {
      const rawText = markup.slice(i, lt);
      if (stack.length > 0) {
        const text = decodeXmlEntities(rawText);
        if (text.trim().length > 0 || text === ' ') {
          stack[stack.length - 1]!.children.push({ kind: 'text', text });
        }
      }
    }

    i = lt;

    // Comment <!-- ... -->
    if (markup.startsWith('<!--', i)) {
      const end = markup.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (markup.startsWith('<![CDATA[', i)) {
      const end = markup.indexOf(']]>', i + 9);
      const text = end === -1 ? markup.slice(i + 9) : markup.slice(i + 9, end);
      if (stack.length > 0 && text.length > 0) {
        stack[stack.length - 1]!.children.push({ kind: 'text', text });
      }
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Processing instruction <? ... ?> or <!DOCTYPE ...>
    if (markup.startsWith('<?', i)) {
      const end = markup.indexOf('?>', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (markup.startsWith('<!', i)) {
      const end = markup.indexOf('>', i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Closing tag </tag>
    if (markup.startsWith('</', i)) {
      const end = markup.indexOf('>', i + 2);
      const closeName = (end === -1 ? markup.slice(i + 2) : markup.slice(i + 2, end)).trim();
      i = end === -1 ? len : end + 1;
      while (stack.length > 0) {
        const popped = stack.pop()!;
        if (popped.tag === closeName) break;
      }
      continue;
    }

    // Opening tag <tag attr="val" ...>
    i++; // skip '<'
    const tagStart = i;
    while (i < len && !' \t\r\n/>'.includes(markup[i]!)) i++;
    const tag = markup.slice(tagStart, i);
    if (!tag) break;

    const attrs: Record<string, string> = {};
    let selfClosing = false;

    while (i < len) {
      skipWhitespace();
      if (i >= len) break;
      if (markup[i] === '>') {
        i++;
        break;
      }
      if (markup[i] === '/' && markup[i + 1] === '>') {
        selfClosing = true;
        i += 2;
        break;
      }

      const attrStart = i;
      while (i < len && !' \t\r\n=/>'.includes(markup[i]!)) i++;
      const attrName = markup.slice(attrStart, i);
      if (!attrName) {
        i++;
        continue;
      }

      skipWhitespace();
      let attrValue = '';
      if (markup[i] === '=') {
        i++;
        skipWhitespace();
        const q = markup[i];
        if (q === '"' || q === "'") {
          i++;
          const valStart = i;
          while (i < len && markup[i] !== q) i++;
          attrValue = decodeXmlEntities(markup.slice(valStart, i));
          if (markup[i] === q) i++;
        } else {
          const valStart = i;
          while (i < len && !' \t\r\n/>'.includes(markup[i]!)) i++;
          attrValue = decodeXmlEntities(markup.slice(valStart, i));
        }
      }
      attrs[attrName] = attrValue;
    }

    const node: SvgElementNode = {
      kind: 'element',
      tag,
      attrs,
      children: [],
    };
    if (attrs['key'] !== undefined) {
      node.key = attrs['key'];
      delete attrs['key'];
    }

    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(node);
    } else if (!root) {
      root = node;
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root;
}

/**
 * Strips disallowed SVG elements (`<script>`, `<foreignObject>`, etc.), `on*`
 * event handlers, and dangerous `javascript:`/`vbscript:`/`@import` URIs.
 */
export function sanitizeSvgTree(node: SvgElementNode): SvgElementNode | null {
  if (DISALLOWED_TAGS.has(node.tag.toLowerCase())) {
    return null;
  }

  const cleanAttrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(node.attrs)) {
    if (isSafeSvgAttribute(k, v)) {
      cleanAttrs[k] = v;
    }
  }

  const cleanChildren: SvgVNode[] = [];
  for (const child of node.children) {
    if (child.kind === 'text') {
      if (node.tag.toLowerCase() === 'style') {
        const lower = child.text.toLowerCase();
        if (
          lower.includes('javascript:') ||
          lower.includes('expression(') ||
          lower.includes('@import')
        ) {
          continue;
        }
      }
      cleanChildren.push(child);
    } else {
      const sanitized = sanitizeSvgTree(child);
      if (sanitized) cleanChildren.push(sanitized);
    }
  }

  return {
    kind: 'element',
    tag: node.tag,
    attrs: cleanAttrs,
    children: cleanChildren,
    key: node.key,
  };
}

export function parseAndSanitizeSvg(markup: string): SvgElementNode | null {
  const parsed = parseSvgMarkup(markup);
  if (!parsed) return null;
  return sanitizeSvgTree(parsed);
}

export function cloneSvgVNode(node: SvgVNode): SvgVNode {
  if (node.kind === 'text') return { kind: 'text', text: node.text };
  return {
    kind: 'element',
    tag: node.tag,
    attrs: { ...node.attrs },
    children: node.children.map(cloneSvgVNode),
    key: node.key,
  };
}

/**
 * Serializes an `SvgVNode` back into clean SVG XML markup.
 */
export function serializeSvgVNode(node: SvgVNode): string {
  if (node.kind === 'text') return escapeXmlText(node.text);
  const attrsStr = Object.entries(node.attrs)
    .map(([k, v]) => ` ${k}="${escapeXmlAttr(v)}"`)
    .join('');
  if (node.children.length === 0) {
    return `<${node.tag}${attrsStr} />`;
  }
  const inner = node.children.map(serializeSvgVNode).join('');
  return `<${node.tag}${attrsStr}>${inner}</${node.tag}>`;
}

// ---- Fine-Grained Keyed Browser SVG DOM Reconciler ----

const DOM_KEY_PROP = '__gmeSvgKey';

interface KeyedSvgNode extends Node {
  [DOM_KEY_PROP]?: string;
}

function setDomAttribute(el: Element, name: string, value: string): void {
  if (!isSafeSvgAttribute(name, value)) return;
  if (name === 'xlink:href') {
    if (el.getAttributeNS(XLINK_NS, 'href') !== value) {
      el.setAttributeNS(XLINK_NS, 'xlink:href', value);
    }
    return;
  }
  if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
}

function createDomNode(vnode: SvgVNode, doc: Document): Node {
  if (vnode.kind === 'text') {
    return doc.createTextNode(vnode.text);
  }
  const el = doc.createElementNS(SVG_NS, vnode.tag);
  if (vnode.key !== undefined) {
    (el as KeyedSvgNode)[DOM_KEY_PROP] = vnode.key;
  }
  for (const [k, v] of Object.entries(vnode.attrs)) {
    setDomAttribute(el, k, v);
  }
  for (const child of vnode.children) {
    el.appendChild(createDomNode(child, doc));
  }
  return el;
}

function patchElementAttributes(el: Element, nextAttrs: Record<string, string>): void {
  // Remove stale attributes
  for (const attr of Array.from(el.attributes)) {
    if (!(attr.name in nextAttrs)) {
      if (attr.name === 'xlink:href') {
        el.removeAttributeNS(XLINK_NS, 'href');
      } else {
        el.removeAttribute(attr.name);
      }
    }
  }
  // Apply added / modified attributes
  for (const [k, v] of Object.entries(nextAttrs)) {
    setDomAttribute(el, k, v);
  }
}

function patchChildren(parent: Element, nextChildren: SvgVNode[], doc: Document): void {
  const existing = Array.from(parent.childNodes) as KeyedSvgNode[];
  const keyedExisting = new Map<string, KeyedSvgNode>();
  const unkeyedExisting: KeyedSvgNode[] = [];

  for (const child of existing) {
    const key = child[DOM_KEY_PROP];
    if (key !== undefined) {
      keyedExisting.set(key, child);
    } else {
      unkeyedExisting.push(child);
    }
  }

  let unkeyedIdx = 0;
  const desiredNodes: Node[] = [];

  for (const vchild of nextChildren) {
    let matched: KeyedSvgNode | undefined;

    if (vchild.kind === 'element' && vchild.key !== undefined) {
      const candidate = keyedExisting.get(vchild.key);
      if (candidate && candidate.nodeType === 1 && (candidate as Element).tagName === vchild.tag) {
        matched = candidate;
        keyedExisting.delete(vchild.key);
      }
    } else if (unkeyedIdx < unkeyedExisting.length) {
      const candidate = unkeyedExisting[unkeyedIdx]!;
      if (vchild.kind === 'text' && candidate.nodeType === 3) {
        matched = candidate;
        unkeyedIdx++;
      } else if (
        vchild.kind === 'element' &&
        candidate.nodeType === 1 &&
        (candidate as Element).tagName === vchild.tag
      ) {
        matched = candidate;
        unkeyedIdx++;
      }
    }

    if (matched) {
      if (vchild.kind === 'text') {
        if (matched.textContent !== vchild.text) {
          matched.textContent = vchild.text;
        }
      } else {
        patchElementAttributes(matched as Element, vchild.attrs);
        patchChildren(matched as Element, vchild.children, doc);
      }
      desiredNodes.push(matched);
    } else {
      desiredNodes.push(createDomNode(vchild, doc));
    }
  }

  // Remove any leftover nodes not in desiredNodes
  const desiredSet = new Set(desiredNodes);
  for (const old of existing) {
    if (!desiredSet.has(old)) {
      parent.removeChild(old);
    }
  }

  // Reorder / insert nodes in place with minimal DOM mutations
  for (let idx = 0; idx < desiredNodes.length; idx++) {
    const desired = desiredNodes[idx]!;
    const currentAtIdx = parent.childNodes[idx];
    if (currentAtIdx !== desired) {
      parent.insertBefore(desired, currentAtIdx ?? null);
    }
  }
}

/**
 * Renders a brand-new live `SVGElement` from an `SvgElementNode`.
 */
export function mountSvgVNode(vnode: SvgElementNode, doc: Document = document): SVGElement {
  return createDomNode(vnode, doc) as SVGElement;
}

/**
 * Fine-grained keyed DOM reconciler: mounts or patches `vnode` inside `container`
 * so only modified attributes, text nodes, and keyed children touch the DOM.
 */
export function patchSvgDom(
  container: Element,
  vnode: SvgElementNode,
  doc: Document = container.ownerDocument ?? document,
): SVGElement {
  const first = container.firstElementChild;
  if (first && first.tagName === vnode.tag) {
    if (vnode.key !== undefined) {
      (first as KeyedSvgNode)[DOM_KEY_PROP] = vnode.key;
    }
    patchElementAttributes(first, vnode.attrs);
    patchChildren(first, vnode.children, doc);
    return first as SVGElement;
  }
  const el = mountSvgVNode(vnode, doc);
  container.replaceChildren(el);
  return el;
}

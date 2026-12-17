import type { TextChange } from './types.js';

/** The text after `changes`, made one after the other; `null` when one of them does not fit the text. */
export function applyTextChanges(text: string, changes: readonly TextChange[]): string | null {
  let out = text;
  for (const c of changes) {
    if (c.offset < 0 || c.length < 0 || c.offset + c.length > out.length) return null;
    out = out.slice(0, c.offset) + c.text + out.slice(c.offset + c.length);
  }
  return out;
}

/**
 * Where the character at `offset` of a text is after `changes`; `null` when a change removed it.
 * Text put in at `offset` itself moves the character to the right.
 */
export function mapOffsetThroughChanges(
  offset: number,
  changes: readonly TextChange[],
): number | null {
  let p = offset;
  for (const c of changes) {
    if (p < c.offset) continue;
    if (p < c.offset + c.length) return null;
    p += c.text.length - c.length;
  }
  return p;
}

/** Above this many cells the middle of two texts is not compared line by line. */
const MAX_LCS_CELLS = 16_000_000;

/** For each line of `a`, the line of `b` it is matched with (longest common subsequence), or -1. */
function matchLines(a: readonly string[], b: readonly string[]): Int32Array {
  const match = new Int32Array(a.length).fill(-1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    match[start] = start;
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
    match[endA] = endB;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0 || n * m > MAX_LCS_CELLS) return match;

  const width = m + 1;
  const len = new Uint32Array((n + 1) * width);
  const at = (row: number, col: number): number => len[row * width + col] as number;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      len[i * width + j] =
        a[start + i] === b[start + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[start + i] === b[start + j]) {
      match[start + i] = start + j;
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return match;
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, idx) => line === b[idx]);
}

/**
 * Three-way merge of texts by lines: what `mine` and `theirs` each changed against `base`.
 * `null` when both changed the same lines, or lines next to each other, differently.
 */
export function mergeText3(base: string, mine: string, theirs: string): string | null {
  if (mine === theirs || theirs === base) return mine;
  if (mine === base) return theirs;
  const o = base.split('\n');
  const a = mine.split('\n');
  const b = theirs.split('\n');
  const toA = matchLines(o, a);
  const toB = matchLines(o, b);

  const out: string[] = [];
  let io = 0;
  let ia = 0;
  let ib = 0;
  /** The lines up to the next line all three have: taken from the side that changed them. */
  const take = (eo: number, ea: number, eb: number): boolean => {
    const co = o.slice(io, eo);
    const ca = a.slice(ia, ea);
    const cb = b.slice(ib, eb);
    if (sameLines(ca, co)) out.push(...cb);
    else if (sameLines(cb, co) || sameLines(ca, cb)) out.push(...ca);
    else return false;
    return true;
  };
  for (let k = 0; k < o.length; k += 1) {
    const ka = toA[k] as number;
    const kb = toB[k] as number;
    if (ka < 0 || kb < 0) continue;
    if (!take(k, ka, kb)) return null;
    out.push(o[k] as string);
    io = k + 1;
    ia = ka + 1;
    ib = kb + 1;
  }
  if (!take(o.length, a.length, b.length)) return null;
  return out.join('\n');
}

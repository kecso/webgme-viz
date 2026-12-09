/**
 * 32-bit FNV-1a hash over the UTF-16 code units of `text`, as 8 hex digits.
 * Fast and stable; used to build cache keys that cover the whole content.
 */
export function fnv1a32(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Cache key for template/markup content: `<prefix>:<length>:<fnv1a32>`.
 * The key depends on every character of `text`, so an edit that keeps the
 * length (e.g. a label `1040.0` → `1050.0`) yields a different key.
 */
export function markupKey(prefix: string, text: string): string {
  return `${prefix}:${text.length}:${fnv1a32(text)}`;
}

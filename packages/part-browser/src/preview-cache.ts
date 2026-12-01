import { serializeSvgVNode, type ShapeResolver } from '@webgme-viz/svg-shapes';
import type {
  GmeClientLike,
  GmeNodeLike,
  PartBrowserConfig,
  PartBrowserItem,
  PartPreviewCacheLike,
  PartPreviewStructure,
  ScopeContext,
} from '@webgme-viz/visualizer';
import { buildPartBrowserItemFromNode } from './core.js';
import {
  DEFAULT_PREVIEW_NODE_SIZE,
  renderPartPreview,
  resolvePreviewShapeResolver,
  type RenderedPartPreview,
} from './preview.js';

export interface CachedPartPreview {
  readonly id: string;
  readonly signature: string;
  /** Rendered & sanitized SVG preview, or `null` if rendering failed. */
  readonly preview: RenderedPartPreview | null;
}

export interface PartPreviewLookupOptions {
  readonly config?: PartBrowserConfig;
  readonly resolver?: ShapeResolver;
  readonly client?: GmeClientLike | null;
  readonly node?: GmeNodeLike | null;
  /** Pre-resolved structure; when omitted, `config.resolveStructure` / `item.structure` is used. */
  readonly structure?: PartPreviewStructure | null;
}

export interface PartPreviewCacheOptions {
  /** Maximum cached entries before LRU eviction (default `512`). */
  readonly maxEntries?: number;
}

export interface PartPreviewCacheStats {
  readonly size: number;
  readonly hits: number;
  readonly misses: number;
  readonly warmRuns: number;
}

export interface WarmPartPreviewOptions {
  readonly config?: PartBrowserConfig;
  readonly context?: ScopeContext;
  readonly resolver?: ShapeResolver;
  /** Optional session identifier (e.g. `projectId:branchName:commitHash`); changes clear stale entries. */
  readonly sessionKey?: string | null;
  /**
   * Optional predicate deciding which META nodes from `client.getAllMetaNodes()` to pre-warm.
   * Defaults to all non-root, non-library-root META nodes.
   */
  readonly includeNode?: (node: GmeNodeLike) => boolean;
}

export interface WarmPartPreviewResult {
  readonly total: number;
  readonly rendered: number;
  readonly hits: number;
  readonly failed: number;
}

let nextObjectId = 1;
const objectIds = new WeakMap<object, number>();

function getObjectId(obj: object | undefined | null): number {
  if (!obj) return 0;
  let id = objectIds.get(obj);
  if (id === undefined) {
    id = nextObjectId++;
    objectIds.set(obj, id);
  }
  return id;
}

function fingerprintStructure(structure?: PartPreviewStructure | null): string {
  if (!structure) return '';
  if (structure.cacheKey !== undefined) return `k:${structure.cacheKey}`;
  try {
    return JSON.stringify({
      p: structure.ports,
      r: structure.portLayoutRules,
      c: structure.children,
      d: structure.data,
    });
  } catch {
    return `ref:${getObjectId(structure)}`;
  }
}

export interface PreviewSignatureParams {
  readonly size: { readonly w: number; readonly h: number };
  readonly resolverId: number;
  readonly resolverEpoch: number;
  readonly renderPreviewId: number;
  readonly structure?: PartPreviewStructure | null;
}

/**
 * Computes a lightweight visual fingerprint for a part preview so any change to
 * a META node's name, colors, `SVGIcon`, abstract/connection flags, library
 * namespace, preview size, resolver asset epoch, or internal structure
 * invalidates that entry automatically.
 */
export function computePartPreviewSignature(
  item: PartBrowserItem,
  params: PreviewSignatureParams,
): string {
  return [
    item.id,
    item.name,
    item.color ?? '',
    item.borderColor ?? '',
    item.textColor ?? '',
    item.svgIcon ?? '',
    item.isAbstract ? '1' : '0',
    item.isConnection ? '1' : '0',
    item.namespace ?? '',
    `${params.size.w}x${params.size.h}`,
    `${params.resolverId}@${params.resolverEpoch}`,
    String(params.renderPreviewId),
    fingerprintStructure(params.structure),
  ].join('\0');
}

function defaultIncludeMetaNode(node: GmeNodeLike): boolean {
  return node.getId() !== '' && !node.isLibraryRoot?.();
}

/**
 * Headless, LRU-bounded SVG preview cache for Part Browser elements.
 *
 * - Designed to be eagerly pre-warmed right after project load via `warmFromClient(client)`
 *   because WebGME loads all META nodes upfront (`client.getAllMetaNodes()`).
 * - Automatically invalidates entries when a META node's visual properties change,
 *   when async URL SVG assets finish loading (`ShapeResolver.onShapeLoaded`), or when
 *   the open project/branch/commit session switches (`syncSession`).
 * - Leaves the door open for structured META prototypes (prototype ports, nested children)
 *   via `PartPreviewStructure` / `config.resolveStructure`.
 */
export class PartPreviewCache implements PartPreviewCacheLike {
  private readonly maxEntries: number;
  private readonly entries = new Map<string, CachedPartPreview>();
  private readonly markupCache = new WeakMap<CachedPartPreview, string>();
  private readonly resolverEpochs = new Map<number, number>();
  private readonly resolverUnsubs = new Map<number, () => void>();
  private sessionClient: GmeClientLike | null = null;
  private sessionKey: string | null = null;
  private hits = 0;
  private misses = 0;
  private warmRuns = 0;

  constructor(options: PartPreviewCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 512);
  }

  get size(): number {
    return this.entries.size;
  }

  getStats(): PartPreviewCacheStats {
    return {
      size: this.entries.size,
      hits: this.hits,
      misses: this.misses,
      warmRuns: this.warmRuns,
    };
  }

  resetStats(): void {
    this.hits = 0;
    this.misses = 0;
    this.warmRuns = 0;
  }

  /** Returns `true` if at least one cached preview exists for `id`. */
  has(id: string): boolean {
    for (const entry of this.entries.values()) {
      if (entry.id === id) return true;
    }
    return false;
  }

  /**
   * Synchronizes the cache with the active client/session (`projectId:branchName:commitHash`).
   * Clears stale entries only when the client or session actually changed, so multiple
   * Part Browsers sharing one cache do not clear each other's warmed previews.
   */
  syncSession(client: GmeClientLike | null, sessionKey?: string | null): boolean {
    const normalizedKey = sessionKey ?? null;
    if (client === this.sessionClient && normalizedKey === this.sessionKey) {
      return false;
    }
    this.sessionClient = client;
    this.sessionKey = normalizedKey;
    this.clear();
    return true;
  }

  private watchResolver(resolver: ShapeResolver): number {
    const rid = getObjectId(resolver);
    if (!this.resolverUnsubs.has(rid) && typeof resolver.onShapeLoaded === 'function') {
      const unsub = resolver.onShapeLoaded(() => {
        this.resolverEpochs.set(rid, (this.resolverEpochs.get(rid) ?? 0) + 1);
      });
      this.resolverUnsubs.set(rid, unsub);
    }
    return rid;
  }

  private resolveKeyAndSignature(
    item: PartBrowserItem,
    options: PartPreviewLookupOptions,
  ): {
    config: PartBrowserConfig;
    resolver: ShapeResolver;
    structure: PartPreviewStructure | null;
    slotKey: string;
    signature: string;
  } {
    const config = options.config ?? {};
    const resolver = options.resolver ?? resolvePreviewShapeResolver(config);
    const resolverId = this.watchResolver(resolver);
    const resolverEpoch = this.resolverEpochs.get(resolverId) ?? 0;
    const renderPreviewId = getObjectId(config.renderPreview);
    const size = config.previewNodeSize ?? DEFAULT_PREVIEW_NODE_SIZE;

    let structure: PartPreviewStructure | null;
    if (options.structure !== undefined) {
      structure = options.structure;
    } else if (config.resolveStructure) {
      const node = options.node !== undefined ? options.node : (options.client?.getNode(item.id) ?? null);
      structure = config.resolveStructure(item, node, options.client ?? null) ?? item.structure ?? null;
    } else {
      structure = item.structure ?? null;
    }

    const slotKey = `${resolverId}:${renderPreviewId}:${size.w}x${size.h}:${item.id}`;
    const signature = computePartPreviewSignature(item, {
      size,
      resolverId,
      resolverEpoch,
      renderPreviewId,
      structure,
    });

    return { config, resolver, structure, slotKey, signature };
  }

  private touchLru(slotKey: string, entry: CachedPartPreview): void {
    this.entries.delete(slotKey);
    this.entries.set(slotKey, entry);
  }

  private store(slotKey: string, entry: CachedPartPreview): void {
    if (this.entries.has(slotKey)) {
      this.entries.delete(slotKey);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(slotKey, entry);
  }

  /** Pure read-only lookup checking the entry signature without rendering on miss. */
  get(item: PartBrowserItem, options: PartPreviewLookupOptions = {}): CachedPartPreview | undefined {
    const { slotKey, signature } = this.resolveKeyAndSignature(item, options);
    const existing = this.entries.get(slotKey);
    if (existing && existing.signature === signature) {
      this.touchLru(slotKey, existing);
      this.hits++;
      return existing;
    }
    return undefined;
  }

  /**
   * Returns the cached SVG preview for `item` if its visual signature still matches;
   * otherwise renders, caches, and returns it.
   */
  getOrRender(item: PartBrowserItem, options: PartPreviewLookupOptions = {}): CachedPartPreview {
    const { config, resolver, structure, slotKey, signature } = this.resolveKeyAndSignature(item, options);
    const existing = this.entries.get(slotKey);
    if (existing && existing.signature === signature) {
      this.touchLru(slotKey, existing);
      this.hits++;
      return existing;
    }

    this.misses++;
    const preview = renderPartPreview(item, config, resolver, structure);
    const entry: CachedPartPreview = { id: item.id, signature, preview };
    this.store(slotKey, entry);
    return entry;
  }

  /** Returns the cached serialized SVG string for `item` (or `null` if rendering failed). */
  getMarkup(item: PartBrowserItem, options: PartPreviewLookupOptions = {}): string | null {
    const entry = this.getOrRender(item, options);
    if (!entry.preview) return null;
    let markup = this.markupCache.get(entry);
    if (markup === undefined) {
      markup = serializeSvgVNode(entry.preview.tree);
      this.markupCache.set(entry, markup);
    }
    return markup;
  }

  /**
   * Eagerly renders and caches previews for every loaded META node in `client`
   * (plus any custom items returned by `options.config.resolveItems`), right after
   * project/branch load when all META nodes are already available.
   */
  warmFromClient(
    client: GmeClientLike,
    options: WarmPartPreviewOptions = {},
  ): WarmPartPreviewResult {
    if (options.sessionKey !== undefined) {
      this.syncSession(client, options.sessionKey);
    } else if (this.sessionClient !== null && this.sessionClient !== client) {
      this.syncSession(client, null);
    } else {
      this.sessionClient = client;
    }

    const config = options.config ?? {};
    const resolver = options.resolver ?? resolvePreviewShapeResolver(config);
    const includeNode = options.includeNode ?? defaultIncludeMetaNode;
    const targets = new Map<string, { item: PartBrowserItem; node: GmeNodeLike | null }>();

    if (config.resolveItems) {
      const ctx = options.context ?? { activeObjectId: null, activeTabId: null };
      for (const item of config.resolveItems(ctx, client)) {
        if (!targets.has(item.id)) {
          targets.set(item.id, { item, node: client.getNode(item.id) });
        }
      }
    }

    for (const node of client.getAllMetaNodes?.() ?? []) {
      if (!includeNode(node)) continue;
      const id = node.getId();
      if (!targets.has(id)) {
        targets.set(id, { item: buildPartBrowserItemFromNode(id, node), node });
      }
    }

    let rendered = 0;
    let hits = 0;
    let failed = 0;
    for (const { item, node } of targets.values()) {
      const prevHits = this.hits;
      const entry = this.getOrRender(item, { config, resolver, client, node });
      if (this.hits > prevHits) {
        hits++;
      } else {
        rendered++;
      }
      if (!entry.preview) failed++;
    }

    this.warmRuns++;
    return { total: targets.size, rendered, hits, failed };
  }

  /** Invalidates a single part id across all resolvers/sizes, or clears the entire cache if omitted. */
  invalidate(id?: string): void {
    if (id === undefined) {
      this.clear();
      return;
    }
    for (const [slotKey, entry] of this.entries) {
      if (entry.id === id) {
        this.entries.delete(slotKey);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }

  dispose(): void {
    for (const unsub of this.resolverUnsubs.values()) unsub();
    this.resolverUnsubs.clear();
    this.resolverEpochs.clear();
    this.entries.clear();
    this.sessionClient = null;
    this.sessionKey = null;
  }
}

export function createPartPreviewCache(options?: PartPreviewCacheOptions): PartPreviewCache {
  return new PartPreviewCache(options);
}

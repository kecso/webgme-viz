import type { SceneNode } from '@webgme-viz/diagram-core';
import { DirectiveSvgShapeEngine } from './directive-engine.js';
import { RenderFnShapeEngine, ShapeEngineRegistry } from './svg-template.js';
import { templateTextKey } from './template-key.js';
import type {
  CompiledShapeTemplate,
  IShapeProvider,
  NodeRenderContext,
  ResolvedShape,
  ShapeSource,
  ShapeTerritoryRule,
} from './types.js';

export type ShapeFetcher = (url: string) => Promise<string>;

function isSvgMarkup(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith('<svg') || trimmed.startsWith('<?xml') || trimmed.startsWith('<!--');
}

function isPresetRef(value: string): boolean {
  return value.trim().startsWith('preset:');
}

function isLikelyUrl(value: string): boolean {
  const t = value.trim();
  return (
    t.startsWith('http://') ||
    t.startsWith('https://') ||
    t.startsWith('/') ||
    t.startsWith('./') ||
    t.startsWith('../') ||
    t.endsWith('.svg')
  );
}

/**
 * Resolves shapes stored directly on the WebGME node (`reg('SVGIcon')` or
 * `node.svgTemplate`), supporting inline SVG markup, preset references, or
 * server asset URLs (handed off to `ServerAssetShapeProvider`).
 */
export class ModelRegistryShapeProvider implements IShapeProvider {
  public readonly id = 'model-registry';

  constructor(private readonly registryKey = 'SVGIcon') {}

  resolveSync(ctx: NodeRenderContext, node?: SceneNode): ShapeSource | null {
    const raw = (ctx.reg(this.registryKey) ?? node?.svgTemplate) as string | undefined;
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const trimmed = raw.trim();

    if (isSvgMarkup(trimmed)) {
      return {
        kind: 'svg-markup',
        markup: trimmed,
        key: `model:${ctx.id}:${templateTextKey(trimmed)}`,
      };
    }
    if (isPresetRef(trimmed)) {
      return { kind: 'preset', presetId: trimmed };
    }
    if (isLikelyUrl(trimmed)) {
      return { kind: 'url', url: trimmed };
    }
    return null;
  }
}

export interface ServerAssetShapeProviderOptions {
  baseUrl?: string;
  maxCacheSize?: number;
  fetcher?: ShapeFetcher;
  /** Optional mapping from node context to a server asset URL when node doesn't specify one */
  resolveUrl?: (ctx: NodeRenderContext, node?: SceneNode) => string | null;
}

/**
 * Asynchronous server SVG asset loader replacing WebGME's blocking synchronous
 * `SvgManager` XHR (`$.ajax(..., { async: false })`).
 * Features bounded LRU caching and in-flight request deduplication.
 */
export class ServerAssetShapeProvider implements IShapeProvider {
  public readonly id = 'server-asset';
  private readonly cache = new Map<string, string>();
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private readonly maxCacheSize: number;
  private readonly baseUrl: string;
  private readonly fetcher: ShapeFetcher;
  private readonly resolveUrlFn?: (ctx: NodeRenderContext, node?: SceneNode) => string | null;

  constructor(options: ServerAssetShapeProviderOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
    this.maxCacheSize = options.maxCacheSize ?? 128;
    this.resolveUrlFn = options.resolveUrl;
    this.fetcher =
      options.fetcher ??
      (async (url: string) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Failed to fetch SVG asset '${url}': HTTP ${res.status}`);
        return res.text();
      });
  }

  private normalizeUrl(raw: string): string {
    if (raw.startsWith('http://') || raw.startsWith('https://') || !this.baseUrl) {
      return raw;
    }
    const base = this.baseUrl.endsWith('/') ? this.baseUrl.slice(0, -1) : this.baseUrl;
    const path = raw.startsWith('/') ? raw : `/${raw}`;
    return `${base}${path}`;
  }

  private extractUrl(ctx: NodeRenderContext, node?: SceneNode): string | null {
    const raw = (ctx.reg('SVGIcon') ?? node?.svgTemplate) as string | undefined;
    if (typeof raw === 'string' && raw.trim() && !isSvgMarkup(raw) && !isPresetRef(raw) && isLikelyUrl(raw)) {
      return this.normalizeUrl(raw.trim());
    }
    if (this.resolveUrlFn) {
      const mapped = this.resolveUrlFn(ctx, node);
      return mapped ? this.normalizeUrl(mapped) : null;
    }
    return null;
  }

  /** Pre-populates the asset cache (useful for SSR, bundles, or unit tests). */
  prime(url: string, svgMarkup: string): void {
    const normalized = this.normalizeUrl(url);
    this.setCache(normalized, svgMarkup);
  }

  private setCache(url: string, markup: string): void {
    if (this.cache.has(url)) this.cache.delete(url);
    else if (this.cache.size >= this.maxCacheSize) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(url, markup);
  }

  resolveSync(ctx: NodeRenderContext, node?: SceneNode): ShapeSource | null {
    const url = this.extractUrl(ctx, node);
    if (!url) return null;
    const cached = this.cache.get(url);
    if (cached === undefined) return null;
    // Refresh LRU position
    this.setCache(url, cached);
    return { kind: 'svg-markup', markup: cached, key: `url:${url}` };
  }

  async fetchByUrl(rawUrl: string): Promise<ShapeSource | null> {
    const url = this.normalizeUrl(rawUrl);
    const cached = this.cache.get(url);
    if (cached !== undefined) {
      this.setCache(url, cached);
      return { kind: 'svg-markup', markup: cached, key: `url:${url}` };
    }

    let pending = this.inFlight.get(url);
    if (!pending) {
      pending = this.fetcher(url)
        .then((markup) => {
          this.setCache(url, markup);
          return markup;
        })
        .catch(() => null)
        .finally(() => {
          this.inFlight.delete(url);
        });
      this.inFlight.set(url, pending);
    }

    const markup = await pending;
    if (!markup) return null;
    return { kind: 'svg-markup', markup, key: `url:${url}` };
  }

  async resolveAsync(ctx: NodeRenderContext, node?: SceneNode): Promise<ShapeSource | null> {
    const url = this.extractUrl(ctx, node);
    if (!url) return null;
    return this.fetchByUrl(url);
  }
}

/**
 * Registry of named preset shapes (e.g. `preset:default-model-box`,
 * `preset:meta-card`, `preset:meta-doc-note`, or custom DSML presets).
 */
export class PresetShapeProvider implements IShapeProvider {
  public readonly id = 'preset';
  private readonly presets = new Map<string, ShapeSource>();

  constructor(
    initialPresets?: Record<string, ShapeSource>,
    private readonly fallbackPresetId?: string,
  ) {
    if (initialPresets) {
      for (const [id, source] of Object.entries(initialPresets)) {
        this.register(id, source);
      }
    }
  }

  register(presetId: string, source: ShapeSource): void {
    this.presets.set(presetId, source);
  }

  get(presetId: string): ShapeSource | undefined {
    return this.presets.get(presetId);
  }

  resolveSync(ctx: NodeRenderContext, node?: SceneNode): ShapeSource | null {
    const requested = (ctx.reg('SVGIcon') ?? node?.svgTemplate) as string | undefined;
    if (typeof requested === 'string' && this.presets.has(requested.trim())) {
      return this.presets.get(requested.trim())!;
    }
    if (this.fallbackPresetId && this.presets.has(this.fallbackPresetId)) {
      return this.presets.get(this.fallbackPresetId)!;
    }
    return null;
  }
}

export interface ShapeResolverOptions {
  providers: IShapeProvider[];
  engines?: ShapeEngineRegistry;
  maxCompiledCacheSize?: number;
}

/**
 * Unified `IShapeProvider` resolution chain + compiled template LRU cache.
 * Supports:
 *  - Configurable priority order (e.g. Model -> Server -> Preset -> Default for
 *    ModelEditor, or Preset -> Server -> Model for MetaEditor)
 *  - Synchronous fast-path resolution with automatic background async asset fetch
 *  - `onShapeLoaded` notifications for zero-flicker canvas re-rendering
 *  - `getExtraPatterns()` aggregation compatible with `@webgme-viz/visualizer`'s
 *    `IShapePatternContributor`
 */
export class ShapeResolver {
  public readonly engines: ShapeEngineRegistry;
  private readonly providers: IShapeProvider[];
  private readonly compiledCache = new Map<string, CompiledShapeTemplate>();
  private readonly maxCompiledCacheSize: number;
  private readonly loadedListeners = new Set<(sourceKey: string) => void>();
  private readonly pendingUrls = new Set<string>();

  constructor(options: ShapeResolverOptions) {
    this.providers = [...options.providers];
    this.engines =
      options.engines ??
      new ShapeEngineRegistry([new DirectiveSvgShapeEngine(), new RenderFnShapeEngine()]);
    this.maxCompiledCacheSize = options.maxCompiledCacheSize ?? 256;
  }

  onShapeLoaded(listener: (sourceKey: string) => void): () => void {
    this.loadedListeners.add(listener);
    return () => this.loadedListeners.delete(listener);
  }

  private emitLoaded(sourceKey: string): void {
    for (const listener of this.loadedListeners) {
      listener(sourceKey);
    }
  }

  private compileCached(source: ShapeSource): CompiledShapeTemplate {
    const key =
      source.kind === 'svg-markup'
        ? (source.key ?? `svg:${templateTextKey(source.markup)}`)
        : source.kind === 'render-fn'
          ? (source.key ?? `fn:${source.render.name || 'anon'}`)
          : source.kind === 'custom'
            ? (source.key ?? `custom:${source.engineId}`)
            : null;

    if (key) {
      const existing = this.compiledCache.get(key);
      if (existing) {
        this.compiledCache.delete(key);
        this.compiledCache.set(key, existing);
        return existing;
      }
    }

    const compiled = this.engines.compile(source);
    const cacheKey = key ?? compiled.sourceKey;
    if (this.compiledCache.size >= this.maxCompiledCacheSize) {
      const oldest = this.compiledCache.keys().next().value;
      if (oldest !== undefined) this.compiledCache.delete(oldest);
    }
    this.compiledCache.set(cacheKey, compiled);
    return compiled;
  }

  private dereferencePreset(source: ShapeSource): ShapeSource | null {
    if (source.kind !== 'preset') return source;
    for (const p of this.providers) {
      if (p instanceof PresetShapeProvider) {
        const found = p.get(source.presetId);
        if (found) return found;
      }
    }
    return null;
  }

  /**
   * Synchronously resolves a shape along the provider chain.
   * If a provider yields an uncached `{ kind: 'url' }` source, kicks off an
   * async fetch in the background and falls through to the next sync provider
   * (e.g., default preset box) until the asset arrives and fires `onShapeLoaded`.
   */
  resolveSync(ctx: NodeRenderContext, node?: SceneNode): ResolvedShape | null {
    for (const provider of this.providers) {
      const raw = provider.resolveSync?.(ctx, node);
      if (!raw) continue;

      if (raw.kind === 'url') {
        // Check if any ServerAssetShapeProvider already has it warm
        const serverProvider = this.providers.find(
          (p): p is ServerAssetShapeProvider => p instanceof ServerAssetShapeProvider,
        );
        if (serverProvider) {
          const warm = serverProvider.resolveSync(ctx, node);
          if (warm) {
            const template = this.compileCached(warm);
            return { sourceKey: template.sourceKey, providerId: serverProvider.id, template };
          }
          // Kick off background fetch once
          if (!this.pendingUrls.has(raw.url)) {
            this.pendingUrls.add(raw.url);
            void serverProvider
              .fetchByUrl(raw.url)
              .then((fetched) => {
                if (fetched) {
                  const tpl = this.compileCached(fetched);
                  this.emitLoaded(tpl.sourceKey);
                }
              })
              .finally(() => {
                this.pendingUrls.delete(raw.url);
              });
          }
        }
        continue;
      }

      const resolved = this.dereferencePreset(raw);
      if (!resolved) continue;

      const template = this.compileCached(resolved);
      return {
        sourceKey: template.sourceKey,
        providerId: provider.id,
        template,
      };
    }
    return null;
  }

  /**
   * Asynchronously resolves the highest-priority shape along the provider chain,
   * awaiting any server asset fetch if needed.
   */
  async resolveAsync(ctx: NodeRenderContext, node?: SceneNode): Promise<ResolvedShape | null> {
    for (const provider of this.providers) {
      let raw: ShapeSource | null = provider.resolveSync?.(ctx, node) ?? null;

      if (raw?.kind === 'url') {
        const serverProvider = this.providers.find(
          (p): p is ServerAssetShapeProvider => p instanceof ServerAssetShapeProvider,
        );
        if (serverProvider) {
          const fetched = await serverProvider.fetchByUrl(raw.url);
          if (fetched) {
            const template = this.compileCached(fetched);
            this.emitLoaded(template.sourceKey);
            return { sourceKey: template.sourceKey, providerId: serverProvider.id, template };
          }
        }
        continue;
      }

      if (!raw && provider.resolveAsync) {
        raw = await provider.resolveAsync(ctx, node);
      }
      if (!raw) continue;

      const resolved = this.dereferencePreset(raw);
      if (!resolved) continue;

      const template = this.compileCached(resolved);
      return {
        sourceKey: template.sourceKey,
        providerId: provider.id,
        template,
      };
    }
    return null;
  }

  /**
   * Aggregates extra territory patterns from all registered providers so
   * `ShapeResolver` plugs directly into `TerritoryController` (`IShapePatternContributor`).
   */
  getExtraPatterns(
    visibleNodeIds: ReadonlySet<string>,
    client: unknown,
  ): Record<string, ShapeTerritoryRule> {
    const merged: Record<string, ShapeTerritoryRule> = {};
    for (const provider of this.providers) {
      const extra = provider.getExtraPatterns?.(visibleNodeIds, client);
      if (!extra) continue;
      for (const [id, rule] of Object.entries(extra)) {
        const existing = merged[id];
        if (!existing) {
          merged[id] = { ...rule };
        } else {
          merged[id] = {
            ...existing,
            ...rule,
            children: Math.max(existing.children ?? 0, rule.children ?? 0),
          };
        }
      }
    }
    return merged;
  }
}

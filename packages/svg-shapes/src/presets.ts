import {
  ModelRegistryShapeProvider,
  PresetShapeProvider,
  ServerAssetShapeProvider,
  ShapeResolver,
  type ServerAssetShapeProviderOptions,
} from './providers.js';
import { svg } from './svg-template.js';
import type { NodeRenderContext, SvgElementNode } from './types.js';

export const PRESET_DEFAULT_MODEL_BOX = 'preset:default-model-box';
export const PRESET_META_CARD = 'preset:meta-card';
export const PRESET_META_DOC_NOTE = 'preset:meta-doc-note';

function sanitizeClipId(id: string): string {
  return `clip_${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

/**
 * Default stretchable ModelEditor SVG preset (`preset:default-model-box`):
 * Pure SVG box with rounded body, header band, `<clipPath>` title truncation,
 * abstract dashed border, replaceable badge, `<< Connection >>` stereotype,
 * and built-in dynamic port areas on W (`inputs`), E (`outputs`), N, and S
 * with `overflow="expand"` so the box grows cleanly as ports are added.
 */
export function renderDefaultModelBoxSvg(ctx: NodeRenderContext): SvgElementNode {
  const w = Math.max(80, ctx.width);
  const h = Math.max(48, ctx.height);
  const headerH = 24;
  const fill = String(ctx.reg('color') ?? ctx.color ?? 'var(--gme-node-fill, #f5f5f5)');
  const stroke = String(ctx.reg('borderColor') ?? ctx.borderColor ?? 'var(--gme-node-stroke, #333333)');
  const textColor = String(ctx.reg('textColor') ?? ctx.textColor ?? 'var(--gme-node-text, #1f2937)');
  const clipId = sanitizeClipId(`${ctx.id}_title`);

  return svg`
    <svg viewBox="0 0 ${w} ${h}" width=${w} height=${h} class="gme-default-box" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <clipPath id=${clipId}>
          <rect x="6" y="2" width=${Math.max(12, w - 12)} height=${headerH - 2} />
        </clipPath>
      </defs>

      <rect
        x="0"
        y="0"
        width=${w}
        height=${h}
        rx="4"
        fill=${fill}
        stroke=${stroke}
        stroke-width="1.5"
        stroke-dasharray=${ctx.isAbstract ? '5,3' : 'none'}
        data-gme-stretch="xy"
      />
      <rect
        x="0.75"
        y="0.75"
        width=${Math.max(0, w - 1.5)}
        height=${headerH - 1.5}
        rx="3"
        fill="var(--gme-node-header-fill, #e6ecf5)"
        data-gme-stretch="x"
      />
      <line x1="0" y1=${headerH} x2=${w} y2=${headerH} stroke="#cbd5e1" stroke-width="1" />

      <g clip-path="url(#${clipId})">
        <text
          x=${w / 2}
          y="16"
          text-anchor="middle"
          font-size="11"
          font-weight="600"
          font-style=${ctx.isAbstract ? 'italic' : 'normal'}
          fill=${textColor}
        >${ctx.displayName}</text>
      </g>

      ${
        ctx.isConnection
          ? svg`<text x=${w / 2} y=${headerH + 14} text-anchor="middle" font-size="9" fill="#64748b">&lt;&lt; Connection &gt;&gt;</text>`
          : null
      }

      ${
        ctx.isReplaceable
          ? svg`
              <g class="gme-replaceable-badge" data-gme-action="toggle-replaceable" cursor="pointer">
                <circle cx=${w - 10} cy="12" r="5" fill="#fde047" stroke="#ca8a04" stroke-width="1" />
                <text x=${w - 10} y="15" text-anchor="middle" font-size="8" font-weight="700" fill="#713f12">R</text>
              </g>
            `
          : null
      }

      <line
        data-gme-port-area="inputs"
        data-gme-port-layout="distribute"
        data-gme-port-dir="W"
        data-gme-port-spacing="16"
        data-gme-port-overflow="expand"
        data-gme-stretch="y"
        x1="0"
        y1=${headerH + 4}
        x2="0"
        y2=${Math.max(headerH + 8, h - 4)}
        visibility="hidden"
      />
      <line
        data-gme-port-area="outputs"
        data-gme-port-layout="distribute"
        data-gme-port-dir="E"
        data-gme-port-spacing="16"
        data-gme-port-overflow="expand"
        data-gme-stretch="y"
        x1=${w}
        y1=${headerH + 4}
        x2=${w}
        y2=${Math.max(headerH + 8, h - 4)}
        visibility="hidden"
      />
      <line
        data-gme-port-area="N"
        data-gme-port-layout="distribute"
        data-gme-port-dir="N"
        data-gme-port-spacing="18"
        data-gme-port-overflow="compress"
        x1="12"
        y1="0"
        x2=${Math.max(16, w - 12)}
        y2="0"
        visibility="hidden"
      />
      <line
        data-gme-port-area="S"
        data-gme-port-layout="distribute"
        data-gme-port-dir="S"
        data-gme-port-spacing="18"
        data-gme-port-overflow="compress"
        x1="12"
        y1=${h}
        x2=${Math.max(16, w - 12)}
        y2=${h}
        visibility="hidden"
      />
    </svg>
  `;
}

/**
 * Pure-SVG MetaEditor UML Class Card preset (`preset:meta-card`):
 * Deterministic vertical stack layout (`HEADER_H = 28`, `SECTION_H = 18`,
 * `ROW_H = 17`), `<clipPath>` row truncation, declarative `data-gme-action`
 * triggers, and edge-kind-aware N/S/E/W connection guide areas.
 */
export function renderMetaClassCardSvg(ctx: NodeRenderContext): SvgElementNode {
  const meta = ctx.meta();
  const attrs = meta.attributes;
  const aspects = meta.aspects;
  const constraints = meta.constraints;

  const w = Math.max(140, ctx.width);
  const headerH = 28;
  const sectionH = 18;
  const rowH = 17;

  const attrSectionH = sectionH + Math.max(1, attrs.length) * rowH;
  const aspectSectionH = aspects.length > 0 ? sectionH + aspects.length * rowH : 0;
  const constraintSectionH = constraints.length > 0 ? sectionH + constraints.length * rowH : 0;
  const totalH = Math.max(ctx.height, headerH + attrSectionH + aspectSectionH + constraintSectionH + 8);

  const fill = String(ctx.reg('color') ?? ctx.color ?? 'var(--gme-node-fill, #ffffff)');
  const stroke = String(ctx.reg('borderColor') ?? ctx.borderColor ?? 'var(--gme-node-stroke, #334155)');
  const textColor = String(ctx.reg('textColor') ?? ctx.textColor ?? 'var(--gme-node-text, #0f172a)');
  const clipId = sanitizeClipId(`${ctx.id}_card`);

  const attrStartY = headerH + sectionH;
  const aspectY = attrStartY + Math.max(1, attrs.length) * rowH;
  const constraintY = aspectY + aspectSectionH;

  return svg`
    <svg viewBox="0 0 ${w} ${totalH}" width=${w} height=${totalH} class="gme-meta-card" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <clipPath id=${clipId}>
          <rect x="6" y="0" width=${Math.max(20, w - 12)} height=${totalH} />
        </clipPath>
      </defs>

      <rect
        x="0"
        y="0"
        width=${w}
        height=${totalH}
        rx="3"
        fill=${fill}
        stroke=${stroke}
        stroke-width="1.5"
        stroke-dasharray=${ctx.isAbstract ? '5,3' : 'none'}
      />
      <rect
        x="0.75"
        y="0.75"
        width=${w - 1.5}
        height=${headerH - 1}
        rx="2"
        fill="var(--gme-meta-header-fill, #dbeafe)"
      />

      <g clip-path="url(#${clipId})">
        <text
          x=${w / 2}
          y="18"
          text-anchor="middle"
          font-size="12"
          font-weight="600"
          font-style=${ctx.isAbstract ? 'italic' : 'normal'}
          fill=${textColor}
        >${ctx.displayName}</text>
      </g>

      <g class="gme-svg-action" data-gme-click="meta-header-abstract" cursor="pointer">
        <title>${ctx.isAbstract ? 'Abstract (click to make concrete)' : 'Concrete (click to mark abstract)'}</title>
        <rect
          x=${w - 22}
          y="6"
          width="16"
          height="16"
          rx="3"
          fill=${ctx.isAbstract ? '#fef3c7' : '#e2e8f0'}
          stroke=${ctx.isAbstract ? '#d97706' : '#94a3b8'}
          stroke-width="1"
        />
        <text
          x=${w - 14}
          y="17"
          text-anchor="middle"
          font-size="9"
          font-weight="700"
          fill=${ctx.isAbstract ? '#b45309' : '#475569'}
        >${ctx.isAbstract ? 'A' : 'C'}</text>
      </g>

      <line x1="0" y1=${headerH} x2=${w} y2=${headerH} stroke="#94a3b8" stroke-width="1" />
      <text x="8" y=${headerH + 13} font-size="10" font-weight="700" fill="#475569">ATTRIBUTES</text>

      <g class="gme-svg-action" data-gme-action="add-attribute" cursor="pointer">
        <title>Add Attribute</title>
        <rect x=${w - 22} y=${headerH + 2} width="16" height="14" rx="2" fill="#e2e8f0" />
        <text x=${w - 14} y=${headerH + 13} text-anchor="middle" font-size="12" font-weight="700" fill="#1e293b">+</text>
      </g>

      <g clip-path="url(#${clipId})">
        ${
          attrs.length === 0
            ? svg`<text key="__empty__" x="10" y=${attrStartY + 12} font-size="10" fill="#94a3b8">(none)</text>`
            : attrs.map(
                (a, idx) => svg`
                  <text
                    key=${`attr:${a.name}`}
                    x="10"
                    y=${attrStartY + idx * rowH + 12}
                    font-size="11"
                    fill="#1e293b"
                    data-gme-action=${`edit-attribute:${a.name}`}
                    cursor="pointer"
                  >${a.name}: ${a.type}</text>
                `,
              )
        }
      </g>

      ${
        aspects.length > 0
          ? svg`
              <g key="section:aspects">
                <line x1="0" y1=${aspectY} x2=${w} y2=${aspectY} stroke="#cbd5e1" stroke-width="1" />
                <text x="8" y=${aspectY + 13} font-size="10" font-weight="700" fill="#475569">ASPECTS</text>
                <g class="gme-svg-action" data-gme-action="add-aspect" cursor="pointer">
                  <title>Add Aspect</title>
                  <rect x=${w - 22} y=${aspectY + 2} width="16" height="14" rx="2" fill="#e2e8f0" />
                  <text x=${w - 14} y=${aspectY + 13} text-anchor="middle" font-size="12" font-weight="700" fill="#1e293b">+</text>
                </g>
                <g clip-path="url(#${clipId})">
                  ${aspects.map(
                    (asp, idx) => svg`
                      <text
                        key=${`asp:${asp}`}
                        x="10"
                        y=${aspectY + sectionH + idx * rowH + 12}
                        font-size="11"
                        fill="#334155"
                        data-gme-action=${`edit-aspect:${asp}`}
                        cursor="pointer"
                      >• ${asp}</text>
                    `,
                  )}
                </g>
              </g>
            `
          : null
      }

      ${
        constraints.length > 0
          ? svg`
              <g key="section:constraints">
                <line x1="0" y1=${constraintY} x2=${w} y2=${constraintY} stroke="#cbd5e1" stroke-width="1" />
                <text x="8" y=${constraintY + 13} font-size="10" font-weight="700" fill="#475569">CONSTRAINTS</text>
                <g class="gme-svg-action" data-gme-action="add-constraint" cursor="pointer">
                  <title>Add Constraint</title>
                  <rect x=${w - 22} y=${constraintY + 2} width="16" height="14" rx="2" fill="#e2e8f0" />
                  <text x=${w - 14} y=${constraintY + 13} text-anchor="middle" font-size="12" font-weight="700" fill="#1e293b">+</text>
                </g>
                <g clip-path="url(#${clipId})">
                  ${constraints.map(
                    (c, idx) => svg`
                      <text
                        key=${`con:${c}`}
                        x="10"
                        y=${constraintY + sectionH + idx * rowH + 12}
                        font-size="11"
                        fill="#334155"
                        data-gme-action=${`edit-constraint:${c}`}
                        cursor="pointer"
                      >⚡ ${c}</text>
                    `,
                  )}
                </g>
              </g>
            `
          : null
      }

      <line
        data-gme-port-area="N"
        data-gme-port-dir="N"
        data-gme-port-accept-edge="inheritance:src,mixin:src,containment,pointer,set"
        x1="14"
        y1="0"
        x2=${w - 14}
        y2="0"
        visibility="hidden"
      />
      <line
        data-gme-port-area="S"
        data-gme-port-dir="S"
        data-gme-port-accept-edge="inheritance:dst,mixin:dst,containment,pointer,set"
        x1="14"
        y1=${totalH}
        x2=${w - 14}
        y2=${totalH}
        visibility="hidden"
      />
      <line
        data-gme-port-area="W"
        data-gme-port-dir="W"
        data-gme-port-accept-edge="containment,pointer,set"
        x1="0"
        y1=${headerH}
        x2="0"
        y2=${totalH - 8}
        visibility="hidden"
      />
      <line
        data-gme-port-area="E"
        data-gme-port-dir="E"
        data-gme-port-accept-edge="containment,pointer,set"
        x1=${w}
        y1=${headerH}
        x2=${w}
        y2=${totalH - 8}
        visibility="hidden"
      />
    </svg>
  `;
}

/**
 * Pure-SVG folded-corner UML Documentation Note preset (`preset:meta-doc-note`).
 */
export function renderMetaDocNoteSvg(ctx: NodeRenderContext): SvgElementNode {
  const w = Math.max(120, ctx.width);
  const h = Math.max(64, ctx.height);
  const fold = 14;
  const noteText = String(ctx.attr('documentation') ?? ctx.displayName);
  const lines = noteText.split('\n').slice(0, Math.max(1, Math.floor((h - 18) / 14)));
  const fill = String(ctx.reg('color') ?? ctx.color ?? '#fefce8');
  const stroke = String(ctx.reg('borderColor') ?? ctx.borderColor ?? '#ca8a04');
  const clipId = sanitizeClipId(`${ctx.id}_note`);

  return svg`
    <svg viewBox="0 0 ${w} ${h}" width=${w} height=${h} class="gme-meta-doc-note" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <clipPath id=${clipId}>
          <rect x="8" y="6" width=${Math.max(12, w - fold - 12)} height=${Math.max(12, h - 12)} />
        </clipPath>
      </defs>
      <path
        d="M 0 0 L ${w - fold} 0 L ${w} ${fold} L ${w} ${h} L 0 ${h} Z"
        fill=${fill}
        stroke=${stroke}
        stroke-width="1.25"
      />
      <path
        d="M ${w - fold} 0 L ${w - fold} ${fold} L ${w} ${fold}"
        fill="#fef08a"
        stroke=${stroke}
        stroke-width="1"
      />
      <g clip-path="url(#${clipId})">
        ${lines.map(
          (line, idx) => svg`
            <text key=${`l:${idx}`} x="8" y=${20 + idx * 14} font-size="11" fill="#422006">${line}</text>
          `,
        )}
      </g>
    </svg>
  `;
}

export function createDefaultPresetProvider(): PresetShapeProvider {
  return new PresetShapeProvider(
    {
      [PRESET_DEFAULT_MODEL_BOX]: {
        kind: 'render-fn',
        key: PRESET_DEFAULT_MODEL_BOX,
        render: renderDefaultModelBoxSvg,
      },
      [PRESET_META_CARD]: {
        kind: 'render-fn',
        key: PRESET_META_CARD,
        render: renderMetaClassCardSvg,
      },
      [PRESET_META_DOC_NOTE]: {
        kind: 'render-fn',
        key: PRESET_META_DOC_NOTE,
        render: renderMetaDocNoteSvg,
      },
    },
    PRESET_DEFAULT_MODEL_BOX,
  );
}

export interface DefaultShapeResolverOptions {
  /** 'model-first' (default for ModelEditor) or 'preset-first' (default for MetaEditor) */
  mode?: 'model-first' | 'preset-first';
  serverAssets?: ServerAssetShapeProviderOptions;
  extraPresets?: Record<string, Parameters<PresetShapeProvider['register']>[1]>;
}

/**
 * Creates a ready-to-use `ShapeResolver` wired with ModelRegistry, async
 * ServerAsset, and Built-In Presets in the requested priority order.
 */
export function createDefaultShapeResolver(options: DefaultShapeResolverOptions = {}): ShapeResolver {
  const modelProvider = new ModelRegistryShapeProvider();
  const serverProvider = new ServerAssetShapeProvider(options.serverAssets);
  const presetProvider = createDefaultPresetProvider();

  if (options.extraPresets) {
    for (const [id, src] of Object.entries(options.extraPresets)) {
      presetProvider.register(id, src);
    }
  }

  const providers =
    options.mode === 'preset-first'
      ? [presetProvider, serverProvider, modelProvider]
      : [modelProvider, serverProvider, presetProvider];

  return new ShapeResolver({ providers });
}

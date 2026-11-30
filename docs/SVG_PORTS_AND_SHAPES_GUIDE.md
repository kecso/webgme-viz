# SVG Shapes & Fixed/Dynamic Port Authoring Guide

`@webgme-viz/svg-shapes` provides a 3-tier dynamic node-aware SVG rendering pipeline and an analytical fixed + dynamic SVG port solver that works identically in browsers and Node.js.

## 1. Three Shape Authoring Tiers

| Tier | Engine | CSP-Safe? | Inkscape/Figma Editable? | Best For |
| :--- | :--- | :---: | :---: | :--- |
| **Tier 1 (Default for Model SVGs)** | `DirectiveSvgShapeEngine` (`data-gme-*`) | Yes | Yes (valid XML/SVG) | Custom DSML SVGs stored in node `SVGIcon` |
| **Tier 2 (Default for Presets/Server)** | `RenderFnShapeEngine` (`svg\`...\`` / `h()`) | Yes | N/A (TypeScript/JS) | Bundled flavor presets (`MetaClassCard`, `DefaultModelBox`, charts) |
| **Tier 3 (Opt-In Legacy)** | `@webgme-viz/shape-engine-ejs` | No (`new Function`) | No | Migrating existing WebGME `<% ... %>` EJS `SVGIcon` assets |

All tiers sanitize rendered SVG markup through `parseAndSanitizeSvg` (`<script>`, `<foreignObject>`, `on*`, and `javascript:`/`vbscript:`/`@import` are stripped).

### Tier 1 Directives (`data-gme-*`)
- `data-gme-if="expr"` — conditionally include element.
- `data-gme-show="expr"` — toggle `display: none` without unmounting.
- `data-gme-for="item in expr"` or `data-gme-for="(item, idx) in expr"` + `data-gme-key="expr"` — keyed loop repetition.
- `data-gme-text="expr"` — safe escaped text content.
- `data-gme-attr="fill: reg('color') || '#fff'; width: clamp(attr('load'), 0, 100) * 1.2"` — bind SVG attributes.
- `data-gme-class="high: attr('load') > 80"` — toggle CSS classes.
- `data-gme-style="opacity: isAbstract ? 0.6 : 1"` — bind inline style properties.
- `data-gme-stretch="x" | "y" | "xy"` & `data-gme-pin="right bottom"` — stretch elements cleanly when dynamic ports expand the node.
- `data-gme-action="my-action"` — declarative click trigger routed to `FlavorActionDescriptor` / `scope.applyIntent`.

Built-in safe expression functions: `attr(name)`, `reg(key)`, `pointer(name)`, `setMembers(name)`, `children()`, `ports()`, `meta()`, `clamp`, `min`, `max`, `abs`, `round`, `floor`, `ceil`, `len`, `num`, `str`, `bool`, `upper`, `lower`, `concat`, `truncate`, `coalesce`, `format`.

### Enabling Opt-In Tier 3 Legacy EJS Migration
```ts
import { createDefaultShapeResolver } from '@webgme-viz/svg-shapes';
import { registerLegacyEjsEngine } from '@webgme-viz/shape-engine-ejs';

const resolver = createDefaultShapeResolver({ mode: 'model-first' });
registerLegacyEjsEngine(resolver); // Only intercepts SVGs containing `<%`
```

## 2. Fixed & Dynamic SVG Ports

### Fixed Port Slots (`data-gme-port`)
```xml
<g data-gme-port="clk"
   data-gme-port-dir="W"
   data-gme-port-anchor="10,76"
   data-gme-port-unused="dim"
   data-gme-port-match="metaType=ClockPort">
  <polygon points="10,70 18,76 10,82" fill="#64748b" />
  <text data-gme-port-label x="22" y="79" font-size="9">CLK</text>
</g>
```
- `data-gme-port-unused`: `'hide'` (default) | `'dim'` | `'keep'`.
- Bound child's `displayName` automatically replaces `[data-gme-port-label]` text.

### Dynamic Port Areas (`data-gme-port-area`)
Attach to any SVG geometry (`<line>`, `<polyline>`, `<polygon>`, `<rect>`, `<circle>`, `<ellipse>`, `<path>`):
```xml
<line data-gme-port-area="outputs"
      data-gme-port-layout="distribute"
      data-gme-port-dir="normal"
      data-gme-port-spacing="16"
      data-gme-port-min-spacing="10"
      data-gme-port-min-label-spacing="12"
      data-gme-port-overflow="expand"
      data-gme-port-template="#pin-tpl"
      data-gme-stretch="y"
      x1="160" y1="20" x2="160" y2="84"
      visibility="hidden" />
```
- **Layout modes:** `distribute` | `pack-start` | `pack-center` | `pack-end`.
- **Overflow policies:**
  - `expand`: grows node dimensions and re-renders stretched `data-gme-stretch` geometry + port positions cleanly.
  - `compress`: compresses pitch and auto-hides inline labels below `min-label-spacing` (preserving hover `<title>` tooltips).
  - `cluster`: caps visible ports and emits a `+N` overflow badge at the end of the guide geometry.
- **3-tier assignment precedence:** (1) Child `PortSlot` / `PortArea` registry → (2) Parent `PortLayoutRules` registry → (3) SVG `data-gme-port-match` hints & legacy `PortOrientation` / `position.x > 300` fallback.

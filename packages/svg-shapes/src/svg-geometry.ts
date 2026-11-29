import {
  solveNodePorts,
  type CardinalSide,
  type DynamicPortAreaSpec,
  type FixedPortSlotSpec,
  type Point,
  type PortChildInput,
  type PortLayoutMode,
  type PortLayoutRules,
  type PortMatcherRule,
  type PortOverflowPolicy,
  type PortSolverResult,
  type ScenePort,
} from '@webgme-viz/diagram-core';
import type {
  CompiledShapeTemplate,
  NodeRenderContext,
  PortOverflowBadge,
  SvgElementNode,
} from './types.js';

/** 2D affine transform matrix `[a, b, c, d, e, f]` matching SVG `matrix(a b c d e f)`. */
export type Matrix2D = readonly [number, number, number, number, number, number];

export const IDENTITY_MATRIX: Matrix2D = [1, 0, 0, 1, 0, 0];

export function multiplyMatrix(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function applyMatrixToPoint(m: Matrix2D, pt: Point): Point {
  const [a, b, c, d, e, f] = m;
  return {
    x: a * pt.x + c * pt.y + e,
    y: b * pt.x + d * pt.y + f,
  };
}

export function applyMatrixToVector(m: Matrix2D, vec: Point): Point {
  const [a, b, c, d] = m;
  return {
    x: a * vec.x + c * vec.y,
    y: b * vec.x + d * vec.y,
  };
}

function parseNumberList(raw: string): number[] {
  const matches = raw.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  return matches ? matches.map(Number) : [];
}

/**
 * Parses a full SVG `transform` attribute grammar (`matrix`, `translate`,
 * `scale`, `rotate`, `skewX`, `skewY`) left-to-right into a single `Matrix2D`.
 */
export function parseSvgTransform(transformStr: string | undefined): Matrix2D {
  if (!transformStr || !transformStr.trim()) return IDENTITY_MATRIX;
  let result: Matrix2D = IDENTITY_MATRIX;
  const fnRegex = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;

  while ((match = fnRegex.exec(transformStr)) !== null) {
    const fn = match[1]!;
    const args = parseNumberList(match[2]!);
    let m: Matrix2D = IDENTITY_MATRIX;

    if (fn === 'matrix' && args.length >= 6) {
      m = [args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, args[5]!];
    } else if (fn === 'translate' && args.length >= 1) {
      m = [1, 0, 0, 1, args[0]!, args[1] ?? 0];
    } else if (fn === 'scale' && args.length >= 1) {
      const sx = args[0]!;
      const sy = args[1] ?? sx;
      m = [sx, 0, 0, sy, 0, 0];
    } else if (fn === 'rotate' && args.length >= 1) {
      const rad = (args[0]! * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      if (args.length >= 3) {
        const cx = args[1]!;
        const cy = args[2]!;
        m = multiplyMatrix(
          multiplyMatrix([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]),
          [1, 0, 0, 1, -cx, -cy],
        );
      } else {
        m = [cos, sin, -sin, cos, 0, 0];
      }
    } else if (fn === 'skewX' && args.length >= 1) {
      m = [1, 0, Math.tan((args[0]! * Math.PI) / 180), 1, 0, 0];
    } else if (fn === 'skewY' && args.length >= 1) {
      m = [1, Math.tan((args[0]! * Math.PI) / 180), 0, 1, 0, 0];
    }

    result = multiplyMatrix(result, m);
  }
  return result;
}

/**
 * Computes the 2D transform mapping an SVG's `viewBox` into `(targetW, targetH)`
 * following SVG `preserveAspectRatio` rules (`none`, `meet`, `slice`).
 */
export function computeViewBoxMatrix(
  viewBoxRaw: string | undefined,
  targetW: number,
  targetH: number,
  preserveAspectRatio = 'xMidYMid meet',
): Matrix2D {
  if (!viewBoxRaw || targetW <= 0 || targetH <= 0) return IDENTITY_MATRIX;
  const nums = parseNumberList(viewBoxRaw);
  if (nums.length < 4) return IDENTITY_MATRIX;
  const [vbX, vbY, vbW, vbH] = nums as [number, number, number, number];
  if (vbW <= 0 || vbH <= 0) return IDENTITY_MATRIX;

  const par = preserveAspectRatio.trim();
  if (par === 'none') {
    const sx = targetW / vbW;
    const sy = targetH / vbH;
    return [sx, 0, 0, sy, -vbX * sx, -vbY * sy];
  }

  const [align = 'xMidYMid', meetOrSlice = 'meet'] = par.split(/\s+/);
  const scaleX = targetW / vbW;
  const scaleY = targetH / vbH;
  const s = meetOrSlice === 'slice' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);

  let offsetX = 0;
  let offsetY = 0;
  const extraX = targetW - vbW * s;
  const extraY = targetH - vbH * s;

  if (align.includes('xMid')) offsetX = extraX / 2;
  else if (align.includes('xMax')) offsetX = extraX;

  if (align.includes('YMid')) offsetY = extraY / 2;
  else if (align.includes('YMax')) offsetY = extraY;

  return [s, 0, 0, s, offsetX - vbX * s, offsetY - vbY * s];
}

// ---- Analytical SVG Path & Primitive Geometry Sampler ----

function sampleCubicBezier(
  p0: Point,
  p1: Point,
  p2: Point,
  p3: Point,
  steps = 12,
): Point[] {
  const pts: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push({
      x:
        mt * mt * mt * p0.x +
        3 * mt * mt * t * p1.x +
        3 * mt * t * t * p2.x +
        t * t * t * p3.x,
      y:
        mt * mt * mt * p0.y +
        3 * mt * mt * t * p1.y +
        3 * mt * t * t * p2.y +
        t * t * t * p3.y,
    });
  }
  return pts;
}

function sampleQuadBezier(p0: Point, p1: Point, p2: Point, steps = 10): Point[] {
  const pts: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    });
  }
  return pts;
}

function sampleEllipticalArc(
  p0: Point,
  rxIn: number,
  ryIn: number,
  xAxisRotationDeg: number,
  largeArcFlag: number,
  sweepFlag: number,
  p1: Point,
  steps = 16,
): Point[] {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0 || (p0.x === p1.x && p0.y === p1.y)) {
    return [{ ...p1 }];
  }

  const phi = (xAxisRotationDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (p0.x - p1.x) / 2;
  const dy2 = (p0.y - p1.y) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const x1p2 = x1p * x1p;
  const y1p2 = y1p * y1p;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
  const den = rx2 * y1p2 + ry2 * x1p2;
  const factor = (largeArcFlag === sweepFlag ? -1 : 1) * Math.sqrt(den === 0 ? 0 : num / den);

  const cxp = (factor * rx * y1p) / ry;
  const cyp = (factor * -ry * x1p) / rx;

  const cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) / 2;

  const angleBetween = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const ratio = len === 0 ? 1 : Math.min(1, Math.max(-1, dot / len));
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    return sign * Math.acos(ratio);
  };

  const theta1 = angleBetween(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = angleBetween(
    (x1p - cxp) / rx,
    (y1p - cyp) / ry,
    (-x1p - cxp) / rx,
    (-y1p - cyp) / ry,
  );
  if (!sweepFlag && dTheta > 0) dTheta -= Math.PI * 2;
  if (sweepFlag && dTheta < 0) dTheta += Math.PI * 2;

  const pts: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = theta1 + (dTheta * i) / steps;
    const cosT = Math.cos(t);
    const sinT = Math.sin(t);
    pts.push({
      x: cosPhi * rx * cosT - sinPhi * ry * sinT + cx,
      y: sinPhi * rx * cosT + cosPhi * ry * sinT + cy,
    });
  }
  return pts;
}

/**
 * Samples an SVG `<path d="...">` string into an ordered polyline in local path coordinates.
 */
export function sampleSvgPathD(d: string, curveSteps = 12): Point[] {
  const tokenRegex = /([MmLlHhVvCcSsQqTtAaZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  const tokens: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(d)) !== null) {
    tokens.push(m[0]);
  }

  const pts: Point[] = [];
  let cur: Point = { x: 0, y: 0 };
  let start: Point = { x: 0, y: 0 };
  let prevCubicCtrl: Point | null = null;
  let prevQuadCtrl: Point | null = null;
  let cmd = '';
  let i = 0;

  const isCmd = (s: string | undefined) => Boolean(s && /^[A-Za-z]$/.test(s));
  const readNum = () => Number(tokens[i++] ?? 0);

  while (i < tokens.length) {
    if (isCmd(tokens[i])) {
      cmd = tokens[i++]!;
    }
    if (!cmd) break;

    const rel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === 'Z') {
      pts.push({ ...start });
      cur = { ...start };
      prevCubicCtrl = null;
      prevQuadCtrl = null;
      cmd = '';
      continue;
    }

    if (upper === 'M') {
      const x = readNum() + (rel ? cur.x : 0);
      const y = readNum() + (rel ? cur.y : 0);
      cur = { x, y };
      start = { x, y };
      pts.push({ ...cur });
      // Subsequent coordinate pairs after M are implicit L
      cmd = rel ? 'l' : 'L';
      prevCubicCtrl = null;
      prevQuadCtrl = null;
    } else if (upper === 'L') {
      const x = readNum() + (rel ? cur.x : 0);
      const y = readNum() + (rel ? cur.y : 0);
      cur = { x, y };
      pts.push({ ...cur });
      prevCubicCtrl = null;
      prevQuadCtrl = null;
    } else if (upper === 'H') {
      const x = readNum() + (rel ? cur.x : 0);
      cur = { x, y: cur.y };
      pts.push({ ...cur });
      prevCubicCtrl = null;
      prevQuadCtrl = null;
    } else if (upper === 'V') {
      const y = readNum() + (rel ? cur.y : 0);
      cur = { x: cur.x, y };
      pts.push({ ...cur });
      prevCubicCtrl = null;
      prevQuadCtrl = null;
    } else if (upper === 'C') {
      const x1 = readNum() + (rel ? cur.x : 0);
      const y1 = readNum() + (rel ? cur.y : 0);
      const x2 = readNum() + (rel ? cur.x : 0);
      const y2 = readNum() + (rel ? cur.y : 0);
      const x = readNum() + (rel ? cur.x : 0);
      const y = readNum() + (rel ? cur.y : 0);
      const p1 = { x: x1, y: y1 };
      const p2 = { x: x2, y: y2 };
      const p3 = { x, y };
      pts.push(...sampleCubicBezier(cur, p1, p2, p3, curveSteps));
      cur = p3;
      prevCubicCtrl = p2;
      prevQuadCtrl = null;
    } else if (upper === 'S') {
      const p1 = prevCubicCtrl
        ? { x: 2 * cur.x - prevCubicCtrl.x, y: 2 * cur.y - prevCubicCtrl.y }
        : { ...cur };
      const x2 = readNum() + (rel ? cur.x : 0);
      const y2 = readNum() + (rel ? cur.y : 0);
      const x = readNum() + (rel ? cur.x : 0);
      const y = readNum() + (rel ? cur.y : 0);
      const p2 = { x: x2, y: y2 };
      const p3 = { x, y };
      pts.push(...sampleCubicBezier(cur, p1, p2, p3, curveSteps));
      cur = p3;
      prevCubicCtrl = p2;
      prevQuadCtrl = null;
    } else if (upper === 'Q') {
      const x1 = readNum() + (rel ? cur.x : 0);
      const y1 = readNum() + (rel ? cur.y : 0);
      const x = readNum() + (rel ? cur.x : 0);
      const y = readNum() + (rel ? cur.y : 0);
      const p1 = { x: x1, y: y1 };
      const p2 = { x, y };
      pts.push(...sampleQuadBezier(cur, p1, p2, curveSteps));
      cur = p2;
      prevQuadCtrl = p1;
      prevCubicCtrl = null;
    } else if (upper === 'T') {
      const p1: Point = prevQuadCtrl
        ? { x: 2 * cur.x - prevQuadCtrl.x, y: 2 * cur.y - prevQuadCtrl.y }
        : { ...cur };
      const x = readNum() + (rel ? cur.x : 0);
      const y = readNum() + (rel ? cur.y : 0);
      const p2 = { x, y };
      pts.push(...sampleQuadBezier(cur, p1, p2, curveSteps));
      cur = p2;
      prevQuadCtrl = p1;
      prevCubicCtrl = null;
    } else if (upper === 'A') {
      const rx = readNum();
      const ry = readNum();
      const rot = readNum();
      const largeArc = readNum();
      const sweep = readNum();
      const x = readNum() + (rel ? cur.x : 0);
      const y = readNum() + (rel ? cur.y : 0);
      const p1 = { x, y };
      pts.push(...sampleEllipticalArc(cur, rx, ry, rot, largeArc, sweep, p1, curveSteps));
      cur = p1;
      prevCubicCtrl = null;
      prevQuadCtrl = null;
    } else {
      i++;
    }
  }

  return pts;
}

/**
 * Samples any SVG geometry element (`line`, `polyline`, `polygon`, `rect`,
 * `circle`, `ellipse`, `path`) into world/node-local `Point[]` via `matrix`.
 */
export function sampleSvgElementGeometry(
  el: SvgElementNode,
  matrix: Matrix2D,
  curveSteps = 16,
): Point[] {
  const tag = el.tag.toLowerCase();
  const num = (k: string, def = 0) => {
    const v = Number(el.attrs[k]);
    return Number.isFinite(v) ? v : def;
  };

  let rawPts: Point[] = [];

  if (tag === 'line') {
    rawPts = [
      { x: num('x1'), y: num('y1') },
      { x: num('x2'), y: num('y2') },
    ];
  } else if (tag === 'polyline' || tag === 'polygon') {
    const nums = parseNumberList(el.attrs['points'] ?? '');
    for (let i = 0; i + 1 < nums.length; i += 2) {
      rawPts.push({ x: nums[i]!, y: nums[i + 1]! });
    }
    if (tag === 'polygon' && rawPts.length >= 2) {
      rawPts.push({ ...rawPts[0]! });
    }
  } else if (tag === 'rect') {
    const x = num('x');
    const y = num('y');
    const w = num('width');
    const h = num('height');
    rawPts = [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
      { x, y },
    ];
  } else if (tag === 'circle') {
    const cx = num('cx');
    const cy = num('cy');
    const r = num('r');
    const steps = Math.max(12, curveSteps);
    for (let i = 0; i <= steps; i++) {
      const a = (2 * Math.PI * i) / steps;
      rawPts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
  } else if (tag === 'ellipse') {
    const cx = num('cx');
    const cy = num('cy');
    const rx = num('rx');
    const ry = num('ry');
    const steps = Math.max(12, curveSteps);
    for (let i = 0; i <= steps; i++) {
      const a = (2 * Math.PI * i) / steps;
      rawPts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
    }
  } else if (tag === 'path' && el.attrs['d']) {
    rawPts = sampleSvgPathD(el.attrs['d'], curveSteps);
  }

  return rawPts.map((pt) => applyMatrixToPoint(matrix, pt));
}

/**
 * Optional browser-native sampler leveraging `SVGGeometryElement.getTotalLength()`
 * and `getPointAtLength()` when running against a live DOM element.
 */
export function sampleNativeSvgGeometry(
  el: SVGGeometryElement,
  sampleCount = 24,
  matrix: Matrix2D = IDENTITY_MATRIX,
): Point[] {
  const total = el.getTotalLength();
  if (total <= 0) return [];
  const count = Math.max(2, sampleCount);
  const pts: Point[] = [];
  for (let i = 0; i < count; i++) {
    const p = el.getPointAtLength((total * i) / (count - 1));
    pts.push(applyMatrixToPoint(matrix, { x: p.x, y: p.y }));
  }
  return pts;
}

// ---- Declarative SVG Port Discovery ----

function parsePortDirection(
  raw: string | undefined,
  matrix: Matrix2D,
): CardinalSide | number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (trimmed === 'normal') return undefined;

  let baseAngle: number | null = null;
  if (trimmed === 'E') baseAngle = 0;
  else if (trimmed === 'S') baseAngle = 90;
  else if (trimmed === 'W') baseAngle = 180;
  else if (trimmed === 'N') baseAngle = 270;
  else if (/^[-+]?\d+(\.\d+)?$/.test(trimmed)) baseAngle = Number(trimmed);

  if (baseAngle === null) return undefined;

  const rad = (baseAngle * Math.PI) / 180;
  const rotated = applyMatrixToVector(matrix, { x: Math.cos(rad), y: Math.sin(rad) });
  const angleDeg = ((Math.atan2(rotated.y, rotated.x) * 180) / Math.PI + 360) % 360;
  // Snap cleanly to cardinal sides if within 1 deg
  if (Math.abs(angleDeg - 0) < 1 || Math.abs(angleDeg - 360) < 1) return 'E';
  if (Math.abs(angleDeg - 90) < 1) return 'S';
  if (Math.abs(angleDeg - 180) < 1) return 'W';
  if (Math.abs(angleDeg - 270) < 1) return 'N';
  return angleDeg;
}

function parsePortMatchAttr(raw: string | undefined): PortMatcherRule | undefined {
  if (!raw || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed) as PortMatcherRule;
    } catch {
      return undefined;
    }
  }
  // Shorthand: `metaType=ClockPort; attr.role=reset; name=^clk`
  const rule: PortMatcherRule = {};
  for (const part of trimmed.split(/[;,]/)) {
    const eq = part.indexOf('=');
    const sep = eq >= 0 ? eq : part.indexOf(':');
    if (sep <= 0) continue;
    const k = part.slice(0, sep).trim();
    const v = part.slice(sep + 1).trim();
    if (k === 'metaType') {
      rule.metaType = v.includes('|') ? v.split('|').map((s) => s.trim()) : v;
    } else if (k === 'name' || k === 'namePattern') {
      rule.namePattern = v;
    } else if (k.startsWith('attr.')) {
      rule.attr = { ...(rule.attr ?? {}), [k.slice(5)]: v };
    }
  }
  return Object.keys(rule).length > 0 ? rule : undefined;
}

function parseAcceptEdgeKinds(raw: string | undefined): string[] | undefined {
  if (!raw || !raw.trim()) return undefined;
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function inferFixedSlotAnchor(el: SvgElementNode): Point {
  if (el.attrs['data-gme-port-anchor']) {
    const nums = parseNumberList(el.attrs['data-gme-port-anchor']);
    if (nums.length >= 2) return { x: nums[0]!, y: nums[1]! };
  }
  if (el.attrs['cx'] !== undefined && el.attrs['cy'] !== undefined) {
    return { x: Number(el.attrs['cx']) || 0, y: Number(el.attrs['cy']) || 0 };
  }
  if (el.attrs['x'] !== undefined && el.attrs['y'] !== undefined) {
    return {
      x: (Number(el.attrs['x']) || 0) + (Number(el.attrs['width']) || 0) / 2,
      y: (Number(el.attrs['y']) || 0) + (Number(el.attrs['height']) || 0) / 2,
    };
  }
  // Check direct geometry children for a fallback anchor
  for (const child of el.children) {
    if (child.kind === 'element') {
      const pts = sampleSvgElementGeometry(child, IDENTITY_MATRIX, 4);
      if (pts.length > 0) return pts[0]!;
    }
  }
  return { x: 0, y: 0 };
}

export interface ExtractedSvgPorts {
  fixedSlots: FixedPortSlotSpec[];
  dynamicAreas: DynamicPortAreaSpec[];
  intrinsicSize: { w: number; h: number } | null;
  stretch: { x: boolean; y: boolean };
}

/**
 * Walks an evaluated `SvgElementNode` tree, tracks analytical SVG transforms +
 * `viewBox` mapping into `(nodeWidth, nodeHeight)`, and discovers all
 * declarative fixed port slots (`data-gme-port`) and dynamic port areas
 * (`data-gme-port-area`).
 */
export function extractSvgPorts(
  svgRoot: SvgElementNode,
  nodeWidth: number,
  nodeHeight: number,
): ExtractedSvgPorts {
  const fixedSlots: FixedPortSlotSpec[] = [];
  const dynamicAreas: DynamicPortAreaSpec[] = [];
  let intrinsicSize: { w: number; h: number } | null = null;
  const stretch = { x: false, y: false };

  let rootMatrix: Matrix2D = IDENTITY_MATRIX;
  if (svgRoot.tag.toLowerCase() === 'svg') {
    const vbNums = svgRoot.attrs['viewBox'] ? parseNumberList(svgRoot.attrs['viewBox']) : [];
    const attrW = Number(svgRoot.attrs['width']);
    const attrH = Number(svgRoot.attrs['height']);
    if (vbNums.length >= 4 && vbNums[2]! > 0 && vbNums[3]! > 0) {
      intrinsicSize = { w: vbNums[2]!, h: vbNums[3]! };
      rootMatrix = computeViewBoxMatrix(
        svgRoot.attrs['viewBox'],
        nodeWidth,
        nodeHeight,
        svgRoot.attrs['preserveAspectRatio'] ?? 'none',
      );
    } else if (Number.isFinite(attrW) && attrW > 0 && Number.isFinite(attrH) && attrH > 0) {
      intrinsicSize = { w: attrW, h: attrH };
    }
  }

  const walk = (el: SvgElementNode, parentMatrix: Matrix2D) => {
    const localM = parseSvgTransform(el.attrs['transform']);
    const ctm = multiplyMatrix(parentMatrix, localM);

    const stretchAttr = el.attrs['data-gme-stretch'];
    if (stretchAttr) {
      if (stretchAttr.includes('x')) stretch.x = true;
      if (stretchAttr.includes('y')) stretch.y = true;
    }

    // 1. Fixed Port Slot (`data-gme-port="<slotId>"`)
    const slotId = el.attrs['data-gme-port'];
    if (slotId) {
      const rawAnchor = inferFixedSlotAnchor(el);
      const anchor = applyMatrixToPoint(ctm, rawAnchor);
      const dir = parsePortDirection(el.attrs['data-gme-port-dir'], ctm) ?? 'W';
      const unusedRaw = el.attrs['data-gme-port-unused'];
      const unusedPolicy: FixedPortSlotSpec['unusedPolicy'] =
        unusedRaw === 'hide' || unusedRaw === 'dim' || unusedRaw === 'keep' ? unusedRaw : 'hide';

      fixedSlots.push({
        slotId,
        anchorX: anchor.x,
        anchorY: anchor.y,
        direction: dir,
        unusedPolicy,
        defaultMatch: parsePortMatchAttr(el.attrs['data-gme-port-match']),
        acceptEdgeKinds: parseAcceptEdgeKinds(el.attrs['data-gme-port-accept-edge']),
      });
    }

    // 2. Dynamic Port Area (`data-gme-port-area="<areaId>"`)
    const areaId = el.attrs['data-gme-port-area'];
    if (areaId) {
      const guidePoints = sampleSvgElementGeometry(el, ctm);
      if (guidePoints.length >= 2) {
        const layoutRaw = el.attrs['data-gme-port-layout'] as PortLayoutMode | undefined;
        const dirRaw = el.attrs['data-gme-port-dir'];
        const direction: DynamicPortAreaSpec['direction'] =
          dirRaw === 'normal' || !dirRaw ? 'normal' : parsePortDirection(dirRaw, ctm) ?? 'normal';
        const spacing = el.attrs['data-gme-port-spacing']
          ? Number(el.attrs['data-gme-port-spacing'])
          : undefined;
        const minSpacing = el.attrs['data-gme-port-min-spacing']
          ? Number(el.attrs['data-gme-port-min-spacing'])
          : undefined;
        const minLabelSpacing = el.attrs['data-gme-port-min-label-spacing']
          ? Number(el.attrs['data-gme-port-min-label-spacing'])
          : undefined;
        const overflowRaw = el.attrs['data-gme-port-overflow'] as PortOverflowPolicy | undefined;

        dynamicAreas.push({
          areaId,
          guidePoints,
          layout: layoutRaw,
          direction,
          spacing: Number.isFinite(spacing) ? spacing : undefined,
          minSpacing: Number.isFinite(minSpacing) ? minSpacing : undefined,
          minLabelSpacing: Number.isFinite(minLabelSpacing) ? minLabelSpacing : undefined,
          overflow: overflowRaw,
          templateId: el.attrs['data-gme-port-template'],
          defaultMatch: parsePortMatchAttr(el.attrs['data-gme-port-match']),
          acceptEdgeKinds: parseAcceptEdgeKinds(el.attrs['data-gme-port-accept-edge']),
        });
      }
    }

    for (const child of el.children) {
      if (child.kind === 'element') {
        walk(child, ctm);
      }
    }
  };

  walk(svgRoot, rootMatrix);
  return { fixedSlots, dynamicAreas, intrinsicSize, stretch };
}

/**
 * Updates fixed port slots inside an evaluated SVG tree:
 * - Binds `[data-gme-port-label]` text to the assigned child's `displayName`
 * - Hides (`display: none`) or dims (`opacity: 0.35`) unused fixed slots
 */
export function applyFixedPortsToSvgTree(
  svgRoot: SvgElementNode,
  ports: readonly ScenePort[],
  fixedSlots: readonly FixedPortSlotSpec[],
): void {
  const fixedPortBySlot = new Map<string, ScenePort>();
  for (const p of ports) {
    if (p.kind === 'fixed' && p.slotOrAreaId) {
      fixedPortBySlot.set(p.slotOrAreaId, p);
    }
  }
  const slotSpecMap = new Map(fixedSlots.map((s) => [s.slotId, s]));

  const updateLabel = (el: SvgElementNode, text: string) => {
    if ('data-gme-port-label' in el.attrs) {
      el.children = [{ kind: 'text', text }];
      return;
    }
    for (const child of el.children) {
      if (child.kind === 'element') updateLabel(child, text);
    }
  };

  const walk = (el: SvgElementNode) => {
    const slotId = el.attrs['data-gme-port'];
    if (slotId) {
      const bound = fixedPortBySlot.get(slotId);
      const spec = slotSpecMap.get(slotId);
      if (bound && !bound.unused) {
        el.attrs['data-gme-port-bound-id'] = bound.id;
        updateLabel(el, bound.displayName ?? bound.name);
      } else {
        const policy = spec?.unusedPolicy ?? 'hide';
        if (policy === 'hide') {
          el.attrs['display'] = 'none';
        } else if (policy === 'dim') {
          el.attrs['opacity'] = '0.35';
        }
      }
    }
    for (const child of el.children) {
      if (child.kind === 'element') walk(child);
    }
  };

  walk(svgRoot);
}

export interface ResolveShapeAndPortsInput {
  template: CompiledShapeTemplate;
  ctx: NodeRenderContext;
  children: PortChildInput[];
  rules?: PortLayoutRules;
}

export interface ResolveShapeAndPortsResult {
  svgTree: SvgElementNode;
  size: { w: number; h: number };
  portResult: PortSolverResult;
  extracted: ExtractedSvgPorts;
  overflowBadges: PortOverflowBadge[];
}

/**
 * End-to-end Phase 2 pipeline:
 * 1. Renders the node-aware SVG shape template
 * 2. Extracts declarative fixed slots (`data-gme-port`) & dynamic areas (`data-gme-port-area`)
 * 3. Solves port placement via `solveNodePorts` (3-tier rules + overflow policies)
 * 4. If `overflow: 'expand'` grew the node beyond `(ctx.width, ctx.height)`,
 *    re-renders at the expanded size and re-solves so stretched geometry & port coordinates stay exact
 * 5. Updates fixed slot labels / unused visibility directly on the SVG tree
 */
export function resolveShapeAndPorts(input: ResolveShapeAndPortsInput): ResolveShapeAndPortsResult {
  const { template, ctx, children, rules } = input;
  let width = ctx.width;
  let height = ctx.height;

  let svgTree = template.render(ctx);
  let extracted = extractSvgPorts(svgTree, width, height);

  let portResult = solveNodePorts({
    ownerNodeId: ctx.id,
    nodeWidth: width,
    nodeHeight: height,
    fixedSlots: extracted.fixedSlots,
    dynamicAreas: extracted.dynamicAreas,
    children,
    rules,
  });

  // If `overflow: 'expand'` recommended a larger size, re-render & re-solve at the expanded size
  if (
    portResult.recommendedSize.w > width ||
    portResult.recommendedSize.h > height
  ) {
    width = portResult.recommendedSize.w;
    height = portResult.recommendedSize.h;
    const expandedCtx: NodeRenderContext = {
      ...ctx,
      width,
      height,
      attr: (n) => ctx.attr(n),
      reg: (k) => ctx.reg(k),
      pointer: (n) => ctx.pointer(n),
      setMembers: (n) => ctx.setMembers(n),
      children: () => ctx.children(),
      ports: () => ctx.ports(),
      meta: () => ctx.meta(),
    };
    svgTree = template.render(expandedCtx);
    extracted = extractSvgPorts(svgTree, width, height);
    portResult = solveNodePorts({
      ownerNodeId: ctx.id,
      nodeWidth: width,
      nodeHeight: height,
      fixedSlots: extracted.fixedSlots,
      dynamicAreas: extracted.dynamicAreas,
      children,
      rules,
    });
  }

  applyFixedPortsToSvgTree(svgTree, portResult.ports, extracted.fixedSlots);

  const overflowBadges: PortOverflowBadge[] = [];
  for (const [areaId, count] of Object.entries(portResult.overflowCounts)) {
    if (count > 0 && portResult.overflowAnchors[areaId]) {
      overflowBadges.push({
        areaId,
        count,
        anchor: portResult.overflowAnchors[areaId]!,
      });
    }
  }

  return {
    svgTree,
    size: { w: width, h: height },
    portResult,
    extracted,
    overflowBadges,
  };
}

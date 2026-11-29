import { SideMask, type CardinalSide, type Point, type ScenePort } from './types.js';

export type PortLayoutMode = 'distribute' | 'pack-start' | 'pack-center' | 'pack-end';
export type PortOverflowPolicy = 'expand' | 'compress' | 'cluster';

export interface FixedPortSlotSpec {
  slotId: string;
  anchorX: number;
  anchorY: number;
  direction: CardinalSide | number;
  unusedPolicy?: 'hide' | 'dim' | 'keep';
  /** Optional default matcher Hint embedded on the SVG itself */
  defaultMatch?: PortMatcherRule;
  acceptEdgeKinds?: string[];
}

export interface DynamicPortAreaSpec {
  areaId: string;
  /** Guide polyline in node-local coordinates (2 points = line segment, N points = polyline) */
  guidePoints: Point[];
  layout?: PortLayoutMode;
  direction?: CardinalSide | 'normal' | number;
  spacing?: number;
  minSpacing?: number;
  /** Pitch threshold below which dynamic port labels auto-hide under 'compress' overflow (default 12) */
  minLabelSpacing?: number;
  overflow?: PortOverflowPolicy;
  /** Optional SVG <defs> template reference (e.g. '#pin-tpl') */
  templateId?: string;
  defaultMatch?: PortMatcherRule;
  acceptEdgeKinds?: string[];
}

export interface PortMatcherRule {
  metaType?: string | string[];
  namePattern?: string;
  attr?: Record<string, unknown>;
}

export interface PortLayoutRules {
  fixed?: Array<{ slot: string; match: PortMatcherRule }>;
  areas?: Array<{
    area: string;
    match: PortMatcherRule;
    sortBy?: 'position.y' | 'position.x' | 'name';
  }>;
  fallbackArea?: string;
}

export interface PortChildInput {
  id: string;
  name: string;
  displayName?: string;
  metaType?: string;
  attributes?: Record<string, unknown>;
  /** Explicit instance override: child registry `PortSlot` */
  portSlot?: string;
  /** Explicit instance override: child registry `PortArea` */
  portArea?: string;
  /** Legacy WebGME `PortOrientation` registry ('N' | 'E' | 'S' | 'W') */
  legacyOrientation?: CardinalSide;
  /** Legacy WebGME `position` registry ({ x, y }) */
  legacyPosition?: Point;
  svgIcon?: string;
}

export interface PortSolverInput {
  ownerNodeId: string;
  nodeWidth: number;
  nodeHeight: number;
  fixedSlots: FixedPortSlotSpec[];
  dynamicAreas: DynamicPortAreaSpec[];
  children: PortChildInput[];
  rules?: PortLayoutRules;
}

export interface PortSolverResult {
  ports: ScenePort[];
  /** Suggested expanded dimensions if an area with `overflow: 'expand'` exceeded its guide length */
  recommendedSize: { w: number; h: number };
  /** Number of overflowed ports per area when `overflow: 'cluster'` is active */
  overflowCounts: Record<string, number>;
  /** Anchor coordinates for '+N' cluster badges when `overflow: 'cluster'` is active */
  overflowAnchors: Record<string, Point>;
}

export function directionToAngleAndMask(
  dir: CardinalSide | number | undefined,
  fallbackAngle = 0,
): { angleDeg: number; sideMask: SideMask } {
  if (typeof dir === 'number') {
    const normalized = ((dir % 360) + 360) % 360;
    if (normalized >= 315 || normalized < 45) return { angleDeg: normalized, sideMask: SideMask.E };
    if (normalized >= 45 && normalized < 135) return { angleDeg: normalized, sideMask: SideMask.S };
    if (normalized >= 135 && normalized < 225) return { angleDeg: normalized, sideMask: SideMask.W };
    return { angleDeg: normalized, sideMask: SideMask.N };
  }
  switch (dir) {
    case 'N':
      return { angleDeg: 270, sideMask: SideMask.N };
    case 'E':
      return { angleDeg: 0, sideMask: SideMask.E };
    case 'S':
      return { angleDeg: 90, sideMask: SideMask.S };
    case 'W':
      return { angleDeg: 180, sideMask: SideMask.W };
    default:
      return directionToAngleAndMask(fallbackAngle);
  }
}

function matchesRule(child: PortChildInput, rule: PortMatcherRule | undefined): boolean {
  if (!rule) return false;
  if (rule.metaType !== undefined) {
    const allowed = Array.isArray(rule.metaType) ? rule.metaType : [rule.metaType];
    if (!child.metaType || !allowed.includes(child.metaType)) return false;
  }
  if (rule.namePattern !== undefined) {
    try {
      if (!new RegExp(rule.namePattern).test(child.name)) return false;
    } catch {
      if (child.name !== rule.namePattern) return false;
    }
  }
  if (rule.attr !== undefined) {
    const attrs = child.attributes ?? {};
    for (const [key, expected] of Object.entries(rule.attr)) {
      if (attrs[key] !== expected) return false;
    }
  }
  return true;
}

function polylineLength(pts: Point[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

function samplePolyline(
  pts: Point[],
  distance: number,
  centroid: Point,
): { point: Point; outwardAngleDeg: number } {
  if (pts.length === 0) return { point: { x: 0, y: 0 }, outwardAngleDeg: 0 };
  if (pts.length === 1) return { point: { ...pts[0]! }, outwardAngleDeg: 0 };

  let remaining = Math.max(0, distance);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen === 0) continue;
    if (remaining <= segLen || i === pts.length - 1) {
      const t = Math.min(1, remaining / segLen);
      const point = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      // Compute perpendicular normal pointing away from node centroid
      const dx = (b.x - a.x) / segLen;
      const dy = (b.y - a.y) / segLen;
      const n1 = { x: -dy, y: dx };
      const n2 = { x: dy, y: -dx };
      const toCenter = { x: point.x - centroid.x, y: point.y - centroid.y };
      const dot1 = n1.x * toCenter.x + n1.y * toCenter.y;
      const chosen = dot1 >= 0 ? n1 : n2;
      const outwardAngleDeg = ((Math.atan2(chosen.y, chosen.x) * 180) / Math.PI + 360) % 360;
      return { point, outwardAngleDeg };
    }
    remaining -= segLen;
  }

  return { point: { ...pts[pts.length - 1]! }, outwardAngleDeg: 0 };
}

function legacyAreaForChild(child: PortChildInput, availableAreaIds: Set<string>): string | null {
  const orientation =
    child.legacyOrientation ?? ((child.legacyPosition?.x ?? 0) > 300 ? 'E' : 'W');
  const candidates: Record<CardinalSide, string[]> = {
    N: ['N', 'top', 'north'],
    E: ['E', 'right', 'east', 'outputs'],
    S: ['S', 'bottom', 'south'],
    W: ['W', 'left', 'west', 'inputs'],
  };
  for (const name of candidates[orientation]) {
    if (availableAreaIds.has(name)) return name;
  }
  return null;
}

/**
 * Solves both Fixed SVG Port Slots and Dynamic SVG Port Areas using the
 * 3-tier precedence pipeline:
 *   1. Explicit child override (`PortSlot` / `PortArea`)
 *   2. Parent `PortLayoutRules` (metaType / attr / namePattern)
 *   3. SVG default hints & legacy `PortOrientation` / `position.x > 300` fallback
 */
export function solveNodePorts(input: PortSolverInput): PortSolverResult {
  const { ownerNodeId, nodeWidth, nodeHeight, fixedSlots, dynamicAreas, children, rules } = input;
  const fixedMap = new Map(fixedSlots.map((s) => [s.slotId, s]));
  const areaMap = new Map(dynamicAreas.map((a) => [a.areaId, a]));
  const areaIds = new Set(areaMap.keys());

  const assignedFixed = new Map<string, PortChildInput>();
  const assignedDynamic = new Map<string, PortChildInput[]>();
  for (const area of dynamicAreas) assignedDynamic.set(area.areaId, []);

  // Pass 1: Assign each child port to either a fixed slot or a dynamic area
  for (const child of children) {
    // Tier 1: Explicit instance override
    if (child.portSlot && fixedMap.has(child.portSlot) && !assignedFixed.has(child.portSlot)) {
      assignedFixed.set(child.portSlot, child);
      continue;
    }
    if (child.portArea && areaMap.has(child.portArea)) {
      assignedDynamic.get(child.portArea)!.push(child);
      continue;
    }

    // Tier 2: Parent PortLayoutRules (fixed first, then areas)
    let matched = false;
    if (rules?.fixed) {
      for (const rule of rules.fixed) {
        if (fixedMap.has(rule.slot) && !assignedFixed.has(rule.slot) && matchesRule(child, rule.match)) {
          assignedFixed.set(rule.slot, child);
          matched = true;
          break;
        }
      }
    }
    if (matched) continue;

    if (rules?.areas) {
      for (const rule of rules.areas) {
        if (areaMap.has(rule.area) && matchesRule(child, rule.match)) {
          assignedDynamic.get(rule.area)!.push(child);
          matched = true;
          break;
        }
      }
    }
    if (matched) continue;

    // Tier 3: SVG-embedded default hints
    for (const slot of fixedSlots) {
      if (!assignedFixed.has(slot.slotId) && matchesRule(child, slot.defaultMatch)) {
        assignedFixed.set(slot.slotId, child);
        matched = true;
        break;
      }
    }
    if (matched) continue;

    for (const area of dynamicAreas) {
      if (matchesRule(child, area.defaultMatch)) {
        assignedDynamic.get(area.areaId)!.push(child);
        matched = true;
        break;
      }
    }
    if (matched) continue;

    // Fallback: configured fallbackArea or legacy PortOrientation / position.x > 300
    const fallback =
      (rules?.fallbackArea && areaMap.has(rules.fallbackArea) ? rules.fallbackArea : null) ??
      legacyAreaForChild(child, areaIds) ??
      dynamicAreas[0]?.areaId ??
      null;

    if (fallback) {
      assignedDynamic.get(fallback)!.push(child);
    }
  }

  const ports: ScenePort[] = [];
  const overflowCounts: Record<string, number> = {};
  const overflowAnchors: Record<string, Point> = {};
  let recommendedW = nodeWidth;
  let recommendedH = nodeHeight;
  const centroid: Point = { x: nodeWidth / 2, y: nodeHeight / 2 };

  // Emit Fixed Ports (including unused slots if policy is 'dim' or 'keep')
  for (const slot of fixedSlots) {
    const child = assignedFixed.get(slot.slotId);
    const { angleDeg, sideMask } = directionToAngleAndMask(slot.direction);
    if (child) {
      ports.push({
        id: child.id,
        ownerNodeId,
        name: child.name,
        displayName: child.displayName ?? child.name,
        localX: slot.anchorX,
        localY: slot.anchorY,
        angleDeg,
        sideMask,
        kind: 'fixed',
        slotOrAreaId: slot.slotId,
        acceptEdgeKinds: slot.acceptEdgeKinds,
        metaType: child.metaType,
        svgIcon: child.svgIcon,
        unused: false,
        tooltip: child.displayName ?? child.name,
      });
    } else if (slot.unusedPolicy && slot.unusedPolicy !== 'hide') {
      ports.push({
        id: `slot:${slot.slotId}`,
        ownerNodeId,
        name: slot.slotId,
        displayName: slot.slotId,
        localX: slot.anchorX,
        localY: slot.anchorY,
        angleDeg,
        sideMask,
        kind: 'fixed',
        slotOrAreaId: slot.slotId,
        acceptEdgeKinds: slot.acceptEdgeKinds,
        unused: true,
        tooltip: slot.slotId,
      });
    }
  }

  // Emit Dynamic Ports distributed along each guide geometry
  for (const area of dynamicAreas) {
    const areaChildren = assignedDynamic.get(area.areaId) ?? [];
    if (areaChildren.length === 0) continue;

    // Deterministic sorting
    const rule = rules?.areas?.find((r) => r.area === area.areaId);
    const sortBy = rule?.sortBy ?? 'position.y';
    areaChildren.sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name);
      if (sortBy === 'position.x') {
        return (a.legacyPosition?.x ?? 0) - (b.legacyPosition?.x ?? 0) || a.name.localeCompare(b.name);
      }
      return (a.legacyPosition?.y ?? 0) - (b.legacyPosition?.y ?? 0) || a.name.localeCompare(b.name);
    });

    const layout = area.layout ?? 'distribute';
    const spacing = area.spacing ?? 18;
    const minSpacing = area.minSpacing ?? 10;
    const minLabelSpacing = area.minLabelSpacing ?? 12;
    const overflow = area.overflow ?? 'compress';
    const guideLen = polylineLength(area.guidePoints);

    let visibleChildren = areaChildren;
    let effectiveGuidePoints = area.guidePoints;
    let effectiveGuideLen = guideLen;

    const requiredLen = areaChildren.length * spacing;
    if (requiredLen > guideLen && guideLen > 0) {
      if (overflow === 'expand') {
        const first = area.guidePoints[0]!;
        const last = area.guidePoints[area.guidePoints.length - 1]!;
        const isVertical = Math.abs(last.y - first.y) >= Math.abs(last.x - first.x);
        const delta = requiredLen - guideLen;
        if (isVertical) {
          recommendedH = Math.max(recommendedH, nodeHeight + delta);
          effectiveGuidePoints = area.guidePoints.map((p, idx) =>
            idx === area.guidePoints.length - 1 ? { x: p.x, y: p.y + delta } : p,
          );
        } else {
          recommendedW = Math.max(recommendedW, nodeWidth + delta);
          effectiveGuidePoints = area.guidePoints.map((p, idx) =>
            idx === area.guidePoints.length - 1 ? { x: p.x + delta, y: p.y } : p,
          );
        }
        effectiveGuideLen = polylineLength(effectiveGuidePoints);
      } else if (overflow === 'cluster') {
        const maxCount = Math.max(1, Math.floor(guideLen / Math.max(minSpacing, 1)));
        if (areaChildren.length > maxCount) {
          overflowCounts[area.areaId] = areaChildren.length - maxCount;
          const endSample = samplePolyline(effectiveGuidePoints, effectiveGuideLen, centroid);
          overflowAnchors[area.areaId] = endSample.point;
          visibleChildren = areaChildren.slice(0, maxCount);
        }
      }
    }

    const n = visibleChildren.length;
    const effectivePitch =
      layout === 'distribute'
        ? effectiveGuideLen / (n + 1)
        : Math.min(spacing, effectiveGuideLen / Math.max(n, 1));
    const hideLabel = overflow === 'compress' && n > 1 && effectivePitch < minLabelSpacing;

    for (let i = 0; i < n; i++) {
      const child = visibleChildren[i]!;
      let dist: number;
      if (layout === 'distribute') {
        dist = ((i + 1) / (n + 1)) * effectiveGuideLen;
      } else if (layout === 'pack-start') {
        dist = effectivePitch * (i + 0.5);
      } else if (layout === 'pack-end') {
        dist = effectiveGuideLen - effectivePitch * (n - i - 0.5);
      } else {
        // pack-center
        const span = effectivePitch * (n - 1);
        const start = (effectiveGuideLen - span) / 2;
        dist = start + i * effectivePitch;
      }

      const sampled = samplePolyline(effectiveGuidePoints, dist, centroid);
      const { angleDeg, sideMask } =
        area.direction === 'normal' || area.direction === undefined
          ? directionToAngleAndMask(sampled.outwardAngleDeg)
          : directionToAngleAndMask(area.direction);

      ports.push({
        id: child.id,
        ownerNodeId,
        name: child.name,
        displayName: child.displayName ?? child.name,
        localX: sampled.point.x,
        localY: sampled.point.y,
        angleDeg,
        sideMask,
        kind: 'dynamic',
        slotOrAreaId: area.areaId,
        acceptEdgeKinds: area.acceptEdgeKinds,
        metaType: child.metaType,
        svgIcon: child.svgIcon,
        unused: false,
        hideLabel,
        templateId: area.templateId,
        tooltip: child.displayName ?? child.name,
      });
    }
  }

  return {
    ports,
    recommendedSize: { w: recommendedW, h: recommendedH },
    overflowCounts,
    overflowAnchors,
  };
}

/**
 * Checks whether a port allows a connection of the given edge kind and role
 * (e.g., MetaEditor inheritance/mixin North-out / South-in restriction).
 */
export function portAcceptsEdgeKind(
  port: ScenePort,
  edgeKind: string | undefined,
  role: 'src' | 'dst',
): boolean {
  if (!port.acceptEdgeKinds || port.acceptEdgeKinds.length === 0 || !edgeKind) {
    return true;
  }
  return (
    port.acceptEdgeKinds.includes('*') ||
    port.acceptEdgeKinds.includes(edgeKind) ||
    port.acceptEdgeKinds.includes(`${edgeKind}:${role}`)
  );
}

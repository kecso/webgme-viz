import type { SceneBadge, SceneDiffStatus, SceneNode } from '@webgme-viz/diagram-core';
import type { ConflictInfo, DiffMergeAttribution, GmeNodeLike, MergeChoice } from './gme-client.js';

/**
 * How a merge shows which side changed an element: a class (`side-mine`, `side-theirs`,
 * `side-both`, `is-dropped`) the canvas colours. The colour is the notation; no badge names the side.
 */
export function sideAnnotation(
  attribution: DiffMergeAttribution | null | undefined,
): { classes: string[]; dropped: boolean } | null {
  const sides = (attribution?.sides ?? []).filter((x) => x === 'mine' || x === 'theirs');
  if (sides.length === 0) return null;
  const both = sides.length > 1;
  const side = both ? 'both' : sides[0]!;
  const classes = [`side-${side}`];
  const dropped = Boolean(attribution?.dropped);
  if (dropped) classes.push('is-dropped');
  return { classes, dropped };
}

/** What a merge adds to a drawn element: the part of a scene node that annotation touches (a table row can use a plain object). */
export type DiffTarget = Pick<SceneNode, 'id' | 'status' | 'ghost' | 'opacity' | 'badges' | 'cssClass' | 'data'>;

// Where the conflict is in the list ("2/5") and, in the tooltip, its kind; the explanation is in the list.
// A conflict that has its choice is quiet and says which side was picked.
const choiceOf = (c: ConflictInfo): MergeChoice | null => c.choice ?? c.currentChoice ?? null;
const choiceWords = (choices: readonly MergeChoice[]): string =>
  [...new Set(choices)].map((x) => (x === 'none' ? 'neither' : x)).join(', ');
const decidedNote = (choices: readonly MergeChoice[]): string => `Decided: keep ${choiceWords(choices)}.`;
// What the conflict is about, in a line (the explanation is in the list).
const said = (c: ConflictInfo): string => {
  const t = String(c.summary ?? '').replace(/\s+/g, ' ').trim();
  return t ? `: ${t.length > 90 ? `${t.slice(0, 89)}…` : t}` : '';
};
const conflictBadge = (conflicts: readonly ConflictInfo[]): SceneBadge => {
  const placed = conflicts.filter((c) => c.position !== undefined);
  const choices = conflicts.map(choiceOf);
  const decided = conflicts.length > 0 && choices.every(Boolean);
  const note = decided ? `\n${decidedNote(choices as MergeChoice[])}` : '';
  const tone = decided ? ('muted' as const) : ('danger' as const);
  if (placed.length === 0) {
    const kinds = conflicts.map((c) => c.kind).filter(Boolean);
    return { text: '!', tone, title: (kinds.length > 0 ? `Conflict · ${kinds.join(', ')}` : 'Conflicted') + note };
  }
  const at = [...new Set(placed.map((c) => c.position as number))].sort((x, y) => x - y);
  return {
    text: `!${at.join(',')}/${placed[0]!.total ?? '?'}`,
    tone,
    title: placed.map((c) => `Conflict ${c.position}/${c.total ?? '?'} · ${c.kind}${said(c)}`).join('\n') + note,
  };
};
// The conflicts of an element: the flavor's (which counts a mirror's) else the client's own.
const conflictsOf = (node: DiffTarget, g: GmeNodeLike): readonly ConflictInfo[] => {
  const own = node.data?.conflicts;
  return Array.isArray(own) && own.length > 0 ? (own as ConflictInfo[]) : (g.getConflicts?.() ?? []);
};
const statusBadge = (status: SceneDiffStatus, conflicts: readonly ConflictInfo[]): SceneBadge | null => {
  switch (status) {
    case 'added':
      return { text: '+', tone: 'success', title: 'Added' };
    case 'modified':
      return { text: '~', tone: 'info', title: 'Modified' };
    case 'deleted':
      return { text: '-', tone: 'danger', title: 'Deleted (ghost)' };
    case 'moved':
      return { text: 'M', tone: 'accent', title: 'Moved' };
    case 'conflicted':
      return conflictBadge(conflicts);
    case 'soft-warning':
      return { text: '!', tone: 'warning', title: 'Soft warning' };
    default:
      return null;
  }
};

// Conflicts inside this element: loud, and a button that goes to the element each one is on.
const descendantBadge = (n: number, decided = 0, choices: readonly MergeChoice[] = []): SceneBadge => {
  // Every one has a choice: quiet, and still a button to go and look.
  if (n > 0 && decided >= n) {
    return {
      text: `▼${n}`,
      tone: 'muted',
      action: 'diff:descendants',
      title: `${n} conflict(s) inside, all decided. ${decidedNote(choices)} Click to go to the element.`,
    };
  }
  const left = n - decided;
  return {
    text: `▼${left}`,
    tone: 'alert',
    strong: true,
    action: 'diff:descendants',
    title:
      `${left} conflict(s) inside${decided > 0 ? ` still to decide (${decided} of ${n} decided)` : ''}. ` +
      'Click to go to the element; click again for the next.',
  };
};
// The opposing edit(s) of the conflict this element is in: a button that goes there (on this diagram a selection).
// "Inside" is only said where going into the element opens a diagram that shows it.
const g_hasDeeper = (g: GmeNodeLike): boolean => g.hasDeeperDiagram?.() !== false;
const opposingBadge = (g: GmeNodeLike, selfId: string): SceneBadge | null => {
  // Operations when the client counts them (a connection with its ends is one), else the elements that oppose.
  const n = g.getOpposingCount?.() ?? (g.getOpposingEdits?.() ?? []).filter((id) => id !== selfId).length;
  if (n <= 0) return null;
  const decision = g.getOpposingDecision?.();
  if (decision?.decided) {
    return {
      text: `⇄${n}`,
      tone: 'muted',
      action: 'diff:opposing',
      title: `${n} opposing edit(s). ${decidedNote(decision.choices)} Click to go there.`,
    };
  }
  return { text: `⇄${n}`, tone: 'both', strong: true, action: 'diff:opposing', title: `${n} opposing edit(s). Click to go there.` };
};

// The conflicts an element holds (its ports, its attributes) that no diagram below it shows: they are on its box, so
// the box says so, one badge that lists them all. Where going inside opens a diagram, the badge of the conflicts inside does.
const heldHere = (g: GmeNodeLike): readonly ConflictInfo[] => {
  const summary = g.getSubtreeDiffSummary?.();
  if (!summary || summary.descendantConflicts <= 0 || g_hasDeeper(g)) return [];
  return (g.getHeldConflicts?.() ?? []).filter((c) => c.position !== undefined || c.kind);
};
const byConflict = (a: readonly ConflictInfo[], b: readonly ConflictInfo[]): ConflictInfo[] => {
  const out = new Map<string, ConflictInfo>();
  for (const c of [...a, ...b]) if (!out.has(c.conflictId)) out.set(c.conflictId, c);
  return [...out.values()].sort((x, y) => (x.position ?? 0) - (y.position ?? 0));
};

/**
 * Puts a merge's marks on one drawn element (the scene node of a diagram, or a stand-in for a table row): its status, the ghost look
 * of what a side removed, the badges (conflicts, inside, opposing, moved) and the side classes. `gmeNode` is the element as the
 * client has it (the merge overlay answers `getDiffStatus` and the rest). The diagrams and the tables read the same answers here.
 */
export function annotateDiffNode(node: DiffTarget, gmeNode: GmeNodeLike): void {
  // The flavor's status counts a mirror of the element (a usage whose type changed), the client's own does not.
  const status = node.status ?? gmeNode.getDiffStatus?.();
  if (gmeNode.isGhost?.() && node.ghost === undefined) {
    node.ghost = true;
    node.opacity = node.opacity ?? 0.55;
  }
  if (status && status !== 'unchanged') {
    if (!node.status) node.status = status;
    if (node.ghost === undefined && status === 'deleted') {
      node.ghost = true;
      node.opacity = node.opacity ?? 0.55;
    }
    const badges: SceneBadge[] = [...(node.badges ?? [])];
    const own = conflictsOf(node, gmeNode);
    const held = heldHere(gmeNode);
    // One "!" per element, listing every conflict it is in or holds.
    const all = status === 'conflicted' || held.length > 0 ? byConflict(own, held) : own;
    const sb = status === 'conflicted' || held.length === 0 ? statusBadge(status, all) : null;
    const flavorAt = status === 'conflicted' ? badges.findIndex((b) => b.text.startsWith('!') && (b.tone === 'danger' || b.tone === 'muted')) : -1;
    if (flavorAt >= 0) {
      // A flavor that put a conflict badge on the element itself keeps it, with the held conflicts added to it.
      if (held.some((c) => !own.some((o) => o.conflictId === c.conflictId))) badges[flavorAt] = conflictBadge(all);
    } else if (sb && !badges.some((b) => b.text === sb.text && b.tone === sb.tone)) {
      badges.push(sb);
    } else if (!sb && held.length > 0) {
      // Changed in some other way (modified, added...), and holding conflicts: its status badge, and the conflicts.
      const st = statusBadge(status, own);
      if (st && !badges.some((b) => b.text === st.text && b.tone === st.tone)) badges.push(st);
      badges.push(conflictBadge(held as ConflictInfo[]));
    }
    const summary = gmeNode.getSubtreeDiffSummary?.();
    if (summary && summary.descendantConflicts > 0 && g_hasDeeper(gmeNode)) {
      badges.push(descendantBadge(summary.descendantConflicts, summary.decidedConflicts, summary.decidedChoices));
    }
    const opposing = opposingBadge(gmeNode, node.id);
    if (opposing) badges.push(opposing);
    const moveInfo = gmeNode.getMoveInfo?.();
    if (moveInfo && status !== 'moved') {
      badges.push({ text: 'M', tone: 'accent', title: `Moved from ${moveInfo.pathBefore ?? '?'}` });
    }
    const attribution = sideAnnotation(gmeNode.getDiffAttribution?.());
    if (attribution) {
      node.cssClass = [node.cssClass, ...attribution.classes].filter(Boolean).join(' ');
      if (attribution.dropped && node.ghost === undefined) {
        node.ghost = true;
        node.opacity = node.opacity ?? 0.6;
      }
    }
    if (badges.length > 0) node.badges = badges;
  } else {
    const summary = gmeNode.getSubtreeDiffSummary?.();
    const extra: SceneBadge[] = [];
    const held = heldHere(gmeNode);
    if (held.length > 0) extra.push(conflictBadge(held));
    // The same order as on an element with a status: inside, then opposing.
    if (summary && summary.descendantConflicts > 0 && g_hasDeeper(gmeNode)) {
      extra.push(descendantBadge(summary.descendantConflicts, summary.decidedConflicts, summary.decidedChoices));
    }
    const opposing = opposingBadge(gmeNode, node.id);
    if (opposing) extra.push(opposing);
    if (extra.length > 0) node.badges = [...(node.badges ?? []), ...extra];
  }
}

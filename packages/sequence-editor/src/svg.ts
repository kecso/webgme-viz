import type {
  PositionedLifeline,
  SequenceDiffMarks,
  PositionedMessage,
  SequenceLayout,
  SequenceRenderState,
} from './types.js';

function esc(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function statusClasses(
  nodeId: string | undefined,
  status: string | undefined,
  state: SequenceRenderState,
  extra: string[] = [],
  diff?: SequenceDiffMarks,
): string {
  const cls = [...extra];
  if (status && status !== 'unchanged') cls.push(`seq-status-${status}`);
  if (diff?.side) cls.push(`seq-side-${diff.side}`);
  if (diff?.ghost) cls.push('seq-ghost');
  if (diff?.dropped) cls.push('seq-dropped');
  if (nodeId && state.selectedNodeIds?.includes(nodeId)) cls.push('seq-selected');
  if (nodeId && state.hoveredNodeId === nodeId) cls.push('seq-hovered');
  return cls.join(' ');
}

const BADGE_TONES: Record<string, { fill: string; stroke: string; text: string }> = {
  mine: { fill: '#dbeafe', stroke: '#2563eb', text: '#1d4ed8' },
  theirs: { fill: '#fee2e2', stroke: '#dc2626', text: '#b91c1c' },
  neutral: { fill: '#f1f5f9', stroke: '#cbd5e1', text: '#334155' },
  info: { fill: '#e0f2fe', stroke: '#7dd3fc', text: '#0369a1' },
  accent: { fill: '#cffafe', stroke: '#67e8f9', text: '#0e7490' },
  success: { fill: '#dcfce7', stroke: '#86efac', text: '#15803d' },
  warning: { fill: '#fef3c7', stroke: '#fcd34d', text: '#b45309' },
  danger: { fill: '#fee2e2', stroke: '#fca5a5', text: '#b91c1c' },
  alert: { fill: '#dc2626', stroke: '#991b1b', text: '#ffffff' },
  both: { fill: '#ede9fe', stroke: '#7c3aed', text: '#5b21b6' },
  muted: { fill: '#f8fafc', stroke: '#e2e8f0', text: '#64748b' },
};

/** The badges of a merge as pills, left to right from `x`; one with an action is a button (the host goes where the diagrams' badge goes). */
function renderBadges(diff: SequenceDiffMarks | undefined, nodeId: string, x: number, y: number): string {
  const list = diff?.badges ?? [];
  if (list.length === 0) return '';
  let cx = x;
  const out: string[] = [];
  for (const b of list) {
    const tone = BADGE_TONES[b.tone ?? 'neutral'] ?? BADGE_TONES.neutral!;
    const w = Math.max(16, b.text.length * 6 + 9);
    const action = b.action ? ` data-gme-action="${esc(b.action)}" data-node-id="${esc(nodeId)}"` : '';
    out.push(
      `<g class="seq-badge${b.action ? ' seq-badge-action' : ''}"${action}>` +
        (b.title ? `<title>${esc(b.title)}</title>` : '') +
        `<rect x="${cx}" y="${y - 7}" width="${w}" height="14" rx="7" fill="${tone.fill}" stroke="${tone.stroke}" stroke-width="${b.strong ? 1.5 : 1}" />` +
        `<text x="${cx + w / 2}" y="${y + 3.2}" text-anchor="middle" fill="${tone.text}" class="seq-badge-text">${esc(b.text)}</text>` +
        '</g>',
    );
    cx += w + 3;
  }
  return out.join('');
}

function renderLifelineHeader(
  pl: PositionedLifeline,
  y: number,
  state: SequenceRenderState,
  withBadges = false,
): string {
  const ll = pl.lifeline;
  const x = pl.x - pl.headerWidth / 2;
  const isDraft = state.draftFromLifelineId === ll.id;
  const cls = statusClasses(
    ll.nodeId ?? ll.id,
    ll.status,
    state,
    ['seq-lifeline-box', ...(isDraft ? ['seq-draft-src'] : [])],
    ll.diff,
  );
  const typeTag = ll.typeLabel ? `: ${ll.typeLabel}` : '';
  const nameY = ll.typeLabel ? y + 18 : y + pl.headerHeight / 2 + 4;
  const typeSvg = ll.typeLabel
    ? `<text x="${pl.x}" y="${y + 34}" text-anchor="middle" class="seq-lifeline-type">${esc(typeTag)}</text>`
    : '';
  return [
    `<g class="${cls}" data-seq-kind="lifeline" data-seq-id="${esc(ll.id)}" data-node-id="${esc(ll.nodeId ?? ll.id)}"${ll.order !== undefined ? ` data-seq-order="${ll.order}"` : ''}>`,
    ll.tooltip ? `<title>${esc(ll.tooltip)}</title>` : '',
    `<rect x="${x}" y="${y}" width="${pl.headerWidth}" height="${pl.headerHeight}" rx="4" />`,
    `<text x="${pl.x}" y="${nameY}" text-anchor="middle" class="seq-lifeline-name">${esc(ll.name)}</text>`,
    typeSvg,
    '</g>',
    withBadges ? renderBadges(ll.diff, ll.nodeId ?? ll.id, x + 4, y - 9) : '',
  ].join('');
}

function renderMessage(pm: PositionedMessage, state: SequenceRenderState): string {
  const msg = pm.message;
  const cls = statusClasses(msg.nodeId ?? msg.id, msg.status, state, ['seq-message', `seq-msg-${msg.kind}`], msg.diff);
  const isDashed = msg.kind === 'reply' || msg.kind === 'create';
  const markerEnd =
    msg.kind === 'sync' || msg.kind === 'destroy'
      ? 'url(#seq-arrow-filled)'
      : 'url(#seq-arrow-open)';
  const dash = isDashed ? ' stroke-dasharray="5,4"' : '';
  const textAnchor = pm.isSelf ? 'start' : 'middle';
  const fullLabel = msg.guard ? `[${msg.guard}] ${msg.label}` : msg.label;

  let hitSvg: string;
  let lineSvg: string;
  if (pm.isSelf) {
    const d = `M ${pm.fromX} ${pm.y} H ${pm.fromX + pm.loopWidth} V ${pm.y + pm.loopHeight} H ${pm.toX}`;
    hitSvg = `<path d="${d}" fill="none" stroke="transparent" stroke-width="14" class="seq-hit-area" />`;
    lineSvg = `<path d="${d}" fill="none"${dash} marker-end="${markerEnd}" class="seq-msg-line" />`;
  } else {
    const foundCircle =
      msg.kind === 'found'
        ? `<circle cx="${pm.fromX}" cy="${pm.y}" r="4.5" class="seq-endpoint-dot" />`
        : '';
    const lostCircle =
      msg.kind === 'lost'
        ? `<circle cx="${pm.toX}" cy="${pm.y}" r="4.5" class="seq-endpoint-dot" />`
        : '';
    const destroyCross =
      msg.kind === 'destroy'
        ? `<path d="M ${pm.toX - 6} ${pm.y - 6} L ${pm.toX + 6} ${pm.y + 6} M ${pm.toX + 6} ${pm.y - 6} L ${pm.toX - 6} ${pm.y + 6}" class="seq-destroy-x" />`
        : '';
    hitSvg = `<line x1="${pm.fromX}" y1="${pm.y}" x2="${pm.toX}" y2="${pm.y}" stroke="transparent" stroke-width="14" class="seq-hit-area" />`;
    lineSvg = [
      foundCircle,
      `<line x1="${pm.fromX}" y1="${pm.y}" x2="${pm.toX}" y2="${pm.y}"${dash} marker-end="${markerEnd}" class="seq-msg-line" />`,
      lostCircle,
      destroyCross,
    ].join('');
  }

  return [
    `<g class="${cls}" data-seq-kind="message" data-seq-id="${esc(msg.id)}" data-node-id="${esc(msg.nodeId ?? msg.id)}" data-seq-order="${msg.order}">`,
    msg.tooltip ? `<title>${esc(msg.tooltip)}</title>` : '',
    hitSvg,
    lineSvg,
    `<text x="${pm.labelX}" y="${pm.labelY}" text-anchor="${textAnchor}" class="seq-msg-label">${esc(fullLabel)}</text>`,
    '</g>',
    // After the label (it is centered on a message between two lifelines, written from its start on a message to self).
    renderBadges(
      msg.diff,
      msg.nodeId ?? msg.id,
      (pm.isSelf ? pm.labelX : pm.labelX + (fullLabel.length * 6.4) / 2) + 8,
      pm.labelY - 4,
    ),
  ].join('');
}

/**
 * Renders a `SequenceLayout` into a pure, self-contained SVG string with markers,
 * lifelines, nested activation bars, combined fragments, notes, and diff/selection classes.
 */
export function renderSequenceSvg(
  layout: SequenceLayout,
  state: SequenceRenderState = {},
): string {
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" class="gme-sequence-svg">`,
    '<defs>',
    '<marker id="seq-arrow-filled" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#1e293b" /></marker>',
    '<marker id="seq-arrow-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9" fill="none" stroke="#1e293b" stroke-width="1.5" /></marker>',
    '</defs>',
    '<style>',
    '.gme-sequence-svg { font-family: system-ui, -apple-system, sans-serif; font-size: 12px; background: #ffffff; }',
    '.seq-title { font-size: 14px; font-weight: 700; fill: #0f172a; }',
    '.seq-lifeline-box { cursor: pointer; }',
    '.seq-lifeline-box rect { fill: #f8fafc; stroke: #334155; stroke-width: 1.5; }',
    '.seq-lifeline-box.seq-selected rect { stroke: #2563eb; stroke-width: 2.5; fill: #eff6ff; }',
    '.seq-lifeline-box.seq-draft-src rect { stroke: #0d9488; stroke-width: 2.5; }',
    '.seq-lifeline-box.seq-hovered rect { stroke: #0284c7; }',
    '.seq-lifeline-name { font-weight: 600; fill: #0f172a; }',
    '.seq-lifeline-type { font-size: 11px; fill: #475569; }',
    '.seq-lifeline-stem-group { cursor: pointer; }',
    '.seq-stem { stroke: #94a3b8; stroke-width: 1.25; stroke-dasharray: 5,4; }',
    '.seq-activation { fill: #e2e8f0; stroke: #475569; stroke-width: 1.25; }',
    '.seq-message { cursor: pointer; }',
    '.seq-msg-line { stroke: #1e293b; stroke-width: 1.5; }',
    '.seq-message.seq-selected .seq-msg-line { stroke: #2563eb; stroke-width: 2.5; }',
    '.seq-msg-label { fill: #0f172a; font-size: 12px; }',
    '.seq-endpoint-dot { fill: #1e293b; }',
    '.seq-destroy-x { stroke: #1e293b; stroke-width: 2; }',
    '.seq-fragment rect { fill: rgba(241,245,249,0.28); stroke: #64748b; stroke-width: 1.25; }',
    '.seq-frag-tab { fill: #e2e8f0; stroke: #64748b; stroke-width: 1.25; }',
    '.seq-frag-op { font-weight: 700; font-size: 11px; fill: #1e293b; }',
    '.seq-frag-split { stroke: #64748b; stroke-width: 1; stroke-dasharray: 4,3; }',
    '.seq-note rect { fill: #ffffff; stroke: #475569; stroke-width: 1.25; }',
    '.seq-frame-border { fill: #ffffff; stroke: #0f172a; stroke-width: 1.5; }',
    '.seq-frame-tag { fill: #ffffff; stroke: #0f172a; stroke-width: 1.5; stroke-linejoin: miter; }',
    '.seq-frame-kind { font-size: 10.5px; font-weight: 700; fill: #0f172a; }',
    '.seq-frame-meta { font-size: 10px; font-weight: 500; fill: #475569; }',
    '.seq-frame-title { font-size: 10.5px; font-weight: 600; fill: #0f172a; }',
    '.seq-empty { font-size: 12px; fill: #64748b; }',
    '.seq-status-added rect, .seq-status-added .seq-msg-line { stroke: #16a34a; }',
    '.seq-status-modified rect, .seq-status-modified .seq-msg-line { stroke: #d97706; }',
    '.seq-status-deleted { opacity: 0.55; }',
    '.seq-status-conflicted rect, .seq-status-conflicted .seq-msg-line { stroke: #dc2626; }',
    // A merge: the side that changed it (the colour is the notation), what a side removed, and the badges.
    '.seq-side-mine rect, .seq-side-mine .seq-msg-line { stroke: #2563eb; stroke-width: 2.5; }',
    '.seq-side-theirs rect, .seq-side-theirs .seq-msg-line { stroke: #dc2626; stroke-width: 2.5; }',
    '.seq-side-both rect, .seq-side-both .seq-msg-line { stroke: #7c3aed; stroke-width: 2.5; }',
    '.seq-ghost { opacity: 0.55; }',
    '.seq-ghost .seq-msg-line, .seq-ghost.seq-lifeline-box rect { stroke-dasharray: 5,3; }',
    '.seq-ghost .seq-msg-label { text-decoration: line-through; }',
    '.seq-dropped { opacity: 0.6; }',
    '.seq-badge-text { font-size: 9px; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; pointer-events: none; }',
    '.seq-badge-action { cursor: pointer; }',
    '.seq-badge-action:hover rect { stroke-width: 2; }',
    '</style>',
  ];

  if (layout.diagramKind) {
    const fx = 8;
    const fy = 8;
    const fw = Math.max(120, layout.width - 16);
    const fh = Math.max(120, layout.height - 16);
    const kindStr = layout.diagramKind.trim();
    const metaStr = layout.metaLabel ? `[${layout.metaLabel.trim()}]` : '';
    const titleStr = (layout.title ?? '').trim();
    const fullTag = [kindStr, metaStr, titleStr].filter(Boolean).join(' ');
    const tagH = 24;
    const notch = 10;
    const tagW = Math.min(fw - 16, Math.round(Math.max(150, fullTag.length * 6.45 + 28)));
    const kindX = fx + 8;
    const metaX = kindX + kindStr.length * 6.5 + 5;
    const titleX = metaStr ? metaX + metaStr.length * 6.1 + 5 : metaX;
    parts.push(
      `<rect x="${fx}" y="${fy}" width="${fw}" height="${fh}" class="seq-frame-border" />`,
      `<path d="M ${fx},${fy} L ${fx + tagW},${fy} L ${fx + tagW},${fy + tagH - notch} L ${fx + tagW - notch},${fy + tagH} L ${fx},${fy + tagH} Z" class="seq-frame-tag" />`,
      `<text x="${kindX}" y="${fy + 15.5}" class="seq-frame-kind">${esc(kindStr)}</text>`,
      metaStr ? `<text x="${metaX}" y="${fy + 15.5}" class="seq-frame-meta">${esc(metaStr)}</text>` : '',
      titleStr ? `<text x="${titleX}" y="${fy + 15.5}" class="seq-frame-title">${esc(titleStr)}</text>` : '',
    );
  } else if (layout.title) {
    parts.push(`<text x="16" y="24" class="seq-title">${esc(layout.title)}</text>`);
  }

  if (layout.lifelines.length === 0 && layout.messages.length === 0) {
    const emptyMsg = layout.emptyMessage || 'No participants yet — add lifelines and messages.';
    parts.push(
      `<text x="${layout.width / 2}" y="${layout.height / 2 + 8}" text-anchor="middle" class="seq-empty">${esc(emptyMsg)}</text>`,
    );
  }

  for (const pf of layout.fragments) {
    const f = pf.fragment;
    const fCls = statusClasses(f.nodeId ?? f.id, f.status, state, ['seq-fragment']);
    const tabW = Math.max(46, f.operator.length * 9 + 18);
    const guardSvg = f.guard
      ? `<text x="${pf.x + tabW + 8}" y="${pf.y + 15}" class="seq-lifeline-type">[${esc(f.guard)}]</text>`
      : '';
    const splits = pf.operandSplitYs
      .map(
        (sp) =>
          `<line x1="${pf.x}" y1="${sp.y}" x2="${pf.x + pf.width}" y2="${sp.y}" class="seq-frag-split" />` +
          (sp.guard
            ? `<text x="${pf.x + 8}" y="${sp.y + 14}" class="seq-lifeline-type">[${esc(sp.guard)}]</text>`
            : ''),
      )
      .join('');
    parts.push(
      `<g class="${fCls}" data-seq-kind="fragment" data-seq-id="${esc(f.id)}" data-node-id="${esc(f.nodeId ?? f.id)}">`,
      `<rect x="${pf.x}" y="${pf.y}" width="${pf.width}" height="${pf.height}" />`,
      `<polygon points="${pf.x},${pf.y} ${pf.x + tabW},${pf.y} ${pf.x + tabW},${pf.y + 14} ${pf.x + tabW - 8},${pf.y + 21} ${pf.x},${pf.y + 21}" class="seq-frag-tab" />`,
      `<text x="${pf.x + 8}" y="${pf.y + 14}" class="seq-frag-op">${esc(f.operator)}</text>`,
      guardSvg,
      splits,
      '</g>',
    );
  }

  for (const pl of layout.lifelines) {
    const ll = pl.lifeline;
    const isDraft = state.draftFromLifelineId === ll.id;
    const stemCls = statusClasses(ll.nodeId ?? ll.id, ll.status, state, [
      'seq-lifeline-stem-group',
      ...(isDraft ? ['seq-draft-src'] : []),
    ]);
    parts.push(
      `<g class="${stemCls}" data-seq-kind="lifeline" data-seq-id="${esc(ll.id)}" data-node-id="${esc(ll.nodeId ?? ll.id)}">`,
      `<line x1="${pl.x}" y1="${pl.lineTopY}" x2="${pl.x}" y2="${pl.lineBottomY}" stroke="transparent" stroke-width="14" class="seq-hit-area" />`,
      `<line x1="${pl.x}" y1="${pl.lineTopY}" x2="${pl.x}" y2="${pl.lineBottomY}" class="seq-stem" />`,
      '</g>',
    );
  }

  for (const pa of layout.activations) {
    parts.push(
      `<rect x="${pa.x}" y="${pa.y}" width="${pa.width}" height="${pa.height}" rx="2" class="seq-activation" />`,
    );
  }

  for (const pl of layout.lifelines) {
    parts.push(renderLifelineHeader(pl, pl.headerY, state, true));
    parts.push(renderLifelineHeader(pl, pl.footerY, state));
  }

  for (const pm of layout.messages) {
    parts.push(renderMessage(pm, state));
  }

  for (const pn of layout.notes) {
    const nCls = statusClasses(pn.note.nodeId ?? pn.note.id, pn.note.status, state, ['seq-note']);
    parts.push(
      `<g class="${nCls}" data-seq-kind="note" data-seq-id="${esc(pn.note.id)}" data-node-id="${esc(pn.note.nodeId ?? pn.note.id)}">`,
      `<rect x="${pn.x}" y="${pn.y}" width="${pn.width}" height="${pn.height}" rx="3" />`,
      `<text x="${pn.x + pn.width / 2}" y="${pn.y + pn.height / 2 + 4}" text-anchor="middle">${esc(pn.note.text)}</text>`,
      '</g>',
    );
  }

  parts.push('</svg>');
  return parts.join('');
}

import type {
  PositionedActivation,
  PositionedFragment,
  PositionedLifeline,
  PositionedMessage,
  PositionedNote,
  SequenceActivation,
  SequenceDiagramModel,
  SequenceHitTarget,
  SequenceLayout,
  SequenceLayoutOptions,
  SequenceMessage,
} from './types.js';

const CHAR_WIDTH_PX = 7.2;
const LABEL_PADDING_PX = 38;

function estimateTextWidth(text: string): number {
  return Math.max(24, text.length * CHAR_WIDTH_PX);
}

function inferActivations(messages: readonly SequenceMessage[]): SequenceActivation[] {
  const result: SequenceActivation[] = [];
  const stacks = new Map<string, Array<{ startOrder: number }>>();
  let seq = 1;

  for (const msg of messages) {
    if (msg.kind === 'sync' && msg.toLifelineId) {
      const stack = stacks.get(msg.toLifelineId) ?? [];
      stack.push({ startOrder: msg.order });
      stacks.set(msg.toLifelineId, stack);
    } else if (msg.kind === 'reply' && msg.fromLifelineId) {
      const stack = stacks.get(msg.fromLifelineId);
      const top = stack?.pop();
      if (top) {
        result.push({
          id: `act-${seq++}`,
          lifelineId: msg.fromLifelineId,
          startOrder: top.startOrder,
          endOrder: msg.order,
          depth: stack!.length,
        });
      }
    }
  }

  for (const [lifelineId, remaining] of stacks) {
    const maxOrder = messages.length > 0 ? messages[messages.length - 1]!.order : 1;
    for (let i = 0; i < remaining.length; i++) {
      result.push({
        id: `act-${seq++}`,
        lifelineId,
        startOrder: remaining[i]!.startOrder,
        endOrder: maxOrder,
        depth: i,
      });
    }
  }

  return result;
}

/**
 * Pure, deterministic sequence diagram layout engine (zero persisted XY coordinates).
 * Computes ordered lifeline columns widened for long message labels, monotonic message
 * rows with self-call loopbacks and lost/found stubs, nested call-stack activation bars,
 * combined fragments, and callout notes.
 */
export function computeSequenceLayout(
  model: SequenceDiagramModel,
  opts: SequenceLayoutOptions = {},
): SequenceLayout {
  const paddingX = opts.paddingX ?? 48;
  const paddingY = opts.paddingY ?? 36;
  const headerWidth = opts.headerWidth ?? 136;
  const headerHeight = opts.headerHeight ?? 44;
  const minColumnGap = opts.minColumnGap ?? 44;
  const rowHeight = opts.rowHeight ?? 44;
  const selfCallWidth = opts.selfCallWidth ?? 44;
  const selfCallHeight = opts.selfCallHeight ?? 26;
  const bottomMargin = opts.bottomMargin ?? 36;
  const activationWidth = opts.activationWidth ?? 12;

  const sortedLifelines = [...model.lifelines].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0),
  );
  const sortedMessages = [...model.messages].sort((a, b) => a.order - b.order);

  const llIndex = new Map<string, number>();
  sortedLifelines.forEach((ll, idx) => llIndex.set(ll.id, idx));

  // Widen minimum gap between adjacent columns to accommodate message labels
  const gaps: number[] = new Array(Math.max(0, sortedLifelines.length - 1)).fill(
    headerWidth + minColumnGap,
  );
  for (const msg of sortedMessages) {
    if (!msg.fromLifelineId || !msg.toLifelineId) continue;
    const fromIdx = llIndex.get(msg.fromLifelineId);
    const toIdx = llIndex.get(msg.toLifelineId);
    if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) continue;
    const lo = Math.min(fromIdx, toIdx);
    const hi = Math.max(fromIdx, toIdx);
    const labelText = msg.guard ? `[${msg.guard}] ${msg.label}` : msg.label;
    const needed = estimateTextWidth(labelText) + LABEL_PADDING_PX;
    const currentSpan = gaps.slice(lo, hi).reduce((s, g) => s + g, 0);
    if (needed > currentSpan) {
      const extraPerGap = (needed - currentSpan) / (hi - lo);
      for (let g = lo; g < hi; g++) {
        gaps[g] = gaps[g]! + extraPerGap;
      }
    }
  }

  const llXs: number[] = [];
  let cursorX = paddingX + headerWidth / 2;
  for (let i = 0; i < sortedLifelines.length; i++) {
    llXs.push(cursorX);
    if (i < gaps.length) {
      cursorX += gaps[i]!;
    }
  }

  const hasFrame = Boolean(model.diagramKind);
  const headerY = paddingY + (hasFrame ? 34 : model.title ? 24 : 0);
  const lineTopY = headerY + headerHeight;
  let cursorY = lineTopY + 34;

  const msgYByOrder = new Map<number, number>();
  const positionedMessages: PositionedMessage[] = [];
  const destroyedAtYByLl = new Map<string, number>();

  for (const msg of sortedMessages) {
    const y = cursorY;
    msgYByOrder.set(msg.order, y);
    const fromIdx = msg.fromLifelineId ? llIndex.get(msg.fromLifelineId) : undefined;
    const toIdx = msg.toLifelineId ? llIndex.get(msg.toLifelineId) : undefined;
    const isSelf = Boolean(msg.fromLifelineId && msg.fromLifelineId === msg.toLifelineId);

    let fromX = fromIdx !== undefined ? llXs[fromIdx]! : paddingX + headerWidth / 2;
    let toX = toIdx !== undefined ? llXs[toIdx]! : paddingX + headerWidth / 2;

    if (msg.kind === 'lost' && fromIdx !== undefined && toIdx === undefined) {
      toX = fromX + 110;
    } else if (msg.kind === 'found' && toIdx !== undefined && fromIdx === undefined) {
      fromX = Math.max(paddingX / 2, toX - 110);
    }

    if (msg.kind === 'destroy' && msg.toLifelineId) {
      destroyedAtYByLl.set(msg.toLifelineId, y);
    }

    const labelX = isSelf ? fromX + selfCallWidth + 8 : (fromX + toX) / 2;
    const labelY = isSelf ? y + selfCallHeight / 2 : y - 8;

    positionedMessages.push({
      message: msg,
      y,
      fromX,
      toX,
      isSelf,
      loopWidth: selfCallWidth,
      loopHeight: selfCallHeight,
      labelX,
      labelY,
    });

    cursorY += isSelf ? rowHeight + selfCallHeight : rowHeight;
  }

  const lineBottomY = Math.max(cursorY + 14, lineTopY + 90);
  const footerY = lineBottomY;

  const positionedLifelines: PositionedLifeline[] = sortedLifelines.map((ll, i) => ({
    lifeline: ll,
    x: llXs[i]!,
    headerY,
    headerWidth,
    headerHeight,
    footerY,
    lineTopY,
    lineBottomY: destroyedAtYByLl.get(ll.id) ?? lineBottomY,
    destroyedAtY: destroyedAtYByLl.get(ll.id),
  }));

  const rawActivations = model.activations ?? inferActivations(sortedMessages);
  const resolveOrderY = (order: number, fallback: number) =>
    msgYByOrder.get(order) ?? fallback;

  const positionedActivations: PositionedActivation[] = [];
  for (const act of rawActivations) {
    const idx = llIndex.get(act.lifelineId);
    if (idx === undefined) continue;
    const startY = resolveOrderY(act.startOrder, lineTopY + 20);
    const endY = resolveOrderY(act.endOrder, startY + 24);
    const y = Math.min(startY, endY);
    const height = Math.max(18, Math.abs(endY - startY));
    const depth = act.depth ?? 0;
    positionedActivations.push({
      activation: act,
      x: llXs[idx]! - activationWidth / 2 + depth * 5,
      y,
      width: activationWidth,
      height,
    });
  }

  const positionedFragments: PositionedFragment[] = [];
  for (const frag of model.fragments ?? []) {
    const indices = frag.lifelineIds
      .map((id) => llIndex.get(id))
      .filter((n): n is number => n !== undefined);
    const minIdx = indices.length > 0 ? Math.min(...indices) : 0;
    const maxIdx = indices.length > 0 ? Math.max(...indices) : Math.max(0, sortedLifelines.length - 1);
    const leftX = (llXs[minIdx] ?? paddingX + headerWidth / 2) - headerWidth / 2 - 12;
    const rightX = (llXs[maxIdx] ?? paddingX + headerWidth / 2) + headerWidth / 2 + 12;
    const startY = resolveOrderY(frag.startOrder, lineTopY + 20) - 24;
    const endY = resolveOrderY(frag.endOrder, startY + 40) + 20;
    const splitYs =
      frag.operands && frag.operands.length > 1
        ? frag.operands.slice(1).map((op) => ({
            y: resolveOrderY(op.startOrder, startY + 28) - 18,
            guard: op.guard,
          }))
        : [];
    positionedFragments.push({
      fragment: frag,
      x: leftX,
      y: startY,
      width: Math.max(headerWidth + 24, rightX - leftX),
      height: Math.max(48, endY - startY),
      operandSplitYs: splitYs,
    });
  }

  const positionedNotes: PositionedNote[] = [];
  for (const note of model.notes ?? []) {
    const indices = note.lifelineIds
      .map((id) => llIndex.get(id))
      .filter((n): n is number => n !== undefined);
    const anchorX =
      indices.length > 0
        ? indices.reduce((s, i) => s + llXs[i]!, 0) / indices.length
        : paddingX + headerWidth / 2;
    const noteW = Math.min(220, Math.max(100, estimateTextWidth(note.text) + 24));
    const noteH = 34;
    const x =
      note.placement === 'left'
        ? anchorX - noteW - 18
        : note.placement === 'over'
          ? anchorX - noteW / 2
          : anchorX + 18;
    const y = resolveOrderY(note.order, lineTopY + 20) - noteH / 2;
    positionedNotes.push({ note, x, y, width: noteW, height: noteH });
  }

  const frameTitleWidth = hasFrame
    ? estimateTextWidth(`${model.diagramKind} ${model.metaLabel ? `[${model.metaLabel}] ` : ''}${model.title ?? ''}`) + 64
    : 0;
  const maxRightX = Math.max(
    hasFrame ? 420 : 0,
    frameTitleWidth,
    paddingX + headerWidth + paddingX,
    llXs.length > 0 ? llXs[llXs.length - 1]! + headerWidth / 2 + paddingX + selfCallWidth : 0,
    ...positionedFragments.map((f) => f.x + f.width + paddingX),
    ...positionedNotes.map((n) => n.x + n.width + paddingX),
  );
  const totalHeight = Math.max(hasFrame ? 260 : 0, footerY + headerHeight + bottomMargin);

  return {
    width: Math.ceil(maxRightX),
    height: Math.ceil(totalHeight),
    title: model.title,
    ...(model.diagramKind ? { diagramKind: model.diagramKind } : {}),
    ...(model.metaLabel ? { metaLabel: model.metaLabel } : {}),
    ...(model.emptyMessage ? { emptyMessage: model.emptyMessage } : {}),
    lifelines: positionedLifelines,
    messages: positionedMessages,
    activations: positionedActivations,
    fragments: positionedFragments,
    notes: positionedNotes,
  };
}

/** Hit-tests `(x, y)` in layout coordinates against messages, lifelines, notes, and fragments. */
export function hitTestSequence(
  layout: SequenceLayout,
  x: number,
  y: number,
): SequenceHitTarget | null {
  for (const pm of layout.messages) {
    const minX = Math.min(pm.fromX, pm.toX) - 10;
    const maxX = Math.max(pm.fromX, pm.toX) + (pm.isSelf ? pm.loopWidth + 10 : 10);
    const minY = pm.y - 16;
    const maxY = pm.y + (pm.isSelf ? pm.loopHeight + 8 : 14);
    if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
      return { kind: 'message', id: pm.message.id, nodeId: pm.message.nodeId };
    }
  }

  for (const pl of layout.lifelines) {
    const inHeader =
      x >= pl.x - pl.headerWidth / 2 &&
      x <= pl.x + pl.headerWidth / 2 &&
      y >= pl.headerY &&
      y <= pl.headerY + pl.headerHeight;
    const nearStem =
      Math.abs(x - pl.x) <= 12 && y >= pl.lineTopY && y <= pl.lineBottomY;
    if (inHeader || nearStem) {
      return { kind: 'lifeline', id: pl.lifeline.id, nodeId: pl.lifeline.nodeId };
    }
  }

  for (const pn of layout.notes) {
    if (x >= pn.x && x <= pn.x + pn.width && y >= pn.y && y <= pn.y + pn.height) {
      return { kind: 'note', id: pn.note.id, nodeId: pn.note.nodeId };
    }
  }

  for (const pf of layout.fragments) {
    if (x >= pf.x && x <= pf.x + pf.width && y >= pf.y && y <= pf.y + pf.height) {
      return { kind: 'fragment', id: pf.fragment.id, nodeId: pf.fragment.nodeId };
    }
  }

  return null;
}

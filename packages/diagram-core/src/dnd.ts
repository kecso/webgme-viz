import type { Point } from './types.js';

/**
 * Standardized HTML5 DataTransfer MIME type so pure Web Components,
 * React/Vue/Svelte widgets, and classic WebGME DropTarget bridges can
 * exchange drag-and-drop data interoperably.
 */
export const WEBGME_DRAG_MIME = 'application/x-webgme-drag+json';

export type WebGmeDragEffect =
  | 'DRAG_COPY'
  | 'DRAG_MOVE'
  | 'DRAG_CREATE_INSTANCE'
  | 'DRAG_CREATE_POINTER'
  | 'DRAG_SET_REPLACEABLE'
  | 'DRAG_ADD_MEMBER';

export interface WebGmeDragPayload {
  version: 1;
  /** GME node IDs (or domain item IDs) being dragged */
  items: string[];
  /** Requested drag effects (modifier keys may narrow this list) */
  effects: WebGmeDragEffect[];
  /** Optional identifier of the originating widget (e.g. 'PartBrowser', 'TreeBrowser') */
  sourceWidget?: string;
  /** Optional structured parameters for custom scopes */
  params?: Record<string, unknown>;
}

export type DropTarget =
  | { kind: 'canvas'; worldPos: Point }
  | { kind: 'node'; nodeId: string; worldPos: Point }
  | { kind: 'port'; nodeId: string; portId: string; worldPos: Point };

export interface DropActionDescriptor {
  id: string;
  effect: WebGmeDragEffect;
  label: string;
  icon?: string;
  /** `meta.confirm === true` makes `<gme-diagram-canvas>` show the chooser even for a single action */
  meta?: Record<string, unknown>;
}

export interface ActiveDropFeedback {
  target: DropTarget;
  payload: WebGmeDragPayload;
  actions: DropActionDescriptor[];
  accepted: boolean;
}

/**
 * Same-window drag session channel.
 *
 * Browser security restricts `DataTransfer.getData()` to return `""` during
 * `dragover` events (only `dataTransfer.types` is readable). Registering the
 * active payload here on `dragstart` (and clearing on `dragend`/`drop`) lets
 * `<gme-diagram-canvas>` and any external Web Component validate drops in
 * real time during `dragover` while still serializing to `WEBGME_DRAG_MIME`
 * for cross-window / native HTML5 drops.
 */
class DragSessionChannel {
  private current: WebGmeDragPayload | null = null;

  start(payload: WebGmeDragPayload): void {
    this.current = payload;
  }

  getActive(): WebGmeDragPayload | null {
    return this.current;
  }

  end(): void {
    this.current = null;
  }
}

export const dragSession = new DragSessionChannel();

export function writeDragPayload(
  dataTransfer: DataTransfer | null | undefined,
  payload: WebGmeDragPayload,
): void {
  dragSession.start(payload);
  if (!dataTransfer) return;
  const serialized = JSON.stringify(payload);
  dataTransfer.setData(WEBGME_DRAG_MIME, serialized);
  dataTransfer.setData('text/plain', serialized);
}

export function isWebGmeDragEvent(dataTransfer: DataTransfer | null | undefined): boolean {
  if (dragSession.getActive()) return true;
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes(WEBGME_DRAG_MIME);
}

export function readDragPayload(
  dataTransfer: DataTransfer | null | undefined,
): WebGmeDragPayload | null {
  if (dataTransfer) {
    const raw = dataTransfer.getData(WEBGME_DRAG_MIME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<WebGmeDragPayload>;
        if (parsed && parsed.version === 1 && Array.isArray(parsed.items)) {
          return {
            version: 1,
            items: parsed.items.filter((x): x is string => typeof x === 'string'),
            effects: Array.isArray(parsed.effects) ? (parsed.effects as WebGmeDragEffect[]) : ['DRAG_COPY'],
            sourceWidget: parsed.sourceWidget,
            params: parsed.params,
          };
        }
      } catch {
        // Ignore malformed payloads
      }
    }
  }
  return dragSession.getActive();
}

/**
 * Adapter converting classic WebGME `DragHelper` `dragInfo` objects
 * (`{ DRAG_ITEMS, DRAG_EFFECTS, DRAG_PARAMS }`) into the standardized protocol.
 */
export function fromLegacyWebGmeDragInfo(
  dragInfo: Record<string, unknown> | null | undefined,
  sourceWidget = 'LegacyWebGME',
): WebGmeDragPayload | null {
  if (!dragInfo) return null;
  const items = dragInfo['DRAG_ITEMS'];
  if (!Array.isArray(items) || items.length === 0) return null;
  const effects = dragInfo['DRAG_EFFECTS'];
  const params = dragInfo['DRAG_PARAMS'];
  return {
    version: 1,
    items: items.filter((x): x is string => typeof x === 'string'),
    effects: Array.isArray(effects)
      ? (effects.filter((x): x is WebGmeDragEffect => typeof x === 'string'))
      : ['DRAG_COPY'],
    sourceWidget,
    params: params && typeof params === 'object' ? (params as Record<string, unknown>) : undefined,
  };
}

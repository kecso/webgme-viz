/**
 * Zero-dependency implementation of the W3C Web Components Community Group
 * Context Protocol (`context-request` bubbling event).
 *
 * Allows any descendant component (`<gme-diagram-canvas>`, `<gme-toolbar>`,
 * `<gme-property-editor>`, `<gme-create-widget>`, `<gme-object-browser>`, or
 * custom DSML widgets) to discover its nearest ancestor `<gme-app>` without
 * relying on page-wide `window` globals.
 */

export type ContextKey<T> = symbol & { readonly __contextType?: T };

export function createContextKey<T>(description: string): ContextKey<T> {
  return Symbol.for(description) as ContextKey<T>;
}

export type ContextCallback<T> = (value: T, unsubscribe?: () => void) => void;

export interface ContextRequestEventDetail<T = unknown> {
  readonly context: ContextKey<T>;
  readonly callback: ContextCallback<T>;
  readonly subscribe?: boolean;
}

export const CONTEXT_REQUEST_EVENT = 'context-request';

export interface ContextEventTargetLike {
  addEventListener(type: string, listener: (ev: Event) => void): void;
  removeEventListener(type: string, listener: (ev: Event) => void): void;
  dispatchEvent(ev: Event): boolean;
}

/**
 * Dispatches a composed, bubbling `context-request` event from `host` up the DOM
 * tree to locate the nearest ancestor provider for `context`.
 *
 * Returns an unsubscribe function (safe no-op if no provider is found or outside DOM).
 */
export function requestContext<T>(
  host: ContextEventTargetLike,
  context: ContextKey<T>,
  callback: ContextCallback<T>,
  subscribe = true,
): () => void {
  if (typeof CustomEvent === 'undefined') {
    return () => {};
  }
  let disposed = false;
  let answered = false;
  let providerUnsub: (() => void) | undefined;
  const wrapped: ContextCallback<T> = (value, unsub) => {
    if (disposed) return;
    answered = true;
    if (unsub) providerUnsub = unsub;
    callback(value, unsub);
  };

  const dispatch = () => {
    if (disposed || answered) return;
    const event = new CustomEvent<ContextRequestEventDetail<T>>(CONTEXT_REQUEST_EVENT, {
      detail: { context, callback: wrapped, subscribe },
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    host.dispatchEvent(event);
  };

  dispatch();
  if (!answered) {
    queueMicrotask(dispatch);
  }

  return () => {
    disposed = true;
    providerUnsub?.();
    providerUnsub = undefined;
  };
}

/**
 * Registers a context provider on `host` answering descendant `context-request`
 * events for `context`. Automatically stops propagation so nested `<gme-app>`
 * trees remain isolated from one another.
 */
export function provideContext<T>(
  host: ContextEventTargetLike,
  context: ContextKey<T>,
  getValue: () => T,
  subscribeSource?: (notify: () => void) => () => void,
): () => void {
  const subscribers = new Set<ContextCallback<T>>();

  const notifyAll = () => {
    const val = getValue();
    for (const cb of subscribers) {
      cb(val);
    }
  };

  const unsubSource = subscribeSource ? subscribeSource(notifyAll) : undefined;

  const listener = (ev: Event) => {
    const detail = (ev as CustomEvent<ContextRequestEventDetail<T>>).detail;
    if (!detail || detail.context !== context) return;
    ev.stopPropagation();

    if (detail.subscribe) {
      subscribers.add(detail.callback);
      const unsub = () => {
        subscribers.delete(detail.callback);
      };
      detail.callback(getValue(), unsub);
    } else {
      detail.callback(getValue());
    }
  };

  host.addEventListener(CONTEXT_REQUEST_EVENT, listener);

  return () => {
    host.removeEventListener(CONTEXT_REQUEST_EVENT, listener);
    unsubSource?.();
    subscribers.clear();
  };
}

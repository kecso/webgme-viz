import type { TreeFlavor } from '../core.js';
import {
  createInheritanceBrowserFlavor,
  INHERITANCE_BROWSER_FLAVOR_ID,
} from './inheritance-browser.js';
import {
  createObjectBrowserFlavor,
  OBJECT_BROWSER_FLAVOR_ID,
} from './object-browser.js';
import {
  createPointerTargetFlavor,
  POINTER_TARGET_FLAVOR_ID,
} from './pointer-target.js';

export * from './object-browser.js';
export * from './inheritance-browser.js';
export * from './pointer-target.js';

export type BuiltinTreeFlavorId =
  | typeof OBJECT_BROWSER_FLAVOR_ID
  | typeof INHERITANCE_BROWSER_FLAVOR_ID
  | typeof POINTER_TARGET_FLAVOR_ID;

/**
 * Resolves a built-in flavor ID (`'object-browser'`, `'inheritance-browser'`, `'pointer-target'`)
 * or returns a custom `TreeFlavor` instance as-is.
 */
export function resolveTreeFlavor(
  flavor: BuiltinTreeFlavorId | TreeFlavor<any, any> | string,
): TreeFlavor<any, any> {
  if (typeof flavor !== 'string') return flavor;
  switch (flavor) {
    case INHERITANCE_BROWSER_FLAVOR_ID:
      return createInheritanceBrowserFlavor();
    case POINTER_TARGET_FLAVOR_ID:
      return createPointerTargetFlavor();
    case OBJECT_BROWSER_FLAVOR_ID:
    default:
      return createObjectBrowserFlavor();
  }
}

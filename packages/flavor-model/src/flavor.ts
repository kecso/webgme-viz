import type {
  FlavorActionDescriptor,
  FlavorModalHandler,
  VisualizationFlavor,
} from '@webgme-viz/visualizer';
import { ContainmentScope, type ModelEditorFlavorOptions } from './containment-scope.js';

export interface ModelEditorFlavor extends VisualizationFlavor {
  readonly scope: ContainmentScope;
}

export interface CreateModelEditorFlavorOptions extends ModelEditorFlavorOptions {
  /** Additional or overriding UI-triggered actions (toolbar, context menus, SVG triggers) */
  actions?: readonly FlavorActionDescriptor[];
  /** Optional modal/dialog handler for specialized actions */
  onModalRequest?: FlavorModalHandler;
}

/**
 * Creates the predefined `ModelEditor` flavor bundling:
 * - `ContainmentScope` (containment children, aspects, connections, ports, mutations, clipboard)
 * - Model-first `ShapeResolver` wired as `shapeContributor` for territory extra patterns
 * - Standard ModelEditor capabilities (`allowRotation`, `connectToConnection`, `allowDragCopy`)
 * - Optional developer-supplied `FlavorActionDescriptor`s and `onModalRequest` hook
 */
export function createModelEditorFlavor(
  options: CreateModelEditorFlavorOptions = {},
): ModelEditorFlavor {
  const scope = new ContainmentScope(options);
  return {
    id: 'model-editor',
    scope,
    shapeContributor: scope.shapeResolver,
    actions: options.actions,
    onModalRequest: options.onModalRequest,
    capabilities: {
      allowRotation: options.allowRotation ?? true,
      connectToConnection: options.connectToConnection ?? true,
      allowDragCopy: options.allowDragCopy ?? true,
      editableTabs: false,
    },
  };
}

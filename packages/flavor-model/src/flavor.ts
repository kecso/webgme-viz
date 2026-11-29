import type { VisualizationFlavor } from '@webgme-viz/visualizer';
import { ContainmentScope, type ModelEditorFlavorOptions } from './containment-scope.js';

export interface ModelEditorFlavor extends VisualizationFlavor {
  readonly scope: ContainmentScope;
}

/**
 * Creates the predefined `ModelEditor` flavor bundling:
 * - `ContainmentScope` (containment children, aspects, connections, ports, mutations, clipboard)
 * - Model-first `ShapeResolver` wired as `shapeContributor` for territory extra patterns
 * - Standard ModelEditor capabilities (`allowRotation`, `connectToConnection`, `allowDragCopy`)
 */
export function createModelEditorFlavor(options: ModelEditorFlavorOptions = {}): ModelEditorFlavor {
  const scope = new ContainmentScope(options);
  return {
    id: 'model-editor',
    scope,
    shapeContributor: scope.shapeResolver,
    capabilities: {
      allowRotation: options.allowRotation ?? true,
      connectToConnection: options.connectToConnection ?? true,
      allowDragCopy: options.allowDragCopy ?? true,
      editableTabs: false,
    },
  };
}

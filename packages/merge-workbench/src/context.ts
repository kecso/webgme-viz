import { createContextKey } from '@webgme-viz/visualizer';
import type { MergeWorkbenchController } from './controller.js';

/** W3C Context key providing the nearest ancestor `MergeWorkbenchController`. */
export const GME_MERGE_WORKBENCH_CONTEXT = createContextKey<MergeWorkbenchController>(
  'webgme-viz:merge-workbench',
);

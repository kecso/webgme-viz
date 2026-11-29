import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: [
      {
        find: '@webgme-viz/diagram-canvas/themes/webgme-classic.css',
        replacement: resolve(__dirname, '../../packages/diagram-canvas/src/themes/webgme-classic.css'),
      },
      {
        find: /^@webgme-viz\/diagram-core$/,
        replacement: resolve(__dirname, '../../packages/diagram-core/src/index.ts'),
      },
      {
        find: /^@webgme-viz\/svg-shapes$/,
        replacement: resolve(__dirname, '../../packages/svg-shapes/src/index.ts'),
      },
      {
        find: /^@webgme-viz\/routing-core$/,
        replacement: resolve(__dirname, '../../packages/routing-core/src/index.ts'),
      },
      {
        find: /^@webgme-viz\/visualizer$/,
        replacement: resolve(__dirname, '../../packages/visualizer/src/index.ts'),
      },
      {
        find: /^@webgme-viz\/diagram-canvas$/,
        replacement: resolve(__dirname, '../../packages/diagram-canvas/src/index.ts'),
      },
    ],
  },
});

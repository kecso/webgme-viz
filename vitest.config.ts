import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@webgme-viz/diagram-core': resolve(__dirname, 'packages/diagram-core/src/index.ts'),
      '@webgme-viz/svg-shapes': resolve(__dirname, 'packages/svg-shapes/src/index.ts'),
      '@webgme-viz/routing-core': resolve(__dirname, 'packages/routing-core/src/index.ts'),
      '@webgme-viz/visualizer': resolve(__dirname, 'packages/visualizer/src/index.ts'),
      '@webgme-viz/diagram-canvas': resolve(__dirname, 'packages/diagram-canvas/src/index.ts'),
    },
  },
  test: {
    include: ['packages/**/tests/**/*.test.ts'],
    environment: 'node',
  },
});

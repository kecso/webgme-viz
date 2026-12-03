import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@webgme-viz/diagram-core': resolve(__dirname, 'packages/diagram-core/src/index.ts'),
      '@webgme-viz/svg-shapes': resolve(__dirname, 'packages/svg-shapes/src/index.ts'),
      '@webgme-viz/routing-core': resolve(__dirname, 'packages/routing-core/src/index.ts'),
      '@webgme-viz/layout-elk': resolve(__dirname, 'packages/layout-elk/src/index.ts'),
      '@webgme-viz/visualizer': resolve(__dirname, 'packages/visualizer/src/index.ts'),
      '@webgme-viz/diagram-canvas': resolve(__dirname, 'packages/diagram-canvas/src/index.ts'),
      '@webgme-viz/property-editor': resolve(__dirname, 'packages/property-editor/src/index.ts'),
      '@webgme-viz/part-browser': resolve(__dirname, 'packages/part-browser/src/index.ts'),
      '@webgme-viz/tree': resolve(__dirname, 'packages/tree/src/index.ts'),
      '@webgme-viz/object-browser': resolve(__dirname, 'packages/object-browser/src/index.ts'),
      '@webgme-viz/toolbar': resolve(__dirname, 'packages/toolbar/src/index.ts'),
      '@webgme-viz/project-manager': resolve(__dirname, 'packages/project-manager/src/index.ts'),
      '@webgme-viz/merge-workbench': resolve(__dirname, 'packages/merge-workbench/src/index.ts'),
      '@webgme-viz/console': resolve(__dirname, 'packages/console/src/index.ts'),
      '@webgme-viz/plugin-runner': resolve(__dirname, 'packages/plugin-runner/src/index.ts'),
      '@webgme-viz/library-manager': resolve(__dirname, 'packages/library-manager/src/index.ts'),
      '@webgme-viz/text-editor': resolve(__dirname, 'packages/text-editor/src/index.ts'),
      '@webgme-viz/sequence-editor': resolve(__dirname, 'packages/sequence-editor/src/index.ts'),
      '@webgme-viz/app': resolve(__dirname, 'packages/app/src/index.ts'),
      '@webgme-viz/flavor-model': resolve(__dirname, 'packages/flavor-model/src/index.ts'),
      '@webgme-viz/flavor-meta': resolve(__dirname, 'packages/flavor-meta/src/index.ts'),
      '@webgme-viz/shape-engine-ejs': resolve(__dirname, 'packages/shape-engine-ejs/src/index.ts'),
      '@webgme-viz/adapter-webgme-classic': resolve(
        __dirname,
        'packages/adapter-webgme-classic/src/index.ts',
      ),
    },
  },
  test: {
    include: ['packages/**/tests/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['packages/*/src/**/*.ts'],
      exclude: [
        'packages/*/src/index.ts',
        'packages/*/src/element.ts',
        'packages/visualizer/src/scope.ts',
        'packages/adapter-webgme-classic/src/types.ts',
        'packages/diagram-canvas/**',
      ],
      thresholds: {
        lines: 90,
        branches: 90,
      },
    },
  },
});

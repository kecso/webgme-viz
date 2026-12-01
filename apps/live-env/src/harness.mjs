/**
 * Builds the browser harness: bundles `harness/entry.ts` (the webgme-viz packages straight from
 * their TypeScript sources, so no `pnpm build` is needed) next to the real webgme browser
 * client bundle, and returns the directory the server serves as `client.appDir`.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const packagesDir = path.resolve(appRoot, '../../packages');

async function workspaceAliases() {
  const aliases = {};
  for (const dir of await fs.readdir(packagesDir)) {
    const pkgFile = path.join(packagesDir, dir, 'package.json');
    const entry = path.join(packagesDir, dir, 'src', 'index.ts');
    try {
      const pkg = JSON.parse(await fs.readFile(pkgFile, 'utf8'));
      await fs.access(entry);
      aliases[pkg.name] = entry;
    } catch {
      // not a TypeScript workspace package
    }
  }
  return aliases;
}

export async function buildHarness({ outDir }) {
  const { build } = await import('esbuild');
  const engineDir = path.dirname(require.resolve('webgme-engine/package.json'));
  await fs.mkdir(outDir, { recursive: true });
  await build({
    entryPoints: [path.join(appRoot, 'harness', 'entry.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    platform: 'browser',
    outfile: path.join(outDir, 'harness.js'),
    alias: await workspaceAliases(),
    loader: { '.css': 'text' },
    logLevel: 'error',
  });
  await fs.copyFile(path.join(appRoot, 'harness', 'index.html'), path.join(outDir, 'index.html'));
  await fs.copyFile(
    path.join(engineDir, 'dist', 'webgme.classes.build.js'),
    path.join(outDir, 'webgme.classes.build.js'),
  );
  return outDir;
}

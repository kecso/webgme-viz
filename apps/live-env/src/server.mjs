/**
 * Starts the live webgme server in-process: in-memory storage, no auth, harness served as
 * the client app, fixtures loaded from JSON. Used by the CLI (`scripts/live.mjs`) and by the
 * vitest global setup.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHarness } from './harness.mjs';
import { loadFixtures } from './fixtures.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');

export const DEFAULT_DATA_DIR = path.join(appRoot, '.live');
export const DEFAULT_MANIFEST = path.join(appRoot, 'fixtures', 'manifest.json');

/** Resolves a free TCP port on the loopback interface. */
export function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export async function startLiveServer({
  port,
  dataDir = DEFAULT_DATA_DIR,
  fixtures = true,
  manifestPath = DEFAULT_MANIFEST,
  log = () => {},
} = {}) {
  await fs.mkdir(dataDir, { recursive: true });
  const appDir = await buildHarness({ outDir: path.join(dataDir, 'app') });
  const createLiveConfig = require('../config/live.config.cjs');
  const gmeConfig = createLiveConfig({ port, dataDir, appDir });
  const webgme = require('webgme-engine');
  const server = webgme.standaloneServer(gmeConfig);
  await new Promise((resolve, reject) => server.start((err) => (err ? reject(err) : resolve())));
  const url = `http://127.0.0.1:${gmeConfig.server.port}`;
  log(`webgme server listening on ${url} (in-memory storage, no auth)`);

  let projects = [];
  if (fixtures) {
    projects = await loadFixtures({ url, gmeConfig, manifestPath, log });
  }

  return {
    url,
    port: gmeConfig.server.port,
    dataDir,
    gmeConfig,
    projects,
    stop: () => new Promise((resolve) => server.stop(() => resolve())),
  };
}

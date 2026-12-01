import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TestProject } from 'vitest/node';
import { getFreePort, startLiveServer, type LiveServer } from '../../src/server.mjs';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Base URL of the live webgme server the specs run against */
    liveUrl: string;
  }
}

/**
 * Starts a private live server on a free port (in-memory, fixtures loaded) for the run, or
 * reuses the server at `$LIVE_URL` (e.g. one started with `pnpm live:start`; note that specs
 * leave extra projects on it, `pnpm live:reset` restores the pristine fixtures).
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const external = process.env['LIVE_URL'];
  if (external) {
    project.provide('liveUrl', external.replace(/\/$/, ''));
    return async () => {};
  }
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'webgme-viz-live-'));
  const server: LiveServer = await startLiveServer({ port: await getFreePort(), dataDir });
  project.provide('liveUrl', server.url);
  return async () => {
    await server.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  };
}

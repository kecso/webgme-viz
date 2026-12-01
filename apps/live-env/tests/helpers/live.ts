import { createRequire } from 'node:module';
import { afterAll, beforeAll, inject } from 'vitest';
import type { Browser, Page } from 'puppeteer-core';
import { launchBrowser, openHarness } from '../../src/browser.mjs';
import { exportProjectJson, type JsonNode } from '../../src/fixtures.mjs';

const require = createRequire(import.meta.url);

export interface LivePage {
  page: Page;
  /** Browser-side `pageerror` / `console.error` messages collected so far */
  errors: string[];
}

export interface LiveFixture {
  readonly url: string;
  /** Opens the harness page; always close it (or use `run`). */
  newPage(): Promise<LivePage & { close(): Promise<void> }>;
  /** Opens the harness, runs `fn` and fails the test on browser-side errors. */
  run<T>(fn: (page: Page) => Promise<T>): Promise<T>;
  /** Server-side state of a project as webgme-json-importer JSON (node-side storage connection). */
  exportJson(projectId: string, options?: { branchName?: string; commitHash?: string }): Promise<JsonNode>;
  /** The effective server config for node-side storage helpers. */
  gmeConfig(): Record<string, unknown>;
}

/**
 * Per spec file: one headless Chrome, a fresh harness page per `run`. Specs share one live
 * server, so they must work on forks (`window.live.fork`) or uniquely named projects.
 */
export function useLive(): LiveFixture {
  let browser: Browser;
  const url = () => inject('liveUrl');

  beforeAll(async () => {
    browser = await launchBrowser();
  });

  afterAll(async () => {
    await browser?.close();
  });

  const gmeConfig = () => {
    const port = Number(new URL(url()).port);
    return (require('../../config/live.config.cjs') as (o: { port: number }) => Record<string, unknown>)({ port });
  };

  const newPage: LiveFixture['newPage'] = async () => {
    const { page, errors } = await openHarness(browser, url());
    return {
      page,
      errors,
      close: async () => {
        await page.evaluate(() => window.live.disconnectAll()).catch(() => {});
        await page.close().catch(() => {});
      },
    };
  };

  return {
    get url() {
      return url();
    },
    newPage,
    async run(fn) {
      const live = await newPage();
      try {
        const result = await fn(live.page);
        if (live.errors.length > 0) throw new Error(`Browser errors:\n${live.errors.join('\n')}`);
        return result;
      } finally {
        await live.close();
      }
    },
    exportJson: (projectId, options = {}) =>
      exportProjectJson({ url: url(), gmeConfig: gmeConfig(), projectId, ...options }),
    gmeConfig,
  };
}

/** Project ids of the preloaded fixtures (see `fixtures/manifest.json`). */
export const FIXTURE = {
  signalFlow: 'guest+SignalFlow',
  signalLibrary: 'guest+SignalLibrary',
  scratch: 'guest+Scratch',
} as const;

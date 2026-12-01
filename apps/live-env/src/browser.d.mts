import type { Browser, Page } from 'puppeteer-core';
import type { LiveHarness } from '../harness/entry';

export function findChrome(): string;
export function launchBrowser(): Promise<Browser>;
export function openHarness(browser: Browser, url: string): Promise<{ page: Page; errors: string[] }>;
export type { LiveHarness };

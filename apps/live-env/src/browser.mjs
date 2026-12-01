/**
 * Headless Chrome access for the live suite (puppeteer-core, no browser download).
 * Point `CHROME_PATH` (or `PUPPETEER_EXECUTABLE_PATH`) at a Chrome/Chromium binary if it is
 * not in a standard location.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const CANDIDATES = [
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/local/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

export function findChrome() {
  const fromEnv = process.env.CHROME_PATH ?? process.env.PUPPETEER_EXECUTABLE_PATH;
  if (fromEnv) {
    if (!fs.existsSync(fromEnv)) throw new Error(`CHROME_PATH points to a missing file: ${fromEnv}`);
    return fromEnv;
  }
  for (const candidate of CANDIDATES) if (fs.existsSync(candidate)) return candidate;
  for (const name of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const found = execFileSync('which', [name], { encoding: 'utf8' }).trim();
      if (found) return found;
    } catch {
      // try the next name
    }
  }
  throw new Error(
    'No Chrome/Chromium found for the live tests. Install one or set CHROME_PATH to its executable.',
  );
}

export async function launchBrowser() {
  const puppeteer = (await import('puppeteer-core')).default;
  return puppeteer.launch({
    executablePath: findChrome(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,900'],
    defaultViewport: { width: 1280, height: 900 },
  });
}

/**
 * Opens the harness page served by the live server and waits until `window.live` is ready.
 * Browser-side errors are collected in the returned `errors` array.
 */
export async function openHarness(browser, url) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', async (msg) => {
    if (msg.type() !== 'error' || /Failed to load resource.*(404|favicon)/.test(msg.text())) return;
    // Error objects print as "JSHandle@error"; resolve their message/stack in the page instead
    const parts = await Promise.all(
      msg.args().map((arg) =>
        arg
          .evaluate((v) => (v instanceof Error ? `${v.name}: ${v.message}\n${v.stack ?? ''}` : String(v)))
          .catch(() => msg.text()),
      ),
    );
    errors.push(`console.error: ${parts.join(' ') || msg.text()}`);
  });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction('window.live !== undefined', { timeout: 20000 });
  return { page, errors };
}

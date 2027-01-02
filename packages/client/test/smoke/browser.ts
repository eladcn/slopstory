import { existsSync } from 'node:fs';
import puppeteer, { type Browser, type HTTPRequest, type Page } from 'puppeteer-core';

/**
 * Where a Chromium lives, in the order we trust it: the Workspace sandbox exports
 * SPAWNT_CHROMIUM_BIN, CI's ubuntu-latest image ships Chrome stable at /usr/bin/google-chrome, and a
 * developer's own machine has one of the rest. A browser that cannot be found is an error, never a
 * skip — a smoke run that launched no browser proves nothing.
 */
const CANDIDATES = [
  process.env.SPAWNT_CHROMIUM_BIN,
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/lib/chromium/chromium-headless-shell',
].filter((p): p is string => Boolean(p));

export function resolveExecutablePath(): string {
  const found = CANDIDATES.find((p) => existsSync(p));
  if (!found) {
    throw new Error(
      `no Chromium to launch — looked for ${CANDIDATES.join(', ')} (or set CHROME_PATH)`,
    );
  }
  return found;
}

/** One Chromium for the whole smoke file — never launch more than one in this 2.8 Gi sandbox. */
export function launchBrowser(): Promise<Browser> {
  return puppeteer.launch({
    executablePath: resolveExecutablePath(),
    headless: true,
    protocolTimeout: 60_000,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=swiftshader',
      '--enable-unsafe-swiftshader',
      // the theme is started by the page's own cue rather than by a gesture, and a suspended context would
      // report a browser that withholds audio in every tab, which is not what any case here is about
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
}

export interface SmokePage {
  page: Page;
  errors: string[];
}

/**
 * An isolated tab (own browser context) that records its own page errors and console errors.
 * `expected` names a console error the app raises on purpose (the caller says which); a line matching it
 * is a fact of the visit rather than a fault, so it is not recorded. Everything else still is.
 */
export async function openPage(
  browser: Browser,
  label: string,
  url: string,
  expected?: RegExp,
  // a case that wants a request to never arrive (the committed atlas, say) aborts it here, before the
  // navigation, which is the only point interception can be armed
  intercept?: (request: HTTPRequest) => void,
  // a case that wants the page to answer differently than this browser does (no WebGL at all, say) arms
  // its init script here — the only point before the navigation that it can still run first
  init?: (page: Page) => Promise<void>,
): Promise<SmokePage> {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => {
    errors.push(`${label}: pageerror: ${err instanceof Error ? err.message : String(err)}`);
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    if (expected?.test(`${msg.text()} ${msg.location().url ?? ''}`)) return;
    errors.push(`${label}: console: ${msg.text()}`);
  });
  if (intercept) {
    await page.setRequestInterception(true);
    page.on('request', intercept);
  }
  if (init) await init(page);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  return { page, errors };
}

/** Poll every 50 ms until done(v) or the deadline; a timeout says what was last seen. */
export async function poll<T>(
  fn: () => Promise<T> | T,
  done: (v: T) => boolean,
  what: string,
  ms = 60_000,
): Promise<T> {
  const deadline = Date.now() + ms;
  let last: T | undefined;
  for (;;) {
    last = await fn();
    if (done(last)) return last;
    if (Date.now() > deadline) {
      throw new Error(`never ${what} — last saw ${JSON.stringify(last)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

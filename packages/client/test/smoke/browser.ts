import puppeteer, { type Browser, type Page } from 'puppeteer-core';

/** One Chromium for the whole smoke file — never launch more than one in this 2.8 Gi sandbox. */
export function launchBrowser(): Promise<Browser> {
  return puppeteer.launch({
    executablePath: process.env.SPAWNT_CHROMIUM_BIN,
    headless: true,
    protocolTimeout: 60_000,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=swiftshader',
      '--enable-unsafe-swiftshader',
    ],
  });
}

export interface SmokePage {
  page: Page;
  errors: string[];
}

/** An isolated tab (own browser context) that records its own page errors and console errors. */
export async function openPage(browser: Browser, label: string, url: string): Promise<SmokePage> {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => {
    errors.push(`${label}: pageerror: ${err instanceof Error ? err.message : String(err)}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`${label}: console: ${msg.text()}`);
  });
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

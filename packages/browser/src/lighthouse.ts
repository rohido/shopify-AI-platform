import { createServer } from 'node:net';
import lighthouse, { type Flags } from 'lighthouse';
import { chromium } from 'playwright-core';
import puppeteer from 'puppeteer-core';

/**
 * Lighthouse on our own worker (P7-06), for stores PageSpeed Insights can't measure (password
 * protected, or no Google API key): performance only, mobile, simulated throttling — PSI's
 * settings. Each run gets a fresh headless Chromium whose only way out is the egress proxy
 * (`startEgressProxy`): it resolves no names and opens no sockets of its own.
 */

export interface LighthouseRunOptions {
  url: string;
  /** The egress proxy every request of the run goes through. */
  proxyUrl: string;
  /** Cookies to start with (e.g. the storefront-password unlock cookie), host-only. */
  cookies?: { name: string; value: string; url: string }[];
  /** A custom Chromium/Chrome binary; defaults to Playwright's headless shell. */
  executablePath?: string | undefined;
  /** Hard limit for the whole run: launch, page load and trace processing. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;

const FLAGS: Flags = {
  output: 'json',
  logLevel: 'error',
  onlyCategories: ['performance'],
  formFactor: 'mobile',
  // Screenshots aren't used and only bloat the result.
  disableFullPageScreenshot: true,
  skipAudits: ['screenshot-thumbnails', 'final-screenshot'],
};

/** Chromium may only talk to the proxy. */
function isolationArgs(proxyUrl: string, debuggingPort: number): string[] {
  return [
    `--remote-debugging-port=${debuggingPort}`,
    `--proxy-server=${proxyUrl}`,
    // Chromium bypasses proxies for loopback unless told otherwise.
    '--proxy-bypass-list=<-loopback>',
    // Nothing resolves outside the proxy (it resolves and checks names itself)…
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    // …and WebRTC may not open UDP sockets of its own.
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--disable-background-networking',
    '--disable-dev-shm-usage',
    '--no-first-run',
  ];
}

/** A free loopback port for Chromium's DevTools endpoint (Lighthouse drives it over CDP). */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** Runs Lighthouse once; returns its result (LHR) as plain JSON for the caller to validate. */
export async function runLighthouse(options: LighthouseRunOptions): Promise<unknown> {
  const port = await freePort();
  const browser = await chromium.launch({
    headless: true,
    ...(options.executablePath ? { executablePath: options.executablePath } : {}),
    args: isolationArgs(options.proxyUrl, port),
  });
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  try {
    const run = (async () => {
      const remote = await puppeteer.connect({
        browserURL: `http://127.0.0.1:${port}`,
        defaultViewport: null,
      });
      try {
        const page = await remote.newPage();
        if (options.cookies && options.cookies.length > 0) {
          const session = await page.createCDPSession();
          for (const cookie of options.cookies) {
            // With `url` (no domain) the cookie is host-only, exactly like the store set it.
            await session.send('Network.setCookie', {
              name: cookie.name,
              value: cookie.value,
              url: cookie.url,
              path: '/',
              httpOnly: true,
              secure: cookie.url.startsWith('https:'),
            });
          }
          await session.detach();
        }
        const result = await lighthouse(options.url, FLAGS, undefined, page);
        if (!result) {
          throw new Error('Lighthouse returned no result');
        }
        return result.lhr as unknown;
      } finally {
        await remote.disconnect();
      }
    })();
    // Closing the browser on timeout makes the run reject later; nobody waits for it then.
    run.catch(() => undefined);
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Lighthouse did not finish within ${timeoutMs / 1000} s`)),
        timeoutMs,
      );
    });
    return await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}

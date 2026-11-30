import { FetchBlockedError, type SafeFetcher } from '@qa/crawler';
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
  type Route,
} from 'playwright-core';

export interface LaunchOptions {
  /** A custom Chromium/Chrome binary; defaults to Playwright's headless shell. */
  executablePath?: string;
}

/** One headless Chromium per worker; pages get fresh, isolated contexts (`openSession`). */
export function launchBrowser(options: LaunchOptions = {}): Promise<Browser> {
  return chromium.launch({
    headless: true,
    ...(options.executablePath ? { executablePath: options.executablePath } : {}),
    args: ['--disable-dev-shm-usage', '--disable-background-networking', '--no-first-run'],
  });
}

export interface ViewportSpec {
  name: string;
  width: number;
  height: number;
}

export interface SessionOptions {
  viewport: ViewportSpec;
  /** Every request is fetched by this guarded client (SSRF-safe, DNS-pinned) — never by Chromium. */
  fetcher: SafeFetcher;
  /** Hosts the page may load from (store + platform CDN); everything else is blocked. */
  isAllowedHost: (host: string) => boolean;
  /** Requests to refuse even on allowed hosts (payment, checkout completion…). */
  isForbidden?: (url: URL, method: string) => boolean;
  userAgent: string;
  /** Cookies to start with (e.g. the storefront-password unlock cookie). */
  cookies?: { name: string; value: string; url: string }[];
}

/** What happened on the wire and in the console while a session was open (UX evidence). */
export interface SessionLog {
  consoleErrors: { text: string; url: string }[];
  pageErrors: string[];
  failedRequests: { url: string; status: number | null; reason: string }[];
  blockedRequests: { url: string; reason: 'NOT_ALLOWED' | 'FORBIDDEN' | 'PRIVATE_ADDRESS' }[];
}

export interface PageSession {
  context: BrowserContext;
  page: Page;
  log: SessionLog;
  close(): Promise<void>;
}

const MOBILE_WIDTH = 600;
const MAX_LOG = 200;
const DROPPED_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'accept-encoding',
  'keep-alive',
  'transfer-encoding',
]);
/** Bodies arrive decompressed and whole, so framing headers from the origin no longer apply. */
const DROPPED_RESPONSE_HEADERS = new Set([
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'set-cookie',
]);

const push = <T>(list: T[], item: T) => {
  if (list.length < MAX_LOG) {
    list.push(item);
  }
};

/**
 * A fresh browser context for one page or test: own cookies and storage, reduced motion, no
 * service workers or websockets, and a request guard that serves every allowed request through
 * the guarded fetcher (so the browser itself never dials out — DNS rebinding and private-network
 * access are impossible) and refuses the rest.
 */
export async function openSession(browser: Browser, options: SessionOptions): Promise<PageSession> {
  const mobile = options.viewport.width < MOBILE_WIDTH;
  const context = await browser.newContext({
    viewport: { width: options.viewport.width, height: options.viewport.height },
    deviceScaleFactor: mobile ? 2 : 1,
    isMobile: mobile,
    hasTouch: mobile,
    userAgent: options.userAgent,
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    acceptDownloads: false,
  });
  const log: SessionLog = {
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    blockedRequests: [],
  };
  if (options.cookies && options.cookies.length > 0) {
    await context.addCookies(options.cookies);
  }
  await context.routeWebSocket(/.*/, (socket) => socket.close());
  await context.route('**/*', (route) => serve(route, options, log));
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') {
      push(log.consoleErrors, { text: message.text().slice(0, 500), url: page.url() });
    }
  });
  page.on('pageerror', (error) => push(log.pageErrors, error.message.slice(0, 500)));
  page.on('response', (response) => {
    if (response.status() >= 400) {
      push(log.failedRequests, {
        url: response.url(),
        status: response.status(),
        reason: response.statusText() || `HTTP ${response.status()}`,
      });
    }
  });
  return {
    context,
    page,
    log,
    close: () => context.close(),
  };
}

async function serve(route: Route, options: SessionOptions, log: SessionLog): Promise<void> {
  const request = route.request();
  let url: URL;
  try {
    url = new URL(request.url());
  } catch {
    await route.abort('blockedbyclient');
    return;
  }
  const method = request.method().toUpperCase();
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    !options.isAllowedHost(url.hostname)
  ) {
    push(log.blockedRequests, { url: url.href, reason: 'NOT_ALLOWED' });
    await route.abort('blockedbyclient');
    return;
  }
  if (
    options.isForbidden?.(url, method) ||
    (method !== 'GET' && method !== 'HEAD' && method !== 'POST')
  ) {
    push(log.blockedRequests, { url: url.href, reason: 'FORBIDDEN' });
    await route.abort('blockedbyclient');
    return;
  }
  try {
    const headers = Object.fromEntries(
      Object.entries(await request.allHeaders()).filter(
        ([name]) => !DROPPED_REQUEST_HEADERS.has(name.toLowerCase()) && !name.startsWith(':'),
      ),
    );
    const body = request.postData();
    const response = await options.fetcher.fetch(url.href, {
      method: method as 'GET' | 'HEAD' | 'POST',
      headers,
      ...(body !== null && method === 'POST' ? { body } : {}),
      followRedirects: false,
      readBody: method !== 'HEAD',
    });
    if (response.bodyTruncated) {
      push(log.failedRequests, {
        url: url.href,
        status: response.status,
        reason: 'Response too large',
      });
      await route.abort('failed');
      return;
    }
    const responseHeaders = Object.fromEntries(
      Object.entries(response.headers).filter(([name]) => !DROPPED_RESPONSE_HEADERS.has(name)),
    );
    if (response.setCookies.length > 0) {
      // Playwright splits a newline-joined value into separate Set-Cookie headers.
      responseHeaders['set-cookie'] = response.setCookies.join('\n');
    }
    await route.fulfill({
      status: response.status,
      headers: responseHeaders,
      body: response.body ?? Buffer.alloc(0),
    });
  } catch (error) {
    if (error instanceof FetchBlockedError) {
      push(log.blockedRequests, { url: url.href, reason: 'PRIVATE_ADDRESS' });
      await route.abort('blockedbyclient');
      return;
    }
    push(log.failedRequests, {
      url: url.href,
      status: null,
      reason: error instanceof Error ? error.message.slice(0, 200) : 'Request failed',
    });
    await route.abort('connectionfailed').catch(() => undefined);
  }
}

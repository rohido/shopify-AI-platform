import { FetchBlockedError, type SafeFetcher } from '@qa/crawler';
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
  type Route,
} from 'playwright-core';
import { type AssetCache, isCacheableAsset } from './asset-cache.js';
import { type HostGate, retryAfterMs } from './host-gate.js';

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
  /** Shared politeness across sessions: requests in flight per host, pauses after a 429. */
  gate?: HostGate;
  /** Shared copy of the platform CDN's static files (routing turns Chromium's cache off). */
  assetCache?: AssetCache;
  /**
   * Short-lived copy of pages (documents) shared by sessions that render the same URL — the
   * viewports of one page. Only for read-only rendering; never for journeys that change state.
   */
  documentCache?: AssetCache;
}

/** What happened on the wire and in the console while a session was open (UX evidence). */
export interface SessionLog {
  consoleErrors: { text: string; url: string }[];
  pageErrors: string[];
  failedRequests: { url: string; status: number | null; reason: string }[];
  blockedRequests: {
    url: string;
    reason: 'NOT_ALLOWED' | 'FORBIDDEN' | 'PRIVATE_ADDRESS' | 'TELEMETRY';
  }[];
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
    // Requests our own guard refused show up as ERR_BLOCKED_BY_CLIENT: not the store's errors.
    if (message.type() === 'error' && !message.text().includes('ERR_BLOCKED_BY_CLIENT')) {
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

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 10;

/** Adds the cookies a redirect hop set to the Cookie header of the next hop. */
function withCookies(
  header: string | undefined,
  setCookies: readonly string[],
): string | undefined {
  const jar = new Map<string, string>();
  for (const pair of (header ?? '').split(/;\s*/).filter(Boolean)) {
    const index = pair.indexOf('=');
    jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
  for (const cookie of setCookies) {
    const [pair = ''] = cookie.split(';');
    const index = pair.indexOf('=');
    if (index > 0) {
      jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
  }
  return jar.size === 0
    ? undefined
    : [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}

type FetchInit = Parameters<SafeFetcher['fetch']>[1];

/** One request through the guarded fetcher, within the gate; a 429 pauses the whole host. */
async function gatedFetch(options: SessionOptions, url: URL, init: FetchInit) {
  const request = () => options.fetcher.fetch(url.href, init);
  const response = options.gate ? await options.gate.run(url.hostname, request) : await request();
  if (response.status === 429) {
    options.gate?.pause(url.hostname, retryAfterMs(response.headers['retry-after']));
  }
  return response;
}

const responseHeadersOf = (headers: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(headers).filter(([name]) => !DROPPED_RESPONSE_HEADERS.has(name)),
  );

/**
 * The platform's own analytics — page-view, cart and pixel events every page sends, the pixel
 * sandboxes and the “Sign in with Shop” prompt. An audit must not count as store visits (it would
 * skew the merchant's analytics), and these calls are most of a page's requests to the store
 * itself, which throttles bursts (D-045).
 */
const TELEMETRY =
  /^\/(?:\.well-known\/shopify\/monorail\/|api\/(?:event\/)?collect(?:\/|$)|web-pixels[@/]|wpm@|services\/login_with_shop\/|checkouts\/internal\/preloads\.js)/;

export const isTelemetry = (url: URL): boolean => TELEMETRY.test(url.pathname);

/**
 * Serves one browser request through the guarded fetcher. Redirects are followed here, hop by hop
 * with the allow-list and safety checks applied to every hop — Chromium never sees a 3xx, because
 * it would follow it itself, outside the guard.
 */
async function serve(route: Route, options: SessionOptions, log: SessionLog): Promise<void> {
  const request = route.request();
  let url: URL;
  try {
    url = new URL(request.url());
  } catch {
    await route.abort('blockedbyclient');
    return;
  }
  let method = request.method().toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
    push(log.blockedRequests, { url: url.href, reason: 'FORBIDDEN' });
    await route.abort('blockedbyclient');
    return;
  }
  if (isTelemetry(url)) {
    push(log.blockedRequests, { url: url.href, reason: 'TELEMETRY' });
    await route.abort('blockedbyclient');
    return;
  }
  const headers = Object.fromEntries(
    Object.entries(await request.allHeaders()).filter(
      ([name]) => !DROPPED_REQUEST_HEADERS.has(name.toLowerCase()) && !name.startsWith(':'),
    ),
  );
  let cookie = headers.cookie;
  delete headers.cookie;
  let body = method === 'POST' ? (request.postData() ?? undefined) : undefined;
  const setCookies: string[] = [];
  const navigation = request.isNavigationRequest() && request.resourceType() === 'document';
  const shared = navigation ? options.documentCache : options.assetCache;
  if (
    shared &&
    method === 'GET' &&
    (navigation || isCacheableAsset(url, method)) &&
    options.isAllowedHost(url.hostname) &&
    !options.isForbidden?.(url, method)
  ) {
    const target = url;
    const cached = await shared
      .get(target.href, async () => {
        if (navigation) {
          await options.gate?.navigation(target.hostname);
        }
        const response = await gatedFetch(options, target, {
          method: 'GET',
          headers: { ...headers, ...(cookie ? { cookie } : {}) },
          followRedirects: false,
        });
        // Only plain successes are shared: no redirects or cut-off bodies. Assets that set
        // cookies aren't static; a page's cookies (tracking, locale) aren't passed on.
        return response.status === 200 &&
          !response.bodyTruncated &&
          (navigation || response.setCookies.length === 0) &&
          response.body
          ? { status: 200, headers: responseHeadersOf(response.headers), body: response.body }
          : null;
      })
      .catch(() => null);
    if (cached) {
      await route.fulfill({ status: cached.status, headers: cached.headers, body: cached.body });
      return;
    }
  }
  if (navigation) {
    await options.gate?.navigation(url.hostname);
  }
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (
        (url.protocol !== 'http:' && url.protocol !== 'https:') ||
        !options.isAllowedHost(url.hostname)
      ) {
        push(log.blockedRequests, { url: url.href, reason: 'NOT_ALLOWED' });
        await route.abort('blockedbyclient');
        return;
      }
      if (options.isForbidden?.(url, method)) {
        push(log.blockedRequests, { url: url.href, reason: 'FORBIDDEN' });
        await route.abort('blockedbyclient');
        return;
      }
      const response = await gatedFetch(options, url, {
        method: method as 'GET' | 'HEAD' | 'POST',
        headers: { ...headers, ...(cookie ? { cookie } : {}) },
        ...(body !== undefined && method === 'POST' ? { body } : {}),
        followRedirects: false,
        readBody: method !== 'HEAD',
      });
      setCookies.push(...response.setCookies);
      const location = response.headers.location;
      if (REDIRECTS.has(response.status) && location) {
        cookie = withCookies(cookie, response.setCookies);
        url = new URL(location, url);
        if (response.status !== 307 && response.status !== 308) {
          method = method === 'HEAD' ? 'HEAD' : 'GET';
          body = undefined;
        }
        continue;
      }
      if (response.bodyTruncated) {
        push(log.failedRequests, {
          url: url.href,
          status: response.status,
          reason: 'Response too large',
        });
        await route.abort('failed');
        return;
      }
      const responseHeaders = responseHeadersOf(response.headers);
      if (setCookies.length > 0) {
        // Playwright splits a newline-joined value into separate Set-Cookie headers.
        responseHeaders['set-cookie'] = setCookies.join('\n');
      }
      await route.fulfill({
        status: response.status,
        headers: responseHeaders,
        body: response.body ?? Buffer.alloc(0),
      });
      return;
    }
    push(log.failedRequests, { url: url.href, status: null, reason: 'Too many redirects' });
    await route.abort('failed');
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

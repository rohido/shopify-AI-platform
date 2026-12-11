import type { StoreHeaders } from '@qa/crawler';
import {
  type Browser,
  type BrowserContext,
  type CDPSession,
  chromium,
  type Page,
  type Request,
  type Response,
  type Route,
} from 'playwright-core';
import { type AssetCache, isCacheableAsset } from './asset-cache.js';
import { noteRefusal } from './blocked.js';
import type { HostGate } from './host-gate.js';
import { trackRequests } from './stabilize.js';

export interface LaunchOptions {
  /** A custom Chromium/Chrome binary; defaults to Playwright's headless shell. */
  executablePath?: string;
}

/**
 * Chromium may only talk to each session's egress proxy (D-046, as Lighthouse does since P7-06):
 * no loopback bypass, no name resolution of its own, no direct UDP.
 */
const ISOLATION_ARGS = [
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

/** One headless Chromium per worker; pages get fresh, isolated contexts (`openSession`). */
export function launchBrowser(options: LaunchOptions = {}): Promise<Browser> {
  return chromium.launch({
    headless: true,
    ...(options.executablePath ? { executablePath: options.executablePath } : {}),
    // Every context brings its own proxy; a context without one fails closed on this placeholder.
    proxy: { server: 'http://per-context' },
    args: ISOLATION_ARGS,
  });
}

export interface ViewportSpec {
  name: string;
  width: number;
  height: number;
}

/** A cookie as a context takes it: for a URL, or with its own domain and path. */
export type SessionCookie = Parameters<BrowserContext['addCookies']>[0][number];

export interface SessionOptions {
  viewport: ViewportSpec;
  /**
   * The session's only way out (`startEgressProxy`): allowed hosts, public addresses, ports 80
   * and 443. Chromium connects through it itself — its own TLS and HTTP, as for shoppers (D-046).
   */
  proxyUrl: string;
  /** Hosts the page may load from (store + platform CDN); everything else is refused here too. */
  isAllowedHost: (host: string) => boolean;
  /**
   * Requests to refuse even on allowed hosts (payment, checkout completion…); a POST's fields come
   * along when it sends a plain form. With it, form submissions are sent from the page and their
   * redirect is checked before it is followed.
   */
  isForbidden?: (url: URL, method: string, fields?: URLSearchParams | null) => boolean;
  userAgent: string;
  /** Cookies to start with: the storefront-password unlock, or a journey's visitor coming back. */
  cookies?: readonly SessionCookie[];
  /**
   * The store's own headers (its crawler access signature). Chromium sends them with every
   * request, those no route sees included (the hop after a fulfilled redirect); the guard takes
   * them off requests to any other host.
   */
  storeHeaders?: StoreHeaders;
  /** Records the session's pages as WebM videos into this directory (needs Chromium's ffmpeg). */
  recordVideo?: { dir: string };
  /** Shared politeness across sessions: page-load spacing, pauses after a 429. */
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
  /**
   * The latest refusals of the request guard (older ones make room: a page refuses a dozen
   * analytics calls, and a long journey would otherwise lose what it refused last).
   */
  blockedRequests: Refusal[];
  /** Refusals so far, also those no longer in `blockedRequests` (see `refusedSince`). */
  refusals: number;
}

export interface Refusal {
  url: string;
  /** `STORE_CLOSED`: the store asked us to stop, so nothing was sent to it. */
  reason: 'NOT_ALLOWED' | 'FORBIDDEN' | 'TELEMETRY' | 'STORE_CLOSED';
}

export const emptyLog = (): SessionLog => ({
  consoleErrors: [],
  pageErrors: [],
  failedRequests: [],
  blockedRequests: [],
  refusals: 0,
});

/** The refusals since `mark` (an earlier `log.refusals`), as far as the log still holds them. */
export function refusedSince(log: SessionLog, mark: number): Refusal[] {
  const count = Math.min(log.refusals - mark, log.blockedRequests.length);
  return count > 0 ? log.blockedRequests.slice(-count) : [];
}

export interface PageSession {
  context: BrowserContext;
  page: Page;
  log: SessionLog;
  close(): Promise<void>;
}

const MOBILE_WIDTH = 600;
const MAX_LOG = 200;
/** Cached bodies arrive decompressed and whole; cookies are never replayed from a cache. */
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

/** Notes a refusal, keeping the latest `MAX_LOG`. */
const logRefusal = (log: SessionLog, refusal: Refusal) => {
  log.refusals += 1;
  log.blockedRequests.push(refusal);
  if (log.blockedRequests.length > MAX_LOG) {
    log.blockedRequests.shift();
  }
};

const responseHeadersOf = (headers: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(headers).filter(([name]) => !DROPPED_RESPONSE_HEADERS.has(name)),
  );

/** Control characters other than tab are never valid in a header value. */
const hasControlCharacter = (value: string): boolean =>
  [...value].some((char) => {
    const code = char.charCodeAt(0);
    return (code < 0x20 && code !== 0x09) || code === 0x7f;
  });

/**
 * Headers Chromium accepts in a fulfilled response. Over HTTP/2 it reports a repeated header
 * (Shopify's `vary`, `server-timing`) as one value joined with newlines; a fulfilled response
 * carrying one is refused, Playwright swallows the refusal and the request never finishes. Joined
 * with commas the value means the same (RFC 9110 list syntax); anything else with control
 * characters is left out.
 */
function fulfillableHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers)
      .map(([name, value]) => [name, value.split(/\r?\n/).join(', ')] as const)
      .filter(([, value]) => !hasControlCharacter(value)),
  );
}

/**
 * The platform's own analytics — page-view, cart and pixel events every page sends, the pixel
 * sandboxes and the “Sign in with Shop” prompt. An audit must not count as store visits (it would
 * skew the merchant's analytics), and these calls are most of a page's requests to the store
 * itself, which throttles bursts (D-045).
 */
const TELEMETRY =
  /^\/(?:\.well-known\/shopify\/(?:monorail|fec)\/|api\/(?:event\/)?collect(?:\/|$)|web-pixels[@/]|wpm@|services\/login_with_shop\/|checkouts\/internal\/preloads\.js)/;

export const isTelemetry = (url: URL): boolean => TELEMETRY.test(url.pathname);

const isDocument = (request: Request) =>
  request.isNavigationRequest() && request.resourceType() === 'document';

/**
 * A fresh browser context for one page or test: own cookies and storage, reduced motion, no
 * service workers or websockets. Chromium fetches through the session's egress proxy (the only
 * network path it has); a request guard decides first — refusing other hosts, the platform's
 * analytics and forbidden requests, and serving shared cached copies.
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
    proxy: { server: options.proxyUrl, bypass: '<-loopback>' },
    ...(options.storeHeaders ? { extraHTTPHeaders: { ...options.storeHeaders.headers } } : {}),
    ...(options.recordVideo ? { recordVideo: { dir: options.recordVideo.dir } } : {}),
  });
  const log = emptyLog();
  if (options.cookies && options.cookies.length > 0) {
    await context.addCookies([...options.cookies]);
  }
  await context.routeWebSocket(/.*/, (socket) => socket.close());
  await context.route('**/*', (route) => decide(route, options, log));
  context.on('response', (response) => {
    remember(response, options).catch(() => undefined);
  });
  const page = await context.newPage();
  trackRequests(page);
  page.on('console', (message) => {
    // Requests our own guard refused show up as ERR_BLOCKED_BY_CLIENT: not the store's errors.
    if (message.type() === 'error' && !message.text().includes('ERR_BLOCKED_BY_CLIENT')) {
      push(log.consoleErrors, { text: message.text().slice(0, 500), url: page.url() });
    }
  });
  page.on('pageerror', (error) => push(log.pageErrors, error.message.slice(0, 500)));
  /** A redirect hop to another host (the guard never saw it) was refused by the egress proxy. */
  const refusedByProxy = (url: string) => {
    const host = new URL(url).hostname;
    if (options.isAllowedHost(host)) {
      return false;
    }
    logRefusal(log, { url, reason: 'NOT_ALLOWED' });
    return true;
  };
  page.on('response', (response) => {
    if (response.status() >= 400 && !refusedByProxy(response.url())) {
      push(log.failedRequests, {
        url: response.url(),
        status: response.status(),
        reason: response.statusText() || `HTTP ${response.status()}`,
      });
    }
  });
  page.on('requestfailed', (request) => {
    options.documentCache?.release(request.url());
    options.assetCache?.release(request.url());
    const reason = request.failure()?.errorText ?? 'Request failed';
    // ERR_BLOCKED_BY_CLIENT: the guard refused it and logged why. ERR_ABORTED: the page moved on
    // (a navigation cancels its pending loads) — not the store's failure.
    if (
      !reason.includes('ERR_BLOCKED_BY_CLIENT') &&
      !reason.includes('ERR_ABORTED') &&
      !isTelemetry(new URL(request.url())) &&
      !refusedByProxy(request.url())
    ) {
      push(log.failedRequests, { url: request.url(), status: null, reason });
    }
  });
  return {
    context,
    page,
    log,
    close: () => context.close(),
  };
}

/** The guard: refuse, serve a shared copy, or let Chromium fetch it through the proxy. */
async function decide(route: Route, options: SessionOptions, log: SessionLog): Promise<void> {
  const request = route.request();
  let url: URL;
  try {
    url = new URL(request.url());
  } catch {
    await route.abort('blockedbyclient');
    return;
  }
  const method = request.method().toUpperCase();
  const refuse = async (reason: Refusal['reason']) => {
    logRefusal(log, { url: url.href, reason });
    await route.abort('blockedbyclient');
  };
  if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
    return refuse('FORBIDDEN');
  }
  if (isTelemetry(url)) {
    return refuse('TELEMETRY');
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    !options.isAllowedHost(url.hostname)
  ) {
    return refuse('NOT_ALLOWED');
  }
  if (options.isForbidden?.(url, method, method === 'POST' ? formFieldsOf(request) : null)) {
    return refuse('FORBIDDEN');
  }
  const shared = cacheFor(request, url, options);
  if (shared) {
    let cached = shared.peek(url.href);
    if (!cached && !shared.claim(url.href)) {
      // Another session is downloading it right now (the viewports of one page start together).
      await shared.settled(url.href, SHARED_WAIT_MS);
      cached = shared.peek(url.href);
    }
    if (cached) {
      await route.fulfill({
        status: cached.status,
        headers: fulfillableHeaders(cached.headers),
        body: cached.body,
      });
      return;
    }
  }
  // The store asked us to stop: nothing goes to it from any session until the cool-down is over.
  if (options.gate?.closed(url.hostname)) {
    return refuse('STORE_CLOSED');
  }
  if (isDocument(request)) {
    await options.gate?.navigation(url.hostname);
    if (method === 'POST' && options.isForbidden) {
      return submitFromPage(route, options, log);
    }
  }
  const store = options.storeHeaders;
  if (store && !store.hosts.has(url.hostname)) {
    await route.continue({ headers: without(request.headers(), Object.keys(store.headers)) });
    return;
  }
  await route.continue();
}

/** `headers` minus the named ones (names compared case-insensitively). */
function without(
  headers: Record<string, string>,
  names: readonly string[],
): Record<string, string> {
  const dropped = new Set(names.map((name) => name.toLowerCase()));
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !dropped.has(name.toLowerCase())),
  );
}

/** A POST's body as form fields when it is a plain HTML form (urlencoded); null otherwise. */
function formFieldsOf(request: Request): URLSearchParams | null {
  const body = request.postData();
  const type = request.headers()['content-type'] ?? '';
  return body !== null && /^application\/x-www-form-urlencoded\b/i.test(type)
    ? new URLSearchParams(body)
    : null;
}

/** How long a session waits for another one's download of the same file or page. */
const SHARED_WAIT_MS = 15_000;

/** The shared cache a GET belongs in: pages for documents, the CDN cache for static files. */
function cacheFor(request: Request, url: URL, options: SessionOptions): AssetCache | undefined {
  if (request.method().toUpperCase() !== 'GET') {
    return undefined;
  }
  if (isDocument(request)) {
    return options.documentCache;
  }
  return isCacheableAsset(url, 'GET') ? options.assetCache : undefined;
}

/** After Chromium fetched something: note a refusal, keep shareable copies, end claims. */
async function remember(response: Response, options: SessionOptions): Promise<void> {
  const url = new URL(response.url());
  const request = response.request();
  const cache = cacheFor(request, url, options);
  try {
    if (options.gate) {
      noteRefusal(options.gate, url, response);
    }
    const headers = response.headers();
    // Only plain successes; already shared (it may be the copy we served); never a static file
    // that sets cookies.
    if (
      !cache ||
      response.status() !== 200 ||
      cache.peek(url.href) ||
      (!isDocument(request) && headers['set-cookie'])
    ) {
      return;
    }
    const body = await response.body().catch(() => null);
    if (body) {
      cache.put(url.href, { status: 200, headers: responseHeadersOf(headers), body });
    }
  } finally {
    cache?.release(url.href);
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** How long a form submission sent from the page may take, and its redirect may take to show. */
const SUBMIT_TIMEOUT_MS = 20_000;
const REDIRECT_WAIT_MS = 5_000;
/** The longest a form submission sent from the page takes to end (its answer, then its redirect). */
export const SUBMISSION_MS = SUBMIT_TIMEOUT_MS + REDIRECT_WAIT_MS;
/** A blank page of the store's origin for submissions: made up here, never asked of the store. */
const BLANK_PATH = '/__qa-intelligence-blank';

type Submitted =
  | { redirected: true }
  | { redirected: false; status: number; contentType: string | null; body: string };

/**
 * A form submission in a journey, sent by the browser itself (same network path and cookies as the
 * rest of the journey, D-046) with its redirect held back: Chromium would follow a redirect
 * (cart → checkout, say) by itself, beyond the guard. The submitting page can't run anything
 * while its navigation waits here, so a helper page of the same origin and context sends the
 * form with redirects stopped. The redirect is read from Chromium's network log and checked: an
 * allowed one becomes the page's next hop, a refused one ends the submission and is logged.
 */
async function submitFromPage(
  route: Route,
  options: SessionOptions,
  log: SessionLog,
): Promise<void> {
  const request = route.request();
  const url = request.url();
  const origin = new URL(url).origin;
  const context = request.frame().page().context();
  const helper = await context.newPage();
  try {
    await helper.route(`${origin}${BLANK_PATH}`, (blank) =>
      blank.fulfill({ contentType: 'text/html', body: '<!doctype html><title></title>' }),
    );
    await helper.goto(`${origin}${BLANK_PATH}`);
    const cdp = await context.newCDPSession(helper);
    const redirect = redirectOf(cdp, url);
    await cdp.send('Network.enable');
    const submitted: Submitted = await helper.evaluate(
      async ({ target, body, contentType, referrer, timeoutMs }) => {
        const response = await fetch(target, {
          method: 'POST',
          body: Uint8Array.from(atob(body), (char) => char.charCodeAt(0)),
          headers: contentType ? { 'content-type': contentType } : {},
          // The form's page, not this helper: stores send the shopper back where the form was.
          ...(referrer ? { referrer } : {}),
          redirect: 'manual',
          credentials: 'same-origin',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.type === 'opaqueredirect') {
          return { redirected: true as const };
        }
        let binary = '';
        for (const byte of new Uint8Array(await response.arrayBuffer())) {
          binary += String.fromCharCode(byte);
        }
        return {
          redirected: false as const,
          status: response.status,
          contentType: response.headers.get('content-type'),
          body: btoa(binary),
        };
      },
      {
        target: url,
        body: (request.postDataBuffer() ?? Buffer.alloc(0)).toString('base64'),
        contentType: request.headers()['content-type'] ?? null,
        referrer: sameOriginReferrer(request, origin),
        timeoutMs: SUBMIT_TIMEOUT_MS,
      },
    );
    if (!submitted.redirected) {
      await route.fulfill({
        status: submitted.status,
        headers: submitted.contentType ? { 'content-type': submitted.contentType } : {},
        body: Buffer.from(submitted.body, 'base64'),
      });
      return;
    }
    const hop = await redirect;
    if (!hop) {
      push(log.failedRequests, { url, status: null, reason: 'Redirect without a location' });
      await route.abort('failed');
      return;
    }
    const next = new URL(hop.location, url);
    const refused =
      (next.protocol !== 'http:' && next.protocol !== 'https:') ||
      !options.isAllowedHost(next.hostname)
        ? 'NOT_ALLOWED'
        : options.isForbidden?.(next, 'GET')
          ? 'FORBIDDEN'
          : null;
    if (refused) {
      // The page stays where it was, like a cancelled navigation.
      logRefusal(log, { url: next.href, reason: refused });
      await route.abort('aborted');
      return;
    }
    // 307/308 repeat the POST; the others continue with a GET, as browsers do.
    await route.fulfill({
      status: hop.status === 307 || hop.status === 308 ? hop.status : 303,
      headers: { location: next.href },
    });
  } catch (error) {
    push(log.failedRequests, {
      url,
      status: null,
      reason:
        error instanceof Error ? (error.message.split('\n')[0] ?? '').slice(0, 200) : 'Failed',
    });
    await route.abort('failed').catch(() => undefined);
  } finally {
    await helper.close().catch(() => undefined);
  }
}

/** The page a submission came from, when it's on the same site (fetch accepts no other). */
function sameOriginReferrer(request: Request, origin: string): string | null {
  const referer = request.headers().referer;
  try {
    return referer && new URL(referer).origin === origin ? referer : null;
  } catch {
    return null;
  }
}

/**
 * The redirect a POST to `url` received, from Chromium's own network log (the page only sees an
 * opaque redirect): status and location, or null if none shows up in time.
 */
function redirectOf(
  cdp: CDPSession,
  url: string,
): Promise<{ status: number; location: string } | null> {
  return new Promise((resolve) => {
    let requestId: string | null = null;
    const responses = new Map<string, { status: number; location: string | undefined }>();
    const timer = setTimeout(() => resolve(null), SUBMIT_TIMEOUT_MS + REDIRECT_WAIT_MS);
    const settle = () => {
      const response = requestId === null ? undefined : responses.get(requestId);
      if (response) {
        clearTimeout(timer);
        resolve(
          REDIRECTS.has(response.status) && response.location
            ? { status: response.status, location: response.location }
            : null,
        );
      }
    };
    cdp.on('Network.requestWillBeSent', (event) => {
      if (requestId === null && event.request.method === 'POST' && event.request.url === url) {
        requestId = event.requestId;
        settle();
      }
    });
    // Raw response headers come from the network service, unfollowed redirects included.
    cdp.on('Network.responseReceivedExtraInfo', (event) => {
      const location = Object.entries(event.headers).find(
        ([name]) => name.toLowerCase() === 'location',
      )?.[1];
      responses.set(event.requestId, { status: event.statusCode, location });
      settle();
    });
  });
}

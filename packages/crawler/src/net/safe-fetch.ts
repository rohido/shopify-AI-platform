import type { LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { Agent, buildConnector, request } from 'undici';
import type { CookieJar } from './cookie-jar.js';
import { createGuardedLookup, PrivateAddressError } from './guarded-lookup.js';
import { isBlockedAddress, isIpLiteral } from './ip-policy.js';

export type BlockedReason = 'PRIVATE_ADDRESS' | 'UNSUPPORTED_PROTOCOL' | 'INVALID_URL';

/** The request was refused by policy before (or instead of) reaching the network. */
export class FetchBlockedError extends Error {
  constructor(
    readonly reason: BlockedReason,
    message: string,
  ) {
    super(message);
    this.name = 'FetchBlockedError';
  }
}

/** The network failed (DNS, connect, TLS, timeout, reset) after retries. */
export class FetchNetworkError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'FetchNetworkError';
  }
}

export interface RedirectHop {
  url: string;
  status: number;
  location: string;
}

export interface FetchResult {
  requestedUrl: string;
  /** URL of the final response after redirects. */
  url: string;
  status: number;
  headers: Record<string, string>;
  setCookies: string[];
  redirects: RedirectHop[];
  /** Set when redirect following stopped early: a loop, or more hops than allowed. */
  redirectError: 'LOOP' | 'TOO_MANY' | null;
  contentType: string | null;
  body: Buffer | null;
  bodyTruncated: boolean;
  timing: { ttfbMs: number; totalMs: number };
}

export interface FetchRequest {
  method?: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  followRedirects?: boolean;
  /** Defaults to true for GET/POST, false for HEAD. */
  readBody?: boolean;
  cookieJar?: CookieJar;
  signal?: AbortSignal;
  /** Overrides the fetcher's per-attempt timeout (e.g. for large downloads). */
  timeoutMs?: number;
}

/** A response whose (decompressed) body is consumed as a stream rather than buffered. */
export interface StreamResult {
  status: number;
  headers: Record<string, string>;
  body: AsyncIterable<Buffer>;
}

/**
 * Headers that go with every request to the store's own hosts and to no other host: the merchant's
 * crawler access signature (P9-09).
 */
export interface StoreHeaders {
  headers: Readonly<Record<string, string>>;
  hosts: ReadonlySet<string>;
}

export interface SafeFetcherOptions {
  userAgent: string;
  /** Checked again on every redirect hop: what the store may see never follows to another host. */
  storeHeaders?: StoreHeaders;
  /** Total time per request attempt, including the body. */
  timeoutMs?: number;
  maxBodyBytes?: number;
  maxRedirects?: number;
  retries?: number;
  /** Test-only: allow loopback/private targets (fixture servers). Never set from user input. */
  allowPrivateNetworks?: boolean;
  /** Test-only, like curl --resolve: connect to host:port for a hostname while keeping the URL. */
  connectOverrides?: Readonly<Record<string, { host: string; port: number }>>;
  /** Test seam for DNS. */
  lookup?: LookupFunction;
}

export interface SafeFetcher {
  fetch(url: string, request?: FetchRequest): Promise<FetchResult>;
  /**
   * GET with an uncapped, decompressed body stream for large downloads (e.g. bulk exports).
   * Redirects are followed with the same per-hop checks; there are no retries.
   */
  stream(
    url: string,
    request?: Pick<FetchRequest, 'headers' | 'signal' | 'timeoutMs'>,
  ): Promise<StreamResult>;
  close(): Promise<void>;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const RETRY_STATUSES = new Set([429, 502, 503, 504]);
const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * HTTP client for user-supplied URLs. Every connection is validated against the resolved IP that
 * is actually dialled (DNS-rebinding safe), redirects are followed manually so each hop is
 * re-validated and recorded as evidence, bodies are size-capped and decompressed.
 */
export function createSafeFetcher(options: SafeFetcherOptions): SafeFetcher {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxBodyBytes = options.maxBodyBytes ?? 5 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 10;
  const retries = options.retries ?? 2;
  const allowPrivate = options.allowPrivateNetworks ?? false;

  const guardedLookup = createGuardedLookup({
    allowPrivateNetworks: allowPrivate,
    lookup: options.lookup,
  });

  const baseConnect = buildConnector({ timeout: 10_000, lookup: guardedLookup });
  const agent = new Agent({
    connect: (connectOptions, callback) => {
      const override = options.connectOverrides?.[connectOptions.hostname];
      baseConnect(
        override
          ? { ...connectOptions, hostname: override.host, port: String(override.port) }
          : connectOptions,
        callback,
      );
    },
    keepAliveTimeout: 10_000,
    connections: 16,
  });

  function validate(raw: string): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new FetchBlockedError('INVALID_URL', `Invalid URL: ${raw}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new FetchBlockedError('UNSUPPORTED_PROTOCOL', `Unsupported protocol: ${url.protocol}`);
    }
    // IP literals never go through DNS lookup, so they're checked here.
    const overridden = options.connectOverrides?.[url.hostname] !== undefined;
    if (
      !overridden &&
      isIpLiteral(url.hostname) &&
      isBlockedAddress(url.hostname) &&
      !allowPrivate
    ) {
      throw new FetchBlockedError('PRIVATE_ADDRESS', `${url.hostname} is not a public address`);
    }
    return url;
  }

  async function attempt(url: URL, method: string, req: FetchRequest) {
    const headers: Record<string, string> = {
      'user-agent': options.userAgent,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-encoding': 'gzip, deflate, br',
      'accept-language': 'en',
      ...req.headers,
      ...(options.storeHeaders?.hosts.has(url.hostname) ? options.storeHeaders.headers : {}),
    };
    const cookie = req.cookieJar?.header(url.href);
    if (cookie) {
      headers.cookie = cookie;
    }
    const limitMs = req.timeoutMs ?? timeoutMs;
    const signals = [AbortSignal.timeout(limitMs), ...(req.signal ? [req.signal] : [])];
    const started = performance.now();
    const response = await request(url, {
      dispatcher: agent,
      method: method as 'GET',
      headers,
      ...(req.body !== undefined && method === 'POST' ? { body: req.body } : {}),
      headersTimeout: limitMs,
      bodyTimeout: limitMs,
      signal: AbortSignal.any(signals),
    });
    const ttfbMs = performance.now() - started;
    return { response, ttfbMs, started };
  }

  async function fetchOnce(url: URL, method: string, req: FetchRequest) {
    for (let attemptNo = 0; ; attemptNo += 1) {
      try {
        const { response, ttfbMs, started } = await attempt(url, method, req);
        if (RETRY_STATUSES.has(response.statusCode) && attemptNo < retries) {
          await response.body.dump();
          await sleep(backoffMs(attemptNo, response.headers['retry-after']), undefined, {
            signal: req.signal,
          });
          continue;
        }
        const headers = flattenHeaders(response.headers);
        const setCookies = toArray(response.headers['set-cookie']);
        if (setCookies.length > 0) {
          req.cookieJar?.store(url.href, setCookies);
        }
        const isRedirect = REDIRECT_STATUSES.has(response.statusCode);
        const wantBody = (req.readBody ?? method !== 'HEAD') && !isRedirect;
        let body: Buffer | null = null;
        let bodyTruncated = false;
        if (wantBody) {
          const read = await readBody(response.body, headers['content-encoding'], maxBodyBytes);
          body = read.data;
          bodyTruncated = read.truncated;
        } else {
          await response.body.dump();
        }
        return {
          status: response.statusCode,
          headers,
          setCookies,
          body,
          bodyTruncated,
          ttfbMs,
          totalMs: performance.now() - started,
        };
      } catch (error) {
        const blocked = asBlockedError(error);
        if (blocked) {
          throw blocked;
        }
        if (req.signal?.aborted) {
          throw error;
        }
        const code = errorCode(error);
        if (attemptNo >= retries || !RETRYABLE_CODES.has(code)) {
          throw new FetchNetworkError(code, error instanceof Error ? error.message : String(error));
        }
        await sleep(backoffMs(attemptNo, undefined), undefined, { signal: req.signal });
      }
    }
  }

  return {
    async fetch(rawUrl, req = {}) {
      const requestedUrl = validate(rawUrl).href;
      let current = new URL(requestedUrl);
      let method = req.method ?? 'GET';
      const redirects: RedirectHop[] = [];
      const visited = new Set([current.href]);
      const startedAt = performance.now();
      let firstTtfb: number | null = null;

      for (;;) {
        const result = await fetchOnce(current, method, req);
        firstTtfb ??= result.ttfbMs;
        const location = result.headers.location;
        const follow = req.followRedirects ?? true;
        let redirectError: FetchResult['redirectError'] = null;

        if (follow && REDIRECT_STATUSES.has(result.status) && location) {
          const next = validate(new URL(location, current).href);
          redirects.push({ url: current.href, status: result.status, location: next.href });
          if (visited.has(next.href)) {
            redirectError = 'LOOP';
          } else if (redirects.length > maxRedirects) {
            redirectError = 'TOO_MANY';
          } else {
            visited.add(next.href);
            if (
              result.status === 303 ||
              ((result.status === 301 || result.status === 302) && method === 'POST')
            ) {
              method = 'GET';
            }
            current = next;
            continue;
          }
        }

        return {
          requestedUrl,
          url: current.href,
          status: result.status,
          headers: result.headers,
          setCookies: result.setCookies,
          redirects,
          redirectError,
          contentType: result.headers['content-type'] ?? null,
          body: result.body,
          bodyTruncated: result.bodyTruncated,
          timing: {
            ttfbMs: Math.round(firstTtfb),
            totalMs: Math.round(performance.now() - startedAt),
          },
        };
      }
    },
    async stream(rawUrl, req = {}) {
      let current = validate(rawUrl);
      for (let hops = 0; ; hops += 1) {
        let response: Awaited<ReturnType<typeof attempt>>['response'];
        try {
          ({ response } = await attempt(current, 'GET', req));
        } catch (error) {
          const blocked = asBlockedError(error);
          if (blocked) {
            throw blocked;
          }
          const code = errorCode(error);
          throw new FetchNetworkError(code, error instanceof Error ? error.message : String(error));
        }
        const headers = flattenHeaders(response.headers);
        if (REDIRECT_STATUSES.has(response.statusCode) && headers.location) {
          await response.body.dump();
          if (hops >= maxRedirects) {
            throw new FetchNetworkError(
              'TOO_MANY_REDIRECTS',
              `More than ${maxRedirects} redirects`,
            );
          }
          current = validate(new URL(headers.location, current).href);
          continue;
        }
        const decoder = decoderFor(headers['content-encoding']);
        if (decoder) {
          response.body.on('error', (error) => decoder.destroy(error));
        }
        return {
          status: response.statusCode,
          headers,
          body: decoder ? response.body.pipe(decoder) : response.body,
        };
      }
    },
    close: () => agent.close(),
  };
}

async function readBody(
  body: Readable,
  encoding: string | undefined,
  limit: number,
): Promise<{ data: Buffer; truncated: boolean }> {
  const decoder = decoderFor(encoding);
  let source: AsyncIterable<Buffer> = body;
  if (decoder) {
    body.on('error', (error) => decoder.destroy(error));
    source = body.pipe(decoder);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of source) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (size + buffer.length > limit) {
      chunks.push(buffer.subarray(0, limit - size));
      decoder?.destroy();
      body.destroy();
      return { data: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(buffer);
    size += buffer.length;
  }
  return { data: Buffer.concat(chunks), truncated: false };
}

function decoderFor(encoding: string | undefined) {
  switch (encoding?.trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return createGunzip();
    case 'br':
      return createBrotliDecompress();
    case 'deflate':
      return createInflate();
    default:
      return null;
  }
}

function flattenHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && name !== 'set-cookie') {
      flat[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
    }
  }
  return flat;
}

function toArray(value: string | string[] | undefined): string[] {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function asBlockedError(error: unknown): FetchBlockedError | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (current instanceof FetchBlockedError) {
      return current;
    }
    if (current instanceof PrivateAddressError) {
      return new FetchBlockedError('PRIVATE_ADDRESS', current.message);
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

function errorCode(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string') {
      return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return error instanceof Error && error.name === 'TimeoutError' ? 'ETIMEDOUT' : 'UNKNOWN';
}

/** Exponential backoff with jitter; honours Retry-After (seconds) up to 10 s. */
function backoffMs(attempt: number, retryAfter: string | string[] | undefined): number {
  const header = Array.isArray(retryAfter) ? retryAfter[0] : retryAfter;
  const seconds = header ? Number(header) : Number.NaN;
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 10_000);
  }
  return Math.min(500 * 2 ** attempt, 4_000) + Math.floor(Math.random() * 250);
}

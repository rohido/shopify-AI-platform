import {
  FetchBlockedError,
  FetchNetworkError,
  type FetchRequest,
  type SafeFetcher,
} from '../net/safe-fetch.js';

export interface LinkCheckResult {
  url: string;
  /** Final HTTP status after redirects, or null when no response was received. */
  status: number | null;
  finalUrl: string | null;
  redirectCount: number;
  error: string | null;
  checkedAt: string;
}

export interface LinkCheckCache {
  get(url: string): Promise<LinkCheckResult | null>;
  set(url: string, result: LinkCheckResult): Promise<void>;
}

export interface LinkCheckOptions {
  /** How long all checks may take together; links not answered by then are left out of the result. */
  timeLimitMs: number;
  /** How long one answer may take (default 15 s): by then a visitor has left. */
  timeoutMs?: number;
  /** Polled between links; return true to stop (run cancelled). */
  shouldStop?: () => Promise<boolean>;
  concurrency?: number;
  perHostConcurrency?: number;
  cache?: LinkCheckCache;
}

/** Servers that reject HEAD often answer these; retry with GET before calling a link broken. */
const HEAD_UNSUPPORTED = new Set([400, 403, 404, 405, 406, 429, 500, 501, 503]);

/**
 * Checks link targets with HEAD (falling back to GET, headers only) at low concurrency per host.
 * Results are cached (e.g. 24 h in Valkey) so popular external targets are checked once per day
 * across all projects.
 */
export async function checkLinks(
  fetcher: SafeFetcher,
  urls: Iterable<string>,
  options: LinkCheckOptions,
): Promise<Map<string, LinkCheckResult>> {
  const concurrency = options.concurrency ?? 6;
  const perHost = options.perHostConcurrency ?? 2;
  const timeUp = AbortSignal.timeout(options.timeLimitMs);
  const request = { timeoutMs: options.timeoutMs ?? 15_000, signal: timeUp };
  const queue = [...new Set(urls)];
  const results = new Map<string, LinkCheckResult>();
  const activeByHost = new Map<string, number>();
  const inFlight = new Set<Promise<void>>();

  async function checkOne(url: string): Promise<void> {
    const cached = await options.cache?.get(url);
    if (cached) {
      results.set(url, cached);
      return;
    }
    const result = await probe(fetcher, url, request);
    if (result.status === null && timeUp.aborted) {
      // We hung up, which says nothing about the link.
      return;
    }
    results.set(url, result);
    await options.cache?.set(url, result);
  }

  const hostOf = (url: string): string => {
    try {
      return new URL(url).hostname;
    } catch {
      return url;
    }
  };

  while (queue.length > 0 || inFlight.size > 0) {
    if (timeUp.aborted || (await options.shouldStop?.())) {
      break;
    }
    const index = queue.findIndex((url) => (activeByHost.get(hostOf(url)) ?? 0) < perHost);
    if (index === -1 || inFlight.size >= concurrency) {
      if (inFlight.size === 0) {
        break;
      }
      await Promise.race(inFlight);
      continue;
    }
    const [url] = queue.splice(index, 1) as [string];
    const host = hostOf(url);
    activeByHost.set(host, (activeByHost.get(host) ?? 0) + 1);
    const task = checkOne(url).finally(() => {
      activeByHost.set(host, (activeByHost.get(host) ?? 1) - 1);
      inFlight.delete(task);
    });
    inFlight.add(task);
  }
  await Promise.allSettled(inFlight);
  return results;
}

async function probe(
  fetcher: SafeFetcher,
  url: string,
  request: FetchRequest,
): Promise<LinkCheckResult> {
  const checkedAt = new Date().toISOString();
  try {
    let response = await fetcher.fetch(url, { ...request, method: 'HEAD' });
    if (HEAD_UNSUPPORTED.has(response.status)) {
      response = await fetcher.fetch(url, { ...request, method: 'GET', readBody: false });
    }
    return {
      url,
      status: response.status,
      finalUrl: response.url,
      redirectCount: response.redirects.length,
      error: response.redirectError ? `REDIRECT_${response.redirectError}` : null,
      checkedAt,
    };
  } catch (error) {
    const code =
      error instanceof FetchBlockedError
        ? error.reason
        : error instanceof FetchNetworkError
          ? error.code
          : 'UNKNOWN';
    return { url, status: null, finalUrl: null, redirectCount: 0, error: code, checkedAt };
  }
}

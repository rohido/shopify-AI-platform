/**
 * The browser cache our request guard turns off. Playwright disables Chromium's HTTP cache once
 * requests are routed, so every context downloads every stylesheet, script and font again — a
 * theme's 100+ files per page load, per viewport. Real stores answer that flood with 429s and bot
 * challenges. Shared across sessions, this cache keeps one copy of the platform CDN's versioned
 * files (`/cdn/…`), like a shopper's browser would: filled from what Chromium downloaded, served
 * to the next session that asks.
 */

export interface CachedResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

interface Entry extends CachedResponse {
  storedAt: number;
}

/** Shopify serves theme assets, files and fonts under `/cdn/` on the store's own host or its CDN. */
const CDN_HOSTS = new Set(['cdn.shopify.com']);

/** Versioned static files a browser would cache (GET only, never documents or APIs). */
export function isCacheableAsset(url: URL, method: string): boolean {
  return method === 'GET' && (url.pathname.startsWith('/cdn/') || CDN_HOSTS.has(url.hostname));
}

/** A claim ends by itself if its download never reports back. */
const CLAIM_TIMEOUT_MS = 30_000;

export class AssetCache {
  private readonly entries = new Map<string, Entry>();
  private readonly loading = new Map<string, { done: Promise<void>; release: () => void }>();
  private bytes = 0;

  constructor(
    private readonly maxBytes = 150 * 1024 * 1024,
    private readonly ttlMs = 15 * 60_000,
  ) {}

  /** The cached copy, or null (expired copies are dropped). */
  peek(url: string): CachedResponse | null {
    const hit = this.entries.get(url);
    if (!hit) {
      return null;
    }
    if (Date.now() - hit.storedAt >= this.ttlMs) {
      this.remove(url);
      return null;
    }
    // Most recently used last: eviction drops the oldest.
    this.entries.delete(url);
    this.entries.set(url, hit);
    return hit;
  }

  /** Keeps a copy (a file over a tenth of the cache is skipped) and ends its claim. */
  put(url: string, response: CachedResponse): void {
    this.store(url, response);
    this.release(url);
  }

  /**
   * Claims the download of a URL, so sessions that start together (the viewports of one page)
   * fetch it once; false when another session already fetches it.
   */
  claim(url: string): boolean {
    if (this.loading.has(url)) {
      return false;
    }
    let release: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.loading.set(url, { done, release });
    setTimeout(() => this.release(url), CLAIM_TIMEOUT_MS).unref();
    return true;
  }

  /** Ends a claim: the copy was stored, or there won't be one. */
  release(url: string): void {
    const claim = this.loading.get(url);
    if (claim) {
      this.loading.delete(url);
      claim.release();
    }
  }

  /** Waits, at most `timeoutMs`, for another session's download of the URL. */
  async settled(url: string, timeoutMs: number): Promise<void> {
    const claim = this.loading.get(url);
    if (claim) {
      await Promise.race([
        claim.done,
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs).unref()),
      ]);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  private store(url: string, response: CachedResponse): void {
    // One huge file shouldn't push out everything else.
    if (response.body.length > this.maxBytes / 10) {
      return;
    }
    this.remove(url);
    this.entries.set(url, { ...response, storedAt: Date.now() });
    this.bytes += response.body.length;
    for (const [key] of this.entries) {
      if (this.bytes <= this.maxBytes) {
        break;
      }
      this.remove(key);
    }
  }

  private remove(url: string): void {
    const entry = this.entries.get(url);
    if (entry) {
      this.bytes -= entry.body.length;
      this.entries.delete(url);
    }
  }
}

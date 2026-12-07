/**
 * The browser cache our request guard turns off. Playwright disables Chromium's HTTP cache once
 * requests are routed, so every context downloads every stylesheet, script and font again — a
 * theme's 100+ files per page load, per viewport. Real stores answer that flood with 429s and bot
 * challenges. Shared across sessions, this cache keeps one copy of the platform CDN's versioned
 * files (`/cdn/…`), like a shopper's browser would.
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

export class AssetCache {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<string, Promise<CachedResponse | null>>();
  private bytes = 0;

  constructor(
    private readonly maxBytes = 150 * 1024 * 1024,
    private readonly ttlMs = 15 * 60_000,
  ) {}

  /**
   * The cached response, or `load()`'s (stored when it returns one). Concurrent requests for the
   * same URL share one load — viewports of one page start together.
   */
  async get(
    url: string,
    load: () => Promise<CachedResponse | null>,
  ): Promise<CachedResponse | null> {
    const hit = this.entries.get(url);
    if (hit && Date.now() - hit.storedAt < this.ttlMs) {
      // Most recently used last: eviction drops the oldest.
      this.entries.delete(url);
      this.entries.set(url, hit);
      return hit;
    }
    if (hit) {
      this.remove(url);
    }
    const inFlight = this.pending.get(url);
    if (inFlight !== undefined) {
      return inFlight;
    }
    const loading = load()
      .then((response) => {
        if (response) {
          this.store(url, response);
        }
        return response;
      })
      .finally(() => this.pending.delete(url));
    this.pending.set(url, loading);
    return loading;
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

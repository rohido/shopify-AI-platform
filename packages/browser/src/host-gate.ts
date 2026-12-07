/**
 * Politeness for browser sessions against real stores. A page load pulls dozens of files from the
 * store's own host, and several contexts at once look like a flood: Shopify answers with 429s and
 * a bot challenge. The gate keeps a few requests per host in flight across every session that
 * shares it, and holds the whole host back after a 429 for as long as the store asks.
 */

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** How long to stay away after a 429 without a usable Retry-After, and the most we wait. */
const DEFAULT_RETRY_MS = 10_000;
const MAX_RETRY_MS = 60_000;

/** Retry-After (seconds or an HTTP date) in milliseconds, bounded; a default when absent. */
export function retryAfterMs(header: string | undefined, now = Date.now()): number {
  const value = header?.trim() ?? '';
  const seconds = /^\d+$/.test(value) ? Number(value) * 1000 : Number.NaN;
  const date = Number.isNaN(seconds) && value !== '' ? Date.parse(value) - now : Number.NaN;
  const wanted = Number.isFinite(seconds)
    ? seconds
    : Number.isFinite(date)
      ? date
      : DEFAULT_RETRY_MS;
  return Math.min(MAX_RETRY_MS, Math.max(1_000, wanted));
}

export class HostGate {
  private readonly active = new Map<string, number>();
  private readonly waiting = new Map<string, (() => void)[]>();
  private readonly pausedUntil = new Map<string, number>();
  private readonly nextNavigation = new Map<string, number>();

  constructor(
    private readonly maxConcurrent = 4,
    /** Gap between page (document) requests to one host: rendering pages is what stores meter. */
    private readonly navigationIntervalMs = 0,
  ) {}

  /** Waits for this host's next page-load slot. */
  async navigation(host: string): Promise<void> {
    const now = Date.now();
    const slot = Math.max(now, this.nextNavigation.get(host) ?? 0);
    this.nextNavigation.set(host, slot + this.navigationIntervalMs);
    if (slot > now) {
      await sleep(slot - now);
    }
  }

  async run<T>(host: string, task: () => Promise<T>): Promise<T> {
    await this.acquire(host);
    try {
      return await task();
    } finally {
      this.release(host);
    }
  }

  /** After a 429: nothing more goes to the host until the pause is over. */
  pause(host: string, ms: number): void {
    this.pausedUntil.set(host, Math.max(this.pausedUntil.get(host) ?? 0, Date.now() + ms));
  }

  /** Whether the host throttled us lately (a pause ended less than `windowMs` ago or is on). */
  throttledRecently(host: string, windowMs = 120_000): boolean {
    const until = this.pausedUntil.get(host);
    return until !== undefined && until > Date.now() - windowMs;
  }

  /** Milliseconds until the host may be contacted again (0 when it isn't paused). */
  pausedFor(host: string): number {
    return Math.max(0, (this.pausedUntil.get(host) ?? 0) - Date.now());
  }

  private async acquire(host: string): Promise<void> {
    for (;;) {
      const pause = this.pausedFor(host);
      if (pause > 0) {
        await sleep(pause);
        continue;
      }
      const active = this.active.get(host) ?? 0;
      if (active < this.maxConcurrent) {
        this.active.set(host, active + 1);
        return;
      }
      await new Promise<void>((resolve) => {
        this.waiting.set(host, [...(this.waiting.get(host) ?? []), resolve]);
      });
    }
  }

  private release(host: string): void {
    this.active.set(host, Math.max(0, (this.active.get(host) ?? 1) - 1));
    this.waiting.get(host)?.shift()?.();
  }
}

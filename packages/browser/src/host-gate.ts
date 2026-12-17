import { Turns } from './turns.js';

/**
 * Politeness for browser sessions against real stores (D-043, D-054). Every session of a worker
 * shares one gate: it spaces out page loads, and when a store answers with its bot check or a rate
 * limit it closes that host for all of them. While a host is closed nothing is sent to it; after
 * the cool-down the audit goes on, at half the pace. A store that keeps refusing is left alone.
 */

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A bot check (Cloudflare challenge: no Retry-After) or a plain rate limit. */
export type BlockKind = 'CHALLENGE' | 'RATE_LIMIT';

export interface HostGateOptions {
  /** Gap between page (document) requests to one host: rendering pages is what stores meter. */
  navigationIntervalMs?: number;
  /** Gap between changes to the cart: a few quick ones are what brings up a store's bot check. */
  writeIntervalMs?: number;
  /** How long to stay away after the first, second… bot check; after the last one, give up. */
  challengeCooldownsMs?: readonly number[];
  /** How long a host that kept refusing is left alone. */
  giveUpMs?: number;
}

/** A real store's bot check held for more than 5 and less than 14 quiet minutes (2026-12-11). */
const DEFAULT_COOLDOWNS_MS = [10 * 60_000, 15 * 60_000];
/** Wait after a rate limit without a usable Retry-After. */
const DEFAULT_RETRY_MS = 60_000;
/** A store that asks for more than this is left alone instead of waited for. */
const MAX_RETRY_MS = 10 * 60_000;
/** Rate limits waited out before a host counts as refusing. */
const MAX_RATE_LIMITS = 4;
/** The slowest pace a host is brought down to. */
const MAX_INTERVAL_MS = 20_000;
/** Without a new block for this long, a host starts afresh. */
const FORGET_MS = 60 * 60_000;
/** How often a wait looks whether the audit was cancelled. */
const CANCEL_CHECK_MS = 5_000;

/** Retry-After (seconds or an HTTP date) in milliseconds; null when absent or unreadable. */
export function retryAfterMs(header: string | undefined, now = Date.now()): number | null {
  const value = header?.trim() ?? '';
  if (/^\d+$/.test(value)) {
    return Math.max(1_000, Number(value) * 1000);
  }
  const date = value === '' ? Number.NaN : Date.parse(value) - now;
  return Number.isFinite(date) ? Math.max(1_000, date) : null;
}

interface HostState {
  /** Blocks so far; several refused requests of one burst are one block. */
  blocks: number;
  challenges: number;
  kind: BlockKind;
  closedUntil: number;
  /** The host kept refusing: nobody waits for it any more. */
  givenUp: boolean;
}

/** `www.store.com` and `store.com` are one store: a refusal on one closes both. */
const storeOf = (host: string) => host.toLowerCase().replace(/^www\./, '');

export interface WaitOptions {
  /** Told once when there is something to wait for, and when the wait ended. */
  onWait?: (until: Date, kind: BlockKind) => void;
  onWaitOver?: () => void;
  /** Ends the wait early (the audit was cancelled). */
  shouldStop?: () => Promise<boolean>;
}

export class HostGate {
  /** Sessions share the machine; a speed measurement has it to itself (S-019). */
  readonly turns = new Turns();
  private readonly hosts = new Map<string, HostState>();
  private readonly nextNavigation = new Map<string, number>();
  private readonly nextWrite = new Map<string, number>();
  private readonly navigationIntervalMs: number;
  private readonly writeIntervalMs: number;
  private readonly challengeCooldownsMs: readonly number[];
  private readonly giveUpMs: number;

  constructor(options: HostGateOptions = {}) {
    this.navigationIntervalMs = options.navigationIntervalMs ?? 0;
    this.writeIntervalMs = options.writeIntervalMs ?? 0;
    this.challengeCooldownsMs = options.challengeCooldownsMs ?? DEFAULT_COOLDOWNS_MS;
    this.giveUpMs = options.giveUpMs ?? 30 * 60_000;
  }

  /** Waits for this host's next page-load slot. */
  navigation(host: string): Promise<void> {
    return this.slot(this.nextNavigation, storeOf(host), this.navigationIntervalMs);
  }

  /** Waits until the next change to the cart may be sent to this host. */
  write(host: string): Promise<void> {
    return this.slot(this.nextWrite, storeOf(host), this.writeIntervalMs);
  }

  /** The store refused a request: the host is closed for every session until the cool-down ends. */
  block(host: string, kind: BlockKind, retryAfter: number | null = null): void {
    const store = storeOf(host);
    const now = Date.now();
    const known = this.state(store, now);
    if (known && known.closedUntil > now) {
      // The rest of the same burst; a longer Retry-After still counts.
      if (!known.givenUp && retryAfter !== null) {
        known.closedUntil = Math.max(known.closedUntil, now + Math.min(retryAfter, MAX_RETRY_MS));
      }
      return;
    }
    const blocks = (known?.blocks ?? 0) + 1;
    const challenges = (known?.challenges ?? 0) + (kind === 'CHALLENGE' ? 1 : 0);
    const cooldown =
      kind === 'CHALLENGE'
        ? this.challengeCooldownsMs[challenges - 1]
        : blocks - challenges > MAX_RATE_LIMITS || (retryAfter ?? 0) > MAX_RETRY_MS
          ? undefined
          : (retryAfter ?? DEFAULT_RETRY_MS);
    this.hosts.set(store, {
      blocks,
      challenges,
      kind,
      closedUntil: now + (cooldown ?? this.giveUpMs),
      givenUp: cooldown === undefined,
    });
  }

  /** What keeps the host closed right now, or null when it may be contacted. */
  closed(host: string): BlockKind | null {
    const known = this.hosts.get(storeOf(host));
    return known && known.closedUntil > Date.now() ? known.kind : null;
  }

  /** How often the host has refused us: a higher number than before means it just did again. */
  blocks(host: string): number {
    return this.hosts.get(storeOf(host))?.blocks ?? 0;
  }

  /**
   * Waits until the host may be contacted. False when there is nothing to wait for: the host kept
   * refusing, or the audit was cancelled.
   */
  async open(host: string, options: WaitOptions = {}): Promise<boolean> {
    let announced = false;
    for (;;) {
      const known = this.hosts.get(storeOf(host));
      const left = (known?.closedUntil ?? 0) - Date.now();
      const over = !known || left <= 0;
      if (over || known.givenUp || (await options.shouldStop?.())) {
        if (announced) {
          options.onWaitOver?.();
        }
        return over;
      }
      if (!announced) {
        options.onWait?.(new Date(known.closedUntil), known.kind);
        announced = true;
      }
      await sleep(Math.min(left, CANCEL_CHECK_MS));
    }
  }

  /** Takes the store's next slot; every block halves the pace for the rest, within reason. */
  private async slot(next: Map<string, number>, store: string, intervalMs: number): Promise<void> {
    const now = Date.now();
    const slot = Math.max(now, next.get(store) ?? 0);
    const blocks = this.state(store, now)?.blocks ?? 0;
    const interval = Math.min(Math.max(MAX_INTERVAL_MS, intervalMs), intervalMs * 2 ** blocks);
    next.set(store, slot + interval);
    if (slot > now) {
      await sleep(slot - now);
    }
  }

  /** The host's state, forgotten once it has been quiet for long enough. */
  private state(store: string, now: number): HostState | undefined {
    const known = this.hosts.get(store);
    if (known && now - known.closedUntil > FORGET_MS) {
      this.hosts.delete(store);
      return undefined;
    }
    return known;
  }
}

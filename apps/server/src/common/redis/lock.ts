import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

/** Deletes the key only if it still holds our token (never releases someone else's lock). */
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;
/** Keeps it for another `ttlMs`, if it is still ours. */
const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;

/** Somebody else holds the lock, and did for as long as the caller wanted to wait. */
export class LockBusyError extends Error {
  constructor(key: string) {
    super(`Timed out waiting for lock ${key}`);
    this.name = 'LockBusyError';
  }
}

/**
 * Runs `fn` while holding a Valkey lock shared by every API and worker process. Used where an
 * external system forbids concurrent operations (e.g. Shopify token refresh per store, D-027). The lock
 * is renewed while `fn` runs: `ttlMs` is how long it outlives a process that died.
 */
export async function withLock<T>(
  redis: Redis,
  key: string,
  fn: () => Promise<T>,
  { ttlMs = 30_000, waitMs = 35_000, pollMs = 100 } = {},
): Promise<T> {
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  while ((await redis.set(key, token, 'PX', ttlMs, 'NX')) !== 'OK') {
    if (Date.now() >= deadline) {
      throw new LockBusyError(key);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  const renewal = setInterval(() => {
    // A renewal that fails has two more to follow before the lock runs out.
    redis.eval(RENEW, 1, key, token, ttlMs).catch(() => undefined);
  }, ttlMs / 4);
  try {
    return await fn();
  } finally {
    clearInterval(renewal);
    await redis.eval(RELEASE, 1, key, token);
  }
}

import { Redis } from 'ioredis';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { LockBusyError, withLock } from '../src/common/redis/lock.js';
import { testConfig } from './helpers/test-app.js';

const KEY = 'qa:test:lock';
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('withLock', () => {
  const redis = new Redis(testConfig().redisUrl);
  beforeEach(() => redis.del(KEY));
  afterAll(() => redis.quit());

  it('holds as long as the work takes, and turns away who won’t wait', async () => {
    const order: string[] = [];
    const long = withLock(
      redis,
      KEY,
      async () => {
        await pause(600);
        order.push('first');
      },
      { ttlMs: 160 },
    );
    await pause(400);
    const other = withLock(redis, KEY, async () => order.push('other'), { waitMs: 0 });
    await expect(other).rejects.toBeInstanceOf(LockBusyError);
    await long;
    await withLock(redis, KEY, async () => order.push('second'), { waitMs: 0 });
    expect(order).toEqual(['first', 'second']);
  });

  it('is free again soon after its holder died', async () => {
    await redis.set(KEY, 'dead', 'PX', 150);
    expect(await withLock(redis, KEY, async () => 'mine', { waitMs: 2_000 })).toBe('mine');
    expect(await redis.exists(KEY)).toBe(0);
  });
});

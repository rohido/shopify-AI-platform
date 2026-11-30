import { HttpStatus, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import { RedisService } from '../../common/redis/redis.module.js';

/** Fixed-window limiter in Valkey, shared by every API instance. */
@Injectable()
export class RateLimitService {
  constructor(private readonly redis: RedisService) {}

  /** Counts one hit for `key`; throws RATE_LIMITED once more than `limit` hits occur in the window. */
  async consume(key: string, limit: number, windowSeconds: number): Promise<void> {
    const redisKey = this.redisKey(key);
    const results = await this.redis.client
      .multi()
      .incr(redisKey)
      .expire(redisKey, windowSeconds, 'NX')
      .ttl(redisKey)
      .exec();
    const hits = Number(results?.[0]?.[1] ?? 0);
    if (hits > limit) {
      const retryAfter = Math.max(Number(results?.[2]?.[1] ?? windowSeconds), 1);
      const minutes = Math.ceil(retryAfter / 60);
      throw new AppError(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      );
    }
  }

  /** Clears the counter, e.g. after a successful login. */
  async reset(key: string): Promise<void> {
    await this.redis.client.del(this.redisKey(key));
  }

  private redisKey(key: string): string {
    return `qa:rl:${key}`;
  }
}

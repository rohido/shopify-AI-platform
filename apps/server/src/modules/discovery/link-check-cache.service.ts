import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { LinkCheckCache, LinkCheckResult } from '@qa/crawler';
import { RedisService } from '../../common/redis/redis.module.js';

const DEFINITIVE_TTL_SECONDS = 24 * 3600;
const TRANSIENT_TTL_SECONDS = 3600;

/**
 * Shares link-check results across projects for a day (cost: popular targets like social profiles
 * are checked once, not once per store). Transient failures expire after an hour.
 */
@Injectable()
export class LinkCheckCacheService implements LinkCheckCache {
  constructor(private readonly redis: RedisService) {}

  async get(url: string): Promise<LinkCheckResult | null> {
    const raw = await this.redis.client.get(this.key(url));
    return raw ? (JSON.parse(raw) as LinkCheckResult) : null;
  }

  async set(url: string, result: LinkCheckResult): Promise<void> {
    const transient =
      result.status === null ||
      result.status === 429 ||
      (result.status >= 500 && result.status < 600);
    await this.redis.client.set(
      this.key(url),
      JSON.stringify(result),
      'EX',
      transient ? TRANSIENT_TTL_SECONDS : DEFINITIVE_TTL_SECONDS,
    );
  }

  private key(url: string): string {
    return `qa:linkcheck:${createHash('sha256').update(url).digest('hex')}`;
  }
}

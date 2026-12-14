import { Inject, Injectable } from '@nestjs/common';
import { createSafeFetcher } from '@qa/crawler';
import { inParallel } from '../../common/concurrency/in-parallel.js';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';

const CONCURRENCY = 4;
const TIMEOUT_MS = 10_000;

/**
 * How big third-party scripts are (P11-04, D-060): a HEAD request each for files every visitor
 * downloads anyway, within `SECURITY_THIRD_PARTY_SIZE_LIMIT`. Servers that don't say stay unknown.
 */
@Injectable()
export class ThirdPartySizeService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  async sizes(urls: readonly string[]): Promise<Record<string, number>> {
    const asked = urls.slice(0, this.config.securityThirdParty.sizeLimit);
    if (asked.length === 0) {
      return {};
    }
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      timeoutMs: TIMEOUT_MS,
      retries: 0,
      ...this.network,
    });
    const sizes: Record<string, number> = {};
    try {
      await inParallel(asked, CONCURRENCY, async (url) => {
        try {
          const response = await fetcher.fetch(url, { method: 'HEAD', followRedirects: true });
          const length = Number(response.headers['content-length']);
          if (response.status === 200 && Number.isFinite(length) && length > 0) {
            sizes[url] = length;
          }
        } catch {
          // Unknown size: the weight rule counts what it knows.
        }
      });
    } finally {
      await fetcher.close();
    }
    return sizes;
  }
}

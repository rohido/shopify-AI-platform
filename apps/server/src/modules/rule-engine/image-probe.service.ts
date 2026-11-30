import { Inject, Injectable, Logger } from '@nestjs/common';
import { createSafeFetcher } from '@qa/crawler';
import { SHOPIFY_CDN_HOSTS } from '@qa/shopify';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';

/** Images measured per audit: enough to spot heavy originals without hammering the CDN. */
const MAX_PROBES = 200;
const CONCURRENCY = 6;
const PROBE_TIMEOUT_MS = 5_000;

/**
 * Measures original image file sizes with HEAD requests (P4-07). Only the store platform's own
 * image CDN is contacted — never arbitrary hosts — and always through the SSRF-guarded fetcher.
 * Failures just leave an image unmeasured.
 */
@Injectable()
export class ImageProbeService {
  private readonly logger = new Logger(ImageProbeService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  async measure(urls: readonly string[]): Promise<Record<string, number>> {
    const targets = [...new Set(urls)].filter(isPlatformCdn).slice(0, MAX_PROBES);
    if (targets.length === 0) {
      return {};
    }
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      timeoutMs: PROBE_TIMEOUT_MS,
      retries: 0,
      ...this.network,
    });
    const sizes: Record<string, number> = {};
    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        const url = targets[cursor];
        cursor += 1;
        if (!url) {
          continue;
        }
        try {
          const response = await fetcher.fetch(url, { method: 'HEAD', followRedirects: true });
          const length = Number(response.headers['content-length']);
          if (response.status === 200 && Number.isFinite(length) && length > 0) {
            sizes[url] = length;
          }
        } catch (error) {
          this.logger.debug({ err: error, url }, 'Image size probe failed');
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));
    } finally {
      await fetcher.close();
    }
    return sizes;
  }
}

function isPlatformCdn(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && SHOPIFY_CDN_HOSTS.includes(hostname.toLowerCase());
  } catch {
    return false;
  }
}

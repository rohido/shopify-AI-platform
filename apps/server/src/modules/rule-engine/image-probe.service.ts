import { Inject, Injectable, Logger } from '@nestjs/common';
import { ANALYSIS_WIDTH, imageSignals } from '@qa/browser';
import { createSafeFetcher } from '@qa/crawler';
import type { ImageAnalysis } from '@qa/engine';
import { cdnImageUrl, SHOPIFY_CDN_HOSTS } from '@qa/shopify';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';

/** Images measured per audit: enough to spot heavy originals without hammering the CDN. */
const MAX_PROBES = 200;
const CONCURRENCY = 6;
const PROBE_TIMEOUT_MS = 5_000;
/** Images downloaded and analysed per audit (P8-04): small CDN copies, a few at a time. */
export const MAX_ANALYSED_IMAGES = 120;
const ANALYSE_CONCURRENCY = 4;
const DOWNLOAD_TIMEOUT_MS = 10_000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** Where product images may be fetched from: the platform's image CDN, over HTTPS. */
export interface MediaCdn {
  hosts: readonly string[];
  protocols: readonly string[];
}
export const MEDIA_CDN = Symbol('MEDIA_CDN');
export const SHOPIFY_MEDIA_CDN: MediaCdn = { hosts: SHOPIFY_CDN_HOSTS, protocols: ['https:'] };

/**
 * Measures original image file sizes with HEAD requests (P4-07) and downloads small copies to
 * analyse them (P8-04: sharpness, perceptual hash, colours). Only the store platform's own image
 * CDN is contacted — never arbitrary hosts — and always through the SSRF-guarded fetcher.
 * Failures just leave an image unmeasured.
 */
@Injectable()
export class ImageProbeService {
  private readonly logger = new Logger(ImageProbeService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
    @Inject(MEDIA_CDN) private readonly cdn: MediaCdn,
  ) {}

  /** Downloads a CDN copy of each image (ANALYSIS_WIDTH wide at most) and measures it. */
  async analyse(urls: readonly string[]): Promise<Record<string, ImageAnalysis>> {
    const targets = [...new Set(urls)]
      .filter((url) => this.onCdn(url))
      .slice(0, MAX_ANALYSED_IMAGES);
    if (targets.length === 0) {
      return {};
    }
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      maxBodyBytes: MAX_IMAGE_BYTES,
      retries: 0,
      ...this.network,
    });
    const results: Record<string, ImageAnalysis> = {};
    try {
      await this.inParallel(targets, ANALYSE_CONCURRENCY, async (url) => {
        try {
          const response = await fetcher.fetch(cdnImageUrl(url, ANALYSIS_WIDTH), {
            followRedirects: true,
          });
          if (response.status !== 200 || !response.body || response.bodyTruncated) {
            return;
          }
          const { width, height, format, sharpness, contrast, hash, colors } = await imageSignals(
            response.body,
          );
          results[url] = { width, height, format, sharpness, contrast, hash, colors };
        } catch (error) {
          this.logger.debug({ err: error, url }, 'Image analysis failed');
        }
      });
    } finally {
      await fetcher.close();
    }
    return results;
  }

  async measure(urls: readonly string[]): Promise<Record<string, number>> {
    const targets = [...new Set(urls)].filter((url) => this.onCdn(url)).slice(0, MAX_PROBES);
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
    try {
      await this.inParallel(targets, CONCURRENCY, async (url) => {
        try {
          const response = await fetcher.fetch(url, { method: 'HEAD', followRedirects: true });
          const length = Number(response.headers['content-length']);
          if (response.status === 200 && Number.isFinite(length) && length > 0) {
            sizes[url] = length;
          }
        } catch (error) {
          this.logger.debug({ err: error, url }, 'Image size probe failed');
        }
      });
    } finally {
      await fetcher.close();
    }
    return sizes;
  }

  private onCdn(url: string): boolean {
    try {
      const { protocol, hostname } = new URL(url);
      return (
        this.cdn.protocols.includes(protocol) && this.cdn.hosts.includes(hostname.toLowerCase())
      );
    } catch {
      return false;
    }
  }

  private async inParallel(
    items: readonly string[],
    concurrency: number,
    work: (item: string) => Promise<void>,
  ): Promise<void> {
    let cursor = 0;
    const worker = async () => {
      while (cursor < items.length) {
        const item = items[cursor];
        cursor += 1;
        if (item !== undefined) {
          await work(item);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  }
}

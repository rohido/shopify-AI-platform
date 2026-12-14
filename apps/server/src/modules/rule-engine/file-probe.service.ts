import { Inject, Injectable } from '@nestjs/common';
import { createSafeFetcher, type StoreHeaders } from '@qa/crawler';
import { type ExposedFile, exposedFileOf, type FileScan, SENSITIVE_PATHS } from '@qa/engine';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';

/** Enough of an answer to recognize the file; the rest is never downloaded. */
const RECOGNITION_BYTES = 64 * 1024;
const TIMEOUT_MS = 10_000;

/**
 * The STANDARD scan level's look for sensitive files on a self-hosted site (P11-03, D-057): each
 * path of the short list once, one at a time, redirects not followed (a redirect isn't the file).
 */
@Injectable()
export class FileProbeService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  async probe(origin: string, storeHeaders: StoreHeaders | undefined): Promise<FileScan> {
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      maxBodyBytes: RECOGNITION_BYTES,
      timeoutMs: TIMEOUT_MS,
      retries: 0,
      ...(storeHeaders ? { storeHeaders } : {}),
      ...this.network,
    });
    const exposed: ExposedFile[] = [];
    const unreachable: string[] = [];
    try {
      for (const probe of SENSITIVE_PATHS) {
        try {
          const response = await fetcher.fetch(new URL(probe.path, origin).href, {
            followRedirects: false,
          });
          const file = response.body ? exposedFileOf(probe, response.status, response.body) : null;
          if (file) {
            exposed.push(file);
          }
        } catch {
          unreachable.push(probe.path);
        }
      }
    } finally {
      await fetcher.close();
    }
    return { probed: SENSITIVE_PATHS.map((probe) => probe.path), exposed, unreachable };
  }
}

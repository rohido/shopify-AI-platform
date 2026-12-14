import { Inject, Injectable, Logger } from '@nestjs/common';
import { createSafeFetcher } from '@qa/crawler';
import { parseDomainList } from '@qa/engine';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';

/** Feeds change daily at most; reading one more often only costs bandwidth. */
const REFRESH_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 30_000;

export interface Blocklist {
  /** Null when no feed is configured. */
  hosts: ReadonlySet<string> | null;
  /** A feed is configured but couldn't be read, and there is no earlier copy. */
  missing: boolean;
}

/**
 * The configured blocklist of malicious domains (`SECURITY_DOMAIN_BLOCKLIST_URL`, D-060), read
 * at most once a day per worker. A failed refresh keeps the copy it has.
 */
@Injectable()
export class DomainBlocklistService {
  private readonly logger = new Logger(DomainBlocklistService.name);
  private copy: { readAt: number; hosts: ReadonlySet<string> } | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  async current(): Promise<Blocklist> {
    const { blocklistUrl, blocklistMaxBytes } = this.config.securityThirdParty;
    if (!blocklistUrl) {
      return { hosts: null, missing: false };
    }
    if (this.copy && Date.now() - this.copy.readAt < REFRESH_MS) {
      return { hosts: this.copy.hosts, missing: false };
    }
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      maxBodyBytes: blocklistMaxBytes,
      timeoutMs: TIMEOUT_MS,
      retries: 1,
      ...this.network,
    });
    try {
      const response = await fetcher.fetch(blocklistUrl, { followRedirects: true });
      if (response.status !== 200 || !response.body || response.bodyTruncated) {
        throw new Error(
          response.bodyTruncated ? 'larger than the configured maximum' : `HTTP ${response.status}`,
        );
      }
      this.copy = { readAt: Date.now(), hosts: parseDomainList(response.body.toString('utf8')) };
    } catch (error) {
      this.logger.warn({ err: error }, 'The domain blocklist could not be read');
    } finally {
      await fetcher.close();
    }
    return this.copy ? { hosts: this.copy.hosts, missing: false } : { hosts: null, missing: true };
  }
}

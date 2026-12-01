import { Inject, Injectable } from '@nestjs/common';
import { createSafeFetcher, FetchBlockedError, FetchNetworkError, probeTls } from '@qa/crawler';
import type { CrawlAuditInput, TlsFacts } from '@qa/engine';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';

const PROBE_TIMEOUT_MS = 10_000;

type HttpRedirectFacts = NonNullable<NonNullable<CrawlAuditInput['transport']>['httpRedirect']>;

/**
 * Passive transport checks (PRD §7.2 A): what any browser sees when it connects — the TLS
 * certificate on port 443 and how plain HTTP answers. Same SSRF guard as the crawler.
 */
@Injectable()
export class TransportProbeService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  async probe(origin: string): Promise<NonNullable<CrawlAuditInput['transport']>> {
    const { hostname, host } = new URL(origin);
    const [https, httpRedirect] = await Promise.all([
      this.tls(hostname),
      this.redirectOf(`http://${host}/`),
    ]);
    return { https, httpRedirect };
  }

  private async tls(hostname: string): Promise<TlsFacts> {
    const result = await probeTls(hostname, { ...this.network, timeoutMs: PROBE_TIMEOUT_MS });
    return {
      reachable: result.reachable,
      authorized: result.authorized,
      authorizationError: result.authorizationError ?? result.error,
      protocol: result.protocol,
      validTo: result.validTo,
      issuer: result.issuer,
    };
  }

  /** One request without following redirects: how `url` answers (status + Location). */
  async redirectOf(url: string): Promise<HttpRedirectFacts> {
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      timeoutMs: PROBE_TIMEOUT_MS,
      retries: 0,
      ...this.network,
    });
    try {
      const response = await fetcher.fetch(url, {
        followRedirects: false,
        readBody: false,
      });
      return { status: response.status, location: response.headers.location ?? null, error: null };
    } catch (error) {
      const code =
        error instanceof FetchBlockedError
          ? error.reason
          : error instanceof FetchNetworkError
            ? error.code
            : 'UNKNOWN';
      return { status: null, location: null, error: code };
    } finally {
      await fetcher.close();
    }
  }
}

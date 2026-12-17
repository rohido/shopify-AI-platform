import { Inject, Injectable, Logger } from '@nestjs/common';
import { runLighthouse, startEgressProxy } from '@qa/browser';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';
import { BrowserPool } from '../browser-audit/browser-pool.service.js';
import { type LabRun, parseLighthouseResult } from './lighthouse-result.js';

/** Per-run caps; a store page and its third parties stay far below them. */
const MAX_CONNECTIONS = 1_500;
const MAX_BYTES = 150 * 1024 * 1024;
const RUN_TIMEOUT_MS = 120_000;

/**
 * Lighthouse on the worker (P7-06), for stores PageSpeed Insights can't measure. Each run has the
 * worker's machine to itself (S-019): other runs and the sessions of the UI and UX audits would take
 * processor time from it, which comes out as a slow page. And each is behind its own egress proxy.
 */
@Injectable()
export class LocalLighthouseService {
  private readonly logger = new Logger(LocalLighthouseService.name);

  constructor(
    private readonly browsers: BrowserPool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  get enabled(): boolean {
    return this.config.localLighthouse;
  }

  /** Lab metrics of one page; throws when Lighthouse could not load or finish it. */
  measure(url: string, cookies: { name: string; value: string; url: string }[]): Promise<LabRun> {
    return this.browsers.gate.turns.alone(() => this.runOnce(url, cookies));
  }

  private async runOnce(
    url: string,
    cookies: { name: string; value: string; url: string }[],
  ): Promise<LabRun> {
    // Third parties load as they do for shoppers — their cost is part of what is measured. The
    // proxy lets through only connections to public addresses on ports 80 and 443.
    const proxy = await startEgressProxy({
      isAllowedHost: () => true,
      ...this.network,
      maxConnections: MAX_CONNECTIONS,
      maxBytes: MAX_BYTES,
    });
    try {
      const lhr = await runLighthouse({
        ...this.config.browser,
        url,
        proxyUrl: proxy.url,
        cookies,
        timeoutMs: RUN_TIMEOUT_MS,
      });
      if (proxy.log.blocked.length > 0) {
        this.logger.debug(
          { url, blocked: proxy.log.blocked.slice(0, 20) },
          'Lighthouse requests refused by the egress proxy',
        );
      }
      return parseLighthouseResult(lhr);
    } finally {
      await proxy.close();
    }
  }
}

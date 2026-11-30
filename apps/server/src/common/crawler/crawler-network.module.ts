import { Module } from '@nestjs/common';
import type { SafeFetcherOptions } from '@qa/crawler';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

/**
 * Network options for every outbound request to a storefront (crawl, link checks, TLS/HTTP
 * probes). Production: defaults. Dev: CRAWLER_HOST_OVERRIDES maps demo hosts to the fixture store.
 * Tests override this provider to reach local fixture servers.
 */
export const CRAWLER_NETWORK_OPTIONS = Symbol('CRAWLER_NETWORK_OPTIONS');
export type CrawlerNetworkOptions = Pick<
  SafeFetcherOptions,
  'allowPrivateNetworks' | 'connectOverrides' | 'lookup'
>;

@Module({
  providers: [
    {
      provide: CRAWLER_NETWORK_OPTIONS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): CrawlerNetworkOptions =>
        Object.keys(config.crawlerHostOverrides).length > 0
          ? { connectOverrides: config.crawlerHostOverrides }
          : {},
    },
  ],
  exports: [CRAWLER_NETWORK_OPTIONS],
})
export class CrawlerNetworkModule {}

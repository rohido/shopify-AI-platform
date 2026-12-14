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

/** Dev host overrides when configured; production uses the defaults. */
export function crawlerNetworkOptions(config: AppConfig): CrawlerNetworkOptions {
  return Object.keys(config.crawlerHostOverrides).length > 0
    ? { connectOverrides: config.crawlerHostOverrides }
    : {};
}

@Module({
  providers: [
    {
      provide: CRAWLER_NETWORK_OPTIONS,
      inject: [APP_CONFIG],
      useFactory: crawlerNetworkOptions,
    },
  ],
  exports: [CRAWLER_NETWORK_OPTIONS],
})
export class CrawlerNetworkModule {}

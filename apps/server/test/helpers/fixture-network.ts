import { type FixtureStore, startFixtureStore } from '@qa/crawler/testing';
import { type MockShopify, type MockShopifyOptions, startMockShopify } from '@qa/shopify/testing';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../src/common/crawler/crawler-network.module.js';
import type { ProviderOverrides } from './test-app.js';

/**
 * Starts a Shopify-like fixture storefront reachable as `http://<host>` (a public-looking name, so
 * normal project URL validation applies) and the worker override that routes the crawler to it.
 */
export async function startFixtureSite(
  host: string,
  options: Omit<NonNullable<Parameters<typeof startFixtureStore>[0]>, 'publicHost' | 'port'> = {},
): Promise<{ store: FixtureStore; websiteUrl: string; workerOverrides: ProviderOverrides }> {
  const store = await startFixtureStore({ publicHost: host, ...options });
  const network: CrawlerNetworkOptions = {
    connectOverrides: { [host]: { host: '127.0.0.1', port: store.port } },
  };
  return {
    store,
    websiteUrl: `http://${host}`,
    workerOverrides: [[CRAWLER_NETWORK_OPTIONS, network]],
  };
}

/** A mock Shopify store reachable as `https?://<shop>` through the same guarded transport. */
export async function startShopifyMock(
  shop: string,
  options: Omit<MockShopifyOptions, 'shop'> = {},
): Promise<{ mock: MockShopify; overrides: ProviderOverrides }> {
  const mock = await startMockShopify({ shop, ...options });
  const network: CrawlerNetworkOptions = {
    connectOverrides: { [shop]: { host: '127.0.0.1', port: mock.port } },
  };
  return { mock, overrides: [[CRAWLER_NETWORK_OPTIONS, network]] };
}

import { createSafeFetcher } from '@qa/crawler';
import type { ShopifyTransport } from '../src/index.js';
import {
  type MockShopify,
  type MockShopifyOptions,
  startMockShopify,
} from '../src/testing/mock-shopify.js';

export const SHOP = 'mock-store.myshopify.com';

/** A mock store plus a transport that reaches it the way production reaches Shopify (guarded fetcher). */
export async function mockStore(options: Partial<MockShopifyOptions> = {}): Promise<{
  mock: MockShopify;
  transport: ShopifyTransport;
  close: () => Promise<void>;
}> {
  const mock = await startMockShopify({ shop: SHOP, ...options });
  const fetcher = createSafeFetcher({
    userAgent: 'QAIntelligenceBot/test',
    retries: 0,
    connectOverrides: { [SHOP]: { host: '127.0.0.1', port: mock.port } },
  });
  return {
    mock,
    transport: { fetcher, insecureHttp: true },
    close: async () => {
      await fetcher.close();
      await mock.close();
    },
  };
}

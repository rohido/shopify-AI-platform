// Serves a mock Shopify Admin API for local development (never production):
//   pnpm --filter @qa/shopify mock   → demo-store.myshopify.com on 127.0.0.1:4600
// apps/server/.env: SHOPIFY_INSECURE_HTTP=true and add demo-store.myshopify.com=127.0.0.1:4600
// to CRAWLER_HOST_OVERRIDES. Connect with the "Access token" mode using DEMO_TOKEN below.
import { startMockShopify } from '../dist/testing/mock-shopify.js';

const DEMO_TOKEN = `shpat_demo${'0'.repeat(28)}`;
const mock = await startMockShopify({
  shop: 'demo-store.myshopify.com',
  port: Number(process.env.PORT ?? 4600),
  legacyTokens: [DEMO_TOKEN],
});
process.stdout.write(
  `Mock Shopify for ${mock.shop} on 127.0.0.1:${mock.port}\n` +
    `Access token: ${DEMO_TOKEN}\n` +
    `Client credentials: ${mock.clientId} / ${mock.clientSecret}\n`,
);

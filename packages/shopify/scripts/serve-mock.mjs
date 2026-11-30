// Serves a mock Shopify Admin API for local development (never production):
// `pnpm --filter @qa/shopify mock`. Shop domain and port come from packages/shopify/.env (see
// .env.example) — never from code. apps/server/.env needs SHOPIFY_INSECURE_HTTP=true and the shop
// mapped in CRAWLER_HOST_OVERRIDES. Connect with the "Access token" mode using DEMO_TOKEN below.
import { startMockShopify } from '../dist/testing/mock-shopify.js';

const shop = process.env.MOCK_SHOP_DOMAIN;
const port = Number(process.env.MOCK_SHOP_PORT);
if (!shop || !Number.isInteger(port) || port <= 0) {
  process.stderr.write(
    'Set MOCK_SHOP_DOMAIN and MOCK_SHOP_PORT (see packages/shopify/.env.example).\n',
  );
  process.exit(1);
}
const DEMO_TOKEN = `shpat_demo${'0'.repeat(28)}`;
const mock = await startMockShopify({ shop, port, legacyTokens: [DEMO_TOKEN] });
process.stdout.write(
  `Mock Shopify for ${mock.shop} on port ${mock.port}\n` +
    `Access token: ${DEMO_TOKEN}\n` +
    `Client credentials: ${mock.clientId} / ${mock.clientSecret}\n`,
);

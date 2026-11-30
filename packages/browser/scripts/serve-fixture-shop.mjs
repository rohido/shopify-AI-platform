// Styled demo storefront for the local browser checks: `pnpm --filter @qa/browser shop`.
// Host and port come from packages/browser/.env (see .env.example) — never from code.
import { startFixtureShop } from '../dist/testing/fixture-shop.js';

const host = process.env.DEMO_SHOP_HOST;
const port = Number(process.env.DEMO_SHOP_PORT);
if (!host || !Number.isInteger(port) || port <= 0) {
  process.stderr.write(
    'Set DEMO_SHOP_HOST and DEMO_SHOP_PORT (see packages/browser/.env.example).\n',
  );
  process.exit(1);
}
const shop = await startFixtureShop({ port, publicHost: host });
process.stdout.write(`Fixture shop ${shop.origin} on ${shop.address}:${shop.port}\n`);
process.stdout.write(
  `Map it with CRAWLER_HOST_OVERRIDES=${host}=${shop.address}:${shop.port} (dev only).\n`,
);

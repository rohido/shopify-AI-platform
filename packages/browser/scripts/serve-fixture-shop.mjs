// Serves the styled fixture storefront for the local demo (browser checks): demo-shop.com → 127.0.0.1:4700.
import { startFixtureShop } from '../dist/testing/fixture-shop.js';

const port = Number(process.env.PORT ?? 4700);
const shop = await startFixtureShop({ port, publicHost: 'demo-shop.com' });
process.stdout.write(`Fixture shop for demo-shop.com on 127.0.0.1:${shop.port}\n`);
process.stdout.write(
  'Map it with CRAWLER_HOST_OVERRIDES=demo-shop.com=127.0.0.1:4700 (dev only).\n',
);

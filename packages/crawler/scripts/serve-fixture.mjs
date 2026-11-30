// Local demo storefront for development: `pnpm --filter @qa/crawler fixture`.
// Pair with CRAWLER_HOST_OVERRIDES=demo-store.com=127.0.0.1:4500 in apps/server/.env and create a
// project for http://demo-store.com — audits then crawl this fixture instead of a real store.
import { startFixtureStore } from '../dist/testing/fixture-store.js';

const port = Number(process.env.FIXTURE_PORT ?? 4500);
const store = await startFixtureStore({ publicHost: 'demo-store.com', port });
process.stdout.write(`Fixture storefront for http://demo-store.com on 127.0.0.1:${store.port}\n`);

// Local demo storefront for development: `pnpm --filter @qa/crawler fixture`.
// Host and port come from packages/crawler/.env (see .env.example) — never from code. Map the host
// with CRAWLER_HOST_OVERRIDES in apps/server/.env and create a project for http://<host>: audits
// then crawl this fixture instead of a real store.
import { startFixtureStore } from '../dist/testing/fixture-store.js';

const host = process.env.DEMO_STORE_HOST;
const port = Number(process.env.DEMO_STORE_PORT);
if (!host || !Number.isInteger(port) || port <= 0) {
  process.stderr.write(
    'Set DEMO_STORE_HOST and DEMO_STORE_PORT (see packages/crawler/.env.example).\n',
  );
  process.exit(1);
}
const store = await startFixtureStore({ publicHost: host, port });
process.stdout.write(`Fixture storefront ${store.origin} on port ${store.port}\n`);

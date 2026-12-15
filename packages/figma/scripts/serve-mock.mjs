// Serves a mock Figma API with a small store design for local development (never production):
// `pnpm --filter @qa/figma mock`. Host and port come from packages/figma/.env (see .env.example) —
// never from code. Point apps/server/.env at it (FIGMA_API_URL + CRAWLER_HOST_OVERRIDES), connect
// Figma with DEMO_TOKEN below and add the printed file link to a project.
import { startMockFigma } from '../dist/testing/mock-figma.js';

const host = process.env.MOCK_FIGMA_HOST;
const port = Number(process.env.MOCK_FIGMA_PORT);
if (!host || !Number.isInteger(port) || port <= 0) {
  process.stderr.write(
    'Set MOCK_FIGMA_HOST and MOCK_FIGMA_PORT (see packages/figma/.env.example).\n',
  );
  process.exit(1);
}
const DEMO_TOKEN = `figd_demo${'0'.repeat(32)}`;
const mock = await startMockFigma({ token: DEMO_TOKEN, publicHost: host, port });
process.stdout.write(
  `Mock Figma API on port ${mock.port}\n` +
    `apps/server/.env: FIGMA_API_URL=${mock.origin}  CRAWLER_HOST_OVERRIDES=${host}=127.0.0.1:${mock.port}\n` +
    `Access token: ${DEMO_TOKEN}\n` +
    `File link: ${mock.fileLink}\n` +
    `Design of the fixture shop: ${mock.shopFileLink}\n`,
);

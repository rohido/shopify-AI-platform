import type { INestApplicationContext } from '@nestjs/common';
import { completion, type MockAi, startMockAi } from '@qa/ai/testing';
import type { DescriptionSuggestionDto, StoreOverviewDto } from '@qa/core';
import type { MockShopify } from '@qa/shopify/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
import { startShopifyMock } from './helpers/fixture-network.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  testConfig,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const SHOP = 'ai-description-test.myshopify.com';
const TOKEN = `shpat_${'d35c0ffe'.repeat(4)}`;
const SITE = 'ai-description-store.com';
const AI_KEY = 'sk-ai-description-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';
const PUBLISHED = 'gid://shopify/Product/1';
/** The mock store's product 9 isn't on the online store: admin-only data. */
const NOT_ON_STORE = 'gid://shopify/Product/9';
const SUGGESTION = {
  description:
    'A soft, breathable everyday piece in organic cotton, 280 gsm.\n\nMachine wash cold and tumble dry low.',
  changes: ['Leads with what the product is'],
  missing: ['Size chart'],
};

describe('description suggestions (P12-03)', () => {
  let t: TestApp;
  let shopify: MockShopify;
  let ai: MockAi;
  let worker: INestApplicationContext;
  let owner: TestUser;
  let projectId: string;
  const org = (user: TestUser = owner) => ({ 'x-organization-id': user.orgId });
  const suggest = (externalId: string, user: TestUser = owner, orgOf: TestUser = user) =>
    user.agent
      .post(`${API}/projects/${projectId}/products/description-suggestion`)
      .set(org(orgOf))
      .send({ externalId });

  beforeAll(async () => {
    ({ mock: shopify } = await startShopifyMock(SHOP, { legacyTokens: [TOKEN] }));
    ai = await startMockAi({ apiKey: AI_KEY, publicHost: AI_HOST });
    const network = {
      connectOverrides: {
        [SHOP]: { host: '127.0.0.1', port: shopify.port },
        [SITE]: { host: '127.0.0.1', port: 1 },
        [AI_HOST]: { host: ai.address, port: ai.port },
      },
    };
    t = await createTestApp([
      [CRAWLER_NETWORK_OPTIONS, network],
      [APP_CONFIG, testConfig({ AI_API_KEY: AI_KEY, AI_BASE_URL: ai.baseUrl })],
    ]);
    await resetState(t);
    worker = await createTestWorker([[CRAWLER_NETWORK_OPTIONS, network]]);
    owner = await registerUser(t.http, 'Owner');
    projectId = (await createProject(owner, `https://${SITE}`)).id;
    await owner.agent
      .post(`${API}/projects/${projectId}/store/token`)
      .set(org())
      .send({ shopDomain: SHOP, accessToken: TOKEN })
      .expect(201);
    await waitFor(async () => {
      const overview = (
        await owner.agent.get(`${API}/projects/${projectId}/store`).set(org()).expect(200)
      ).body as StoreOverviewDto;
      return overview.connection?.lastSync?.status === 'COMPLETED' ? overview : undefined;
    });
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await shopify?.close();
    await ai?.close();
  });

  it('writes a suggestion from the product’s own data, flagging figures it can’t back', async () => {
    ai.queue(completion(SUGGESTION));
    const first = (await suggest(PUBLISHED).expect(200)).body as DescriptionSuggestionDto;
    expect(first).toEqual({
      ...SUGGESTION,
      checkFigures: ['280'],
      model: 'qwen3.7-flash',
      cached: false,
    });
    const messages = (ai.requests()[0]?.body.messages ?? []) as { content: string }[];
    const input = messages[1]?.content ?? '';
    expect(input).toContain('Product: Demo Product 1\n');
    expect(input).toContain('Demo product 1 is a soft, breathable piece made from organic cotton');
    expect(input).not.toContain('Demo Product 2');

    const again = (await suggest(PUBLISHED).expect(200)).body as DescriptionSuggestionDto;
    expect(again.cached).toBe(true);
    expect(ai.requests()).toHaveLength(1);
  });

  it('keeps products off the online store private, and refuses what isn’t there', async () => {
    const held = await suggest(NOT_ON_STORE).expect(409);
    expect(held.body).toMatchObject({ errorCode: 'AI_UNAVAILABLE' });
    await suggest('gid://shopify/Product/999').expect(404);
    expect(ai.requests()).toHaveLength(1);
  });

  it('is for members of the workspace only', async () => {
    const viewer = await registerUser(t.http, 'Viewer');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: viewer.email, role: 'VIEWER' })
      .expect(201);
    await suggest(PUBLISHED, viewer, owner).expect(403);
    const stranger = await registerUser(t.http, 'Stranger');
    await suggest(PUBLISHED, stranger).expect(404);
  });
});

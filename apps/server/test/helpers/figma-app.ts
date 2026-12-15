import type { INestApplicationContext } from '@nestjs/common';
import type { FigmaFileDto, ProjectDesignDto } from '@qa/core';
import { type MockFigma, startMockFigma } from '@qa/figma/testing';
import { APP_CONFIG } from '../../src/common/config/app-config.js';
import { CRAWLER_NETWORK_OPTIONS } from '../../src/common/crawler/crawler-network.module.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  testConfig,
  waitFor,
} from './test-app.js';
import { API, type TestUser } from './users.js';

/** Reserved for tests: connect overrides send it to the mock Figma API. */
const FIGMA_HOST = 'figma.test';
export const FIGMA_TOKEN = 'figd_server_test_token_0001';

export interface FigmaApp {
  t: TestApp;
  worker: INestApplicationContext;
  figma: MockFigma;
  close(): Promise<void>;
}

/**
 * The API and a worker, with the mock Figma in place of the real one; `hosts` are the stores the
 * worker should reach, like a fixture shop.
 */
export async function createFigmaApp(
  hosts: Record<string, { host: string; port: number }> = {},
): Promise<FigmaApp> {
  const figma = await startMockFigma({ token: FIGMA_TOKEN, publicHost: FIGMA_HOST });
  const config = testConfig();
  const overrides = [
    [APP_CONFIG, { ...config, figma: { ...config.figma, apiUrl: figma.origin } }],
    [
      CRAWLER_NETWORK_OPTIONS,
      { connectOverrides: { ...hosts, [FIGMA_HOST]: { host: figma.address, port: figma.port } } },
    ],
  ] as const;
  const t = await createTestApp(overrides);
  await resetState(t);
  const worker = await createTestWorker(overrides);
  return {
    t,
    worker,
    figma,
    close: async () => {
      await worker.close();
      await t.close();
      await figma.close();
    },
  };
}

export async function designOf(user: TestUser, projectId: string): Promise<ProjectDesignDto> {
  const response = await user.agent
    .get(`${API}/projects/${projectId}/design`)
    .set('x-organization-id', user.orgId)
    .expect(200);
  return response.body as ProjectDesignDto;
}

/** A design file once its sync is over (READY or FAILED). */
export function settledFile(
  user: TestUser,
  projectId: string,
  fileId: string,
): Promise<FigmaFileDto> {
  return waitFor(
    async () => {
      const file = (await designOf(user, projectId)).files.find(({ id }) => id === fileId);
      return file && (file.status === 'READY' || file.status === 'FAILED') ? file : undefined;
    },
    { timeoutMs: 45_000 },
  );
}

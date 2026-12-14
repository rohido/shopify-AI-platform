import { AiError } from '@qa/ai';
import { completion, type MockAi, startMockAi } from '@qa/ai/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiService } from '../src/modules/ai/ai.service.js';
import { testConfig } from './helpers/test-app.js';

const API_KEY = 'sk-server-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';

const answer = z.object({ verdict: z.enum(['ok', 'problem']), reason: z.string() });
const request = {
  instructions: 'Judge the product description.',
  input: 'Soft organic cotton tee.',
  schema: answer,
  schemaName: 'description_verdict',
};

describe('AI provider (P12-01, D-026)', () => {
  let mock: MockAi;
  const services: AiService[] = [];
  const service = (env: Record<string, string>) => {
    const ai = new AiService(testConfig(env), {
      connectOverrides: { [AI_HOST]: { host: mock.address, port: mock.port } },
    });
    services.push(ai);
    return ai;
  };

  beforeAll(async () => {
    mock = await startMockAi({ apiKey: API_KEY, publicHost: AI_HOST });
  });
  afterAll(async () => {
    await Promise.all(services.map((ai) => ai.onModuleDestroy()));
    await mock?.close();
  });

  it('stays off without a key, and sends nothing', async () => {
    const ai = service({ AI_BASE_URL: mock.baseUrl });
    expect(ai.enabled).toBe(false);
    const error = await ai.complete('CONTENT_QUALITY', request).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AiError);
    expect((error as AiError).kind).toBe('DISABLED');
    expect(mock.requests()).toEqual([]);
  });

  it('runs each task on its configured model, with thinking off', async () => {
    const ai = service({
      AI_API_KEY: API_KEY,
      AI_BASE_URL: mock.baseUrl,
      AI_TASK_MODELS: 'VISUAL_DIFF=qwen3.8-flash',
    });
    expect(ai.enabled).toBe(true);
    mock.queue(
      completion({ verdict: 'ok', reason: 'Clear and specific' }),
      completion({ verdict: 'problem', reason: 'Text in the image is cut off' }),
    );
    const content = await ai.complete('CONTENT_QUALITY', request);
    const visual = await ai.complete('VISUAL_DIFF', request);
    expect([content.data.verdict, visual.data.verdict]).toEqual(['ok', 'problem']);
    expect(mock.requests().map((sent) => [sent.body.model, sent.body.enable_thinking])).toEqual([
      ['qwen3.7-flash', false],
      ['qwen3.8-flash', false],
    ]);
    expect(ai.estimate('CONTENT_QUALITY', request)).toBeGreaterThan(0);
  });
});

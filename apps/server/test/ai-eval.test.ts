import { apiError, completion, type MockAi, type MockAiReply, startMockAi } from '@qa/ai/testing';
import { contentQualityInput } from '@qa/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiService } from '../src/modules/ai/ai.service.js';
import { formatEvalReport, runContentEval } from '../src/modules/ai/eval/content-eval.js';
import { contentQualitySet, type LabelledItem } from '../src/modules/ai/eval/content-set.js';
import { DEFAULT_QUALITY_BAR } from '../src/modules/ai/eval/scoring.js';
import { testConfig } from './helpers/test-app.js';

const API_KEY = 'sk-eval-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';
const ORACLE = 'oracle-model';
const NOISY = 'noisy-model';

describe('content-quality model eval (P12-05)', () => {
  let mock: MockAi;
  let ai: AiService;
  const set = contentQualitySet();
  const byInput = new Map(set.map((item) => [contentQualityInput(item.subject), item]));
  /** The one item whose request the provider refuses, to count failures. */
  const refused = set[1];

  /** Answers like a perfect model (ORACLE) or a careless one (NOISY) would. */
  const answer = (request: { body: Record<string, unknown> }): MockAiReply => {
    const messages = request.body.messages as { content: string }[];
    const item = byInput.get(messages[1]?.content ?? '') as LabelledItem;
    if (request.body.model === ORACLE) {
      if (item === refused) {
        return apiError(400, 'InvalidParameter', 'Refused for the test');
      }
      return completion({
        issues: item.expected.map((type) => ({
          type,
          quote: item.evidence[0] ?? null,
          explanation: 'Found it',
          suggestion: null,
          confidence: 0.9,
        })),
      });
    }
    // A quote the text doesn't contain is dropped; a contradiction on every text is not.
    return completion(
      {
        issues: [
          {
            type: 'GRAMMAR',
            quote: 'definately',
            explanation: 'Misspelt',
            suggestion: 'definitely',
            confidence: 0.6,
          },
          {
            type: 'CONTRADICTION',
            quote: item.subject.title,
            explanation: 'Seems inconsistent',
            suggestion: null,
            confidence: 0.5,
          },
        ],
      },
      { input: 1000, output: 100 },
    );
  };

  beforeAll(async () => {
    mock = await startMockAi({ apiKey: API_KEY, publicHost: AI_HOST });
    const config = testConfig({
      AI_API_KEY: API_KEY,
      AI_BASE_URL: mock.baseUrl,
      AI_MAX_RETRIES: '0',
      AI_PRICES: `qwen3.7-flash=0.03/0.006/0.13,${ORACLE}=0.03/0.006/0.13,${NOISY}=0.15/0.016/0.47`,
    });
    ai = new AiService(config, {
      connectOverrides: { [AI_HOST]: { host: mock.address, port: mock.port } },
    });
  });
  afterAll(async () => {
    await ai?.onModuleDestroy();
    await mock?.close();
  });

  it('scores each model against the labels, prices its run and projects an audit', async () => {
    mock.queue(...Array.from({ length: set.length * 2 }, () => answer));
    const options = {
      models: [ORACLE, NOISY],
      prices: {
        [ORACLE]: { input: 0.03, cachedInput: 0.006, output: 0.13 },
        [NOISY]: { input: 0.15, cachedInput: 0.016, output: 0.47 },
      },
      bar: DEFAULT_QUALITY_BAR,
      audit: { products: 500, articles: 50 },
      concurrency: 4,
    };
    const [oracle, noisy] = await runContentEval(ai, set, options);

    expect(oracle?.score).toMatchObject({
      items: 120,
      failed: 1,
      precision: 1,
      cleanFalseAlarms: 0,
    });
    expect(oracle?.score.recall).toBeGreaterThan(0.98);
    // 100 input and 20 output tokens a request: 5.6 micro-dollars, rounded up to 6.
    expect(oracle).toMatchObject({
      meetsBar: true,
      costMicroUsd: 6 * 119,
      perItemMicroUsd: { product: 6, article: 6 },
      projectedAuditUsd: 0.0033,
    });

    const contradictions = set.filter((item) => item.expected.includes('CONTRADICTION')).length;
    expect(noisy?.score.perType.GRAMMAR.falsePositives).toBe(0);
    expect(noisy?.score.perType.CONTRADICTION.falsePositives).toBe(set.length - contradictions);
    expect(noisy?.score.cleanFalseAlarms).toBe(1);
    expect(noisy?.meetsBar).toBe(false);
    // 1,000 input tokens at $0.15/M and 100 output at $0.47/M: 197 micro-dollars a request.
    expect(noisy?.projectedAuditUsd).toBeCloseTo((197 * 550) / 1_000_000, 10);

    // Every request was the audits' own: schema-bound, thinking off, temperature 0.
    const sent = mock.requests().slice(-set.length * 2);
    expect(sent.every((request) => request.body.temperature === 0)).toBe(true);
    expect(sent.every((request) => request.body.enable_thinking === false)).toBe(true);
    expect(sent[0]?.body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'content_quality' },
    });

    const report = formatEvalReport(
      [oracle, noisy].filter((r) => r !== undefined),
      options,
    );
    expect(report).toContain(`| ${ORACLE} | 100.0% |`);
    expect(report).toContain('| meets |');
    expect(report).toContain('| misses |');
  });
});

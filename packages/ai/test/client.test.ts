import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type AiClientOptions, AiError, createAiClient } from '../src/index.js';
import { apiError, completion, type MockAi, startMockAi } from '../src/testing/mock-ai.js';

const API_KEY = 'sk-test-ai-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const API_HOST = 'ai.test';
const MODEL = 'qwen3.7-flash';

const verdict = z.object({
  summary: z.string().max(200),
  issues: z.array(z.object({ field: z.string(), problem: z.string() })).max(10),
  confidence: z.number().min(0).max(1),
});
const ANSWER = {
  summary: 'Mostly fine',
  issues: [{ field: 'title', problem: 'too long' }],
  confidence: 0.8,
};

describe('AI client (Model Studio, OpenAI-compatible)', () => {
  let mock: MockAi;
  let waits: number[];
  const client = (overrides: Partial<AiClientOptions> = {}) =>
    createAiClient({
      baseUrl: mock.baseUrl,
      apiKey: API_KEY,
      userAgent: 'QA-Test/1.0',
      maxInputTokens: 32_000,
      extraBody: { enable_thinking: false },
      network: { connectOverrides: { [API_HOST]: { host: mock.address, port: mock.port } } },
      sleep: async (ms) => {
        waits.push(ms);
      },
      ...overrides,
    });
  const request = (extra: Partial<Parameters<ReturnType<typeof client>['complete']>[0]> = {}) => ({
    model: MODEL,
    instructions: 'You review product pages. Report problems only.',
    input: 'Title: Organic cotton tee',
    schema: verdict,
    schemaName: 'page_review',
    ...extra,
  });
  const sent = () => mock.requests().map((r) => r.body);
  const failure = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AiError);
    return error as AiError;
  };

  beforeAll(async () => {
    mock = await startMockAi({ apiKey: API_KEY, publicHost: API_HOST });
  });
  afterAll(async () => {
    await mock?.close();
  });
  beforeEach(() => {
    waits = [];
  });

  it('asks for a schema-bound answer without thinking, and checks and meters what comes back', async () => {
    const before = sent().length;
    mock.queue(completion(ANSWER, { input: 420, output: 35, cached: 300 }));
    const ai = client();
    try {
      const result = await ai.complete(request({ maxOutputTokens: 500, temperature: 0.2 }));
      expect(result).toMatchObject({
        data: ANSWER,
        model: 'mock-model',
        usage: { inputTokens: 420, outputTokens: 35, cachedInputTokens: 300 },
      });
      expect(result.requestId).toMatch(/^chatcmpl-mock-/);
      expect(result.estimatedInputTokens).toBeGreaterThan(0);
    } finally {
      await ai.close();
    }
    const body = sent()[before] as Record<string, unknown>;
    expect(body).toMatchObject({
      model: MODEL,
      enable_thinking: false,
      stream: false,
      max_completion_tokens: 500,
      temperature: 0.2,
      messages: [
        { role: 'system', content: 'You review product pages. Report problems only.' },
        { role: 'user', content: 'Title: Organic cotton tee' },
      ],
      response_format: { type: 'json_schema', json_schema: { name: 'page_review', strict: true } },
    });
    const format = body.response_format as { json_schema: { schema: Record<string, unknown> } };
    expect(format.json_schema.schema).toMatchObject({
      type: 'object',
      additionalProperties: false,
    });
    expect(format.json_schema.schema.$schema).toBeUndefined();
    expect(mock.requests()[before]?.headers.authorization).toBe(`Bearer ${API_KEY}`);
  });

  it('sends images as data URLs, with the schema in the instructions (JSON mode)', async () => {
    const before = sent().length;
    mock.queue(completion(ANSWER));
    const ai = client();
    try {
      await ai.complete(
        request({
          images: [
            { data: Buffer.from('fake-webp'), mimeType: 'image/webp', width: 640, height: 480 },
          ],
        }),
      );
    } finally {
      await ai.close();
    }
    const body = sent()[before] as {
      response_format: unknown;
      messages: { role: string; content: unknown }[];
    };
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0]?.content).toContain('JSON Schema');
    expect(body.messages[0]?.content).toContain('"confidence"');
    expect(body.messages[1]?.content).toEqual([
      { type: 'text', text: 'Title: Organic cotton tee' },
      {
        type: 'image_url',
        image_url: { url: `data:image/webp;base64,${Buffer.from('fake-webp').toString('base64')}` },
      },
    ]);
  });

  it('refuses a request over the input limit before sending it', async () => {
    const before = sent().length;
    const ai = client({ maxInputTokens: 2_000 });
    try {
      const big = {
        data: Buffer.from('x'),
        mimeType: 'image/png' as const,
        width: 2000,
        height: 2000,
      };
      expect(ai.estimate(request({ images: [big] }))).toBeGreaterThan(2_000);
      const error = await failure(ai.complete(request({ images: [big] })));
      expect(error.kind).toBe('TOO_LARGE');
      const text = await failure(ai.complete(request({ input: 'word '.repeat(2_000) })));
      expect(text.kind).toBe('TOO_LARGE');
    } finally {
      await ai.close();
    }
    expect(sent()).toHaveLength(before);
  });

  it.each([
    ['not JSON', completion('Sure! Here is my review.'), 'wasn’t JSON'],
    ['off-schema', completion({ summary: 'ok', issues: 'none', confidence: 2 }), 'doesn’t match'],
    ['cut off', completion('{"summary": "Mostly', { output: 500 }, 'length'), 'cut off'],
    ['empty', completion(''), 'empty'],
  ])('reports an %s answer as invalid, with the tokens it cost', async (_, reply, message) => {
    const before = sent().length;
    mock.queue(reply);
    const ai = client();
    try {
      const error = await failure(ai.complete(request()));
      expect(error.kind).toBe('INVALID_OUTPUT');
      expect(error.message).toContain(message);
      expect(error.usage?.inputTokens).toBe(100);
    } finally {
      await ai.close();
    }
    // An invalid answer is never asked for again: it would cost the same tokens.
    expect(sent()).toHaveLength(before + 1);
  });

  it('accepts an answer wrapped in a code fence', async () => {
    mock.queue(completion(`\`\`\`json\n${JSON.stringify(ANSWER)}\n\`\`\``));
    const ai = client();
    try {
      expect((await ai.complete(request())).data).toEqual(ANSWER);
    } finally {
      await ai.close();
    }
  });

  it('waits and retries when throttled or failing, up to the limit', async () => {
    const before = sent().length;
    mock.queue(
      apiError(429, 'Throttling.RateQuota', 'Requests rate limit exceeded'),
      apiError(503, 'ServiceUnavailable', 'Server is shutting down'),
      completion(ANSWER),
    );
    const ai = client();
    try {
      expect((await ai.complete(request())).data).toEqual(ANSWER);
    } finally {
      await ai.close();
    }
    expect(sent()).toHaveLength(before + 3);
    expect(waits).toEqual([1_000, 2_000]);

    mock.queue(
      apiError(429, 'Throttling.RateQuota', 'slow down', { 'retry-after': '7' }),
      apiError(429, 'Throttling.RateQuota', 'slow down'),
      apiError(429, 'Throttling.RateQuota', 'slow down'),
    );
    waits = [];
    const exhausted = client();
    try {
      const error = await failure(exhausted.complete(request()));
      expect(error).toMatchObject({
        kind: 'RATE_LIMITED',
        status: 429,
        code: 'Throttling.RateQuota',
      });
    } finally {
      await exhausted.close();
    }
    expect(waits).toEqual([7_000, 2_000]);
  });

  it.each([
    [apiError(401, 'invalid_api_key', 'Incorrect API key provided.'), 'AUTH'],
    [apiError(429, 'BudgetLimitExceeded', 'Budget limit exceeded'), 'ACCOUNT'],
    [
      apiError(
        403,
        'Arrearage',
        'Access denied, please make sure your account is in good standing.',
      ),
      'ACCOUNT',
    ],
    [
      apiError(400, 'data_inspection_failed', 'Input data may contain inappropriate content.'),
      'REFUSED',
    ],
    [
      apiError(400, 'context_length_exceeded', 'must be smaller than max_model_seq_len_'),
      'TOO_LARGE',
    ],
    [apiError(404, 'model_not_found', 'The model qwen9 does not exist'), 'BAD_REQUEST'],
  ] as const)('gives up at once on %o', async (reply, kind) => {
    const before = sent().length;
    mock.queue(reply);
    const ai = client();
    try {
      expect((await failure(ai.complete(request()))).kind).toBe(kind);
    } finally {
      await ai.close();
    }
    expect(sent()).toHaveLength(before + 1);
    expect(waits).toEqual([]);
  });

  it('rejects a wrong key the way the provider does', async () => {
    const ai = client({ apiKey: 'sk-wrong' });
    try {
      expect((await failure(ai.complete(request()))).kind).toBe('AUTH');
    } finally {
      await ai.close();
    }
  });

  it('answers schema-shaped by default, for demos without a key', async () => {
    const ai = client();
    try {
      const result = await ai.complete(request());
      expect(result.data).toEqual({ summary: '', issues: [], confidence: 0 });
    } finally {
      await ai.close();
    }
  });
});

import { AI_TASKS, ALL_QUEUES } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { loadAppConfig } from './app-config.js';

const base = {
  API_PORT: '4100',
  WEB_ORIGIN: 'http://web.test:3200/',
  DATABASE_URL: 'postgresql://qa:qa@localhost:5433/qa',
  REDIS_URL: 'redis://localhost:6380/0',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  MAIL_FROM: 'QA <no-reply@example.com>',
};

const without = (name: keyof typeof base) =>
  Object.fromEntries(Object.entries(base).filter(([key]) => key !== name));

describe('loadAppConfig', () => {
  it('reads addresses from the environment and defaults only the tunables', () => {
    const config = loadAppConfig(base);
    expect(config).toMatchObject({
      env: 'development',
      apiPort: 4100,
      webOrigin: 'http://web.test:3200',
      publicUrl: 'http://web.test:3200',
      workerConcurrency: 4,
      isProduction: false,
    });
    expect(config.mail.from).toBe('QA <no-reply@example.com>');
    expect(config.workerQueues).toEqual(ALL_QUEUES);
    expect(config.sessionTtlMs).toBe(14 * 24 * 60 * 60 * 1000);
  });

  it('has no defaults for the port, the web origin or the sender address', () => {
    for (const name of ['API_PORT', 'WEB_ORIGIN', 'MAIL_FROM'] as const) {
      expect(() => loadAppConfig(without(name))).toThrow(new RegExp(name));
    }
  });

  it('parses an explicit queue list', () => {
    const config = loadAppConfig({ ...base, WORKER_QUEUES: 'orchestrator, seo-audit' });
    expect(config.workerQueues).toEqual(['orchestrator', 'seo-audit']);
  });

  it('fails fast on unknown queues and missing variables', () => {
    expect(() => loadAppConfig({ ...base, WORKER_QUEUES: 'seo-audit,nope' })).toThrow(/nope/);
    expect(() => loadAppConfig({ REDIS_URL: base.REDIS_URL })).toThrow(/DATABASE_URL/);
    expect(() => loadAppConfig({ ...base, ENCRYPTION_KEY: 'too-short' })).toThrow(/ENCRYPTION_KEY/);
  });

  it('accepts crawler host overrides in development only', () => {
    const overrides = 'demo-store.com=127.0.0.1:4500';
    expect(
      loadAppConfig({ ...base, CRAWLER_HOST_OVERRIDES: overrides }).crawlerHostOverrides,
    ).toEqual({
      'demo-store.com': { host: '127.0.0.1', port: 4500 },
    });
    expect(() =>
      loadAppConfig({ ...base, NODE_ENV: 'production', CRAWLER_HOST_OVERRIDES: overrides }),
    ).toThrow(/must not be set in production/);
    expect(() => loadAppConfig({ ...base, CRAWLER_HOST_OVERRIDES: 'nonsense' })).toThrow(
      /host=ip:port/,
    );
  });

  it('runs without AI unless a key is set, every task on the default model', () => {
    const { ai } = loadAppConfig(base);
    expect(ai).toMatchObject({
      apiKey: null,
      maxInputTokens: 32_000,
      timeoutMs: 60_000,
      maxRetries: 2,
      extraBody: { enable_thinking: false },
    });
    expect(new Set(Object.values(ai.models))).toEqual(new Set(['qwen3.7-flash']));
    expect(Object.keys(ai.models)).toEqual([...AI_TASKS]);
  });

  it('gives tasks their own models and checks what the AI settings say', () => {
    const { ai } = loadAppConfig({
      ...base,
      AI_API_KEY: 'sk-config-test',
      AI_BASE_URL: 'https://ai.example.com/v1/',
      AI_TASK_MODELS: 'VISUAL_DIFF=qwen3.8-flash, UX_REVIEW = qwen3.8-flash',
      AI_EXTRA_BODY: '{}',
    });
    expect(ai).toMatchObject({
      apiKey: 'sk-config-test',
      baseUrl: 'https://ai.example.com/v1',
      extraBody: {},
    });
    expect(ai.models).toMatchObject({
      VISUAL_DIFF: 'qwen3.8-flash',
      UX_REVIEW: 'qwen3.8-flash',
      CONTENT_QUALITY: 'qwen3.7-flash',
    });
    expect(() => loadAppConfig({ ...base, AI_TASK_MODELS: 'SUMMARY=qwen3.8-flash' })).toThrow(
      /TASK=model/,
    );
    expect(() => loadAppConfig({ ...base, AI_EXTRA_BODY: '[1]' })).toThrow(/JSON object/);
    expect(() => loadAppConfig({ ...base, AI_EXTRA_BODY: '{nope' })).toThrow(/JSON object/);
    expect(() =>
      loadAppConfig({ ...base, NODE_ENV: 'production', AI_BASE_URL: 'http://ai.example.com/v1' }),
    ).toThrow(/AI_BASE_URL must use HTTPS/);
  });

  it('prices every model in use and turns budgets into micro-dollars', () => {
    const { ai } = loadAppConfig({
      ...base,
      AI_AUDIT_BUDGET_USD: '0.25',
      AI_ORG_MONTHLY_BUDGET_USD: '12.5',
    });
    expect(ai.prices['qwen3.7-flash']).toEqual({ input: 0.03, cachedInput: 0.006, output: 0.13 });
    expect(ai).toMatchObject({
      auditBudgetMicroUsd: 250_000,
      orgMonthlyBudgetMicroUsd: 12_500_000,
      maxOutputTokens: 4096,
      cacheDays: 90,
      privateDataAllowed: false,
    });
    expect(() => loadAppConfig({ ...base, AI_TASK_MODELS: 'VISUAL_DIFF=qwen-vl-max' })).toThrow(
      /no price for qwen-vl-max/,
    );
    expect(() => loadAppConfig({ ...base, AI_PRICES: 'qwen3.7-flash=0.03' })).toThrow(
      /model=input\/cachedInput\/output/,
    );
  });
});

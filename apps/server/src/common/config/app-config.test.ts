import { ALL_QUEUES } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { loadAppConfig } from './app-config.js';

const base = {
  DATABASE_URL: 'postgresql://qa:qa@localhost:5433/qa',
  REDIS_URL: 'redis://localhost:6380/0',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};

describe('loadAppConfig', () => {
  it('applies defaults', () => {
    const config = loadAppConfig(base);
    expect(config).toMatchObject({
      env: 'development',
      apiPort: 4000,
      webOrigin: 'http://localhost:3000',
      workerConcurrency: 4,
      isProduction: false,
    });
    expect(config.workerQueues).toEqual(ALL_QUEUES);
    expect(config.sessionTtlMs).toBe(14 * 24 * 60 * 60 * 1000);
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
});

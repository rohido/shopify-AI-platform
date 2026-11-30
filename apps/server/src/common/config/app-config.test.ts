import { ALL_QUEUES } from '@qa/core';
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
});

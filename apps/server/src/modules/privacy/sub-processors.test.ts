import { describe, expect, it } from 'vitest';
import { loadAppConfig } from '../../common/config/app-config.js';
import { subProcessorsOf } from './sub-processors.js';

const base = {
  API_PORT: '4100',
  WEB_ORIGIN: 'http://web.test',
  DATABASE_URL: 'postgresql://qa:qa@localhost:5433/qa',
  REDIS_URL: 'redis://localhost:6380/0',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  MAIL_FROM: 'QA <no-reply@example.com>',
};
const hosting = { name: 'Example Hosting', location: 'India' };
const listed = (env: Record<string, string> = {}) =>
  subProcessorsOf(loadAppConfig({ ...base, ...env }), hosting);
const names = (env: Record<string, string>) => listed(env).map(({ name }) => name);

describe('subProcessorsOf', () => {
  it('lists only the hosting company while nothing else is switched on', () => {
    expect(listed()).toEqual([expect.objectContaining(hosting)]);
  });

  it('lists a service once its settings are there, with where it is', () => {
    const all = listed({
      MAIL_DRIVER: 'ses',
      SES_REGION: 'eu-west-1',
      DEFAULT_PLAN: 'FREE',
      STRIPE_SECRET_KEY: 'sk_test_key',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      STRIPE_PRICES: '{"PRO":{"month":"price_1"}}',
      AI_API_KEY: 'key',
      PAGESPEED_API_KEY: 'a-google-key',
      SENTRY_DSN: 'https://key@o1.ingest.de.sentry.io/2',
    });
    expect(all.map(({ name, location }) => [name, location])).toEqual([
      ['Example Hosting', 'India'],
      ['Amazon Web Services (SES)', 'eu-west-1'],
      ['Stripe', 'United States and Ireland'],
      ['Alibaba Cloud (Model Studio)', 'Singapore'],
      ['Google (PageSpeed Insights, Chrome UX Report)', 'United States'],
      ['Sentry', 'Germany'],
    ]);
    expect(all.every(({ purpose, data }) => purpose && data)).toBe(true);
  });

  it('names a provider it doesn’t know by its host, and no host that only looks alike', () => {
    expect(names({ AI_API_KEY: 'key', AI_BASE_URL: 'https://ai.example.org/v1' })).toContain(
      'ai.example.org',
    );
    expect(names({ SENTRY_DSN: 'https://key@notsentry.io/2' })).toContain('notsentry.io');
  });

  it('says what the AI gets to see', () => {
    const seen = (env: Record<string, string>) =>
      listed({ AI_API_KEY: 'key', ...env }).find(({ name }) => name.startsWith('Alibaba'))?.data;
    expect(seen({})).toContain('that anyone can see');
    expect(seen({ AI_PRIVATE_DATA_ALLOWED: 'true' })).toContain('only the store’s admin shows');
  });
});

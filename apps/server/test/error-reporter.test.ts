import { type INestApplicationContext, Logger as NestLogger } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { exitOnCrash } from '../src/common/observability/crash.js';
import { ErrorReporter } from '../src/common/observability/error-reporter.js';
import { type MockSentry, startMockSentry } from './helpers/mock-sentry.js';
import { testConfig } from './helpers/test-app.js';

describe('error reports (P13-05)', () => {
  let sentry: MockSentry;
  const reporter = (env: Record<string, string> = {}) =>
    new ErrorReporter(
      testConfig({ SENTRY_DSN: sentry.dsn, DEPLOYMENT_NAME: 'staging', RELEASE: 'abc123', ...env }),
    );

  beforeAll(async () => {
    NestLogger.overrideLogger(false);
    sentry = await startMockSentry();
  });
  afterAll(() => sentry.close());
  beforeEach(() => {
    sentry.events.length = 0;
    sentry.requests.length = 0;
    sentry.answerWith(200);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('say what broke, where and in which version, with the cause first', async () => {
    const cause = new TypeError('fetch failed');
    const errors = reporter();
    errors.capture(new Error('Sync stopped', { cause }), {
      service: 'qa-worker',
      tags: { queue: 'shopify-sync' },
    });
    await errors.flush();
    expect(sentry.requests).toEqual([
      { path: '/api/42/envelope/', auth: expect.stringContaining('sentry_key=public-key') },
    ]);
    expect(sentry.events[0]).toMatchObject({
      event_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      level: 'error',
      platform: 'node',
      environment: 'staging',
      release: 'abc123',
      tags: { service: 'qa-worker', queue: 'shopify-sync' },
      exception: {
        values: [
          { type: 'TypeError', value: 'fetch failed' },
          { type: 'Error', value: 'Sync stopped' },
        ],
      },
    });
    const frames = sentry.events[0]?.exception.values[1]?.stacktrace?.frames;
    expect(frames?.at(-1)).toMatchObject({
      filename: expect.stringContaining('error-reporter.test.ts'),
      in_app: true,
    });
  });

  it('carry no credentials or addresses out of the platform', async () => {
    const errors = reporter();
    errors.capture(
      new Error(
        `Refused: token shpat_${'a1b2c3d4'.repeat(4)} of jane@example.com, +44 20 7946 0958`,
      ),
      { service: 'qa-api' },
    );
    await errors.flush();
    const value = sentry.events[0]?.exception.values[0]?.value ?? '';
    expect(value).toMatch(/^Refused: token \[secret\] of \[email\], \[phone\]$/);
  });

  it('report a repeated error once a minute and stop at a storm', async () => {
    const errors = reporter();
    const same = () => errors.capture(new Error('again'), { service: 'qa-api' });
    same();
    same();
    for (let n = 0; n < 50; n += 1) {
      errors.capture(new Error(`different ${n}`), { service: 'qa-api' });
    }
    await errors.flush();
    expect(sentry.events).toHaveLength(30);
    const later = Date.now() + 61_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    same();
    await errors.flush();
    expect(sentry.events).toHaveLength(31);
    vi.restoreAllMocks();
  });

  it('pause when asked to, and never throw', async () => {
    const errors = reporter();
    sentry.answerWith(429);
    errors.capture(new Error('one'), { service: 'qa-api' });
    await errors.flush();
    sentry.answerWith(200);
    errors.capture(new Error('two'), { service: 'qa-api' });
    await errors.flush();
    expect(sentry.requests).toHaveLength(1);

    const down = reporter({ SENTRY_DSN: 'http://key@127.0.0.1:1/7' });
    down.capture('not even an Error', { service: 'qa-api' });
    await expect(down.flush()).resolves.toBeUndefined();
    const off = new ErrorReporter(testConfig());
    off.capture(new Error('nowhere to go'), { service: 'qa-api' });
    await off.flush();
    expect(sentry.requests).toHaveLength(1);
  });

  it('go out before a crashing process ends', async () => {
    const errors = reporter();
    const logged = vi.fn();
    const app = {
      get: (token: unknown) => (token === Logger ? { error: logged } : errors),
    } as unknown as INestApplicationContext;
    const ended = new Promise<number>((resolve) => exitOnCrash(app, 'qa-worker', resolve));
    const handler = process.listeners('uncaughtException').at(-1) as (error: Error) => void;
    process.off('uncaughtException', handler);
    handler(new Error('nobody caught this'));
    expect(await ended).toBe(1);
    expect(logged).toHaveBeenCalledOnce();
    expect(sentry.events[0]).toMatchObject({ tags: { service: 'qa-worker', crash: 'yes' } });
  });
});

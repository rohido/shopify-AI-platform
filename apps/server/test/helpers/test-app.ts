import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/bootstrap.js';
import { type AppConfig, loadAppConfig } from '../../src/common/config/app-config.js';
import { PrismaService } from '../../src/common/prisma/prisma.service.js';
import { RedisService } from '../../src/common/redis/redis.module.js';
import { WorkerModule } from '../../src/worker.module.js';
import { assertTestDatabase } from './test-database.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required for integration tests`);
  }
  return value;
}

/** Fixed key for tests only. */
const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
export const TEST_ARTIFACTS_DIR = path.join(tmpdir(), 'qa-intel-test-artifacts');
export const TEST_MAIL_DIR = path.join(tmpdir(), 'qa-intel-test-mail');

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadAppConfig({
    ...process.env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: assertTestDatabase(process.env.TEST_DATABASE_URL),
    REDIS_URL: requireEnv('TEST_REDIS_URL'),
    // Supertest drives the app in-process: nothing listens on API_PORT or serves WEB_ORIGIN.
    API_PORT: '4000',
    WEB_ORIGIN: 'http://localhost:3000',
    WORKER_QUEUES: '*',
    WORKER_CONCURRENCY: '4',
    ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    ARTIFACTS_DIR: TEST_ARTIFACTS_DIR,
    SMTP_URL: undefined,
    MAIL_FROM: 'QA Intelligence <no-reply@example.com>',
    MAIL_DIR: TEST_MAIL_DIR,
    // The mock Shopify in tests speaks plain HTTP (refused in production).
    SHOPIFY_INSECURE_HTTP: 'true',
    // Real Lighthouse runs only where a test asks for them (each takes seconds of Chromium).
    LOCAL_LIGHTHOUSE: 'false',
    // Fixture stores don't throttle: no gap between page loads.
    BROWSER_PAGE_INTERVAL_MS: '0',
    BROWSER_CART_INTERVAL_MS: '0',
    BROWSER_BLOCK_COOLDOWNS_S: '1',
    // Never a real AI provider: a key in the developer's .env would make tests spend money. Tests
    // that need AI pass a mock's key and address.
    AI_API_KEY: undefined,
    AI_BASE_URL: undefined,
    // Nor a real payment provider.
    STRIPE_SECRET_KEY: undefined,
    STRIPE_WEBHOOK_SECRET: undefined,
    ...overrides,
  });
}

/** DI overrides, e.g. a DNS stub or crawler network options pointing at a fixture server. */
export type ProviderOverrides = readonly (readonly [token: unknown, value: unknown])[];

function applyOverrides(
  builder: TestingModuleBuilder,
  overrides: ProviderOverrides,
): TestingModuleBuilder {
  let result = builder;
  for (const [token, value] of overrides) {
    result = result.overrideProvider(token).useValue(value);
  }
  return result;
}

export interface TestApp {
  app: NestExpressApplication;
  http: App;
  prisma: PrismaService;
  redis: RedisService;
  config: AppConfig;
  close(): Promise<void>;
}

/** Boots the real API module (guards, pipes, filters) against the test database. */
export async function createTestApp(overrides: ProviderOverrides = []): Promise<TestApp> {
  const config = testConfig();
  const moduleRef = await applyOverrides(
    Test.createTestingModule({ imports: [AppModule.forRoot(config)] }),
    overrides,
  ).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
    rawBody: true,
  });
  configureApp(app, config);
  await app.init();
  return {
    app,
    http: app.getHttpServer() as App,
    prisma: app.get(PrismaService),
    redis: app.get(RedisService),
    config,
    close: () => app.close(),
  };
}

/** Boots the worker process module in-process (BullMQ workers + outbox dispatcher). */
export async function createTestWorker(
  overrides: ProviderOverrides = [],
): Promise<INestApplicationContext> {
  const moduleRef = await applyOverrides(
    Test.createTestingModule({ imports: [WorkerModule.forRoot(testConfig())] }),
    overrides,
  ).compile();
  moduleRef.useLogger(false);
  await moduleRef.init();
  return moduleRef;
}

/** Empties every table (keeps the schema) and the test Valkey database. */
export async function resetState({
  prisma,
  redis,
}: Pick<TestApp, 'prisma' | 'redis'>): Promise<void> {
  const [{ name }] = await prisma.$queryRaw<[{ name: string }]>`SELECT current_database() AS name`;
  assertTestDatabase(`postgresql://localhost/${name}`);
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length > 0) {
    const list = tables.map(({ tablename }) => `"public"."${tablename}"`).join(', ');
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} CASCADE`);
  }
  await redis.client.flushdb();
}

/** Polls until `check` returns a truthy value or the timeout elapses. */
export async function waitFor<T>(
  check: () => Promise<T | undefined | null | false>,
  { timeoutMs = 15_000, intervalMs = 100 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) {
      return result;
    }
    if (Date.now() > deadline) {
      throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

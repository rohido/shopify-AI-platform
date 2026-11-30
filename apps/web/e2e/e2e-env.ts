import { existsSync } from 'node:fs';
import path from 'node:path';
import { registerSchema } from '@qa/core';
import { z } from 'zod';

/**
 * Settings of the E2E suites, from the shell or apps/web/.env (see .env.example). Nothing has a
 * default: the values depend on how the local stack was started, and a guessed URL would test the
 * wrong app.
 */
const WEB_DIR = path.resolve(import.meta.dirname, '..');
const ENV_FILE = path.join(WEB_DIR, '.env');

const httpUrl = z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/$/, ''));

const e2eEnvSchema = z.object({
  /** The web app under test. The API's WEB_ORIGIN must be the same origin. */
  E2E_BASE_URL: httpUrl,
  /** The store the suites audit; map its host to a fixture shop with CRAWLER_HOST_OVERRIDES. */
  E2E_STORE_URL: httpUrl,
  /** Password of the throwaway accounts the suites register. */
  E2E_PASSWORD: registerSchema.shape.password,
  /** The API's file mailbox (its MAIL_DIR), relative to apps/web; invitation links are read there. */
  E2E_MAIL_DIR: z
    .string()
    .min(1)
    .transform((dir) => path.resolve(WEB_DIR, dir)),
});

function loadE2eEnv() {
  if (existsSync(ENV_FILE)) {
    process.loadEnvFile(ENV_FILE); // variables already set in the shell win
  }
  const result = e2eEnvSchema.safeParse(process.env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid E2E settings (apps/web/.env, see .env.example):\n${problems}`);
  }
  return {
    baseUrl: result.data.E2E_BASE_URL,
    storeUrl: result.data.E2E_STORE_URL,
    password: result.data.E2E_PASSWORD,
    mailDir: result.data.E2E_MAIL_DIR,
  };
}

export const e2eEnv = loadE2eEnv();

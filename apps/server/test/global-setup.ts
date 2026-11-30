import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { assertTestDatabase } from './helpers/test-database.js';

/**
 * Applies pending migrations to the dedicated test database once per run (non-destructive);
 * tests then truncate tables between cases via resetState().
 */
export default function setup(): void {
  if (existsSync('.env')) {
    process.loadEnvFile('.env');
  }
  const databaseUrl = assertTestDatabase(process.env.TEST_DATABASE_URL);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  });
}

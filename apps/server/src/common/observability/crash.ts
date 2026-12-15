import type { INestApplicationContext } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { type ErrorContext, ErrorReporter } from './error-reporter.js';

/** How long a crashing process waits for its last report to leave. */
const FLUSH_MS = 3_000;

/**
 * An error nobody handled leaves the process in an unknown state: it is logged and reported, then
 * the process ends, and whatever runs it (Docker, ECS) starts a fresh one.
 */
export function exitOnCrash(
  app: INestApplicationContext,
  service: ErrorContext['service'],
  exit: (code: number) => void = process.exit,
): void {
  process.on('uncaughtException', (error) => {
    app.get(Logger).error({ err: error }, 'Crashed');
    const errors = app.get(ErrorReporter);
    errors.capture(error, { service, tags: { crash: 'yes' } });
    const patience = new Promise<void>((resolve) => setTimeout(resolve, FLUSH_MS));
    void Promise.race([errors.flush(), patience]).finally(() => exit(1));
  });
}

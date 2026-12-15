import { randomUUID } from 'node:crypto';
import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { redactPrivate } from '../privacy/redaction.js';
import { stackFrames } from './stack-frames.js';

/** Where an error came from: short values to filter by, never anything about a person or a store. */
export interface ErrorContext {
  service: 'qa-api' | 'qa-worker' | 'qa-web';
  tags?: Record<string, string>;
}

/** An error that isn't an `Error` of this process, e.g. one the web app reported. */
export interface ForeignError {
  name: string;
  message: string;
  stack?: string | undefined;
}

const TIMEOUT_MS = 5_000;
/** The same error is worth one report a minute; a storm of different ones stops at the cap. */
const REPEAT_MS = 60_000;
const MAX_PER_MINUTE = 30;
const MAX_CAUSES = 4;
const CLIENT = 'qa-intelligence/1.0';

const describe = (error: unknown): ForeignError =>
  error instanceof Error
    ? { name: error.name, message: error.message, stack: error.stack }
    : { name: 'Error', message: String(error) };

/** The error and what caused it, the cause first, as Sentry lists chained errors. */
function chain(error: unknown): ForeignError[] {
  const errors: ForeignError[] = [];
  let current: unknown = error;
  while (current !== undefined && current !== null && errors.length < MAX_CAUSES) {
    errors.unshift(describe(current));
    current = current instanceof Error ? current.cause : undefined;
  }
  return errors;
}

/**
 * Sends unexpected errors to Sentry or anything that speaks its protocol (D-078): one small request
 * per error instead of an SDK that weighs half as much as the server. Messages lose credentials,
 * addresses and the like; requests, users and stores are never attached. Without `SENTRY_DSN` it
 * does nothing, and it never throws: an error report must not cause the next error.
 */
@Injectable()
export class ErrorReporter implements OnApplicationShutdown {
  private readonly logger = new Logger(ErrorReporter.name);
  private readonly seen = new Map<string, number>();
  private readonly sending = new Set<Promise<void>>();
  private window = { startedAt: 0, count: 0 };
  /** Set when the service asks for a pause (429). */
  private pausedUntil = 0;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  capture(error: unknown, context: ErrorContext): void {
    const { sentry } = this.config;
    if (!sentry || !this.admit(error)) {
      return;
    }
    const request = this.send(sentry, this.event(error, context))
      .catch((failure: unknown) =>
        this.logger.warn({ err: failure }, 'An error report could not be sent'),
      )
      .finally(() => this.sending.delete(request));
    this.sending.add(request);
  }

  /** Waits for reports on their way out, e.g. before the process ends. */
  async flush(): Promise<void> {
    await Promise.all(this.sending);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.flush();
  }

  private admit(error: unknown): boolean {
    const now = Date.now();
    if (now < this.pausedUntil) {
      return false;
    }
    if (now - this.window.startedAt >= REPEAT_MS) {
      this.window = { startedAt: now, count: 0 };
      for (const [key, at] of this.seen) {
        if (now - at >= REPEAT_MS) {
          this.seen.delete(key);
        }
      }
    }
    const { name, message, stack } = describe(error);
    const key = `${name}:${message}:${stackFrames(stack, 1)[0]?.filename ?? ''}`;
    if (this.seen.has(key) || this.window.count >= MAX_PER_MINUTE) {
      return false;
    }
    this.seen.set(key, now);
    this.window.count += 1;
    return true;
  }

  private event(error: unknown, { service, tags }: ErrorContext): Record<string, unknown> {
    return {
      event_id: randomUUID().replaceAll('-', ''),
      timestamp: Date.now() / 1000,
      platform: service === 'qa-web' ? 'javascript' : 'node',
      level: 'error',
      environment: this.config.deployment.name,
      ...(this.config.deployment.release ? { release: this.config.deployment.release } : {}),
      tags: { service, ...tags },
      exception: {
        values: chain(error).map(({ name, message, stack }) => ({
          type: name,
          value: redactPrivate(message).text,
          ...(stack ? { stacktrace: { frames: stackFrames(stack) } } : {}),
        })),
      },
    };
  }

  private async send(
    { endpoint, publicKey }: NonNullable<AppConfig['sentry']>,
    event: Record<string, unknown>,
  ): Promise<void> {
    const lines = [{ event_id: event.event_id }, { type: 'event' }, event];
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-sentry-envelope',
        'x-sentry-auth': `Sentry sentry_version=7, sentry_client=${CLIENT}, sentry_key=${publicKey}`,
      },
      body: lines.map((line) => JSON.stringify(line)).join('\n'),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      this.pausedUntil = Date.now() + (seconds > 0 ? seconds * 1000 : REPEAT_MS);
    } else if (!response.ok) {
      throw new Error(`The error service answered HTTP ${response.status}`);
    }
  }
}

@Global()
@Module({ providers: [ErrorReporter], exports: [ErrorReporter] })
export class ObservabilityModule {}

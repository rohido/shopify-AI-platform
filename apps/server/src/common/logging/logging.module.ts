import { hostname } from 'node:os';
import { type DynamicModule, Module } from '@nestjs/common';
import { API_PREFIX } from '@qa/core';
import { LoggerModule } from 'nestjs-pino';
import type { AppConfig } from '../config/app-config.js';
import { loggedUrl } from './logged-url.js';

/** Paths removed from every log line; secrets must never reach logs (PRD §18.3). */
export const REDACTED_LOG_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.accessToken',
  '*.secret',
  '*.apiKey',
];

@Module({})
export class LoggingModule {
  static forRoot(config: AppConfig, service: 'qa-api' | 'qa-worker'): DynamicModule {
    return {
      module: LoggingModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: config.logLevel,
            redact: { paths: REDACTED_LOG_PATHS, censor: '[redacted]' },
            autoLogging: { ignore: (req) => req.url?.startsWith(`/${API_PREFIX}/health`) ?? false },
            base: {
              service,
              hostname: hostname(),
              deployment: config.deployment.name,
              ...(config.deployment.release ? { release: config.deployment.release } : {}),
            },
            // Log what's needed to trace a request, not every header (less noise, less exposure).
            serializers: {
              req: (req: { id: unknown; method: string; url: string }) => ({
                id: req.id,
                method: req.method,
                url: loggedUrl(req.url),
              }),
              res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
            },
            customLogLevel: (_req, res, error) =>
              error || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
            transport:
              config.env === 'development'
                ? {
                    target: 'pino-pretty',
                    options: { singleLine: true, translateTime: 'SYS:HH:MM:ss' },
                  }
                : undefined,
          },
        }),
      ],
    };
  }
}

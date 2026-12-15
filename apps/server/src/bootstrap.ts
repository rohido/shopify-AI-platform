import type { NestExpressApplication } from '@nestjs/platform-express';
import { API_PREFIX, DESIGN_IMAGE_TYPES } from '@qa/core';
import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from './common/config/app-config.js';

function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  next();
}

/** HTTP-level setup shared by main.ts and the integration tests, so tests run the real app. */
export function configureApp(app: NestExpressApplication, config: AppConfig): void {
  app.setGlobalPrefix(API_PREFIX);
  app.set('trust proxy', config.trustProxy ? 1 : false);
  app.disable('x-powered-by');
  app.use(securityHeaders);
  // Uploaded reference designs: the picture is the body.
  app.useBodyParser('raw', {
    type: [...DESIGN_IMAGE_TYPES],
    limit: config.designScreenshotMaxBytes,
  });
  app.enableShutdownHooks();
}

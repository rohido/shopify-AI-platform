import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { FIGMA_TOKEN_SCOPES } from '@qa/core';
import { createFigmaClient, FigmaApiError, type FigmaClient, type FigmaRateLimit } from '@qa/figma';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';
import { AppError } from '../../common/errors/app-error.js';

/** Figma's REST API with the platform's settings (D-056). */
@Injectable()
export class FigmaApiService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  /** Runs `work` with a client for `token`, closed afterwards. */
  async with<T>(token: string, work: (figma: FigmaClient) => Promise<T>): Promise<T> {
    const figma = createFigmaClient({
      token,
      apiUrl: this.config.figma.apiUrl,
      userAgent: this.config.crawlerUserAgent,
      maxBodyBytes: this.config.figma.maxBodyBytes,
      network: this.network,
    });
    try {
      return await work(figma);
    } finally {
      await figma.close();
    }
  }
}

/** What to tell people when Figma said no. */
export function figmaProblem(error: FigmaApiError): string {
  switch (error.kind) {
    case 'AUTH':
      return `Figma refused the access token: it may be wrong, expired, or missing a scope (${FIGMA_TOKEN_SCOPES.join(', ')}). Connect Figma again with a new token.`;
    case 'NOT_FOUND':
      return 'The connected Figma account can’t open this file. Check the link, or share the file with that account.';
    case 'RATE_LIMITED':
      return rateLimitProblem(error.rateLimit);
    case 'TOO_LARGE':
      return `${error.message}. Keep the store’s screens in a smaller file.`;
    default:
      return error.message;
  }
}

function rateLimitProblem(limit: FigmaRateLimit | null): string {
  const low =
    limit?.limitType === 'low' || limit?.planTier === 'starter'
      ? ' On View and Collab seats, and for files on Figma’s free plan, Figma allows only a few file reads a month; a Full or Dev seat on a paid plan allows many a minute.'
      : '';
  return `Figma’s request limit for this account is used up.${low}`;
}

/** When Figma lets requests through again, if it said. */
export function retryAtOf(error: FigmaApiError, now = Date.now()): Date | null {
  const seconds = error.rateLimit?.retryAfterS;
  return seconds === null || seconds === undefined ? null : new Date(now + seconds * 1000);
}

/** A refusal from Figma during a request, as an API error on the field that caused it. */
export function figmaRequestError(error: unknown, field: string): unknown {
  if (!(error instanceof FigmaApiError)) {
    return error;
  }
  const message = figmaProblem(error);
  switch (error.kind) {
    case 'AUTH':
    case 'NOT_FOUND':
    case 'TOO_LARGE':
      return AppError.validation([{ path: field, message }], message);
    case 'RATE_LIMITED':
      return new AppError(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', message);
    default:
      return new AppError(HttpStatus.BAD_GATEWAY, 'INTERNAL_ERROR', message);
  }
}

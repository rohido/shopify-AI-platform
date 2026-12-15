import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { ApiErrorBody, ErrorCode } from '@qa/core';
import type { Request, Response } from 'express';
import { ErrorReporter } from '../observability/error-reporter.js';
import { AppError } from './app-error.js';

const STATUS_TO_CODE: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: 'VALIDATION_FAILED',
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHENTICATED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.CONFLICT]: 'CONFLICT',
  [HttpStatus.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
};

function isPrismaUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 'P2002'
  );
}

/** Maps every thrown error to the ApiErrorBody contract; unknown errors become a logged 500. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  constructor(private readonly errors: ErrorReporter) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const body = this.toBody(exception);
    if (body.statusCode >= 500) {
      this.logger.error(exception instanceof Error ? exception.stack : String(exception));
      // An AppError is an answer we chose (a store that can't be reached…), not a surprise.
      if (!(exception instanceof AppError)) {
        const { method, route } = host.switchToHttp().getRequest<Request>();
        this.errors.capture(exception, {
          service: 'qa-api',
          // The route's pattern, never the address asked for: it can hold ids and tokens.
          tags: { route: `${method} ${String(route?.path ?? 'unknown')}` },
        });
      }
    }
    if (response.headersSent) {
      return;
    }
    response.status(body.statusCode).json(body);
  }

  private toBody(exception: unknown): ApiErrorBody {
    if (exception instanceof AppError) {
      return {
        statusCode: exception.statusCode,
        errorCode: exception.errorCode,
        message: exception.message,
        ...(exception.details ? { details: exception.details } : {}),
      };
    }
    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const raw = exception.getResponse();
      const message =
        typeof raw === 'object' &&
        raw !== null &&
        'message' in raw &&
        typeof raw.message === 'string'
          ? raw.message
          : exception.message;
      return { statusCode, errorCode: STATUS_TO_CODE[statusCode] ?? 'INTERNAL_ERROR', message };
    }
    if (isPrismaUniqueViolation(exception)) {
      return { statusCode: HttpStatus.CONFLICT, errorCode: 'CONFLICT', message: 'Already exists' };
    }
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      errorCode: 'INTERNAL_ERROR',
      message: 'Something went wrong. Please try again.',
    };
  }
}

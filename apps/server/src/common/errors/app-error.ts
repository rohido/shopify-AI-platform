import { HttpStatus } from '@nestjs/common';
import type { ApiFieldError, ErrorCode } from '@qa/core';

/**
 * The single error type services throw. The global exception filter turns it into an ApiErrorBody,
 * so controllers never build error responses by hand.
 */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly errorCode: ErrorCode,
    message: string,
    readonly details?: ApiFieldError[],
  ) {
    super(message);
    this.name = 'AppError';
  }

  static notFound(resource: string): AppError {
    return new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', `${resource} not found`);
  }

  static forbidden(message = 'You do not have permission to do this'): AppError {
    return new AppError(HttpStatus.FORBIDDEN, 'FORBIDDEN', message);
  }

  static unauthenticated(message = 'Sign in to continue'): AppError {
    return new AppError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', message);
  }

  static conflict(errorCode: ErrorCode, message: string): AppError {
    return new AppError(HttpStatus.CONFLICT, errorCode, message);
  }

  static validation(details: ApiFieldError[], message = 'Some fields are invalid'): AppError {
    return new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', message, details);
  }
}

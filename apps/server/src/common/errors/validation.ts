import { StandardSchemaValidationPipe } from '@nestjs/common';
import type { ApiFieldError } from '@qa/core';
import { AppError } from './app-error.js';

interface SchemaIssue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}

export function toFieldErrors(issues: readonly SchemaIssue[]): ApiFieldError[] {
  return issues.map((issue) => ({
    path: (issue.path ?? [])
      .map((segment) => (typeof segment === 'object' ? String(segment.key) : String(segment)))
      .join('.'),
    message: issue.message,
  }));
}

/** Global pipe: validates `@Body/@Query/@Param({ schema })` with zod and returns typed field errors. */
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    transform: true,
    exceptionFactory: (issues) => AppError.validation(toFieldErrors(issues)),
  });
}

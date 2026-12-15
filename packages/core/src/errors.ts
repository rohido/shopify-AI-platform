/** Machine-readable error codes returned in every API error body (`errorCode`). */
export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'EMAIL_TAKEN',
  'INVALID_CREDENTIALS',
  'ORGANIZATION_REQUIRED',
  'NOT_A_MEMBER',
  'USER_NOT_FOUND',
  'ALREADY_MEMBER',
  'LAST_OWNER',
  'PROJECT_EXISTS',
  'VERIFICATION_FAILED',
  'RUN_ALREADY_ACTIVE',
  'RUN_NOT_CANCELLABLE',
  'RUN_NOT_RETRYABLE',
  'SHOPIFY_APP_NOT_CONFIGURED',
  'STORE_CONNECTION_FAILED',
  'STORE_NOT_CONNECTED',
  'FIGMA_NOT_CONNECTED',
  /** No AI answer: no provider, AI off, budget used up, or the provider failed (Phase 12). */
  'AI_UNAVAILABLE',
  /** The workspace's plan doesn't cover it, or this month's share is used up (D-073). */
  'PLAN_LIMIT',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiFieldError {
  /** Dot path of the invalid field, e.g. `configuration.maxPages`. Empty for form-level errors. */
  path: string;
  message: string;
}

export interface ApiErrorBody {
  statusCode: number;
  errorCode: ErrorCode;
  message: string;
  details?: ApiFieldError[];
}

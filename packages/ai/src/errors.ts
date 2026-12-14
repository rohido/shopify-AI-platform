/** Why an AI request gave us no usable answer. */
export type AiErrorKind =
  /** No AI provider is configured: the platform runs without AI (P12-04). */
  | 'DISABLED'
  /** The provider refused the API key, or the key may not use this model. */
  | 'AUTH'
  /** The provider account can't pay: overdue bill, budget limit, out of service. */
  | 'ACCOUNT'
  /** Too many requests or tokens for now; retried with backoff before this is thrown. */
  | 'RATE_LIMITED'
  /** The provider's content moderation refused the input or the answer. */
  | 'REFUSED'
  /** The request is over the input limit (checked before sending, or refused by the model). */
  | 'TOO_LARGE'
  /** The provider rejected the request itself (an unknown model, a bad parameter). */
  | 'BAD_REQUEST'
  /** The answer wasn't JSON matching the schema, or was cut off at the output limit. */
  | 'INVALID_OUTPUT'
  /** The provider couldn't be reached or failed; retried before this is thrown. */
  | 'UNAVAILABLE';

/** Tokens a request used, as the provider counted them. */
export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  /** Input tokens served from the provider's cache (billed at a lower rate). */
  cachedInputTokens: number;
}

export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    /** HTTP status of the provider's answer, when there was one. */
    readonly status: number | null = null,
    /** The provider's error code (e.g. `Throttling.RateQuota`). */
    readonly code: string | null = null,
    /** Tokens already billed although the answer can't be used (an invalid answer). */
    readonly usage: AiUsage | null = null,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

/** The token can't be used or renewed any more: the merchant has to authorize again. */
export class ShopifyAuthError extends Error {
  constructor(
    message: string,
    readonly reason: 'REAUTHORIZE' | 'INVALID_CREDENTIALS' | 'INVALID_CALLBACK',
  ) {
    super(message);
    this.name = 'ShopifyAuthError';
  }
}

/** Shopify answered with an error that retrying won't fix (scope, frozen shop, bad query…). */
export class ShopifyApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'ShopifyApiError';
  }
}

import type { SafeFetcher } from '@qa/crawler';
import { ShopifyApiError } from './errors.js';

/** How the platform reaches Shopify: always the SSRF-guarded fetcher; HTTPS except in tests/dev. */
export interface ShopifyTransport {
  fetcher: SafeFetcher;
  /** Dev/test only (a local mock store over plain HTTP); never set in production. */
  insecureHttp?: boolean;
}

export const shopOrigin = (
  transport: Pick<ShopifyTransport, 'insecureHttp'>,
  shop: string,
): string => `${transport.insecureHttp ? 'http' : 'https'}://${shop}`;

export interface JsonResponse {
  status: number;
  headers: Record<string, string>;
  json: unknown;
}

/** POST without automatic retries (callers decide what is safe to repeat). */
export async function postJson(
  transport: ShopifyTransport,
  url: string,
  body: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<JsonResponse> {
  const response = await transport.fetcher.fetch(url, {
    method: 'POST',
    body,
    headers: { accept: 'application/json', ...headers },
    followRedirects: false,
    ...(signal ? { signal } : {}),
  });
  let json: unknown = null;
  if (response.body && response.body.length > 0) {
    try {
      json = JSON.parse(response.body.toString('utf8'));
    } catch {
      throw new ShopifyApiError(
        `Shopify returned a non-JSON response (HTTP ${response.status})`,
        response.status,
        'NON_JSON',
      );
    }
  }
  return { status: response.status, headers: response.headers, json };
}

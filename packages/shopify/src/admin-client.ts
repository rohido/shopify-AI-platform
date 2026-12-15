import { FetchNetworkError } from '@qa/crawler';
import { z } from 'zod';
import { SHOPIFY_API_VERSION } from './api.js';
import { ShopifyApiError, ShopifyAuthError } from './errors.js';
import { postJson, type ShopifyTransport, shopOrigin } from './transport.js';

/** Supplies the current access token; `forceNew` after a 401 re-mints or refreshes it once. */
export type AccessTokenProvider = (options?: { forceNew?: boolean }) => Promise<string>;

export interface AdminClientOptions {
  transport: ShopifyTransport;
  shop: string;
  accessToken: AccessTokenProvider;
  apiVersion?: string;
  /** Called when Shopify served a different API version than requested (fell forward). */
  onVersionMismatch?: (served: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface AdminClient {
  request<T>(
    query: string,
    variables?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<T>;
}

const throttleStatusSchema = z.object({
  maximumAvailable: z.number(),
  currentlyAvailable: z.number(),
  restoreRate: z.number().positive(),
});

const graphqlResponseSchema = z.object({
  data: z.unknown().optional(),
  errors: z
    .array(
      z.object({
        message: z.string(),
        extensions: z.object({ code: z.string().optional() }).loose().optional(),
      }),
    )
    .optional(),
  extensions: z
    .object({
      cost: z
        .object({
          requestedQueryCost: z.number().optional(),
          throttleStatus: throttleStatusSchema.optional(),
        })
        .optional(),
    })
    .loose()
    .optional(),
});

const MAX_THROTTLE_RETRIES = 6;
const MAX_TRANSIENT_RETRIES = 3;
/** Assumed cost of a request before Shopify has told us anything (a typical paginated query). */
const DEFAULT_COST = 50;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * GraphQL Admin API client for one shop. Rate limits are cost-based leaky buckets (D-027): the
 * client tracks the bucket from `extensions.cost.throttleStatus`, waits before sending when the
 * next query wouldn't fit, and retries THROTTLED responses after the restore time. Transient
 * failures (network, 429, 5xx) back off; a 401 renews the token once.
 */
export function createAdminClient(options: AdminClientOptions): AdminClient {
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const version = options.apiVersion ?? SHOPIFY_API_VERSION;
  const endpoint = `${shopOrigin(options.transport, options.shop)}/admin/api/${version}/graphql.json`;
  let bucket: { available: number; maximum: number; restoreRate: number; at: number } | null = null;
  let lastCost = DEFAULT_COST;

  const availableNow = (): number | null =>
    bucket
      ? Math.min(
          bucket.maximum,
          bucket.available + ((now() - bucket.at) / 1000) * bucket.restoreRate,
        )
      : null;

  async function waitForCapacity(cost: number): Promise<void> {
    const available = availableNow();
    if (bucket && available !== null && available < cost) {
      await sleep(Math.ceil(((cost - available) / bucket.restoreRate) * 1000));
    }
  }

  return {
    async request<T>(
      query: string,
      variables: Record<string, unknown> = {},
      requestOptions: { signal?: AbortSignal } = {},
    ) {
      let throttled = 0;
      let transient = 0;
      let renewed = false;
      for (;;) {
        await waitForCapacity(lastCost);
        const token = await options.accessToken(renewed ? { forceNew: true } : {});
        let response: Awaited<ReturnType<typeof postJson>>;
        try {
          response = await postJson(
            options.transport,
            endpoint,
            JSON.stringify({ query, variables }),
            { 'content-type': 'application/json', 'x-shopify-access-token': token },
            requestOptions.signal,
          );
        } catch (error) {
          if (error instanceof FetchNetworkError && transient < MAX_TRANSIENT_RETRIES) {
            await sleep(2 ** transient * 1000);
            transient += 1;
            continue;
          }
          throw error;
        }

        const served = response.headers['x-shopify-api-version'];
        if (served && served !== version) {
          options.onVersionMismatch?.(served);
        }
        if (response.status === 401) {
          if (!renewed) {
            renewed = true;
            continue;
          }
          throw new ShopifyAuthError('Shopify rejected the access token', 'REAUTHORIZE');
        }
        if (
          (response.status === 429 || response.status >= 500) &&
          transient < MAX_TRANSIENT_RETRIES
        ) {
          const retryAfter = Number(response.headers['retry-after']);
          await sleep(
            Number.isFinite(retryAfter) && retryAfter > 0
              ? retryAfter * 1000
              : 2 ** transient * 1000,
          );
          transient += 1;
          continue;
        }
        if (response.status >= 400) {
          throw new ShopifyApiError(
            apiErrorMessage(response.status),
            response.status,
            `HTTP_${response.status}`,
          );
        }

        const body = graphqlResponseSchema.safeParse(response.json);
        if (!body.success) {
          throw new ShopifyApiError(
            'Shopify returned an unexpected GraphQL response',
            response.status,
            'INVALID_RESPONSE',
          );
        }
        const cost = body.data.extensions?.cost;
        if (cost?.throttleStatus) {
          bucket = {
            available: cost.throttleStatus.currentlyAvailable,
            maximum: cost.throttleStatus.maximumAvailable,
            restoreRate: cost.throttleStatus.restoreRate,
            at: now(),
          };
        }
        if (cost?.requestedQueryCost) {
          lastCost = cost.requestedQueryCost;
        }
        const errors = body.data.errors ?? [];
        if (errors.some((error) => error.extensions?.code === 'THROTTLED')) {
          if (throttled >= MAX_THROTTLE_RETRIES) {
            throw new ShopifyApiError('Shopify kept throttling the request', 200, 'THROTTLED');
          }
          throttled += 1;
          const restore = bucket?.restoreRate ?? 50;
          const deficit = Math.max(lastCost - (bucket?.available ?? 0), restore);
          await sleep(Math.ceil((deficit / restore) * 1000));
          continue;
        }
        if (errors.length > 0) {
          const code = errors[0]?.extensions?.code ?? null;
          throw new ShopifyApiError(errors.map((error) => error.message).join('; '), 200, code);
        }
        return body.data.data as T;
      }
    },
  };
}

function apiErrorMessage(status: number): string {
  switch (status) {
    case 402:
      return 'The store is frozen or its plan has lapsed (HTTP 402)';
    case 403:
      return 'Shopify refused the app (HTTP 403): its IP allowlist leaves this platform out, or it lacks an access scope';
    case 404:
      return 'The store or API version was not found (HTTP 404)';
    case 423:
      return 'The store is locked (HTTP 423)';
    default:
      return `Shopify request failed (HTTP ${status})`;
  }
}

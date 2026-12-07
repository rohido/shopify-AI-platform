import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { normalizeShopDomain } from './api.js';
import { ShopifyApiError, ShopifyAuthError } from './errors.js';
import { postJson, type ShopifyTransport, shopOrigin } from './transport.js';

export interface AppCredentials {
  clientId: string;
  clientSecret: string;
}

/** A token as issued; `refreshToken`/expiries are null for non-expiring or client-credentials tokens. */
export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
  scopes: string[];
}

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  scope: z.string().default(''),
  expires_in: z.number().int().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
});

/** Random, URL-safe value binding an OAuth callback to the request that started it. */
export const createOAuthState = (): string => randomBytes(24).toString('base64url');

export function buildAuthorizeUrl(
  transport: Pick<ShopifyTransport, 'insecureHttp'>,
  params: {
    shop: string;
    clientId: string;
    scopes: readonly string[];
    redirectUri: string;
    state: string;
  },
): string {
  const url = new URL('/admin/oauth/authorize', shopOrigin(transport, params.shop));
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('scope', params.scopes.join(','));
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('state', params.state);
  return url.href;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Verifies an OAuth redirect from Shopify: the `hmac` over the other parameters (sorted, `k=v`
 * joined by `&`) must match, and the shop must be a valid myshopify domain.
 */
export function verifyOAuthCallback(
  query: Readonly<Record<string, string>>,
  clientSecret: string,
): boolean {
  const { hmac, ...rest } = query;
  if (!hmac || !query.shop || normalizeShopDomain(query.shop) !== query.shop) {
    return false;
  }
  const message = Object.entries(rest)
    .filter(([key]) => key !== 'signature')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const digest = createHmac('sha256', clientSecret).update(message).digest('hex');
  return safeEqual(digest, hmac);
}

/** Webhook deliveries carry base64 HMAC-SHA256 of the raw body in `X-Shopify-Hmac-SHA256`. */
export function verifyWebhookHmac(
  rawBody: Buffer,
  header: string | undefined,
  clientSecret: string,
): boolean {
  if (!header) {
    return false;
  }
  const digest = createHmac('sha256', clientSecret).update(rawBody).digest('base64');
  return safeEqual(digest, header);
}

/** Stable short fingerprint of a secret (to tell credentials apart without storing them twice). */
export const secretFingerprint = (secret: string): string =>
  createHash('sha256').update(secret).digest('hex').slice(0, 16);

async function tokenRequest(
  transport: ShopifyTransport,
  shop: string,
  form: Record<string, string>,
  now: Date,
): Promise<TokenSet> {
  const response = await postJson(
    transport,
    `${shopOrigin(transport, shop)}/admin/oauth/access_token`,
    new URLSearchParams(form).toString(),
    { 'content-type': 'application/x-www-form-urlencoded' },
  );
  if (response.status === 401 || response.status === 400 || response.status === 403) {
    const grant = form.grant_type ?? 'authorization_code';
    throw new ShopifyAuthError(
      grant === 'refresh_token'
        ? 'The store connection expired or was revoked. Connect the store again.'
        : `Shopify rejected the ${grant.replace(/_/g, ' ')} request (HTTP ${response.status}). Check the app credentials.`,
      grant === 'refresh_token' ? 'REAUTHORIZE' : 'INVALID_CREDENTIALS',
    );
  }
  if (response.status >= 400) {
    throw new ShopifyApiError(
      `Token request failed (HTTP ${response.status})`,
      response.status,
      'TOKEN_REQUEST_FAILED',
    );
  }
  if (response.status >= 300) {
    // Redirects aren't followed: a wrong shop domain, or plain HTTP to a real store.
    const location = response.headers.location;
    throw new ShopifyApiError(
      `Shopify redirected the token request (HTTP ${response.status}${location ? ` to ${location}` : ''}). Check the shop domain.`,
      response.status,
      'TOKEN_REQUEST_REDIRECTED',
    );
  }
  const parsed = tokenResponseSchema.safeParse(response.json);
  if (!parsed.success) {
    throw new ShopifyApiError(
      'Shopify returned an unexpected token response',
      response.status,
      'INVALID_TOKEN_RESPONSE',
    );
  }
  const token = parsed.data;
  const at = (seconds: number | undefined) =>
    seconds ? new Date(now.getTime() + seconds * 1000) : null;
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? null,
    accessTokenExpiresAt: at(token.expires_in),
    refreshTokenExpiresAt: at(token.refresh_token_expires_in),
    scopes: token.scope
      .split(',')
      .map((scope) => scope.trim())
      .filter(Boolean),
  };
}

/** Authorization code → expiring offline token pair (`expiring=1`, D-027). */
export function exchangeAuthorizationCode(
  transport: ShopifyTransport,
  shop: string,
  app: AppCredentials,
  code: string,
  now = new Date(),
): Promise<TokenSet> {
  return tokenRequest(
    transport,
    shop,
    { client_id: app.clientId, client_secret: app.clientSecret, code, expiring: '1' },
    now,
  );
}

/**
 * Rotates an expiring offline token. A 401 means the refresh token is dead (replaced, expired,
 * revoked or uninstalled) → `ShopifyAuthError('REAUTHORIZE')`. Only one refresh per store at a
 * time: the caller holds a lock.
 */
export function refreshAccessToken(
  transport: ShopifyTransport,
  shop: string,
  app: AppCredentials,
  refreshToken: string,
  now = new Date(),
): Promise<TokenSet> {
  return tokenRequest(
    transport,
    shop,
    {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    },
    now,
  );
}

/** App and store in the same organization: a fresh 24 h token from the app's own credentials. */
export function clientCredentialsToken(
  transport: ShopifyTransport,
  shop: string,
  app: AppCredentials,
  now = new Date(),
): Promise<TokenSet> {
  return tokenRequest(
    transport,
    shop,
    { client_id: app.clientId, client_secret: app.clientSecret, grant_type: 'client_credentials' },
    now,
  );
}

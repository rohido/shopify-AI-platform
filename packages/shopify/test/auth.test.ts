import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { createSafeFetcher } from '@qa/crawler';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildAuthorizeUrl,
  clientCredentialsToken,
  exchangeAuthorizationCode,
  missingScopes,
  normalizeShopDomain,
  refreshAccessToken,
  ShopifyApiError,
  ShopifyAuthError,
  shopOrigin,
  verifyOAuthCallback,
  verifyWebhookHmac,
} from '../src/index.js';
import { mockStore, SHOP } from './helpers.js';

const SECRET = 'hush-secret-value';

function signCallback(params: Record<string, string>, secret = SECRET): Record<string, string> {
  const message = Object.entries(params)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  return { ...params, hmac: createHmac('sha256', secret).update(message).digest('hex') };
}

describe('shop domains and scopes', () => {
  it('normalizes shop domains and rejects anything else', () => {
    expect(normalizeShopDomain('Demo-Store')).toBe('demo-store.myshopify.com');
    expect(normalizeShopDomain('https://demo-store.myshopify.com/admin/products')).toBe(
      'demo-store.myshopify.com',
    );
    expect(normalizeShopDomain('evil.com')).toBeNull();
    expect(normalizeShopDomain('demo store')).toBeNull();
    expect(normalizeShopDomain('demo.myshopify.com.evil.com')).toBeNull();
  });

  it('treats a write scope as covering its read scope', () => {
    expect(
      missingScopes(
        ['write_products', 'read_inventory'],
        ['read_products', 'read_inventory', 'read_content'],
      ),
    ).toEqual(['read_content']);
  });
});

describe('OAuth callback and webhook verification', () => {
  const params = {
    code: 'abc',
    shop: 'demo-store.myshopify.com',
    state: 'xyz',
    timestamp: '1764500000',
    host: 'YWRtaW4',
  };

  it('accepts a correctly signed callback', () => {
    expect(verifyOAuthCallback(signCallback(params), SECRET)).toBe(true);
  });

  it('rejects tampering, a wrong secret, a missing hmac and foreign shop domains', () => {
    expect(verifyOAuthCallback({ ...signCallback(params), code: 'other' }, SECRET)).toBe(false);
    expect(verifyOAuthCallback(signCallback(params, 'wrong'), SECRET)).toBe(false);
    expect(verifyOAuthCallback(params, SECRET)).toBe(false);
    expect(verifyOAuthCallback(signCallback({ ...params, shop: 'evil.com' }), SECRET)).toBe(false);
  });

  it('verifies webhook bodies byte for byte', () => {
    const body = Buffer.from('{"id":1,"title":"Tee"}');
    const header = createHmac('sha256', SECRET).update(body).digest('base64');
    expect(verifyWebhookHmac(body, header, SECRET)).toBe(true);
    expect(verifyWebhookHmac(Buffer.from('{"id":1,"title":"Tee "}'), header, SECRET)).toBe(false);
    expect(verifyWebhookHmac(body, undefined, SECRET)).toBe(false);
  });

  it('builds the authorize URL with read scopes, redirect and state', () => {
    const url = new URL(
      buildAuthorizeUrl(
        {},
        {
          shop: 'demo-store.myshopify.com',
          clientId: 'cid',
          scopes: ['read_products', 'read_content'],
          redirectUri: 'https://app.example/cb',
          state: 's1',
        },
      ),
    );
    expect(url.origin).toBe('https://demo-store.myshopify.com');
    expect(url.pathname).toBe('/admin/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'cid',
      scope: 'read_products,read_content',
      redirect_uri: 'https://app.example/cb',
      state: 's1',
    });
  });
});

describe('token endpoint', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it('exchanges a code for an expiring token pair and rotates it on refresh', async () => {
    const store = await mockStore();
    close = store.close;
    const app = { clientId: store.mock.clientId, clientSecret: store.mock.clientSecret };
    const now = new Date('2026-11-30T10:00:00Z');
    const first = await exchangeAuthorizationCode(
      store.transport,
      SHOP,
      app,
      store.mock.issueAuthorizationCode(),
      now,
    );
    expect(first.refreshToken).toMatch(/^shprt_/);
    expect(first.accessTokenExpiresAt?.toISOString()).toBe('2026-11-30T11:00:00.000Z');
    expect(first.scopes).toContain('read_products');

    const second = await refreshAccessToken(store.transport, SHOP, app, first.refreshToken ?? '');
    expect(second.refreshToken).not.toBe(first.refreshToken);
    // The replaced refresh token is dead: the connection must be authorized again.
    const reused = await refreshAccessToken(
      store.transport,
      SHOP,
      app,
      first.refreshToken ?? '',
    ).catch((e: unknown) => e);
    expect(reused).toBeInstanceOf(ShopifyAuthError);
    expect((reused as ShopifyAuthError).reason).toBe('REAUTHORIZE');
  });

  it('mints 24 h client-credentials tokens and rejects wrong credentials', async () => {
    const store = await mockStore();
    close = store.close;
    const token = await clientCredentialsToken(store.transport, SHOP, {
      clientId: store.mock.clientId,
      clientSecret: store.mock.clientSecret,
    });
    expect(token.refreshToken).toBeNull();
    expect(token.accessTokenExpiresAt).not.toBeNull();
    const bad = await clientCredentialsToken(store.transport, SHOP, {
      clientId: 'nope-0000',
      clientSecret: 'nope-0000',
    }).catch((e: unknown) => e);
    expect((bad as ShopifyAuthError).reason).toBe('INVALID_CREDENTIALS');
  });

  it('reports a redirect instead of an unreadable token response', async () => {
    // A real store reached over plain HTTP answers with a redirect to HTTPS.
    const server = createServer((request, response) => {
      response.writeHead(301, { location: `https://${SHOP}${request.url ?? '/'}` }).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const fetcher = createSafeFetcher({
      userAgent: 'QAIntelligenceBot/test',
      retries: 0,
      connectOverrides: { [SHOP]: { host: '127.0.0.1', port } },
    });
    close = async () => {
      await fetcher.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    };
    const error = await clientCredentialsToken({ fetcher, insecureHttp: true }, SHOP, {
      clientId: 'id-0000',
      clientSecret: 'secret-0000',
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ShopifyApiError);
    expect((error as ShopifyApiError).code).toBe('TOKEN_REQUEST_REDIRECTED');
    expect((error as ShopifyApiError).message).toBe(
      `Shopify redirected the token request (HTTP 301 to https://${SHOP}/admin/oauth/access_token). Check the shop domain.`,
    );
  });

  it('uses plain HTTP only for the shops the transport picks', () => {
    const local = (shop: string) => shop === SHOP;
    expect(shopOrigin({ insecureHttp: local }, SHOP)).toBe(`http://${SHOP}`);
    expect(shopOrigin({ insecureHttp: local }, 'real-store.myshopify.com')).toBe(
      'https://real-store.myshopify.com',
    );
    expect(shopOrigin({ insecureHttp: true }, SHOP)).toBe(`http://${SHOP}`);
    expect(shopOrigin({}, SHOP)).toBe(`https://${SHOP}`);
  });

  it('rejects an unknown authorization code', async () => {
    const store = await mockStore();
    close = store.close;
    const result = await exchangeAuthorizationCode(
      store.transport,
      SHOP,
      { clientId: store.mock.clientId, clientSecret: store.mock.clientSecret },
      'forged-code',
    ).catch((e: unknown) => e);
    expect(result).toBeInstanceOf(ShopifyAuthError);
  });
});

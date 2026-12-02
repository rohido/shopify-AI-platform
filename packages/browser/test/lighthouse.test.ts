import { createServer, type Server } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type EgressProxy, runLighthouse, startEgressProxy } from '../src/index.js';

/** The measured store (reserved .test TLD), reachable only through the proxy's connect override. */
const STORE = 'speed.test';
const STORE_URL = `http://${STORE}/`;
/** Resolves (stub DNS) to a private address: the proxy must refuse it. */
const INTERNAL = 'internal.test';
const UNLOCK = { name: 'storefront_digest', value: 'unlocked' };
const LOOPBACK = '127.0.0.1';

const stubLookup: LookupFunction = (hostname, _options, callback) => {
  if (hostname !== INTERNAL) {
    callback(
      Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
      '',
      4,
    );
    return;
  }
  (callback as unknown as (error: null, list: { address: string; family: number }[]) => void)(
    null,
    [{ address: '10.0.0.5', family: 4 }],
  );
};

const listen = (server: Server): Promise<Server> =>
  new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server)));
const portOf = (server: Server) => (server.address() as AddressInfo).port;

describe('local Lighthouse behind the egress proxy (P7-06)', () => {
  let store: Server;
  /** Stands in for an internal service; the page tries to reach it directly. */
  let internal: Server;
  let proxy: EgressProxy;
  const storeRequests: { path: string; cookie: string }[] = [];
  let internalHits = 0;

  beforeAll(async () => {
    internal = await listen(
      createServer((_req, res) => {
        internalHits += 1;
        res.end('secret');
      }),
    );
    const internalPort = portOf(internal);
    store = await listen(
      createServer((req, res) => {
        const path = req.url ?? '/';
        const cookie = req.headers.cookie ?? '';
        storeRequests.push({ path, cookie });
        // Like a password-protected Shopify store: no unlock cookie, no storefront.
        if (!cookie.includes(`${UNLOCK.name}=${UNLOCK.value}`) && path !== '/password') {
          res.writeHead(302, { location: '/password' }).end();
          return;
        }
        if (path === '/hero.svg') {
          res.writeHead(200, { 'content-type': 'image/svg+xml' });
          res.end(
            '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="teal"/></svg>',
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(
          path === '/password'
            ? '<!doctype html><title>Password</title><p>Enter the store password</p>'
            : `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Speed store</title></head>
<body><h1>Speed store</h1><img src="/hero.svg" width="600" height="400" alt="Hero">
<p>${'A sentence about the product. '.repeat(40)}</p>
<img src="http://${LOOPBACK}:${internalPort}/direct.png" alt="">
<img src="http://localhost:${internalPort}/localhost.png" alt="">
<img src="http://${INTERNAL}/internal.png" alt="">
</body></html>`,
        );
      }),
    );
    proxy = await startEgressProxy({
      isAllowedHost: () => true,
      connectOverrides: { [STORE]: { host: LOOPBACK, port: portOf(store) } },
      lookup: stubLookup,
    });
  });
  afterAll(async () => {
    await proxy?.close();
    await new Promise((resolve) => store?.close(resolve));
    await new Promise((resolve) => internal?.close(resolve));
  });

  it('measures the unlocked store through the proxy and nothing else', async () => {
    const lhr = (await runLighthouse({
      url: STORE_URL,
      proxyUrl: proxy.url,
      cookies: [{ ...UNLOCK, url: `http://${STORE}` }],
    })) as {
      lighthouseVersion: string;
      runtimeError?: { code: string };
      finalDisplayedUrl: string;
      categories: { performance: { score: number | null } };
      audits: Record<string, { numericValue?: number }>;
    };

    expect(lhr.runtimeError).toBeUndefined();
    expect(lhr.lighthouseVersion).toMatch(/^13\./);
    // The unlock cookie got Lighthouse past the password page.
    expect(lhr.finalDisplayedUrl).toBe(STORE_URL);
    expect(storeRequests).toContainEqual({ path: '/', cookie: `${UNLOCK.name}=${UNLOCK.value}` });
    expect(lhr.categories.performance.score).toBeGreaterThan(0);
    expect(lhr.audits['largest-contentful-paint']?.numericValue).toBeGreaterThan(0);
    expect(lhr.audits['total-blocking-time']?.numericValue).toBeGreaterThanOrEqual(0);

    // Chromium had no way around the proxy, and the proxy refused the private targets.
    expect(internalHits).toBe(0);
    expect(proxy.log.blocked).toContainEqual({
      target: `http://${INTERNAL}/internal.png`,
      reason: 'PRIVATE_ADDRESS',
    });
    expect(proxy.log.connections).toBeGreaterThan(0);
  }, 120_000);

  it('gives up after its time limit and closes the browser', async () => {
    await expect(
      runLighthouse({ url: STORE_URL, proxyUrl: proxy.url, timeoutMs: 1 }),
    ).rejects.toThrow('Lighthouse did not finish within');
  });
});

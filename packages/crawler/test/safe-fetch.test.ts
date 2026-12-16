import { createServer } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CookieJar } from '../src/net/cookie-jar.js';
import { createSafeFetcher, FetchBlockedError, type SafeFetcher } from '../src/net/safe-fetch.js';
import { type FixtureStore, startFixtureStore } from '../src/testing/fixture-store.js';

const UA = 'QAIntelligenceBot/test';
const LOOPBACK = '127.0.0.1';

/** DNS stub: public-looking names resolve to whatever the test needs. */
function stubLookup(table: Record<string, string[]>): LookupFunction {
  return (hostname, _options, callback) => {
    const addresses = table[hostname];
    if (!addresses) {
      callback(Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }), '', 4);
      return;
    }
    const list = addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    (callback as (e: null, a: typeof list) => void)(null, list);
  };
}

describe('safe fetch', () => {
  let store: FixtureStore;
  let open: SafeFetcher;

  beforeAll(async () => {
    store = await startFixtureStore();
    open = createSafeFetcher({ userAgent: UA, allowPrivateNetworks: true, retries: 0 });
  });
  afterAll(async () => {
    await open.close();
    await store.close();
  });

  it('fetches a page with an honest user agent and timing', async () => {
    const result = await open.fetch(`${store.origin}/`);
    expect(result.status).toBe(200);
    expect(result.contentType).toMatch(/text\/html/);
    expect(result.body?.toString()).toContain('<title>Home</title>');
    expect(result.timing.totalMs).toBeGreaterThanOrEqual(0);
    expect(store.requests.at(-1)?.userAgent).toBe(UA);
  });

  it('decompresses gzip responses', async () => {
    const result = await open.fetch(`${store.origin}/gzip`);
    expect(result.body?.toString()).toContain('<title>Zipped</title>');
  });

  it('records every redirect hop with its status', async () => {
    const result = await open.fetch(`${store.origin}/old-path`);
    expect(result.status).toBe(200);
    expect(result.url).toBe(`${store.origin}/products/alpha`);
    expect(result.redirects.map((hop) => hop.status)).toEqual([301, 302]);
    expect(result.redirectError).toBeNull();
  });

  it('adds a host’s own headers to its requests only, also across redirects (P9-09)', async () => {
    const seen: [host: string, signature: string | undefined][] = [];
    const server = createServer((request, response) => {
      const host = request.headers.host ?? '';
      seen.push([host, request.headers.signature as string | undefined]);
      response.writeHead(host === 'store.test' ? 302 : 200, {
        'content-type': 'text/html',
        ...(host === 'store.test' ? { location: 'http://elsewhere.test/' } : {}),
      });
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
    const { port } = server.address() as AddressInfo;
    const fetcher = createSafeFetcher({
      userAgent: UA,
      retries: 0,
      connectOverrides: {
        'store.test': { host: LOOPBACK, port },
        'elsewhere.test': { host: LOOPBACK, port },
      },
      storeHeaders: { headers: { signature: 'sig1=:c2lnbmVk:' }, hosts: new Set(['store.test']) },
    });
    try {
      expect((await fetcher.fetch('http://store.test/')).url).toBe('http://elsewhere.test/');
      expect(seen).toEqual([
        ['store.test', 'sig1=:c2lnbmVk:'],
        ['elsewhere.test', undefined],
      ]);
    } finally {
      await fetcher.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('stops at once when the caller gives up, also between two tries', async () => {
    const busy = createServer((_request, response) => {
      response.writeHead(503, { 'retry-after': '10' });
      response.end();
    });
    await new Promise<void>((resolve) => busy.listen(0, LOOPBACK, resolve));
    const { port } = busy.address() as AddressInfo;
    const patient = createSafeFetcher({ userAgent: UA, allowPrivateNetworks: true, retries: 2 });
    const started = Date.now();
    try {
      await expect(
        patient.fetch(`http://${LOOPBACK}:${port}/`, { signal: AbortSignal.timeout(200) }),
      ).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await patient.close();
      await new Promise((resolve) => busy.close(resolve));
    }
  });

  it('detects redirect loops instead of following them forever', async () => {
    const result = await open.fetch(`${store.origin}/loop-a`);
    expect(result.redirectError).toBe('LOOP');
    expect(result.redirects).toHaveLength(2);
  });

  it('caps body size', async () => {
    const small = createSafeFetcher({
      userAgent: UA,
      allowPrivateNetworks: true,
      maxBodyBytes: 1024,
    });
    const result = await small.fetch(`${store.origin}/big`);
    expect(result.bodyTruncated).toBe(true);
    expect(result.body?.length).toBe(1024);
    await small.close();
  });

  it('streams large bodies without the size cap, decompressing and following redirects', async () => {
    const small = createSafeFetcher({
      userAgent: UA,
      allowPrivateNetworks: true,
      maxBodyBytes: 1024,
    });
    const read = async (url: string) => {
      const result = await small.stream(url);
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of result.body) {
        size += chunk.length;
        if (chunks.length < 4) {
          chunks.push(chunk);
        }
      }
      return { status: result.status, size, text: Buffer.concat(chunks).toString() };
    };
    expect((await read(`${store.origin}/big`)).size).toBeGreaterThan(6 * 1024 * 1024);
    expect((await read(`${store.origin}/gzip`)).text).toContain('<title>Zipped</title>');
    const redirected = await read(`${store.origin}/old-path`);
    expect(redirected.status).toBe(200);
    expect(redirected.text).toContain('Product alpha');
    await small.close();
  });

  it('skips the body for HEAD and keeps cookies in the jar', async () => {
    const head = await open.fetch(`${store.origin}/`, { method: 'HEAD' });
    expect(head.body).toBeNull();
    const jar = new CookieJar();
    await open.fetch(`${store.origin}/set-cookie`, { cookieJar: jar });
    const echo = await open.fetch(`${store.origin}/echo-cookie`, { cookieJar: jar });
    expect(echo.body?.toString()).toBe('session=abc');
  });

  describe('SSRF protection (guard enabled)', () => {
    const fixtureHost = 'fixture-store.com';
    let guarded: SafeFetcher;

    beforeAll(() => {
      guarded = createSafeFetcher({
        userAgent: UA,
        retries: 0,
        connectOverrides: { [fixtureHost]: { host: '127.0.0.1', port: store.port } },
        lookup: stubLookup({
          'internal.corp.example': ['10.0.0.5'],
          'rebind.example': ['93.184.216.34', '127.0.0.1'],
          'metadata.example': ['169.254.169.254'],
          'v6-loopback.example': ['::1'],
        }),
      });
    });
    afterAll(() => guarded.close());

    const blocked = async (url: string) => {
      const error = await guarded.fetch(url).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FetchBlockedError);
      return error as FetchBlockedError;
    };

    it.each([
      'http://127.0.0.1/',
      'http://10.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://2130706433/',
      'http://0x7f.1/',
    ])('blocks private IP literal %s', async (url) => {
      expect((await blocked(url)).reason).toBe('PRIVATE_ADDRESS');
    });

    it.each(['internal.corp.example', 'metadata.example', 'v6-loopback.example', 'rebind.example'])(
      'blocks hostname %s that resolves to a private address',
      async (host) => {
        expect((await blocked(`http://${host}/`)).reason).toBe('PRIVATE_ADDRESS');
      },
    );

    it('applies the same guard to streamed downloads, including redirect hops', async () => {
      const direct = await guarded.stream('http://10.0.0.1/').catch((e: unknown) => e);
      expect(direct).toBeInstanceOf(FetchBlockedError);
      const viaRedirect = await guarded
        .stream(`http://${fixtureHost}/to-private-ip`)
        .catch((e: unknown) => e);
      expect(viaRedirect).toBeInstanceOf(FetchBlockedError);
    });

    it('blocks non-http schemes', async () => {
      expect((await blocked('file:///etc/passwd')).reason).toBe('UNSUPPORTED_PROTOCOL');
    });

    it('re-validates every redirect hop', async () => {
      const ok = await guarded.fetch(`http://${fixtureHost}/`);
      expect(ok.status).toBe(200);
      expect((await blocked(`http://${fixtureHost}/to-private-ip`)).reason).toBe('PRIVATE_ADDRESS');
      expect((await blocked(`http://${fixtureHost}/to-internal-host`)).reason).toBe(
        'PRIVATE_ADDRESS',
      );
    });
  });
});

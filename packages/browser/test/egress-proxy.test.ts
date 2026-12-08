import { createServer as createHttpServer, request as httpRequest, type Server } from 'node:http';
import {
  type AddressInfo,
  connect,
  createServer as createTcpServer,
  type LookupFunction,
  type Server as TcpServer,
} from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type EgressProxy, type EgressProxyOptions, startEgressProxy } from '../src/index.js';

/** Fixture names (reserved .test TLD) routed to local servers through connect overrides. */
const STORE = 'store.test';
const TUNNEL = 'tunnel.test';
const REFUSED_HOST = 'not-allowed.test';
/** DNS answers the stub resolver gives: one private, one mixing public and loopback. */
const DNS: Record<string, string[]> = {
  'internal.test': ['10.0.0.5'],
  'rebind.test': ['93.184.216.34', '127.0.0.1'],
};
const LOOPBACK = '127.0.0.1';

const stubLookup: LookupFunction = (hostname, _options, callback) => {
  const answers = DNS[hostname];
  if (!answers) {
    callback(
      Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
      '',
      4,
    );
    return;
  }
  (callback as unknown as (error: null, list: { address: string; family: number }[]) => void)(
    null,
    answers.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
  );
};

const listen = <T extends Server | TcpServer>(server: T): Promise<T> =>
  new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server)));
const portOf = (server: Server | TcpServer) => (server.address() as AddressInfo).port;
const proxyPort = (proxy: EgressProxy) => Number(new URL(proxy.url).port);

/** Sends CONNECT and, when tunnelled, a payload; resolves with the status line and the echo. */
function tunnel(
  proxy: EgressProxy,
  authority: string,
  payload = 'ping',
): Promise<{ status: string; echo: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(proxyPort(proxy), LOOPBACK);
    let raw = '';
    let status = '';
    socket.on('connect', () =>
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`),
    );
    socket.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
      if (!status && raw.includes('\r\n\r\n')) {
        status = raw.slice(0, raw.indexOf('\r\n'));
        raw = raw.slice(raw.indexOf('\r\n\r\n') + 4);
        if (status.includes(' 200 ')) {
          socket.write(payload);
        } else {
          socket.end();
        }
      }
      if (status.includes(' 200 ') && raw.length >= payload.length) {
        socket.end();
      }
    });
    socket.on('close', () => resolve({ status, echo: raw }));
    socket.on('error', reject);
  });
}

/** A plain-HTTP request through the proxy (absolute-form request target). */
function viaProxy(
  proxy: EgressProxy,
  target: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: LOOPBACK, port: proxyPort(proxy), path: target, headers, agent: false },
      (res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => {
          body += chunk.toString('utf8');
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('egress proxy', () => {
  let origin: Server;
  let echo: TcpServer;
  let proxy: EgressProxy;
  const seen: Record<string, unknown>[] = [];
  const options = (extra: Partial<EgressProxyOptions> = {}): EgressProxyOptions => ({
    isAllowedHost: (host) => host !== REFUSED_HOST,
    connectOverrides: {
      [STORE]: { host: LOOPBACK, port: portOf(origin) },
      [TUNNEL]: { host: LOOPBACK, port: portOf(echo) },
    },
    lookup: stubLookup,
    ...extra,
  });

  beforeAll(async () => {
    origin = await listen(
      createHttpServer((req, res) => {
        seen.push({ url: req.url, ...req.headers });
        if (req.url === '/moved') {
          res.writeHead(302, { location: '/hello' }).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': ['a=1', 'b=2'] });
        res.end('hello');
      }),
    );
    echo = await listen(createTcpServer((socket) => socket.pipe(socket)));
    proxy = await startEgressProxy(options());
  });
  afterAll(async () => {
    await proxy.close();
    await new Promise((resolve) => origin.close(resolve));
    await new Promise((resolve) => echo.close(resolve));
  });

  it('tunnels HTTPS (CONNECT) to an allowed host on port 443', async () => {
    const result = await tunnel(proxy, `${TUNNEL}:443`);
    expect(result).toEqual({ status: 'HTTP/1.1 200 Connection Established', echo: 'ping' });
  });

  it('forwards plain HTTP one hop at a time, without proxy headers or following redirects', async () => {
    const ok = await viaProxy(proxy, `http://${STORE}/hello?x=1`, {
      'proxy-connection': 'keep-alive',
      cookie: 'session=1',
    });
    expect(ok).toMatchObject({ status: 200, body: 'hello' });
    expect(ok.headers['set-cookie']).toEqual(['a=1', 'b=2']);
    expect(seen.at(-1)).toMatchObject({ url: '/hello?x=1', host: STORE, cookie: 'session=1' });
    expect(seen.at(-1)).not.toHaveProperty('proxy-connection');

    const moved = await viaProxy(proxy, `http://${STORE}/moved`);
    expect(moved).toMatchObject({ status: 302, headers: { location: '/hello' } });
    expect(seen.at(-1)).toMatchObject({ url: '/moved' });
  });

  it.each([
    [`${LOOPBACK}:443`, 'PRIVATE_ADDRESS'],
    ['169.254.169.254:80', 'PRIVATE_ADDRESS'],
    ['[::1]:443', 'PRIVATE_ADDRESS'],
    ['[::ffff:127.0.0.1]:443', 'PRIVATE_ADDRESS'],
    ['internal.test:443', 'PRIVATE_ADDRESS'],
    ['rebind.test:443', 'PRIVATE_ADDRESS'],
    [`${REFUSED_HOST}:443`, 'NOT_ALLOWED'],
    [`${TUNNEL}:22`, 'PORT'],
    [`${TUNNEL}:6379`, 'PORT'],
  ])('refuses a tunnel to %s (%s)', async (authority, reason) => {
    const result = await tunnel(proxy, authority);
    expect(result.status).toBe('HTTP/1.1 403 Forbidden');
    expect(proxy.log.blocked).toContainEqual({ target: authority, reason });
  });

  it('refuses plain HTTP to private addresses and requests not meant for a proxy', async () => {
    expect((await viaProxy(proxy, `http://${LOOPBACK}/`)).status).toBe(403);
    expect((await viaProxy(proxy, 'http://internal.test/')).status).toBe(403);
    expect((await viaProxy(proxy, `http://${STORE}:8080/`)).status).toBe(403);
    expect((await viaProxy(proxy, '/hello')).status).toBe(400);
    expect(proxy.log.blocked).toEqual(
      expect.arrayContaining([
        { target: `http://${LOOPBACK}/`, reason: 'PRIVATE_ADDRESS' },
        { target: 'http://internal.test/', reason: 'PRIVATE_ADDRESS' },
        { target: `http://${STORE}:8080/`, reason: 'PORT' },
        { target: '/hello', reason: 'BAD_REQUEST' },
      ]),
    );
  });

  it('closes the browser’s side of a tunnel whose upstream went idle', async () => {
    // A tunnel left open without its upstream swallows the browser's next request for good.
    const idle = await startEgressProxy(options({ idleTimeoutMs: 200 }));
    try {
      const closed = await new Promise<boolean>((resolve) => {
        const socket = connect(proxyPort(idle), LOOPBACK);
        const timer = setTimeout(() => {
          socket.destroy();
          resolve(false);
        }, 3_000);
        socket.on('connect', () =>
          socket.write(`CONNECT ${TUNNEL}:443 HTTP/1.1\r\nHost: ${TUNNEL}:443\r\n\r\n`),
        );
        socket.on('close', () => {
          clearTimeout(timer);
          resolve(true);
        });
        socket.on('error', () => undefined);
        // Read the proxy's answer: a paused socket never reports the end.
        socket.resume();
      });
      expect(closed).toBe(true);
    } finally {
      await idle.close();
    }
  });

  it('caps connections and bytes per run', async () => {
    const counted = await startEgressProxy(options({ maxConnections: 1 }));
    try {
      expect((await tunnel(counted, `${TUNNEL}:443`)).status).toContain('200');
      expect((await tunnel(counted, `${TUNNEL}:443`)).status).toBe('HTTP/1.1 403 Forbidden');
      expect(counted.log.blocked).toContainEqual({ target: `${TUNNEL}:443`, reason: 'LIMIT' });
    } finally {
      await counted.close();
    }

    const metered = await startEgressProxy(options({ maxBytes: 16 }));
    try {
      const result = await tunnel(metered, `${TUNNEL}:443`, 'x'.repeat(64));
      expect(result.echo.length).toBeLessThan(64);
      expect(metered.log.blocked).toContainEqual({ target: '*', reason: 'LIMIT' });
      expect((await tunnel(metered, `${TUNNEL}:443`)).status).toBe('HTTP/1.1 403 Forbidden');
    } finally {
      await metered.close();
    }
  });
});

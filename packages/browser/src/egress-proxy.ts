import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from 'node:http';
import { connect, type LookupFunction, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { createGuardedLookup, isBlockedAddress, isIpLiteral } from '@qa/crawler';

/**
 * A loopback HTTP proxy for a browser we can't serve request by request (Lighthouse drives Chrome
 * itself). Chrome is started with this proxy and no other way out, and every connection the proxy
 * opens gets the guarded fetcher's checks: the host's DNS answer must be public and that exact
 * address is dialled (no DNS rebinding), IP literals must be public, only ports 80 and 443, and
 * per-run caps on connections and bytes. HTTPS passes as an opaque CONNECT tunnel; plain HTTP is
 * forwarded one hop at a time, so redirects come back to the browser and through the proxy again.
 */

export interface EgressProxyOptions {
  /** Hosts the browser may reach at all; the address checks apply on top. */
  isAllowedHost: (host: string) => boolean;
  /** Test-only: allow loopback/private targets and any port. Never set from user input. */
  allowPrivateNetworks?: boolean | undefined;
  /** Dev/test-only, like curl --resolve: dial host:port for a hostname. */
  connectOverrides?: Readonly<Record<string, { host: string; port: number }>> | undefined;
  /** Test seam for DNS. */
  lookup?: LookupFunction | undefined;
  /** Connections (tunnels and plain requests) over the proxy's lifetime. */
  maxConnections?: number;
  /** Bytes relayed in both directions over the proxy's lifetime. */
  maxBytes?: number;
  /** How long a tunnel may sit idle before both sides are closed (default 60 s). */
  idleTimeoutMs?: number;
}

export type EgressBlockReason =
  | 'NOT_ALLOWED'
  | 'PORT'
  | 'PRIVATE_ADDRESS'
  | 'LIMIT'
  | 'BAD_REQUEST';

export interface EgressLog {
  /** Connections let through. */
  connections: number;
  /** Bytes relayed. */
  bytes: number;
  blocked: { target: string; reason: EgressBlockReason }[];
}

export interface EgressProxy {
  /** `http://127.0.0.1:<port>`, for Chromium's `--proxy-server`. */
  readonly url: string;
  readonly log: EgressLog;
  close(): Promise<void>;
}

const WEB_PORTS = new Set([80, 443]);
const MAX_LOG = 200;
const CONNECT_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 60_000;
const HOP_BY_HOP = new Set([
  'connection',
  'proxy-connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

interface Target {
  /** As written in the request; IPv6 literals keep their brackets. */
  host: string;
  port: number;
}

const bare = (host: string) => host.replace(/^\[|\]$/g, '');

/** `host:port` of a CONNECT request; null for anything else. */
function parseAuthority(authority: string): Target | null {
  if (!/^[^/?#@\s]+:\d+$/.test(authority)) {
    return null;
  }
  try {
    const url = new URL(`http://${authority}`);
    return { host: url.hostname, port: Number(url.port || 80) };
  } catch {
    return null;
  }
}

/** Request headers minus hop-by-hop ones (and those the Connection header names). */
function endToEnd(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const named = new Set(
    String(headers.connection ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) => value !== undefined && !HOP_BY_HOP.has(name) && !named.has(name),
    ),
  );
}

const isPrivateAddressError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'reason' in error &&
  error.reason === 'PRIVATE_ADDRESS';

export async function startEgressProxy(options: EgressProxyOptions): Promise<EgressProxy> {
  const allowPrivate = options.allowPrivateNetworks ?? false;
  const maxConnections = options.maxConnections ?? 1_000;
  const maxBytes = options.maxBytes ?? 100 * 1024 * 1024;
  const idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  const guardedLookup = createGuardedLookup({
    allowPrivateNetworks: allowPrivate,
    lookup: options.lookup,
  });
  const log: EgressLog = { connections: 0, bytes: 0, blocked: [] };
  const open = new Set<Duplex>();
  let exhausted = false;

  const block = (target: string, reason: EgressBlockReason) => {
    if (log.blocked.length < MAX_LOG) {
      log.blocked.push({ target, reason });
    }
  };

  /** Keeps a socket on the books (for close) and counts its bytes against the cap. */
  const hold = (socket: Duplex) => {
    open.add(socket);
    socket.on('close', () => open.delete(socket));
    socket.on('data', (chunk: Buffer) => {
      log.bytes += chunk.length;
      if (log.bytes > maxBytes && !exhausted) {
        exhausted = true;
        block('*', 'LIMIT');
        for (const each of open) {
          each.destroy();
        }
      }
    });
  };

  /** Why a target is refused before dialling; DNS answers are checked when dialling. */
  const refusal = (target: Target): EgressBlockReason | null => {
    if (exhausted || log.connections >= maxConnections) {
      return 'LIMIT';
    }
    if (!options.isAllowedHost(target.host)) {
      return 'NOT_ALLOWED';
    }
    if (!allowPrivate && !WEB_PORTS.has(target.port)) {
      return 'PORT';
    }
    const overridden = options.connectOverrides?.[target.host] !== undefined;
    if (!overridden && !allowPrivate && isIpLiteral(target.host) && isBlockedAddress(target.host)) {
      return 'PRIVATE_ADDRESS';
    }
    return null;
  };

  /** Opens the upstream socket: overrides, then IP literals as written, else the guarded lookup. */
  const dial = (target: Target): Promise<Socket> => {
    const override = options.connectOverrides?.[target.host];
    const socket = override
      ? connect({ host: override.host, port: override.port })
      : isIpLiteral(target.host)
        ? connect({ host: bare(target.host), port: target.port })
        : connect({ host: target.host, port: target.port, lookup: guardedLookup });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`Connecting to ${target.host} timed out`));
      }, CONNECT_TIMEOUT_MS);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  };

  const server = createServer();

  server.on('connect', (req: IncomingMessage, client: Duplex, head: Buffer) => {
    const label = req.url ?? '';
    client.on('error', () => client.destroy());
    const answer = (status: string) => client.end(`HTTP/1.1 ${status}\r\n\r\n`);
    const target = parseAuthority(label);
    if (!target) {
      block(label, 'BAD_REQUEST');
      answer('400 Bad Request');
      return;
    }
    const reason = refusal(target);
    if (reason) {
      block(label, reason);
      answer('403 Forbidden');
      return;
    }
    log.connections += 1;
    dial(target).then(
      (upstream) => {
        if (client.destroyed) {
          upstream.destroy();
          return;
        }
        hold(client);
        hold(upstream);
        upstream.setTimeout(idleTimeoutMs, () => upstream.destroy());
        // A normal end flows through the pipes (buffered bytes still reach the browser). Any other
        // end of the upstream (idle timeout, error) closes the browser's side too: a tunnel left
        // open without an upstream swallows the browser's next request, which then waits forever.
        upstream.on('error', () => client.destroy());
        upstream.on('close', () => {
          if (!upstream.readableEnded) {
            client.destroy();
          }
        });
        client.on('close', () => upstream.destroy());
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) {
          upstream.write(head);
        }
        upstream.pipe(client);
        client.pipe(upstream);
      },
      (error: unknown) => {
        if (isPrivateAddressError(error)) {
          block(label, 'PRIVATE_ADDRESS');
          answer('403 Forbidden');
        } else {
          answer('502 Bad Gateway');
        }
      },
    );
  });

  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    const label = req.url ?? '';
    const fail = (status: number, reason: EgressBlockReason | null) => {
      if (reason) {
        block(label, reason);
      }
      res.writeHead(status, { connection: 'close' }).end();
    };
    let url: URL;
    try {
      url = new URL(label);
    } catch {
      fail(400, 'BAD_REQUEST');
      return;
    }
    if (url.protocol !== 'http:') {
      fail(400, 'BAD_REQUEST');
      return;
    }
    const target: Target = { host: url.hostname, port: Number(url.port || 80) };
    const reason = refusal(target);
    if (reason) {
      fail(403, reason);
      return;
    }
    log.connections += 1;
    const override = options.connectOverrides?.[target.host];
    const upstream = httpRequest({
      host: override?.host ?? bare(target.host),
      port: override?.port ?? target.port,
      method: req.method,
      path: `${url.pathname}${url.search}`,
      headers: { ...endToEnd(req.headers), host: url.host },
      ...(override || isIpLiteral(target.host) ? {} : { lookup: guardedLookup }),
      agent: false,
      timeout: IDLE_TIMEOUT_MS,
    });
    upstream.on('socket', (socket) => hold(socket));
    upstream.on('timeout', () => upstream.destroy(new Error('Upstream timed out')));
    upstream.on('response', (response) => {
      res.writeHead(response.statusCode ?? 502, endToEnd(response.headers));
      response.pipe(res);
    });
    upstream.on('error', (error) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const refused = isPrivateAddressError(error);
      fail(refused ? 403 : 502, refused ? 'PRIVATE_ADDRESS' : null);
    });
    req.pipe(upstream);
  });

  // WebSocket upgrades over plain HTTP and malformed requests are refused outright.
  server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    block(req.url ?? '', 'BAD_REQUEST');
    socket.destroy();
  });
  server.on('clientError', (_error, socket: Duplex) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    log,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of open) {
          socket.destroy();
        }
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

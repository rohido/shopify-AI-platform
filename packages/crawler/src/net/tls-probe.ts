import type { LookupFunction } from 'node:net';
import { connect, type DetailedPeerCertificate } from 'node:tls';
import { createGuardedLookup } from './guarded-lookup.js';
import { isBlockedAddress, isIpLiteral } from './ip-policy.js';

export interface TlsProbeResult {
  reachable: boolean;
  /** Chain valid and hostname matches. */
  authorized: boolean;
  authorizationError: string | null;
  protocol: string | null;
  validFrom: string | null;
  validTo: string | null;
  issuer: string | null;
  subjectAltNames: string[];
  error: string | null;
}

export interface TlsProbeOptions {
  port?: number;
  timeoutMs?: number;
  allowPrivateNetworks?: boolean;
  connectOverrides?: Readonly<Record<string, { host: string; port: number }>>;
  lookup?: LookupFunction;
}

const UNREACHABLE = (error: string): TlsProbeResult => ({
  reachable: false,
  authorized: false,
  authorizationError: null,
  protocol: null,
  validFrom: null,
  validTo: null,
  issuer: null,
  subjectAltNames: [],
  error,
});

function issuerName(cert: DetailedPeerCertificate): string | null {
  const issuer = cert.issuer as Record<string, string | string[] | undefined> | undefined;
  const name = issuer?.O ?? issuer?.CN;
  return Array.isArray(name) ? (name[0] ?? null) : (name ?? null);
}

/**
 * Opens a TLS connection without trusting it, to report certificate facts (validity, expiry,
 * issuer, protocol). Uses the same SSRF guard as the crawler.
 */
export function probeTls(hostname: string, options: TlsProbeOptions = {}): Promise<TlsProbeResult> {
  const override = options.connectOverrides?.[hostname];
  if (
    !override &&
    isIpLiteral(hostname) &&
    isBlockedAddress(hostname) &&
    !options.allowPrivateNetworks
  ) {
    return Promise.resolve(UNREACHABLE('PRIVATE_ADDRESS'));
  }
  return new Promise((resolve) => {
    const socket = connect({
      host: override?.host ?? hostname,
      port: override?.port ?? options.port ?? 443,
      servername: isIpLiteral(hostname) ? undefined : hostname,
      rejectUnauthorized: false,
      lookup: createGuardedLookup({
        allowPrivateNetworks: options.allowPrivateNetworks,
        lookup: options.lookup,
      }),
      timeout: options.timeoutMs ?? 10_000,
    });
    const finish = (result: TlsProbeResult) => {
      socket.destroy();
      resolve(result);
    };
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate(true);
      const altNames = (cert.subjectaltname ?? '')
        .split(',')
        .map((entry) => entry.trim().replace(/^DNS:/, ''))
        .filter(Boolean);
      finish({
        reachable: true,
        authorized: socket.authorized,
        authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
        protocol: socket.getProtocol(),
        validFrom: cert.valid_from ? new Date(cert.valid_from).toISOString() : null,
        validTo: cert.valid_to ? new Date(cert.valid_to).toISOString() : null,
        issuer: issuerName(cert),
        subjectAltNames: altNames,
        error: null,
      });
    });
    socket.once('timeout', () => finish(UNREACHABLE('ETIMEDOUT')));
    socket.once('error', (error: NodeJS.ErrnoException) =>
      finish(UNREACHABLE((error as { reason?: string }).reason ?? error.code ?? error.message)),
    );
  });
}

import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { isBlockedAddress } from './ip-policy.js';

/** Thrown (via the lookup callback) when a hostname resolves to a non-public address. */
export class PrivateAddressError extends Error {
  readonly reason = 'PRIVATE_ADDRESS' as const;

  constructor(hostname: string) {
    super(`${hostname} resolves to a non-public address`);
    this.name = 'PrivateAddressError';
  }
}

/**
 * DNS lookup used for every outbound connection. The address it returns is the one the socket
 * dials, so checking here is DNS-rebinding safe. Mixed public/private answers are refused.
 */
export function createGuardedLookup(options: {
  allowPrivateNetworks?: boolean | undefined;
  lookup?: LookupFunction | undefined;
}): LookupFunction {
  const baseLookup = options.lookup ?? (dnsLookup as LookupFunction);
  return (hostname, lookupOptions, callback) => {
    baseLookup(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
      if (error) {
        callback(error, '', 4);
        return;
      }
      const list = (Array.isArray(addresses) ? addresses : []) as LookupAddress[];
      const blocked = list.some((entry) => isBlockedAddress(entry.address));
      if (list.length === 0 || (blocked && !options.allowPrivateNetworks)) {
        callback(new PrivateAddressError(hostname), '', 4);
        return;
      }
      if (lookupOptions.all) {
        (callback as (err: null, addresses: LookupAddress[]) => void)(null, list);
      } else {
        const first = list[0] as LookupAddress;
        callback(null, first.address, first.family);
      }
    });
  };
}

import { BlockList, isIP } from 'node:net';

/**
 * Address ranges the crawler must never connect to: loopback, private, link-local (incl. cloud
 * metadata 169.254.169.254 / ECS 169.254.170.2), CGNAT, multicast, reserved, documentation, and
 * IPv6 equivalents including NAT64/6to4/Teredo, which can embed a private IPv4 address.
 */
const IPV4_BLOCKED: readonly [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

const IPV6_BLOCKED: readonly [string, number][] = [
  ['::', 96], // unspecified, loopback, IPv4-compatible
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
];

const blockList = new BlockList();
for (const [address, prefix] of IPV4_BLOCKED) {
  blockList.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of IPV6_BLOCKED) {
  blockList.addSubnet(address, prefix, 'ipv6');
}

/** IPv4-mapped IPv6 (`::ffff:127.0.0.1`, `::ffff:7f00:1`) is checked as the IPv4 it maps to. */
function unmapIpv4(address: string): string | null {
  const lower = address.toLowerCase();
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dotted?.[1]) {
    return dotted[1];
  }
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex?.[1] && hex[2]) {
    const high = Number.parseInt(hex[1], 16);
    const low = Number.parseInt(hex[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return null;
}

/** True when `address` is not a routable public IP. Non-IP input is treated as blocked. */
export function isBlockedAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '');
  const mapped = unmapIpv4(bare);
  if (mapped) {
    return blockList.check(mapped, 'ipv4');
  }
  const family = isIP(bare);
  if (family === 4) {
    return blockList.check(bare, 'ipv4');
  }
  if (family === 6) {
    return blockList.check(bare, 'ipv6');
  }
  return true;
}

export function isIpLiteral(hostname: string): boolean {
  return isIP(hostname.replace(/^\[|\]$/g, '')) !== 0;
}

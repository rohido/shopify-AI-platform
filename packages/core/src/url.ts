/**
 * Project website URL rules. This is the first line of defence (input validation);
 * the crawler re-validates every resolved IP at connect time (SSRF guard, Phase 1).
 */

export const URL_ERROR_CODES = [
  'INVALID_URL',
  'UNSUPPORTED_PROTOCOL',
  'CREDENTIALS_NOT_ALLOWED',
  'IP_ADDRESS_NOT_ALLOWED',
  'LOCAL_HOST_NOT_ALLOWED',
  'PORT_NOT_ALLOWED',
] as const;
export type UrlErrorCode = (typeof URL_ERROR_CODES)[number];

const URL_ERROR_MESSAGES: Record<UrlErrorCode, string> = {
  INVALID_URL: 'Enter a valid website address, for example https://shop.example.com',
  UNSUPPORTED_PROTOCOL: 'Only http and https websites can be audited',
  CREDENTIALS_NOT_ALLOWED: 'Remove the username/password from the address',
  IP_ADDRESS_NOT_ALLOWED: 'Use the store domain name instead of an IP address',
  LOCAL_HOST_NOT_ALLOWED: 'Local and internal hostnames cannot be audited',
  PORT_NOT_ALLOWED: 'Custom ports are not supported; use the public store address',
};

export class WebsiteUrlError extends Error {
  readonly code: UrlErrorCode;

  constructor(code: UrlErrorCode) {
    super(URL_ERROR_MESSAGES[code]);
    this.name = 'WebsiteUrlError';
    this.code = code;
  }
}

export interface NormalizedWebsiteUrl {
  /** Canonical origin, e.g. `https://shop.example.com` (paths are dropped: we audit the whole store). */
  url: string;
  /** Lower-case hostname without trailing dot. */
  hostname: string;
  /** Hostname without a leading `www.`; used to match Shopify domains and DNS verification. */
  domain: string;
}

const LOCAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.lan',
  '.test',
  '.invalid',
];
const IPV4_LIKE = /^[0-9.]+$/;
const HEX_OR_OCTAL_IP_PART = /^(0x[0-9a-f]+|0[0-7]+|\d+)$/i;
const VALID_HOSTNAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:xn--[a-z0-9-]{1,59}|[a-z]{2,63})$/;

export function normalizeWebsiteUrl(input: string): NormalizedWebsiteUrl {
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) {
    throw new WebsiteUrlError('INVALID_URL');
  }

  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
  } catch {
    throw new WebsiteUrlError('INVALID_URL');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new WebsiteUrlError('UNSUPPORTED_PROTOCOL');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new WebsiteUrlError('CREDENTIALS_NOT_ALLOWED');
  }
  if (parsed.port !== '') {
    throw new WebsiteUrlError('PORT_NOT_ALLOWED');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (hostname.startsWith('[') || hostname.includes(':')) {
    throw new WebsiteUrlError('IP_ADDRESS_NOT_ALLOWED');
  }
  if (
    IPV4_LIKE.test(hostname) ||
    hostname.split('.').every((part) => HEX_OR_OCTAL_IP_PART.test(part))
  ) {
    throw new WebsiteUrlError('IP_ADDRESS_NOT_ALLOWED');
  }
  if (hostname === 'localhost' || LOCAL_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    throw new WebsiteUrlError('LOCAL_HOST_NOT_ALLOWED');
  }
  if (!VALID_HOSTNAME.test(hostname)) {
    throw new WebsiteUrlError('INVALID_URL');
  }

  return {
    url: `${parsed.protocol}//${hostname}`,
    hostname,
    domain: hostname.startsWith('www.') ? hostname.slice(4) : hostname,
  };
}

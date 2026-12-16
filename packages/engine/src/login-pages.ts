import { documents, documentUrl } from './rules/helpers.js';
import type { CrawlAuditInput } from './types.js';

/**
 * Login pages (P11-05, D-061): the crawl's own links point at them, the STANDARD scan level reads
 * each once like a visitor would — a plain GET, nothing added to the address — and the rules judge
 * the response headers. No input is ever sent to the site.
 */

/** Response headers that say whether other sites may read a response (CORS). */
export const CORS_HEADERS = [
  'access-control-allow-credentials',
  'access-control-allow-origin',
] as const;

/** Response headers that announce a rate limit (IETF RateLimit fields and common variants). */
export const RATE_LIMIT_HEADERS = [
  'ratelimit',
  'ratelimit-policy',
  'retry-after',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
] as const;

/** Everything the login checks read from a login page's response. */
export const LOGIN_PAGE_HEADERS = [
  'content-security-policy',
  'x-frame-options',
  ...CORS_HEADERS,
  ...RATE_LIMIT_HEADERS,
] as const;

/** One login address as the probe found it. */
export interface LoginPage {
  /** The address the site's links point at (query and fragment dropped). */
  url: string;
  /** Where its content came from after redirects on the site's own hosts. */
  finalUrl: string;
  status: number;
  /** `LOGIN_PAGE_HEADERS` that were sent, lower-case names. */
  headers: Record<string, string>;
  /** The page has a password field: it really is a login form. */
  passwordField: boolean;
  /** The host a redirect handed the login to, when not one of the site's own (e.g. an identity provider). */
  offSite: string | null;
}

/** What the login probe of one audit read. */
export interface LoginScan {
  /** Every likely login address the crawl links to, best first; the probe reads the first few. */
  candidates: string[];
  /** The candidates that answered. */
  pages: LoginPage[];
  /** Candidates whose request failed (network, timeout): they can't vouch for anything. */
  unreachable: string[];
}

/** Candidates the probe didn't get an answer from (over the limit, failed, stopped by a 429). */
export const unanswered = (scan: LoginScan): number => scan.candidates.length - scan.pages.length;

/** Paths of login forms across platforms and frameworks. */
const LOGIN_PATH = /\/(?:log-?in|sign-?in|(?:wp-)?login\.php|session\/new|users?\/sign_in)\/?$/i;
/** Link text of a login entry point, in English ("Log in", "Sign in", "Login / Register"). */
const LOGIN_TEXT = /^\s*(?:log ?in|sign ?in)\b/i;

/** A login form shows a password field; markup in any letter case, quotes optional. */
const PASSWORD_FIELD = /<input\b[^>]{0,1000}\btype\s*=\s*["']?password(?:["'\s/>])/i;

export function hasPasswordField(html: string): boolean {
  return PASSWORD_FIELD.test(html);
}

/** The address without query and fragment, when it is on one of the site's hosts. */
function plainAddress(url: string, siteHosts: ReadonlySet<string>): string | null {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || !siteHosts.has(parsed.hostname)) {
      return null;
    }
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

/**
 * Likely login addresses, best first: crawled pages with a login path, then link targets with a
 * login path, then links labelled "Log in"/"Sign in".
 */
export function loginPageCandidates(input: CrawlAuditInput): string[] {
  const siteHosts = new Set(input.siteHosts);
  const found = new Set<string>();
  const add = (url: string, wanted: (address: string) => boolean) => {
    const address = plainAddress(url, siteHosts);
    if (address && wanted(address)) {
      found.add(address);
    }
  };
  const loginPath = (address: string) => LOGIN_PATH.test(new URL(address).pathname);
  const docs = documents(input);
  for (const page of docs) {
    add(documentUrl(page), loginPath);
  }
  const links = docs.flatMap((page) => page.links).filter((link) => link.internal);
  for (const link of links) {
    add(link.href, loginPath);
  }
  for (const link of links) {
    add(link.href, () => LOGIN_TEXT.test(link.text ?? ''));
  }
  return [...found];
}

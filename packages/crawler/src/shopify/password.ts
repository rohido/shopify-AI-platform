import type { CookieJar } from '../net/cookie-jar.js';
import type { FetchResult, SafeFetcher } from '../net/safe-fetch.js';

/** Within one tag, so not far apart: a search without an end takes hours over a page made for that. */
const PASSWORD_FORM =
  /name=["']form_type["'][^>]{0,500}value=["']storefront_password["']|value=["']storefront_password["'][^>]{0,500}name=["']form_type["']/i;

/** A Shopify storefront password page (the store is closed to the public). */
export function isPasswordPage(result: FetchResult): boolean {
  if (new URL(result.url).pathname.replace(/\/+$/, '') === '/password') {
    return true;
  }
  const html = result.body?.toString('utf8') ?? '';
  return PASSWORD_FORM.test(html) || /class=["'][^"']*\btemplate-password\b/i.test(html);
}

export type StorefrontLoginResult = 'OK' | 'INVALID_PASSWORD' | 'NOT_PROTECTED';

/**
 * The store answered with a throttle or server error instead of a page, so whether it is
 * protected (or unlocked) can't be told — not the same as "not protected".
 */
export class StorefrontUnavailableError extends Error {
  constructor(readonly status: number) {
    super(`The store answered HTTP ${status} while checking its storefront password`);
    this.name = 'StorefrontUnavailableError';
  }
}

function assertAnswered(result: FetchResult): FetchResult {
  if (result.status === 429 || result.status >= 500) {
    throw new StorefrontUnavailableError(result.status);
  }
  return result;
}

/**
 * Unlocks a password-protected storefront. Shopify accepts the password form and sets the
 * `storefront_digest` cookie, which the jar then sends with every crawl request.
 */
export async function unlockStorefront(
  fetcher: SafeFetcher,
  origin: string,
  password: string,
  cookieJar: CookieJar,
): Promise<StorefrontLoginResult> {
  const home = assertAnswered(await fetcher.fetch(new URL('/', origin).href, { cookieJar }));
  if (!isPasswordPage(home)) {
    return 'NOT_PROTECTED';
  }
  const form = new URLSearchParams({
    form_type: 'storefront_password',
    utf8: '✓',
    password,
  });
  await fetcher.fetch(new URL('/password', origin).href, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    cookieJar,
    followRedirects: false,
    readBody: false,
  });
  const check = assertAnswered(await fetcher.fetch(new URL('/', origin).href, { cookieJar }));
  return isPasswordPage(check) ? 'INVALID_PASSWORD' : 'OK';
}

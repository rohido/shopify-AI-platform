import type { CookieJar } from '../net/cookie-jar.js';
import type { FetchResult, SafeFetcher } from '../net/safe-fetch.js';

const PASSWORD_FORM =
  /name=["']form_type["'][^>]*value=["']storefront_password["']|value=["']storefront_password["'][^>]*name=["']form_type["']/i;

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
 * Unlocks a password-protected storefront. Shopify accepts the password form and sets the
 * `storefront_digest` cookie, which the jar then sends with every crawl request.
 */
export async function unlockStorefront(
  fetcher: SafeFetcher,
  origin: string,
  password: string,
  cookieJar: CookieJar,
): Promise<StorefrontLoginResult> {
  const home = await fetcher.fetch(new URL('/', origin).href, { cookieJar });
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
  const check = await fetcher.fetch(new URL('/', origin).href, { cookieJar });
  return isPasswordPage(check) ? 'INVALID_PASSWORD' : 'OK';
}

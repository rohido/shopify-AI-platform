/**
 * Minimal per-host cookie jar: enough to keep Shopify's `storefront_digest` (password-protected
 * stores) and session cookies across a crawl. Cookies are host-scoped; Domain/Path attributes are
 * intentionally ignored because a crawl only ever talks to one site.
 */
export class CookieJar {
  private readonly cookies = new Map<string, Map<string, string>>();

  /** Stores cookies from Set-Cookie headers received for `url`. */
  store(url: string, setCookieHeaders: readonly string[]): void {
    const host = new URL(url).hostname;
    let jar = this.cookies.get(host);
    for (const header of setCookieHeaders) {
      const [pair, ...attributes] = header.split(';');
      const separator = pair?.indexOf('=') ?? -1;
      if (!pair || separator <= 0) {
        continue;
      }
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      jar ??= new Map();
      this.cookies.set(host, jar);
      if (isExpired(attributes) || value === '') {
        jar.delete(name);
      } else {
        jar.set(name, value);
      }
    }
  }

  /** Cookie header value for a request to `url`, or undefined when there's nothing to send. */
  header(url: string): string | undefined {
    const jar = this.cookies.get(new URL(url).hostname);
    if (!jar || jar.size === 0) {
      return undefined;
    }
    return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  has(url: string, name: string): boolean {
    return this.cookies.get(new URL(url).hostname)?.has(name) ?? false;
  }
}

function isExpired(attributes: readonly string[]): boolean {
  for (const attribute of attributes) {
    const [rawKey, ...rest] = attribute.split('=');
    const key = rawKey?.trim().toLowerCase();
    const value = rest.join('=').trim();
    if (key === 'max-age' && Number(value) <= 0) {
      return true;
    }
    if (key === 'expires') {
      const time = Date.parse(value);
      if (!Number.isNaN(time) && time <= Date.now()) {
        return true;
      }
    }
  }
  return false;
}

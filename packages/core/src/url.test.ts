import { describe, expect, it } from 'vitest';
import { normalizeWebsiteUrl, type UrlErrorCode, WebsiteUrlError } from './url.js';

function errorCodeOf(input: string): UrlErrorCode | undefined {
  try {
    normalizeWebsiteUrl(input);
    return undefined;
  } catch (error) {
    return error instanceof WebsiteUrlError ? error.code : undefined;
  }
}

describe('normalizeWebsiteUrl', () => {
  it.each([
    ['shop.example.com', 'https://shop.example.com', 'shop.example.com'],
    [
      '  HTTPS://WWW.Example.COM/collections/all?x=1#top ',
      'https://www.example.com',
      'example.com',
    ],
    ['http://example.co.uk/', 'http://example.co.uk', 'example.co.uk'],
    ['my-store.myshopify.com', 'https://my-store.myshopify.com', 'my-store.myshopify.com'],
    ['bücher.de', 'https://xn--bcher-kva.de', 'xn--bcher-kva.de'],
    ['example.com.', 'https://example.com', 'example.com'],
  ])('normalizes %s', (input, url, domain) => {
    const result = normalizeWebsiteUrl(input);
    expect(result.url).toBe(url);
    expect(result.domain).toBe(domain);
  });

  it.each<[string, UrlErrorCode]>([
    ['', 'INVALID_URL'],
    ['not a url', 'INVALID_URL'],
    ['example', 'INVALID_URL'],
    ['ftp://example.com', 'UNSUPPORTED_PROTOCOL'],
    ['javascript:alert(1)', 'UNSUPPORTED_PROTOCOL'],
    ['https://user:pass@example.com', 'CREDENTIALS_NOT_ALLOWED'],
    ['https://example.com:8443', 'PORT_NOT_ALLOWED'],
    ['http://127.0.0.1', 'IP_ADDRESS_NOT_ALLOWED'],
    ['http://10.0.0.1', 'IP_ADDRESS_NOT_ALLOWED'],
    ['http://2130706433', 'IP_ADDRESS_NOT_ALLOWED'],
    ['http://0x7f.1', 'IP_ADDRESS_NOT_ALLOWED'],
    ['http://[::1]', 'IP_ADDRESS_NOT_ALLOWED'],
    ['http://169.254.169.254', 'IP_ADDRESS_NOT_ALLOWED'],
    ['http://localhost', 'LOCAL_HOST_NOT_ALLOWED'],
    ['http://api.localhost', 'LOCAL_HOST_NOT_ALLOWED'],
    ['http://printer.local', 'LOCAL_HOST_NOT_ALLOWED'],
    ['http://metadata.google.internal', 'LOCAL_HOST_NOT_ALLOWED'],
  ])('rejects %s with %s', (input, code) => {
    expect(errorCodeOf(input)).toBe(code);
  });
});

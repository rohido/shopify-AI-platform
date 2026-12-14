import { describe, expect, it } from 'vitest';
import { parseDomainList, profileOf, registrableDomain, suspicionOf } from '../src/index.js';

describe('third-party domains', () => {
  it('knows common vendors by their domains and subdomains', () => {
    expect(profileOf('www.googletagmanager.com')).toEqual({
      vendor: 'Google Tag Manager',
      category: 'TAG_MANAGER',
    });
    expect(profileOf('static.klaviyo.com')).toEqual({ vendor: 'Klaviyo', category: 'MARKETING' });
    expect(profileOf('cdn.shopify.com')).toEqual({ vendor: 'Shopify', category: 'PLATFORM' });
    expect(profileOf('widgets.example.org')).toEqual({ vendor: null, category: 'UNKNOWN' });
  });

  it('finds the registered name under country domains', () => {
    expect(registrableDomain('cdn.shop.example.co.uk')).toBe('example.co.uk');
    expect(registrableDomain('a.b.example.com')).toBe('example.com');
  });

  it('calls a hijacked or blocklisted script domain critical', () => {
    expect(suspicionOf('cdn.polyfill.io', null)).toMatchObject({
      severity: 'CRITICAL',
      reasons: [expect.stringContaining('sold in 2024')],
    });
    const blocklist = new Set(['evil-cdn.example']);
    expect(suspicionOf('assets.evil-cdn.example', blocklist)?.severity).toBe('CRITICAL');
    expect(suspicionOf('cdn.bootcdn.net', null)?.reasons[0]).toContain('polyfill.io attack');
    expect(suspicionOf('assets.evil-cdn.example', null)).toBeNull();
  });

  it('warns about traits skimmers use', () => {
    const reasonOf = (host: string) => suspicionOf(host, null)?.reasons.join(' | ') ?? null;
    expect(reasonOf('203.0.113.7')).toContain('bare IP address');
    expect(reasonOf('xn--stripe-9ya.com')).toContain('internationalized name');
    expect(reasonOf('abc123.ngrok-free.app')).toContain('tunnel or dynamic-DNS');
    expect(reasonOf('www.googletagrnanager.com')).toContain(
      'a typo away from googletagmanager.com',
    );
    expect(reasonOf('stripe-js.com')).toContain('uses the name of Stripe');
    expect(reasonOf('cdn-jquery.net')).toContain('uses the name of jQuery');
    expect(reasonOf('google-analytics-cdn.com')).toContain('uses the name of Google Analytics');
  });

  it('leaves real vendors and innocent names alone', () => {
    for (const host of [
      'js.stripe.com',
      'www.paypalobjects.com',
      'code.jquery.com',
      'stripesandsprinkles.com',
      'boostcommerce.net',
      'widgets.example.org',
    ]) {
      expect(suspicionOf(host, null)).toBeNull();
    }
  });
});

describe('blocklist feeds', () => {
  it('reads hostnames and hosts-file lines, and nothing else', () => {
    expect([
      ...parseDomainList(
        '# Malicious domains\nBad.Example\n0.0.0.0 skimmer.example.net # since May\n127.0.0.1 localhost\n\nnot a host\nhttp://x/y\n',
      ),
    ]).toEqual(['bad.example', 'skimmer.example.net']);
  });
});

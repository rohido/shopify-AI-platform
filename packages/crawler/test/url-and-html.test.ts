import { describe, expect, it } from 'vitest';
import { classifyPage } from '../src/html/classify.js';
import { extractPage } from '../src/html/extract.js';
import { extractFragment } from '../src/html/fragment.js';
import {
  crawlKey,
  isInternalUrl,
  isSignInUrl,
  normalizeUrl,
  siteHostsFor,
} from '../src/url/normalize.js';

describe('normalizeUrl', () => {
  it.each([
    [
      'HTTPS://Shop.Example.com:443/Products/X?b=2&a=1#reviews',
      'https://shop.example.com/Products/X?a=1&b=2',
    ],
    [
      '/collections/all?utm_source=mail&page=2&fbclid=abc',
      'https://shop.example.com/collections/all?page=2',
    ],
    [
      'https://shop.example.com/search?q=hat&_pos=1&_sid=x&_ss=r',
      'https://shop.example.com/search?q=hat',
    ],
    ['http://shop.example.com:80/', 'http://shop.example.com/'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeUrl(input, 'https://shop.example.com/')).toBe(expected);
  });

  it('rejects non-http schemes', () => {
    expect(normalizeUrl('mailto:a@b.co')).toBeNull();
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeUrl('ftp://x.com/file')).toBeNull();
    expect(normalizeUrl('::::')).toBeNull();
  });

  it('collapses Shopify variant URLs into one crawl key', () => {
    expect(crawlKey('https://s.com/products/a?variant=1')).toBe('https://s.com/products/a');
    expect(crawlKey('https://s.com/search?q=a&variant=1')).toBe('https://s.com/search?q=a');
  });

  it('treats www and apex as the same site', () => {
    const hosts = siteHostsFor('https://www.shop.com/');
    expect(isInternalUrl('https://shop.com/a', hosts)).toBe(true);
    expect(isInternalUrl('https://cdn.shop.com/a', hosts)).toBe(false);
  });
});

const HTML = `<!doctype html><html lang="en-US"><head>
<title> Alpha  Tee </title><title>Second</title>
<meta name="description" content="Soft cotton tee">
<meta name="robots" content="noindex, follow">
<meta name="viewport" content="width=device-width">
<link rel="canonical" href="/products/alpha">
<link rel="alternate" hreflang="fr" href="/fr/products/alpha">
<meta property="og:type" content="product"><meta property="og:title" content="Alpha">
<script>var meta = {"page":{"pageType":"product","resourceType":"product","resourceId":7}}; Shopify.shop = "acme.myshopify.com"; Shopify.theme = {"name":"Dawn","id":1};</script>
<script type="application/ld+json">{"@type":"Product","name":"Alpha"}</script>
</head><body class="gradient template-product">
<header><nav><a href="/">Home</a></nav></header>
<main><h1>Alpha Tee</h1><h3>Details</h3><p>Soft cotton tee for everyday wear.</p>
<a href="/collections/tees" rel="nofollow">Tees</a><a href="https://ig.example/acme"><img src="/i.png" alt="Instagram"></a>
<img src="//cdn.shopify.com/a.jpg" width="800" height="800" loading="lazy"><img src="/b.jpg" alt="">
</main></body></html>`;

describe('isSignInUrl', () => {
  const origin = 'https://demo-store.com';
  it('spots the platform sign-in flow, nothing else', () => {
    expect(isSignInUrl(`${origin}/customer_authentication/redirect?locale=en`)).toBe(true);
    expect(isSignInUrl(`${origin}/customer_identity/login`)).toBe(true);
    expect(isSignInUrl(`${origin}/pages/customer_authentication`)).toBe(false);
    expect(isSignInUrl(`${origin}/products/authentication-kit`)).toBe(false);
    expect(isSignInUrl('not a url')).toBe(false);
  });
});

describe('extractPage', () => {
  const hosts = siteHostsFor('https://acme.com/');
  const page = extractPage(HTML, 'https://acme.com/products/alpha', hosts);

  it('reads head metadata', () => {
    expect(page.title).toBe('Alpha Tee');
    expect(page.titleCount).toBe(2);
    expect(page.metaDescription).toBe('Soft cotton tee');
    expect(page.metaRobots).toBe('noindex, follow');
    expect(page.canonicals).toEqual(['https://acme.com/products/alpha']);
    expect(page.hreflang).toEqual([{ lang: 'fr', href: 'https://acme.com/fr/products/alpha' }]);
    expect(page.htmlLang).toBe('en-US');
    expect(page.openGraph['og:type']).toBe('product');
  });

  it('reads headings, links and images', () => {
    expect(page.headings).toEqual([
      { level: 1, text: 'Alpha Tee' },
      { level: 3, text: 'Details' },
    ]);
    const tees = page.links.find((l) => l.href.endsWith('/collections/tees'));
    expect(tees).toMatchObject({ internal: true, nofollow: true, text: 'Tees' });
    const ig = page.links.find((l) => l.href.startsWith('https://ig.example'));
    expect(ig).toMatchObject({ internal: false, text: 'Instagram' });
    expect(page.images.map((i) => i.alt)).toEqual(['Instagram', null, '']);
    expect(page.images[1]).toMatchObject({ width: '800', height: '800', loading: 'lazy' });
  });

  it('reads JSON-LD and Shopify signals', () => {
    expect(page.jsonLd[0]?.parsed).toEqual({ '@type': 'Product', name: 'Alpha' });
    expect(page.shopify).toEqual({
      detected: true,
      pageType: 'product',
      resourceType: 'product',
      resourceId: '7',
      shopDomain: 'acme.myshopify.com',
      themeName: 'Dawn',
    });
    expect(page.wordCount).toBeGreaterThan(5);
  });
});

describe('classifyPage', () => {
  it('prefers Shopify analytics metadata', () => {
    const extract = extractPage(HTML, 'https://acme.com/x', siteHostsFor('https://acme.com'));
    expect(classifyPage('https://acme.com/x', extract)).toEqual({
      type: 'PRODUCT',
      source: 'SHOPIFY_ANALYTICS',
    });
  });

  it.each([
    ['/', 'HOME'],
    ['/products/a', 'PRODUCT'],
    ['/collections/sale/products/a', 'PRODUCT'],
    ['/collections', 'COLLECTION_LIST'],
    ['/collections/sale', 'COLLECTION'],
    ['/collections/sale/red', 'COLLECTION'],
    ['/blogs/news', 'BLOG'],
    ['/blogs/news/tagged/tips', 'BLOG'],
    ['/blogs/news/hello-world', 'ARTICLE'],
    ['/pages/about', 'PAGE'],
    ['/cart', 'CART'],
    ['/search', 'SEARCH'],
    ['/account/login', 'ACCOUNT'],
    ['/policies/refund-policy', 'POLICY'],
    ['/en-us/products/a', 'PRODUCT'],
    ['/fr', 'HOME'],
    ['/something/else', 'OTHER'],
  ])('classifies %s by URL as %s', (path, type) => {
    expect(classifyPage(`https://acme.com${path}`, null).type).toBe(type);
  });
});

describe('extractFragment', () => {
  it('reads text, headings, images and links from rich-text HTML', () => {
    const facts = extractFragment(
      '<h2>Care</h2><p>Wash cold.</p><p>Dry <b>flat</b>.<br>Iron low.</p>' +
        '<img src="/a.jpg"><img src="/b.png" alt=""><img alt="Label" src="/c.jpg">' +
        '<a href="/products/tee">Tee</a> <a href="#top">Top</a> <a href="mailto:a@b.co">Mail</a>' +
        '<script>var hidden = 1;</script><style>p{}</style>',
    );
    expect(facts.text).toBe('Care Wash cold. Dry flat. Iron low. Tee Top Mail');
    expect(facts.wordCount).toBe(10);
    expect(facts.headings).toEqual([{ level: 2, text: 'Care' }]);
    expect(facts.images).toEqual([
      { src: '/a.jpg', alt: null },
      { src: '/b.png', alt: '' },
      { src: '/c.jpg', alt: 'Label' },
    ]);
    expect(facts.links).toEqual([{ href: '/products/tee', text: 'Tee' }]);
  });

  it('treats empty or tag-only HTML as no content', () => {
    expect(extractFragment('').wordCount).toBe(0);
    expect(extractFragment('<p> </p><br>').wordCount).toBe(0);
  });
});

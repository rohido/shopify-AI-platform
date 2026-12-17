import { describe, expect, it } from 'vitest';
import { extractPage } from '../src/index.js';

/** Test data: a store on the reserved example.com domain. */
const SITE = 'https://shop.example.com';
const PAGE = `${SITE}/products/linen-shirt`;
const hosts = new Set([new URL(SITE).hostname]);
/** schema.org vocabulary base (a standard identifier). */
const SCHEMA_ORG = 'https://schema.org';
const CDN = 'https://cdn.example.com';
const ld = (value: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
const extract = (body: string) =>
  extractPage(`<html><head></head><body>${body}</body></html>`, PAGE, hosts).structuredData;

describe('structured data extraction (P7-01)', () => {
  it('reads a Shopify ProductGroup with per-variant offers, rating and reviews', () => {
    const data = extract(
      ld({
        '@context': SCHEMA_ORG,
        '@type': 'ProductGroup',
        name: 'Linen Shirt',
        image: [`${CDN}/a.jpg`, { '@type': 'ImageObject', url: '/b.jpg' }],
        description: 'Breathable linen.',
        brand: { '@type': 'Brand', name: 'Acme' },
        aggregateRating: { '@type': 'AggregateRating', ratingValue: 4.6, reviewCount: '12' },
        review: [{ '@type': 'Review' }, { '@type': 'Review' }],
        hasVariant: [
          {
            '@type': 'Product',
            sku: 'LS-S',
            gtin13: 4006381333931,
            offers: {
              '@type': 'Offer',
              price: '24.00',
              priceCurrency: 'USD',
              availability: `${SCHEMA_ORG}/InStock`,
              url: '/products/linen-shirt?variant=111',
            },
          },
          {
            '@type': 'Product',
            sku: 'LS-M',
            offers: {
              '@type': 'Offer',
              price: 26,
              priceCurrency: 'USD',
              availability: `${SCHEMA_ORG.replace('https:', 'http:')}/OutOfStock`,
            },
          },
        ],
      }),
    );
    expect(data.blocks).toEqual([{ source: 'JSON_LD', types: ['ProductGroup'], error: null }]);
    expect(data.products).toEqual([
      {
        source: 'JSON_LD',
        type: 'ProductGroup',
        name: 'Linen Shirt',
        imageCount: 2,
        hasDescription: true,
        sku: null,
        gtin: '4006381333931',
        brand: 'Acme',
        offers: [
          {
            price: '24.00',
            priceCurrency: 'USD',
            availability: 'InStock',
            url: `${PAGE}?variant=111`,
            sku: 'LS-S',
          },
          { price: '26', priceCurrency: 'USD', availability: 'OutOfStock', url: null, sku: 'LS-M' },
        ],
        priceRange: null,
        rating: {
          ratingValue: '4.6',
          ratingCount: null,
          reviewCount: '12',
          bestRating: null,
          worstRating: null,
        },
        reviews: 2,
      },
    ]);
  });

  it('finds the pictures of a ProductGroup with its variants, as Shopify prints them', () => {
    const group = (...images: (string | null)[]) =>
      extract(
        ld({
          '@context': SCHEMA_ORG,
          '@type': 'ProductGroup',
          name: 'Snowboard',
          hasVariant: images.map((image) => ({
            '@type': 'Product',
            ...(image ? { image } : {}),
            offers: { '@type': 'Offer', price: '10.00', priceCurrency: 'EUR' },
          })),
        }),
      ).products[0]?.imageCount;
    expect(group(`${CDN}/ice.jpg`, `${CDN}/dawn.jpg`)).toBe(2);
    // Each variant is a listing of its own, so one without a picture leaves the product incomplete.
    expect(group(`${CDN}/ice.jpg`, null)).toBe(0);
  });

  it('flattens @graph, reads breadcrumbs, organizations, articles and aggregate offers', () => {
    const data = extract(
      ld({
        '@context': SCHEMA_ORG,
        '@graph': [
          {
            '@type': 'Organization',
            name: 'Acme',
            url: '/',
            logo: { url: '/logo.png' },
            sameAs: [`${CDN}/profiles/acme`],
          },
          {
            '@type': 'WebPage',
            breadcrumb: {
              '@type': 'BreadcrumbList',
              itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'Home', item: '/' },
                {
                  '@type': 'ListItem',
                  position: 2,
                  item: { '@id': '/collections/shirts', name: 'Shirts' },
                },
                { '@type': 'ListItem', position: 3, name: 'Linen Shirt' },
              ],
            },
          },
          {
            '@type': ['Product'],
            name: 'Linen Shirt',
            offers: {
              '@type': 'AggregateOffer',
              lowPrice: '24.00',
              highPrice: '30.00',
              priceCurrency: 'USD',
            },
          },
          {
            '@type': 'BlogPosting',
            headline: 'Care guide',
            datePublished: '2026-11-01',
            author: [{ name: 'Ann' }],
          },
        ],
      }),
    );
    expect(data.blocks.map((block) => block.types)).toEqual([
      ['Organization'],
      ['WebPage'],
      ['Product'],
      ['BlogPosting'],
    ]);
    expect(data.organizations).toEqual([
      {
        source: 'JSON_LD',
        type: 'Organization',
        name: 'Acme',
        url: `${SITE}/`,
        logo: `${SITE}/logo.png`,
        sameAs: 1,
      },
    ]);
    expect(data.breadcrumbs[0]?.items).toEqual([
      { position: '1', name: 'Home', url: `${SITE}/` },
      { position: '2', name: 'Shirts', url: `${SITE}/collections/shirts` },
      { position: '3', name: 'Linen Shirt', url: null },
    ]);
    expect(data.products[0]).toMatchObject({
      offers: [],
      priceRange: { lowPrice: '24.00', highPrice: '30.00', priceCurrency: 'USD' },
    });
    expect(data.articles).toEqual([
      {
        source: 'JSON_LD',
        type: 'BlogPosting',
        headline: 'Care guide',
        imageCount: 0,
        datePublished: '2026-11-01',
        dateModified: null,
        author: 'Ann',
      },
    ]);
  });

  it('reads microdata items, including nested offers and ratings', () => {
    const data = extract(`
<div itemscope itemtype="${SCHEMA_ORG}/Product">
  <h1 itemprop="name">Wool Hat</h1>
  <img itemprop="image" src="/hat.jpg" alt="">
  <meta itemprop="sku" content="WH-1">
  <div itemprop="brand" itemscope itemtype="${SCHEMA_ORG}/Brand"><span itemprop="name">Acme</span></div>
  <div itemprop="offers" itemscope itemtype="${SCHEMA_ORG}/Offer">
    <span itemprop="price" content="19.99">$19.99</span>
    <meta itemprop="priceCurrency" content="EUR">
    <link itemprop="availability" href="${SCHEMA_ORG}/InStock">
  </div>
  <div itemprop="aggregateRating" itemscope itemtype="${SCHEMA_ORG}/AggregateRating">
    <span itemprop="ratingValue">4.2</span> from <span itemprop="ratingCount">8</span>
  </div>
</div>`);
    expect(data.blocks).toEqual([{ source: 'MICRODATA', types: ['Product'], error: null }]);
    expect(data.products[0]).toMatchObject({
      source: 'MICRODATA',
      name: 'Wool Hat',
      imageCount: 1,
      sku: 'WH-1',
      brand: 'Acme',
      offers: [{ price: '19.99', priceCurrency: 'EUR', availability: 'InStock', sku: 'WH-1' }],
      rating: { ratingValue: '4.2', ratingCount: '8' },
    });
  });

  it('records JSON-LD that does not parse and ignores unrelated types', () => {
    const data = extract(
      `<script type="application/ld+json">{ "@type": "Product", </script>${ld({ '@type': 'WebSite', name: 'Acme' })}`,
    );
    expect(data.blocks).toEqual([
      { source: 'JSON_LD', types: [], error: expect.any(String) },
      { source: 'JSON_LD', types: ['WebSite'], error: null },
    ]);
    expect(data.products).toEqual([]);
    expect(extract('<p>No markup</p>')).toEqual({
      blocks: [],
      products: [],
      breadcrumbs: [],
      articles: [],
      organizations: [],
    });
  });
});

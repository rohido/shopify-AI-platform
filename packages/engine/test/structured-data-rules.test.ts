import type { StructuredData, StructuredOffer, StructuredProduct } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { runRules, SEO_RULES, type StoreOfferIndex, seoFacts } from '../src/index.js';
import * as S from '../src/rules/seo/structured-data-rules.js';
import { input, ORIGIN, page, run } from './builders.js';

/** Test data: the store's admin and an unrelated site (reserved example domains). */
const ADMIN = 'https://admin.example.com/store/demo';
const OFFSITE = 'https://other.example';

function data(overrides: Partial<StructuredData> = {}): StructuredData {
  return {
    blocks: [],
    products: [],
    breadcrumbs: [],
    articles: [],
    organizations: [],
    ...overrides,
  };
}

function offer(overrides: Partial<StructuredOffer> = {}): StructuredOffer {
  return {
    price: '24.00',
    priceCurrency: 'USD',
    availability: 'InStock',
    url: `${ORIGIN}/products/tee?variant=111`,
    sku: 'TEE-S',
    ...overrides,
  };
}

function product(overrides: Partial<StructuredProduct> = {}): StructuredProduct {
  return {
    source: 'JSON_LD',
    type: 'Product',
    name: 'Organic Cotton T-Shirt',
    imageCount: 2,
    hasDescription: true,
    sku: 'TEE',
    gtin: null,
    brand: 'Demo Co',
    offers: [offer()],
    priceRange: null,
    rating: null,
    reviews: 0,
    ...overrides,
  };
}

const productPage = (structured: StructuredData, path = '/products/tee') =>
  page(path, {}, { structuredData: structured });

const STORE: StoreOfferIndex = {
  currency: 'USD',
  products: [
    {
      externalId: 'gid://shopify/Product/1',
      handle: 'tee',
      title: 'Organic Cotton T-Shirt',
      adminUrl: `${ADMIN}/products/1`,
      variants: [
        {
          externalId: 'gid://shopify/ProductVariant/111',
          storefrontId: '111',
          title: 'Small',
          sku: 'TEE-S',
          price: '24.00',
          inventoryTracked: true,
          inventoryPolicy: 'DENY',
          inventoryQuantity: 0,
        },
        {
          externalId: 'gid://shopify/ProductVariant/222',
          storefrontId: '222',
          title: 'Medium',
          sku: 'TEE-M',
          price: '26.00',
          inventoryTracked: false,
          inventoryPolicy: 'DENY',
          inventoryQuantity: null,
        },
      ],
    },
  ],
};

const healthy = () =>
  input({
    pages: [
      page(
        '/',
        { pageType: 'HOME', depth: 0 },
        {
          structuredData: data({
            organizations: [
              {
                source: 'JSON_LD',
                type: 'Organization',
                name: 'Demo',
                url: `${ORIGIN}/`,
                logo: null,
                sameAs: 2,
              },
            ],
          }),
        },
      ),
      productPage(
        data({
          products: [
            product({
              offers: [
                offer({ availability: 'OutOfStock' }),
                offer({ price: '26.00', sku: 'TEE-M', url: `${ORIGIN}/products/tee?variant=222` }),
              ],
              rating: {
                ratingValue: '4.5',
                ratingCount: null,
                reviewCount: '10',
                bestRating: null,
                worstRating: null,
              },
              reviews: 2,
            }),
          ],
          breadcrumbs: [
            {
              source: 'JSON_LD',
              items: [
                { position: '1', name: 'Home', url: `${ORIGIN}/` },
                { position: '2', name: 'Tee', url: null },
              ],
            },
          ],
        }),
      ),
      page(
        '/blogs/news/care',
        { pageType: 'ARTICLE' },
        {
          structuredData: data({
            articles: [
              {
                source: 'JSON_LD',
                type: 'BlogPosting',
                headline: 'Care guide',
                imageCount: 1,
                datePublished: '2026-11-01',
                dateModified: null,
                author: 'Ann',
              },
            ],
          }),
        },
      ),
    ],
    store: STORE,
  });

const STRUCTURED_RULES = SEO_RULES.filter((rule) => rule.id.startsWith('seo.schema.'));

describe('structured data rules (P7-01)', () => {
  it('pass complete markup that matches the store admin', () => {
    const result = runRules(STRUCTURED_RULES, healthy());
    expect(STRUCTURED_RULES).toHaveLength(11);
    expect(result.findings.map((item) => item.rule.id)).toEqual([]);
    expect(result.executions.every((execution) => execution.status !== 'ERRORED')).toBe(true);
    const executed = result.executions
      .filter((execution) => execution.status === 'EXECUTED')
      .map((execution) => execution.rule.id);
    expect(executed).toEqual(
      expect.arrayContaining([
        'seo.schema.price_mismatch',
        'seo.schema.availability_mismatch',
        'seo.schema.rating_invalid',
        'seo.schema.breadcrumb_invalid',
        'seo.schema.organization_missing',
        'seo.schema.article_incomplete',
      ]),
    );
  });

  it('summarize coverage for the SEO dashboard', () => {
    const healthyInput = healthy();
    const first = healthyInput.pages[0];
    if (first?.meta?.structuredData) {
      first.meta.structuredData.blocks = [
        { source: 'JSON_LD', types: ['Organization'], error: null },
      ];
    }
    const second = healthyInput.pages[1];
    if (second?.meta?.structuredData) {
      second.meta.structuredData.blocks = [
        { source: 'JSON_LD', types: ['Product'], error: null },
        { source: 'JSON_LD', types: [], error: 'Unexpected token' },
      ];
    }
    expect(seoFacts(healthyInput, 0).structuredData).toEqual({
      pagesWithData: 2,
      invalidBlocks: 1,
      types: [
        { type: 'Organization', pages: 1 },
        { type: 'Product', pages: 1 },
      ],
      productPages: 1,
      productPagesWithSchema: 1,
      templates: [
        { pageType: 'ARTICLE', pages: 1, withData: 0, types: [] },
        { pageType: 'HOME', pages: 1, withData: 1, types: ['Organization'] },
        { pageType: 'PRODUCT', pages: 1, withData: 1, types: ['Product'] },
      ],
      storeCrossCheck: true,
    });
    expect(seoFacts(input(), 0).structuredData).toBeUndefined();
  });

  it('judge only pages captured with structured data that are indexed as themselves', () => {
    const old = page('/products/old');
    const variant = page(
      '/products/tee?variant=2',
      {},
      {
        structuredData: data(),
        canonicals: [`${ORIGIN}/products/tee`],
      },
    );
    expect(run(S.schemaProductMissing, input({ pages: [old, variant] })).execution.applicable).toBe(
      0,
    );
    const missing = run(S.schemaProductMissing, input({ pages: [productPage(data())] }));
    expect(missing.findings).toHaveLength(1);
  });

  it('flag JSON-LD that does not parse', () => {
    const broken = productPage(
      data({
        blocks: [
          { source: 'JSON_LD', types: ['Product'], error: null },
          { source: 'JSON_LD', types: [], error: "Expected ',' or '}' after property value" },
        ],
      }),
    );
    expect(run(S.schemaInvalidJson, input({ pages: [broken] })).findings[0]).toMatchObject({
      detail: '1 of 2 JSON-LD blocks',
    });
  });

  it('separate required from recommended product properties', () => {
    const sparse = productPage(
      data({
        products: [
          product({
            name: null,
            imageCount: 0,
            brand: null,
            sku: null,
            offers: [offer({ price: null, sku: null, availability: null })],
          }),
          product({
            offers: [],
            priceRange: { lowPrice: '10.00', highPrice: '20.00', priceCurrency: null },
          }),
        ],
      }),
    );
    const data_ = input({ pages: [sparse] });
    expect(run(S.schemaProductIncomplete, data_).findings[0]?.evidence[1]).toMatchObject({
      items: [
        'Product 1: missing name, image, offers.price',
        'Organic Cotton T-Shirt: missing offers.priceCurrency',
      ],
    });
    expect(run(S.schemaProductRecommended, data_).findings[0]?.evidence[1]).toMatchObject({
      items: ['Product 1: no availability, brand, sku or gtin'],
    });
  });

  it('flag malformed prices, currencies, availability and ranges', () => {
    const bad = productPage(
      data({
        products: [
          product({
            offers: [
              offer({ price: '$24.00' }),
              offer({
                price: '1.299,00',
                priceCurrency: 'usd',
                availability: 'Available',
                sku: null,
              }),
            ],
            priceRange: { lowPrice: '30.00', highPrice: '20.00', priceCurrency: 'USD' },
          }),
        ],
      }),
    );
    expect(
      run(S.schemaOfferInvalid, input({ pages: [bad] })).findings[0]?.evidence[1],
    ).toMatchObject({
      items: [
        'Organic Cotton T-Shirt · Offer 1 (TEE-S): price “$24.00” is not a plain number',
        'Organic Cotton T-Shirt · Offer 2: price “1.299,00” is not a plain number',
        'Organic Cotton T-Shirt · Offer 2: currency “usd” is not an ISO 4217 code',
        'Organic Cotton T-Shirt · Offer 2: availability “Available” is not a schema.org value',
        'Organic Cotton T-Shirt: lowPrice 30.00 is above highPrice 20.00',
      ],
    });
  });

  it('check ratings against their scale and counts', () => {
    const rating = (
      ratingValue: string,
      extra: Partial<NonNullable<StructuredProduct['rating']>> = {},
    ) => ({
      ratingValue,
      ratingCount: null,
      reviewCount: '3',
      bestRating: null,
      worstRating: null,
      ...extra,
    });
    const items = (rule: typeof S.schemaRatingInvalid, value: StructuredProduct) =>
      (
        run(rule, input({ pages: [productPage(data({ products: [value] }))] })).findings[0]
          ?.evidence[1] as { items: string[] } | undefined
      )?.items ?? [];
    expect(items(S.schemaRatingInvalid, product({ rating: rating('6') }))).toEqual([
      'Organic Cotton T-Shirt: rating 6 is outside 1–5',
    ]);
    expect(
      items(S.schemaRatingInvalid, product({ rating: rating('8', { bestRating: '10' }) })),
    ).toEqual([]);
    expect(
      items(S.schemaRatingInvalid, product({ rating: rating('4', { reviewCount: '0' }) })),
    ).toEqual(['Organic Cotton T-Shirt: no positive ratingCount or reviewCount']);
    expect(items(S.schemaRatingInvalid, product({ rating: rating('4'), reviews: 5 }))).toEqual([
      'Organic Cotton T-Shirt: reviewCount 3 is lower than the 5 reviews in the markup',
    ]);
  });

  it('check breadcrumb positions, URLs and their status', () => {
    const missingPage = page('/collections/gone', { status: 404, pageType: 'COLLECTION' });
    const crumbs = productPage(
      data({
        breadcrumbs: [
          {
            source: 'JSON_LD',
            items: [
              { position: '1', name: 'Home', url: `${ORIGIN}/` },
              { position: '3', name: 'Shirts', url: null },
              { position: '3', name: 'Gone', url: `${ORIGIN}/collections/gone` },
              { position: '4', name: 'Elsewhere', url: `${OFFSITE}/x` },
              { position: '5', name: 'Tee', url: null },
            ],
          },
        ],
      }),
    );
    expect(
      run(S.schemaBreadcrumbInvalid, input({ pages: [crumbs, missingPage] })).findings[0]
        ?.evidence[1],
    ).toMatchObject({
      items: [
        'Step 2 “Shirts”: position 3, expected 2',
        'Step 2 “Shirts”: no URL',
        `Step 3 “Gone”: ${ORIGIN}/collections/gone returns HTTP 404`,
        `Step 4 “Elsewhere”: ${OFFSITE}/x is not on this site`,
      ],
    });
  });

  it('recommend Organization markup when no page has it', () => {
    const home = page('/', { pageType: 'HOME', depth: 0 }, { structuredData: data() });
    expect(run(S.schemaOrganizationMissing, input({ pages: [home] })).findings).toHaveLength(1);
    expect(run(S.schemaOrganizationMissing, healthy()).findings).toEqual([]);
    expect(
      run(S.schemaOrganizationMissing, input({ pages: [productPage(data())] })).execution
        .applicable,
    ).toBe(0);
  });

  it('recommend complete Article markup on article pages', () => {
    const bare = page('/blogs/news/a', { pageType: 'ARTICLE' }, { structuredData: data() });
    const partial = page(
      '/blogs/news/b',
      { pageType: 'ARTICLE' },
      {
        structuredData: data({
          articles: [
            {
              source: 'MICRODATA',
              type: 'Article',
              headline: 'B',
              imageCount: 0,
              datePublished: null,
              dateModified: null,
              author: null,
            },
          ],
        }),
      },
    );
    const findings = run(S.schemaArticleIncomplete, input({ pages: [bare, partial] })).findings;
    expect(findings.map((finding) => finding.detail)).toEqual([
      'No Article structured data',
      'Article: missing image, datePublished, author',
    ]);
  });

  it('cross-check prices with the store admin per variant, unmatched offer and range', () => {
    const page_ = productPage(
      data({
        products: [
          product({
            offers: [
              offer({ price: '24.00' }),
              offer({ price: '20.00', sku: 'TEE-M', url: `${ORIGIN}/products/tee?variant=222` }),
              offer({ price: '19.00', sku: null, url: null }),
              offer({ price: '99.00', priceCurrency: 'EUR', url: null, sku: null }),
            ],
            priceRange: { lowPrice: '24.00', highPrice: '30.00', priceCurrency: 'USD' },
          }),
        ],
      }),
    );
    const result = run(S.schemaPriceMismatch, input({ pages: [page_], store: STORE }));
    expect(result.execution.applicable).toBe(1);
    expect(result.findings[0]?.evidence[1]).toMatchObject({
      rows: [
        ['Medium', '20.00 USD', '26.00 USD'],
        ['Unmatched offer', '19.00 USD', '24.00–26.00 USD'],
        ['Price range', '24.00–30.00 USD', '24.00–26.00 USD'],
      ],
    });
    expect(result.findings[0]?.evidence[2]).toMatchObject({
      kind: 'record',
      externalId: 'gid://shopify/Product/1',
      fields: [
        { name: 'Title', value: 'Organic Cotton T-Shirt' },
        { name: 'Prices', value: '24.00–26.00 USD' },
      ],
    });
    // Foreign-currency offers, unknown handles and missing store data are not comparable.
    const foreign = productPage(
      data({ products: [product({ offers: [offer({ priceCurrency: 'EUR' })] })] }),
    );
    expect(
      run(S.schemaPriceMismatch, input({ pages: [foreign], store: STORE })).execution.applicable,
    ).toBe(0);
    const unknown = productPage(data({ products: [product()] }), '/products/unknown');
    expect(
      run(S.schemaPriceMismatch, input({ pages: [unknown], store: STORE })).execution.applicable,
    ).toBe(0);
    expect(run(S.schemaPriceMismatch, input({ pages: [page_] })).execution.applicable).toBe(0);
  });

  it('flag only definite availability contradictions', () => {
    const tracked = {
      ...STORE,
      products: [
        {
          ...STORE.products[0],
          variants: [
            {
              ...(STORE.products[0]
                ?.variants[0] as StoreOfferIndex['products'][number]['variants'][number]),
              inventoryQuantity: 5,
            },
          ],
        },
      ],
    } as StoreOfferIndex;
    const page_ = productPage(
      data({
        products: [
          product({
            offers: [
              offer({ availability: 'InStock' }),
              offer({
                availability: 'OutOfStock',
                sku: 'TEE-M',
                url: `${ORIGIN}/products/tee?variant=222`,
              }),
            ],
          }),
        ],
      }),
    );
    expect(
      run(S.schemaAvailabilityMismatch, input({ pages: [page_], store: STORE })).findings[0]
        ?.evidence[1],
    ).toMatchObject({
      rows: [
        ['Small', 'InStock', 'sold out'],
        ['Medium', 'OutOfStock', 'always purchasable (not tracked or overselling allowed)'],
      ],
    });
    // Stock on hand but marked out of stock may sit at a location that can't ship: not flagged.
    const outOfStock = productPage(
      data({ products: [product({ offers: [offer({ availability: 'OutOfStock' })] })] }),
    );
    expect(
      run(S.schemaAvailabilityMismatch, input({ pages: [outOfStock], store: tracked })).findings,
    ).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import * as B from '../src/content/rules/blog-rules.js';
import * as C from '../src/content/rules/collection-rules.js';
import * as I from '../src/content/rules/inventory-rules.js';
import * as M from '../src/content/rules/media-rules.js';
import { imagesToAnalyse } from '../src/content/rules/media-rules.js';
import * as P from '../src/content/rules/product-rules.js';
import type { ImageAnalysis } from '../src/content/types.js';
import { CONTENT_RULES, gtinCheck, parseMoney, runRules } from '../src/index.js';
import {
  article,
  collection,
  html,
  image,
  level,
  location,
  product,
  productWithVariants,
  runContent,
  storeInput,
  variant,
} from './content-builders.js';

const allOn = Object.fromEntries(CONTENT_RULES.map((rule) => [rule.id, { enabled: true }]));

describe('healthy store', () => {
  it('raises no actionable finding on a clean catalogue (control products)', () => {
    const data = storeInput({ articles: [article(), article()] });
    const result = runRules(CONTENT_RULES, data, allOn);
    const actionable = result.findings.filter((finding) => finding.severity !== 'INFO');
    expect(actionable.map((finding) => finding.rule.id)).toEqual([]);
    expect(result.executions.filter((execution) => execution.status === 'ERRORED')).toEqual([]);
  });

  it('every content rule has a unique id in the content namespace', () => {
    const ids = CONTENT_RULES.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^content\.[a-z]+\.[a-z0-9_]+$/.test(id))).toBe(true);
  });
});

describe('helpers', () => {
  it('validates GTIN check digits and ignores non-GTIN codes', () => {
    expect(gtinCheck('4006381333931')).toBe(true); // EAN-13
    expect(gtinCheck('036000291452')).toBe(true); // UPC-A
    expect(gtinCheck('4006381333932')).toBe(false);
    expect(gtinCheck('ABC-123')).toBeNull();
    expect(gtinCheck('12345')).toBeNull();
  });

  it('parses money strings strictly', () => {
    expect(parseMoney('19.99')).toBe(19.99);
    expect(parseMoney('-1.00')).toBe(-1);
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('12,99')).toBeNull();
    expect(parseMoney(null)).toBeNull();
  });
});

describe('product rules', () => {
  it('flags empty titles but not real ones', () => {
    const bad = product({ title: '  ' });
    const { findings, execution } = runContent(
      P.titleMissing,
      storeInput({ products: [bad, product()] }),
    );
    expect(findings.map((f) => f.entityKey)).toEqual([bad.externalId]);
    expect(execution?.applicable).toBe(2);
  });

  it('groups duplicate titles case-insensitively and ignores drafts', () => {
    const a = product({ title: 'Classic Tee' });
    const b = product({ title: 'classic  tee' });
    const draft = product({ title: 'Classic Tee', status: 'DRAFT' });
    const { findings } = runContent(
      P.titleDuplicate,
      storeInput({ products: [a, b, draft, product()] }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.title).toContain('2 products');
  });

  it('separates missing from short descriptions, with a tunable minimum', () => {
    const empty = product({ description: html('') });
    const short = product({ description: html('Nice shirt in blue.') });
    const data = storeInput({ products: [empty, short, product()] });
    expect(runContent(P.descriptionMissing, data).findings.map((f) => f.entityKey)).toEqual([
      empty.externalId,
    ]);
    expect(runContent(P.descriptionShort, data).findings.map((f) => f.entityKey)).toEqual([
      short.externalId,
    ]);
    expect(runContent(P.descriptionShort, data, { minWords: 3 }).findings).toEqual([]);
  });

  it('detects copied descriptions', () => {
    const text = html('The same boilerplate description used on several products.');
    const data = storeInput({
      products: [product({ description: text }), product({ description: text }), product()],
    });
    const { findings } = runContent(P.descriptionDuplicate, data);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toBe('2 products');
  });

  it('flags missing vendor and vendor spellings', () => {
    const data = storeInput({
      products: [
        product({ vendor: null }),
        product({ vendor: 'Acme Co.' }),
        product({ vendor: 'ACME CO' }),
        product({ vendor: 'Other' }),
      ],
    });
    expect(runContent(P.vendorMissing, data).findings).toHaveLength(1);
    const spelling = runContent(P.vendorInconsistent, data).findings;
    expect(spelling).toHaveLength(1);
    expect(spelling[0]?.detail).toContain('“Acme Co.”');
    expect(runContent(P.vendorInconsistent, storeInput()).findings).toEqual([]);
  });

  it('flags product type, category and tag gaps', () => {
    const data = storeInput({
      products: [
        product({ productType: '', category: null, tags: ['Summer Sale'] }),
        product({ tags: ['summer-sale'] }),
      ],
    });
    expect(runContent(P.typeMissing, data).findings).toHaveLength(1);
    expect(runContent(P.categoryMissing, data).findings).toHaveLength(1);
    expect(runContent(P.tagsInconsistent, data).findings).toHaveLength(1);
  });

  it('keeps tags-missing opt-in', () => {
    const data = storeInput({ products: [product({ tags: [] })] });
    expect(runRules([P.tagsMissing], data).executions).toEqual([]);
    expect(runContent(P.tagsMissing, data, {}).findings).toHaveLength(1);
  });

  it('flags invalid, negative and zero prices, honouring free-product tags', () => {
    const invalid = variant({ price: 'abc' });
    const negative = variant({ price: '-5.00' });
    const zero = variant({ price: '0.00' });
    const freeGift = variant({ price: '0.00' });
    const data = storeInput({
      products: [
        product({ variants: [invalid] }),
        product({ variants: [negative] }),
        product({ variants: [zero] }),
        product({ variants: [freeGift], tags: ['Free-Gift'] }),
      ],
    });
    expect(runContent(P.priceInvalid, data).findings.map((f) => f.entityKey)).toEqual([
      invalid.externalId,
      negative.externalId,
    ]);
    expect(runContent(P.priceZero, data).findings.map((f) => f.entityKey)).toEqual([
      zero.externalId,
    ]);
  });

  it('checks compare-at prices only when set', () => {
    const equal = variant({ price: '20.00', compareAtPrice: '20.00' });
    const fine = variant({ price: '20.00', compareAtPrice: '30.00' });
    const unset = variant({ compareAtPrice: null });
    const zero = variant({ compareAtPrice: '0.00' });
    const data = storeInput({ products: [product({ variants: [equal, fine, unset, zero] })] });
    const { findings, execution } = runContent(P.compareAtNotHigher, data);
    expect(findings.map((f) => f.entityKey)).toEqual([equal.externalId]);
    expect(execution?.applicable).toBe(2);
  });

  it('finds variant price outliers around the median', () => {
    const typo = productWithVariants(['S', 'M', 'L', 'XL'], {}, (i) => ({
      price: i === 3 ? '2500.00' : '25.00',
    }));
    const tiered = productWithVariants(['S', 'M', 'L'], {}, (i) => ({
      price: ['20.00', '25.00', '30.00'][i],
    }));
    const twoVariants = productWithVariants(['S', 'M'], {}, (i) => ({
      price: i ? '500.00' : '5.00',
    }));
    const { findings, execution } = runContent(
      P.variantPriceOutlier,
      storeInput({ products: [typo, tiered, twoVariants] }),
    );
    expect(findings.map((f) => f.entityKey)).toEqual([typo.externalId]);
    expect(execution?.applicable).toBe(2);
  });

  it('flags missing and duplicate SKUs store-wide (archived products excluded)', () => {
    const missing = variant({ sku: null });
    const untrackedMissing = variant({ sku: '', inventoryTracked: false });
    const data = storeInput({
      products: [
        product({ variants: [missing, untrackedMissing] }),
        product({ variants: [variant({ sku: 'DUP-1' })] }),
        product({ variants: [variant({ sku: 'dup-1' })] }),
        product({ variants: [variant({ sku: 'OLD' })], status: 'ARCHIVED' }),
        product({ variants: [variant({ sku: 'OLD' })] }),
      ],
    });
    expect(runContent(P.skuMissing, data).findings).toHaveLength(2);
    expect(runContent(P.skuMissing, data, { onlyTracked: true }).findings).toHaveLength(1);
    const duplicates = runContent(P.skuDuplicate, data).findings;
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]?.title).toContain('2 variants');
  });

  it('checks GTIN barcodes and duplicates; missing barcodes are opt-in', () => {
    const bad = variant({ barcode: '4006381333932' });
    const internal = variant({ barcode: 'INT-0001' });
    const good = variant({ barcode: '4006381333931' });
    const twin = variant({ barcode: '4006381333931' });
    const data = storeInput({ products: [product({ variants: [bad, internal, good, twin] })] });
    expect(runContent(P.barcodeInvalid, data).findings.map((f) => f.entityKey)).toEqual([
      bad.externalId,
    ]);
    expect(runContent(P.barcodeDuplicate, data).findings).toHaveLength(1);
    const unlabelled = storeInput({
      products: [product({ variants: [variant({ barcode: null })] })],
    });
    expect(runRules([P.barcodeMissing], unlabelled).executions).toEqual([]);
    expect(runContent(P.barcodeMissing, unlabelled, {}).findings).toHaveLength(1);
  });

  it('flags duplicate option combinations and missing option values', () => {
    const clash = productWithVariants(['M', 'M', 'L']);
    const gap = product({
      hasOnlyDefaultVariant: false,
      variants: [
        variant({
          title: 'Red / M',
          options: [
            { name: 'Color', value: 'Red' },
            { name: 'Size', value: 'M' },
          ],
        }),
        variant({ title: 'Blue', options: [{ name: 'Color', value: 'Blue' }] }),
      ],
    });
    const data = storeInput({ products: [clash, gap, product()] });
    expect(runContent(P.variantDuplicateOptions, data).findings.map((f) => f.entityKey)).toEqual([
      clash.externalId,
    ]);
    const missing = runContent(P.variantOptionMissing, data).findings;
    expect(missing.map((f) => f.detail)).toEqual(['Missing: Size']);
  });

  it('flags products without images (videos alone do not count)', () => {
    const none = product({ media: [] });
    const videoOnly = product({ media: [image({ mediaType: 'VIDEO' })] });
    const { findings } = runContent(
      P.imagesMissing,
      storeInput({ products: [none, videoOnly, product()] }),
    );
    expect(findings.map((f) => f.entityKey)).toEqual([none.externalId, videoOnly.externalId]);
  });

  it('recommends SEO overrides and names what is missing', () => {
    const data = storeInput({
      products: [product({ seoTitle: null }), product({ seoTitle: null, seoDescription: '' })],
    });
    expect(runContent(P.seoMissing, data).findings.map((f) => f.detail)).toEqual([
      'Missing SEO title',
      'Missing SEO title and SEO description',
    ]);
  });

  it('spots numbered-copy, “copy” and overlong handles', () => {
    const data = storeInput({
      products: [
        product({ handle: 'linen-shirt' }),
        product({ handle: 'linen-shirt-1' }),
        product({ handle: 'copy-of-hat' }),
        product({ handle: 'iphone-15' }), // number suffix without a base product: fine
        product({ handle: 'a'.repeat(80) }),
      ],
    });
    expect(runContent(P.handleQuality, data).findings.map((f) => f.detail)).toEqual([
      'numbered copy of “linen-shirt”',
      'contains “copy”',
      '80 characters',
    ]);
  });

  it('flags active products missing from a channel the store uses (headless stores skipped)', () => {
    const hidden = product({ publications: [] });
    const data = storeInput({ products: [hidden, product()] });
    expect(runContent(P.notPublished, data).findings.map((f) => f.entityKey)).toEqual([
      hidden.externalId,
    ]);
    const headless = storeInput({ products: [product({ publications: [] })] });
    expect(runContent(P.notPublished, headless).findings).toEqual([]);
  });

  it('checks required metafields per product type and is not applicable without requirements', () => {
    const shirt = product({ productType: 'Shirts', metafields: [] });
    const filled = product({
      productType: 'Shirts',
      metafields: [
        { namespace: 'specs', key: 'care', type: 'single_line_text_field', value: 'Cold wash' },
      ],
    });
    const mug = product({ productType: 'Mugs' });
    const data = storeInput({ products: [shirt, filled, mug] });
    expect(runContent(P.requiredMetafields, data).execution?.status).toBe('NOT_APPLICABLE');
    const { findings, execution } = runContent(P.requiredMetafields, data, {
      requirements: [
        { productType: 'shirts', namespace: 'specs', key: 'care', label: 'Care instructions' },
      ],
    });
    expect(findings.map((f) => f.entityKey)).toEqual([shirt.externalId]);
    expect(findings[0]?.detail).toBe('Missing Care instructions');
    expect(execution?.applicable).toBe(2);
  });

  it('reports mixed tax flags as a warning and non-taxable products as one observation', () => {
    const mixed = productWithVariants(['S', 'M'], {}, (i) => ({ taxable: i === 0 }));
    const exempt = product({ variants: [variant({ taxable: false })] });
    const data = storeInput({ products: [mixed, exempt, product()] });
    expect(runContent(P.taxMixed, data).findings.map((f) => f.entityKey)).toEqual([
      mixed.externalId,
    ]);
    const observation = runContent(P.taxNonTaxable, data).findings;
    expect(observation).toHaveLength(1);
    expect(observation[0]).toMatchObject({ severity: 'INFO', entityKey: 'store' });
  });

  it('attaches the source record with admin link to product findings', () => {
    const bad = product({ media: [] });
    const [finding] = runContent(P.imagesMissing, storeInput({ products: [bad] })).findings;
    expect(finding?.evidence[0]).toMatchObject({
      kind: 'record',
      source: 'Shopify Admin API',
      externalId: bad.externalId,
      adminUrl: bad.adminUrl,
    });
  });
});

describe('gift cards', () => {
  it('are no goods: no SKU, no tax, no tracking, and amounts far apart are fine', () => {
    const amounts = ['10.00', '25.00', '50.00', '500.00'];
    const card = (isGiftCard: boolean) =>
      storeInput({
        products: [
          productWithVariants(amounts, { isGiftCard }, (index) => ({
            sku: null,
            taxable: false,
            inventoryTracked: false,
            price: amounts[index] ?? '0',
          })),
        ],
      });
    const rules = [P.skuMissing, P.variantPriceOutlier, P.taxNonTaxable, I.untracked];
    const found = (isGiftCard: boolean) =>
      rules.map((rule) => runContent(rule, card(isGiftCard)).findings.length);
    expect(found(false)).toEqual([4, 1, 1, 1]);
    expect(found(true)).toEqual([0, 0, 0, 0]);
  });
});

describe('inventory rules', () => {
  const stock = (available: number, extra: Record<string, number> = {}) => ({
    available,
    on_hand: Math.max(available, 0),
    committed: 0,
    incoming: 0,
    ...extra,
  });

  it('warns on stock-outs but only informs for overselling or made-to-order', () => {
    const out = variant();
    const oversell = variant({ inventoryPolicy: 'CONTINUE' });
    const custom = variant();
    const products = [
      product({ variants: [out] }),
      product({ variants: [oversell] }),
      product({ variants: [custom], tags: ['Made-to-Order'] }),
    ];
    const data = storeInput({
      products,
      inventoryLevels: [level(out, stock(0)), level(oversell, stock(0)), level(custom, stock(0))],
    });
    const findings = runContent(I.zeroAvailable, data).findings;
    expect(findings.map((f) => [f.entityKey, f.severity])).toEqual([
      [out.externalId, 'MEDIUM'],
      [oversell.externalId, 'INFO'],
      [custom.externalId, 'INFO'],
    ]);
  });

  it('sums availability across active locations only', () => {
    const item = variant();
    const data = storeInput({
      products: [product({ variants: [item] })],
      locations: [
        location(),
        location({ externalId: 'gid://shopify/Location/2', isActive: false }),
      ],
      inventoryLevels: [level(item, stock(0)), level(item, stock(8), 'gid://shopify/Location/2')],
    });
    expect(runContent(I.zeroAvailable, data).findings).toHaveLength(1);
  });

  it('flags negative availability per location with the quantity used', () => {
    const item = variant();
    const data = storeInput({
      products: [product({ variants: [item] })],
      inventoryLevels: [level(item, { available: -3, on_hand: 0, committed: 3, incoming: 0 })],
    });
    const [finding] = runContent(I.negativeAvailable, data).findings;
    expect(finding?.severity).toBe('HIGH');
    expect(finding?.title).toContain('Warehouse');
    expect(finding?.evidence).toContainEqual({
      kind: 'text',
      label: 'Quantity used',
      value: 'available',
    });
    expect(runContent(I.committedExceedsOnHand, data).findings).toHaveLength(1);
  });

  it('flags stock that only sits at non-fulfilling locations', () => {
    const shop = 'gid://shopify/Location/9';
    const stranded = variant();
    const fine = variant();
    const data = storeInput({
      products: [product({ variants: [stranded] }), product({ variants: [fine] })],
      locations: [
        location(),
        location({ externalId: shop, name: 'Pop-up', fulfillsOnlineOrders: false }),
      ],
      inventoryLevels: [
        level(stranded, stock(0)),
        level(stranded, stock(12), shop),
        level(fine, stock(4)),
        level(fine, stock(2), shop),
      ],
    });
    expect(runContent(I.stockNotFulfillable, data).findings.map((f) => f.entityKey)).toEqual([
      stranded.externalId,
    ]);
    expect(runContent(I.locationImbalance, data).findings).toEqual([]);
  });

  it('believes the store’s own pages before its locations', () => {
    const shop = 'gid://shopify/Location/9';
    const [soldOut, sold, unseen] = [variant(), variant(), variant()];
    const products = [soldOut, sold, unseen].map((item) => product({ variants: [item] }));
    const shown = (index: number, available: boolean) => ({
      available,
      pageUrl: products[index]?.onlineStoreUrl ?? '',
      currency: 'INR',
    });
    const data = storeInput({
      products,
      locations: [
        location(),
        location({ externalId: shop, name: 'Pop-up', fulfillsOnlineOrders: false }),
      ],
      inventoryLevels: [
        // The warehouse has it, but ships nowhere near the shopper.
        level(soldOut, stock(20)),
        // Only the pop-up has it, and yet the page sells it.
        level(sold, stock(3), shop),
        level(unseen, stock(3), shop),
      ],
      shownOffers: new Map([
        [soldOut.externalId, shown(0, false)],
        [sold.externalId, shown(1, true)],
      ]),
    });
    const { findings } = runContent(I.stockNotFulfillable, data);
    expect(findings.map((f) => [f.entityKey, f.detail])).toEqual([
      [soldOut.externalId, '20 available, but its page says it is sold out'],
      [unseen.externalId, '3 available, none at a location that ships online orders'],
    ]);
    expect(findings[0]?.evidence).toContainEqual({
      kind: 'url',
      label: 'Shown as sold out to a shopper paying in INR',
      url: products[0]?.onlineStoreUrl,
    });
    // It is in stock all the same: out of stock would be another story.
    expect(runContent(I.zeroAvailable, data).findings).toEqual([]);
  });

  it('counts stock at a place it doesn’t know, instead of calling it none', () => {
    const item = variant();
    const data = storeInput({
      products: [product({ variants: [item] })],
      inventoryLevels: [level(item, stock(0)), level(item, stock(8), 'gid://shopify/Location/77')],
    });
    expect(runContent(I.zeroAvailable, data).findings).toEqual([]);
    expect(runContent(I.stockNotFulfillable, data).findings).toEqual([]);
  });

  it('flags tracked variants without inventory records', () => {
    const orphan = variant({ inventoryItemId: null });
    const data = storeInput({ products: [product({ variants: [orphan] }), product()] });
    expect(runContent(I.missingInventoryRecord, data).findings.map((f) => f.detail)).toEqual([
      'No inventory item',
    ]);
  });

  it('summarises untracked variants and uneven stock as observations', () => {
    const untracked = variant({ inventoryTracked: false });
    const uneven = variant();
    const second = 'gid://shopify/Location/2';
    const data = storeInput({
      products: [product({ variants: [untracked] }), product({ variants: [uneven] })],
      locations: [location(), location({ externalId: second, name: 'East' })],
      inventoryLevels: [level(uneven, stock(5)), level(uneven, stock(0), second)],
    });
    expect(runContent(I.untracked, data).findings[0]?.title).toBe(
      '1 of 2 variants don’t track inventory',
    );
    expect(runContent(I.locationImbalance, data).findings[0]?.severity).toBe('INFO');
  });
});

describe('collection rules', () => {
  it('warns on empty published collections and informs on hidden ones', () => {
    const empty = collection();
    const hidden = collection({ publications: [] });
    const data = storeInput({ collections: [empty, hidden] });
    expect(runContent(C.collectionEmpty, data).findings.map((f) => f.severity)).toEqual([
      'MEDIUM',
      'INFO',
    ]);
  });

  it('flags collections whose products are all unavailable', () => {
    const soldOut = variant();
    const out = product({ variants: [soldOut] });
    const draft = product({ status: 'DRAFT' });
    const live = product();
    const dead = collection({ productExternalIds: [out.externalId, draft.externalId] });
    const mixed = collection({ productExternalIds: [out.externalId, live.externalId] });
    const data = storeInput({
      products: [out, draft, live],
      collections: [dead, mixed],
      inventoryLevels: [
        level(soldOut, { available: 0 }),
        ...live.variants.map((v) => level(v, { available: 3 })),
      ],
    });
    expect(runContent(C.collectionAllUnavailable, data).findings.map((f) => f.entityKey)).toEqual([
      dead.externalId,
    ]);
  });

  it('recommends image, description and SEO on published collections only', () => {
    const bare = collection({
      imageUrl: null,
      description: html(''),
      seoTitle: null,
      seoDescription: null,
    });
    const hiddenBare = collection({
      ...bare,
      externalId: 'gid://shopify/Collection/h',
      publications: [],
    });
    const data = storeInput({ collections: [bare, hiddenBare] });
    expect(runContent(C.collectionImageMissing, data).findings).toHaveLength(1);
    expect(runContent(C.collectionDescriptionMissing, data).findings).toHaveLength(1);
    expect(runContent(C.collectionSeoMissing, data).findings[0]?.detail).toBe(
      'Missing SEO title and SEO description',
    );
  });

  it('finds duplicate titles and heavily overlapping memberships', () => {
    const ids = Array.from({ length: 10 }, (_, i) => `gid://shopify/Product/x${i}`);
    const data = storeInput({
      collections: [
        collection({ title: 'Sale', productExternalIds: ids }),
        collection({ title: 'sale', productExternalIds: ids.slice(0, 9) }),
        collection({ title: 'Tops', productExternalIds: ids.slice(0, 3) }),
      ],
    });
    expect(runContent(C.collectionTitleDuplicate, data).findings).toHaveLength(1);
    const overlap = runContent(C.collectionOverlap, data);
    expect(overlap.findings).toHaveLength(1);
    expect(overlap.findings[0]?.detail).toBe('90% overlap');
    expect(runContent(C.collectionOverlap, data, { threshold: 0.95 }).findings).toEqual([]);
  });

  it('lists unpublished collections and uncovered products once', () => {
    const loose = product({ collectionIds: [] });
    const ignored = product({ collectionIds: [], tags: ['gift-card'] });
    const data = storeInput({
      products: [loose, ignored, product()],
      collections: [collection({ publications: [] })],
    });
    expect(runContent(C.collectionsUnpublished, data).findings).toHaveLength(1);
    expect(runContent(C.productsUncovered, data).findings[0]?.detail).toBe('2 of 3');
    expect(
      runContent(C.productsUncovered, data, { ignoreTags: ['Gift-Card'] }).findings[0]?.detail,
    ).toBe('1 of 2');
  });
});

describe('blog rules', () => {
  it('flags empty and short published articles; drafts are skipped', () => {
    const empty = article({ body: html('') });
    const short = article({ body: html('Just a quick note.') });
    const draft = article({ body: html(''), isPublished: false });
    const data = storeInput({ articles: [empty, short, draft, article()] });
    expect(runContent(B.articleBodyMissing, data).findings.map((f) => f.entityKey)).toEqual([
      empty.externalId,
    ]);
    expect(runContent(B.articleBodyShort, data).findings.map((f) => f.entityKey)).toEqual([
      short.externalId,
    ]);
    expect(runContent(B.articleBodyShort, data, { minWords: 2 }).findings).toEqual([]);
  });

  it('flags duplicate titles and missing image/author/date/excerpt/SEO', () => {
    const bare = article({
      title: 'Care guide',
      imageUrl: null,
      author: '',
      publishedAt: null,
      summary: null,
      seoTitle: null,
    });
    const twin = article({ title: 'care guide' });
    const data = storeInput({ articles: [bare, twin] });
    expect(runContent(B.articleTitleDuplicate, data).findings).toHaveLength(1);
    for (const rule of [
      B.articleImageMissing,
      B.articleAuthorMissing,
      B.articleDateMissing,
      B.articleExcerptMissing,
    ]) {
      expect(runContent(rule, data).findings.map((f) => f.entityKey)).toEqual([bare.externalId]);
    }
    expect(runContent(B.articleSeoMissing, data).findings[0]?.detail).toBe('Missing SEO title');
  });

  it('flags body images without alt but accepts decorative alt=""', () => {
    const data = storeInput({
      articles: [
        article({
          body: html('Text', {
            images: [
              { src: 'https://cdn.example.com/a.jpg', alt: null },
              { src: 'https://cdn.example.com/divider.png', alt: '' },
            ],
          }),
          imageAlt: null,
        }),
        article(),
      ],
    });
    const [finding] = runContent(B.articleImageAltMissing, data).findings;
    expect(finding?.detail).toBe('2 images');
  });

  it('flags extra H1s and skipped heading levels', () => {
    const data = storeInput({
      articles: [
        article({
          body: html('Text', {
            headings: [
              { level: 1, text: 'Title again' },
              { level: 2, text: 'Intro' },
              { level: 4, text: 'Deep' },
            ],
          }),
        }),
        article({
          body: html('Text', {
            headings: [
              { level: 2, text: 'A' },
              { level: 3, text: 'B' },
              { level: 2, text: 'C' },
            ],
          }),
        }),
      ],
    });
    const findings = runContent(B.articleHeadingHierarchy, data).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]?.evidence[1]).toMatchObject({
      items: ['Extra H1 “Title again”', 'H2 → H4 “Deep”'],
    });
  });

  it('flags links to missing, draft and unpublished store resources (any store host, locales)', () => {
    const live = product({ handle: 'linen-shirt' });
    const draft = product({ handle: 'old-hat', status: 'DRAFT' });
    const hidden = collection({ handle: 'secret', publications: [] });
    const data = storeInput({
      products: [live, draft],
      collections: [hidden],
      articles: [
        article({
          body: html('Read more', {
            links: [
              { href: '/products/linen-shirt', text: 'Linen shirt' },
              { href: 'https://demo-store.com/fr/products/old-hat', text: 'Hat' },
              { href: '//demo.myshopify.com/products/gone?variant=1', text: 'Gone' },
              { href: '/collections/secret/products/linen-shirt', text: 'Secret' },
              { href: '/collections/all', text: 'All' },
              { href: 'https://other.com/products/gone', text: 'External' },
            ],
          }),
        }),
      ],
    });
    const [finding] = runContent(B.articleBrokenStoreLinks, data).findings;
    expect(finding?.evidence[1]).toMatchObject({
      rows: [
        ['https://demo-store.com/fr/products/old-hat', 'Hat', 'Product is draft'],
        ['//demo.myshopify.com/products/gone?variant=1', 'Gone', 'Product not found'],
        ['/collections/secret/products/linen-shirt', 'Secret', 'Collection is unpublished'],
      ],
    });
  });

  it('suggest a next step in articles that link to nothing shoppers can buy (P8-03)', () => {
    const words = (count: number) => Array.from({ length: count }, () => 'cotton').join(' ');
    const guide = (links: { href: string; text: string }[], length = 200) =>
      article({ body: html(words(length), { links }) });
    const data = storeInput({
      articles: [
        guide([{ href: 'https://other.com/review', text: 'Review' }]),
        guide([{ href: 'https://demo-store.com/products/linen-shirt', text: 'Shirt' }]),
        guide([{ href: '/collections/all', text: 'Shop' }]),
        guide([], 80), // a short announcement needs no product link
      ],
    });
    const findings = runContent(B.articleNoCommercialLinks, data).findings;
    expect(findings.map((finding) => finding.detail)).toEqual([
      '200 words, 1 link, none to a product or collection',
    ]);
    expect(findings[0]).toMatchObject({ severity: 'LOW', findingType: 'RECOMMENDATION' });
  });
});

describe('media rules', () => {
  it('flags missing alt text on product, collection and article images', () => {
    const bare = product({ media: [image({ alt: null })] });
    const data = storeInput({
      products: [bare],
      collections: [collection({ imageAlt: '' })],
      articles: [article({ imageAlt: null })],
    });
    expect(runContent(M.imageAltMissing, data).findings).toHaveLength(3);
  });

  it('checks dimensions: oversized anywhere, undersized for product images', () => {
    const data = storeInput({
      products: [
        product({ media: [image({ width: 5000, height: 3000 })] }),
        product({ media: [image({ width: 600, height: 600 })] }),
        product({ media: [image({ width: null, height: null })] }),
      ],
      collections: [collection({ imageWidth: 400, imageHeight: 200 })],
    });
    expect(runContent(M.imageDimensionsOversized, data).findings).toHaveLength(1);
    expect(runContent(M.imageDimensionsUndersized, data).findings.map((f) => f.detail)).toEqual([
      '600 × 600 px (min 800 px)',
    ]);
    expect(runContent(M.imageDimensionsUndersized, data, { minPixels: 500 }).findings).toEqual([]);
  });

  it('judges file size only for probed images', () => {
    const heavy = image({ url: 'https://cdn.example.com/heavy.png' });
    const light = image({ url: 'https://cdn.example.com/light.jpg' });
    const data = storeInput({
      products: [product({ media: [heavy, light, image()] })],
      imageBytes: { [heavy.url ?? '']: 3 * 1024 * 1024, [light.url ?? '']: 200 * 1024 },
    });
    const { findings, execution } = runContent(M.imageFileOversized, data);
    expect(findings.map((f) => f.detail)).toEqual(['3072 KB (max 1024 KB)']);
    expect(execution?.applicable).toBe(2);
  });

  it('flags failed media and galleries mixing aspect ratios', () => {
    const failed = product({ media: [image({ status: 'FAILED' })] });
    const mixed = product({
      media: [
        image({ width: 2000, height: 2000, position: 1 }),
        image({ width: 2000, height: 2000, position: 2 }),
        image({ width: 2000, height: 1000, position: 3 }),
      ],
    });
    const data = storeInput({ products: [failed, mixed] });
    expect(runContent(M.mediaProcessingFailed, data).findings.map((f) => f.entityKey)).toEqual([
      failed.externalId,
    ]);
    const aspect = runContent(M.imageAspectInconsistent, data).findings;
    expect(aspect.map((f) => f.detail)).toEqual(['1 of 3 images differ from 1.00:1']);
  });

  describe('downloaded images (P8-04)', () => {
    const signals = (overrides: Partial<ImageAnalysis> = {}): ImageAnalysis => ({
      width: 512,
      height: 512,
      format: 'jpeg',
      edgeWidth: 1.5,
      hash: '0f0f0f0f0f0f0f0f',
      colors: Array.from({ length: 48 }, () => 128),
      ...overrides,
    });
    // Distinct pictures: hashes far apart.
    const distinct = (n: number) => n.toString(16).padStart(2, '0').repeat(8);

    it('pick each live product’s main image first, then gallery images', () => {
      const a = product({ title: 'A', media: [image({ position: 1 }), image({ position: 2 })] });
      const b = product({ title: 'B', media: [image({ position: 1 })] });
      const hidden = product({ title: 'C', status: 'DRAFT', media: [image()] });
      const data = storeInput({ products: [b, hidden, a] });
      expect(imagesToAnalyse(data, 10)).toEqual([
        a.media[0]?.url,
        b.media[0]?.url,
        a.media[1]?.url,
        ...data.collections.flatMap((item) => (item.imageUrl ? [item.imageUrl] : [])),
      ]);
      expect(imagesToAnalyse(data, 2)).toHaveLength(2);
    });

    it('call an image blurry when even its crispest edges are soft', () => {
      const products = Array.from({ length: 4 }, () => product({ media: [image()] }));
      // Sharp, soft, just sharp enough, and one without edges to judge.
      const widths = [1.6, 5.27, 3.5, null];
      const data = storeInput({
        products,
        imageSignals: Object.fromEntries(
          products.map((item, index) => [
            item.media[0]?.url ?? '',
            signals({ edgeWidth: widths[index] ?? null, hash: distinct(index) }),
          ]),
        ),
      });
      const { findings, execution } = runContent(M.imageBlurry, data);
      expect(findings.map((finding) => [finding.entityKey, finding.detail])).toEqual([
        [
          products[1]?.media[0]?.externalId,
          'Its crispest edges are 5.3 px wide (sharp: up to 3.5 px)',
        ],
      ]);
      expect(execution?.applicable).toBe(3);
      expect(runContent(M.imageBlurry, data, { maxEdgeWidth: 6 }).findings).toEqual([]);
    });

    it('find the same picture on different products, but not colour variants', () => {
      const [tee, sweater, navy, red] = [1, 2, 3, 4].map(() => product({ media: [image()] }));
      const url = (item: typeof tee) => item?.media[0]?.url ?? '';
      const navyColors = Array.from({ length: 48 }, (_, i) => (i % 3 === 2 ? 150 : 40));
      const redColors = Array.from({ length: 48 }, (_, i) => (i % 3 === 0 ? 200 : 50));
      const data = storeInput({
        products: [tee, sweater, navy, red].filter((item) => item !== undefined),
        imageSignals: {
          [url(tee)]: signals({ hash: 'ffff0000ffff0000' }),
          // One bit off: a re-encoded copy of the same picture.
          [url(sweater)]: signals({ hash: 'ffff0000ffff0001' }),
          [url(navy)]: signals({ hash: '00ff00ff00ff00ff', colors: navyColors }),
          [url(red)]: signals({ hash: '00ff00ff00ff00ff', colors: redColors }),
        },
      });
      const findings = runContent(M.imageDuplicateAcrossProducts, data).findings;
      expect(findings.map((finding) => finding.detail)).toEqual(['The same picture on 2 products']);
      expect(findings[0]?.evidence[0]).toMatchObject({ items: [tee?.title, sweater?.title] });
    });

    it('find a picture repeated within one gallery', () => {
      const shirt = product({
        media: [image({ position: 1 }), image({ position: 2 }), image({ position: 3 })],
      });
      const [first, second, third] = shirt.media.map((item) => item.url ?? '');
      const data = storeInput({
        products: [shirt],
        imageSignals: {
          [first ?? '']: signals({ hash: distinct(1) }),
          [second ?? '']: signals({ hash: distinct(2) }),
          [third ?? '']: signals({ hash: distinct(1) }),
        },
      });
      const findings = runContent(M.imageDuplicateInGallery, data).findings;
      expect(findings.map((finding) => finding.detail)).toEqual(['1 repeated image of 3 measured']);
      expect(runContent(M.imageDuplicateAcrossProducts, data).findings).toEqual([]);
    });
  });
});

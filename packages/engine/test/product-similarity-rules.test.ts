import { describe, expect, it } from 'vitest';
import * as S from '../src/content/rules/product-similarity-rules.js';
import { caseStyle, nameKey, splitTitle } from '../src/content/rules/product-similarity-rules.js';
import * as U from '../src/content/rules/product-unit-rules.js';
import { runRules } from '../src/index.js';
import { html, product, productWithVariants, runContent, storeInput } from './content-builders.js';

const SHIRT_COPY =
  'Soft organic cotton shirt with a relaxed fit, reinforced seams and a breathable weave that keeps you cool on warm days. Machine washable, pre-shrunk and dyed with low-impact colours for everyday comfort that lasts season after season.';
const MUG_COPY =
  'Hand-thrown stoneware mug glazed in small batches, holding a generous morning coffee and keeping it warm for longer. Dishwasher and microwave safe, with a comfortable handle and a smooth rim that feels good against your lips every day.';

const keysOf = (findings: { entityKey: string }[]) => findings.map((finding) => finding.entityKey);

describe('splitTitle', () => {
  it('splits a trailing option off the name', () => {
    expect(splitTitle('Linen Shirt – Blue')).toEqual({ base: 'Linen Shirt', suffix: 'Blue' });
    expect(splitTitle('Gift Card (50 USD)')).toEqual({ base: 'Gift Card', suffix: '50 USD' });
    expect(splitTitle('Shampoo 500 ml')).toEqual({ base: 'Shampoo', suffix: '500 ml' });
    expect(splitTitle('Travel Shampoo, 100ml')).toEqual({
      base: 'Travel Shampoo',
      suffix: '100ml',
    });
    // A brand prefix isn't an option, but the size after the name still is.
    expect(splitTitle('Acme – Shampoo 500 ml')).toEqual({
      base: 'Acme – Shampoo',
      suffix: '500 ml',
    });
  });

  it('leaves names, prefixes and copies alone', () => {
    expect(splitTitle('Spider-Man Tee')).toBeNull();
    expect(splitTitle('Acme – Linen Shirt')).toBeNull();
    expect(splitTitle('Linen Shirt - Copy')).toBeNull();
    expect(splitTitle('Demo Product 13')).toBeNull();
  });
});

describe('products split into variants', () => {
  it('groups products that differ only by a dash suffix, brackets or a size', () => {
    const blue = product({ title: 'Linen Shirt – Blue' });
    const red = product({ title: 'Linen Shirt - Red' });
    const small = product({ title: 'Shampoo 250 ml', productType: 'Hair care' });
    const large = product({ title: 'Shampoo 500ml', productType: 'Hair care' });
    const { findings, execution } = runContent(
      S.productsSplitIntoVariants,
      storeInput({ products: [blue, red, small, large, product()] }),
    );
    expect(findings).toHaveLength(2);
    expect(findings[0]?.detail).toBe('2 products named “Linen Shirt …”');
    const rows = findings[0]?.evidence[0]?.kind === 'table' ? findings[0].evidence[0].rows : [];
    expect(rows).toEqual([
      ['Linen Shirt – Blue', 'Blue', '1'],
      ['Linen Shirt - Red', 'Red', '1'],
    ]);
    expect(findings.every((finding) => finding.entityKey.startsWith('split-variants:'))).toBe(true);
    expect(execution?.applicable).toBe(2);
  });

  it('needs the same vendor and type, two different suffixes and a real name', () => {
    const products = [
      product({ title: 'Linen Shirt – Blue', vendor: 'Acme' }),
      product({ title: 'Linen Shirt – Red', vendor: 'Other' }),
      product({ title: 'Oxford Shirt – White' }),
      product({ title: 'Oxford Shirt – White' }),
      // The base is just the vendor's name.
      product({ title: 'Nordic – Wool', vendor: 'Nordic Knits' }),
      product({ title: 'Nordic – Cashmere', vendor: 'Nordic Knits' }),
      product({ title: 'Linen Shirt', vendor: 'Acme' }),
      product({ title: 'Linen Shirt - Copy', vendor: 'Acme' }),
    ];
    const { findings } = runContent(S.productsSplitIntoVariants, storeInput({ products }));
    expect(findings).toEqual([]);
  });

  it('keeps products whose descriptions are about different things apart', () => {
    const shirt = product({ title: 'Summer Edit – Linen Shirt', description: html(SHIRT_COPY) });
    const mug = product({ title: 'Summer Edit – Stoneware Mug', description: html(MUG_COPY) });
    const { findings, execution } = runContent(
      S.productsSplitIntoVariants,
      storeInput({ products: [shirt, mug] }),
    );
    expect(findings).toEqual([]);
    expect(execution?.checked.size).toBe(1);
  });
});

describe('near-duplicate products', () => {
  it('normalises names: order, punctuation, plural and “Copy of”', () => {
    expect(nameKey('Copy of Linen Shirts')).toBe('linen shirt');
    expect(nameKey('Shirt, linen')).toBe('linen shirt');
    expect(nameKey('Demo Product 13')).not.toBe(nameKey('Demo Product 14'));
  });

  it('groups the same name written differently with nearly the same description', () => {
    const original = product({ title: 'Linen Shirt', description: html(SHIRT_COPY) });
    const reordered = product({
      title: 'Shirt, Linen',
      description: html(SHIRT_COPY.replace('relaxed', 'loose')),
    });
    const copy = product({ title: 'Copy of Linen Shirt', description: html(SHIRT_COPY) });
    const { findings, execution } = runContent(
      S.productsNearDuplicate,
      storeInput({ products: [original, reordered, copy, product()] }),
    );
    expect(findings).toHaveLength(1);
    const anchor = [original, reordered, copy].map((item) => item.externalId).sort()[0];
    expect(findings[0]?.entityKey).toBe(`near-duplicate:${anchor}`);
    expect(findings[0]?.detail).toBe(
      '3 products named “Linen Shirt” with nearly the same description',
    );
    expect(execution?.checked.size).toBe(4);
  });

  it('matches short descriptions only when they are identical', () => {
    const a = product({ title: 'Linen Shirt', description: html('') });
    const b = product({ title: 'Linen shirts', description: html('') });
    const c = product({ title: 'Wool Scarf', description: html('Warm.') });
    const d = product({ title: 'Scarf - Wool', description: html('Soft.') });
    const { findings } = runContent(
      S.productsNearDuplicate,
      storeInput({ products: [a, b, c, d] }),
    );
    expect(findings.map((finding) => finding.detail)).toEqual([
      '2 products named “Linen Shirt” with nearly the same description',
    ]);
  });

  it('ignores templated products, identical titles and different descriptions', () => {
    const products = [
      // Same template, different product numbers (the default builder copy).
      product({ title: 'Organic Shirt 1' }),
      product({ title: 'Organic Shirt 2' }),
      // Identical titles: the duplicate-title rule reports them.
      product({ title: 'Classic Tee', description: html(SHIRT_COPY) }),
      product({ title: 'Classic Tee', description: html(SHIRT_COPY) }),
      // Same name, different products.
      product({ title: 'Stoneware Mug', description: html(SHIRT_COPY) }),
      product({ title: 'Mug, Stoneware', description: html(MUG_COPY) }),
    ];
    const { findings } = runContent(S.productsNearDuplicate, storeInput({ products }));
    expect(findings).toEqual([]);
  });
});

describe('title terms written in different ways', () => {
  it('reports a term spelled with and without hyphen or space', () => {
    const products = [
      product({ title: 'Organic T-Shirt' }),
      product({ title: 'Classic T-Shirt' }),
      product({ title: 'Basic Tshirt' }),
      product({ title: 'Linen T Shirt' }),
    ];
    const { findings } = runContent(S.titleTermsInconsistent, storeInput({ products }));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.title).toBe('“T-Shirt” is written 3 ways in product titles');
    const rows = findings[0]?.evidence[0]?.kind === 'table' ? findings[0].evidence[0].rows : [];
    expect(rows).toEqual([
      ['T-Shirt', '2'],
      ['Tshirt', '1'],
      ['T Shirt', '1'],
    ]);
  });

  it('treats apostrophes alike and reports a dropped one', () => {
    const products = [
      product({ title: 'Men’s Linen Shirt' }),
      product({ title: "Men's Wool Socks" }),
      product({ title: 'Mens Scarf' }),
    ];
    const { findings } = runContent(S.titleTermsInconsistent, storeInput({ products }));
    expect(findings.map((finding) => finding.title)).toEqual([
      "“Men's” is written 2 ways in product titles",
    ]);
  });

  it('ignores case-only differences, numbers and short words', () => {
    const products = [
      product({ title: 'Linen Shirt' }),
      product({ title: 'LINEN SHIRT' }),
      product({ title: 'Socks 3-Pack' }),
      product({ title: 'Socks 3 Pack' }),
      product({ title: 'Eco Tee' }),
      product({ title: 'Ecotee' }),
    ];
    const { findings, execution } = runContent(S.titleTermsInconsistent, storeInput({ products }));
    expect(findings.map((finding) => finding.title)).toEqual([
      '“Eco Tee” is written 2 ways in product titles',
    ]);
    expect(execution?.applicable).toBeGreaterThan(1);
  });
});

describe('title capitalisation within a type', () => {
  it('classifies capitalisation styles', () => {
    expect(caseStyle('LINEN SHIRT')).toBe('UPPER');
    expect(caseStyle('linen shirt')).toBe('LOWER');
    expect(caseStyle('Linen Shirt with Pocket')).toBe('TITLE');
    expect(caseStyle('Linen shirt with pocket')).toBe('SENTENCE');
    expect(caseStyle('Linen Shirt by Acme')).toBe('TITLE');
    expect(caseStyle('iPhone case')).toBeNull();
    expect(caseStyle('Tee')).toBeNull();
    expect(caseStyle('Organic cotton Shirt')).toBeNull();
  });

  it('reports titles that break the type’s convention', () => {
    const products = [
      product({ title: 'Linen Shirt' }),
      product({ title: 'Oxford Shirt' }),
      product({ title: 'Flannel Shirt' }),
      product({ title: 'DENIM SHIRT' }),
      product({ title: 'LINEN TOTE', productType: 'Bags' }),
    ];
    const { findings, execution } = runContent(S.titleCaseInconsistent, storeInput({ products }));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toBe('Shirts: 1 of 4 titles differ from the usual Title Case');
    const rows = findings[0]?.evidence[0]?.kind === 'table' ? findings[0].evidence[0].rows : [];
    expect(rows).toEqual([['DENIM SHIRT', 'ALL CAPS']]);
    expect(execution?.applicable).toBe(1);
  });

  it('needs a clear convention and enough classifiable titles', () => {
    const even = [
      product({ title: 'Linen Shirt' }),
      product({ title: 'Oxford Shirt' }),
      product({ title: 'DENIM SHIRT' }),
      product({ title: 'FLANNEL SHIRT' }),
    ];
    expect(runContent(S.titleCaseInconsistent, storeInput({ products: even })).findings).toEqual(
      [],
    );
    const few = [product({ title: 'Linen Shirt' }), product({ title: 'DENIM SHIRT' })];
    const { findings, execution } = runContent(
      S.titleCaseInconsistent,
      storeInput({ products: few }),
    );
    expect(findings).toEqual([]);
    expect(execution?.status).toBe('NOT_APPLICABLE');
  });
});

describe('unit conversions', () => {
  it('flags a conversion that does not add up, wherever the measurement is', () => {
    const wrong = product({ description: html(`${SHIRT_COPY} Length 30 cm (10 in).`) });
    const right = product({ description: html(`${SHIRT_COPY} Length 30 cm (11.8 in).`) });
    const option = productWithVariants(['500 ml (12 fl oz)', '1 l (34 fl oz)']);
    const { findings, execution } = runContent(
      U.unitConversionWrong,
      storeInput({ products: [wrong, right, option, product()] }),
    );
    expect(keysOf(findings)).toEqual([wrong.externalId, option.externalId]);
    expect(findings[0]?.detail).toBe('30 cm is given as 10 in (≈ 11.81 in)');
    expect(findings[1]?.detail).toBe('500 ml is given as 12 fl oz (≈ 16.91 fl oz)');
    expect(execution?.applicable).toBe(3);
  });
});

describe('mixed units in one product', () => {
  it('is off by default', () => {
    const mixed = product({ description: html('Width 30 cm, depth 12 in.') });
    const result = runRules([U.unitsMixed], storeInput({ products: [mixed] }));
    expect(result.executions).toEqual([]);
  });

  it('flags one dimension given in both systems without pairing them', () => {
    const mixed = product({ description: html('Width 30 cm, depth 12 in.') });
    const paired = product({ description: html('Width 30 cm (11.8 in), depth 20 cm.') });
    const otherDimensions = product({ description: html('Width 30 cm, weight 2 lb.') });
    const { findings } = runContent(
      U.unitsMixed,
      storeInput({ products: [mixed, paired, otherDimensions] }),
      {},
    );
    expect(keysOf(findings)).toEqual([mixed.externalId]);
    expect(findings[0]?.detail).toBe('lengths in 30 cm and 12 in');
  });
});

describe('unit systems across a product type', () => {
  it('reports the products that use the other system', () => {
    const products = [
      product({ title: 'Wool Rug', productType: 'Rugs', description: html('Size 120 x 180 cm.') }),
      product({ title: 'Jute Rug', productType: 'Rugs', description: html('Size 160 x 230 cm.') }),
      product({ title: 'Silk Rug', productType: 'Rugs', description: html('Size 4 x 6 ft.') }),
      product({ title: 'Runner', productType: 'Rugs', description: html('Weighs 2 kg.') }),
    ];
    const { findings, execution } = runContent(
      U.unitsInconsistentAcrossType,
      storeInput({ products }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.entityKey).toMatch(/^units:[0-9a-f]+:length$/);
    expect(findings[0]?.detail).toBe('Rugs: 1 of 3 products give lengths in imperial units only');
    expect(findings[0]?.evidence[0]).toMatchObject({ items: ['Silk Rug'] });
    expect(execution?.applicable).toBe(1);
  });

  it('needs three products and both systems', () => {
    const metricOnly = [1, 2, 3].map((n) =>
      product({ productType: 'Rugs', description: html(`Size ${n}00 x 200 cm.`) }),
    );
    const { findings, execution } = runContent(
      U.unitsInconsistentAcrossType,
      storeInput({ products: metricOnly }),
    );
    expect(findings).toEqual([]);
    expect(execution?.checked.size).toBe(1);
    const two = [
      product({ productType: 'Rugs', description: html('Size 120 x 180 cm.') }),
      product({ productType: 'Rugs', description: html('Size 4 x 6 ft.') }),
    ];
    expect(
      runContent(U.unitsInconsistentAcrossType, storeInput({ products: two })).findings,
    ).toEqual([]);
  });
});

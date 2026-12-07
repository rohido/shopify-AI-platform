import { describe, expect, it } from 'vitest';
import {
  formatAmount,
  measurementsOf,
  measuresIn,
  pairsIn,
  quantitiesIn,
} from '../src/content/units.js';

const read = (text: string) => quantitiesIn(text).map((quantity) => quantity.text);
const values = (text: string) => quantitiesIn(text).map((quantity) => quantity.value);
const pairs = (text: string) => pairsIn(text, measuresIn(text));

describe('quantitiesIn', () => {
  it('reads metric and imperial values with their units', () => {
    expect(read('Width 30 cm, weight 1.2 kg, holds 500 ml')).toEqual(['30 cm', '1.2 kg', '500 ml']);
    expect(read('12 in wide, 5 lbs, 16 fl. oz., 2 gallons, 3 ft, 2 qt')).toEqual([
      '12 in',
      '5 lb',
      '16 fl oz',
      '2 gal',
      '3 ft',
      '2 qt',
    ]);
  });

  it('prefers the longest spelling (ml over m, lb over l, gal over g)', () => {
    expect(read('250ml 10mm 5mg 2lb 1gal 3 metres 2 Litres 500 Grams')).toEqual([
      '250 ml',
      '10 mm',
      '5 mg',
      '2 lb',
      '1 gal',
      '3 m',
      '2 l',
      '500 g',
    ]);
  });

  it('reads compact, hyphenated and inch-mark forms', () => {
    expect(read('a 12-inch pizza, 30cm tall, 15" laptop')).toEqual(['12 in', '30 cm', '15 in']);
  });

  it('reads decimal commas, thousands separators and fractions', () => {
    expect(values('2,5 kg')).toEqual([2.5]);
    expect(values('1,000 g')).toEqual([1000]);
    expect(values('1,000.5 g')).toEqual([1000.5]);
    expect(values('1/2 in')).toEqual([0.5]);
    expect(values('11 3/4 in')).toEqual([11.75]);
    expect(values('1½ in')).toEqual([1.5]);
  });

  it('ignores numbers that are not measurements', () => {
    expect(read('3 in 1 charger, 10 in stock, size 10 in black')).toEqual([]);
    expect(read('5 min, 4 GB, 5G, 3M tape, A4 paper, 5000 mAh, 100 gsm, 20 m², 8 cm²')).toEqual([]);
    expect(read('the "Model 3" edition, 12/2026')).toEqual([]);
  });

  it('reads every value of dimensions and ranges, but not pack counts', () => {
    expect(read('30 x 20 x 10 cm')).toEqual(['30 cm', '20 cm', '10 cm']);
    expect(read('12 in x 8 in')).toEqual(['12 in', '8 in']);
    expect(read('fits 15–18 cm wrists')).toEqual(['15 cm', '18 cm']);
    expect(read('2 to 3 kg')).toEqual(['2 kg', '3 kg']);
    expect(read('2 x 500 ml bottles')).toEqual(['500 ml']);
  });
});

describe('pairsIn', () => {
  it('pairs a value with its conversion and checks it', () => {
    expect(pairs('Length 30 cm (11.8 in)')[0]?.consistent).toBe(true);
    const [wrong] = pairs('Length 30 cm (10 in)');
    expect(wrong?.consistent).toBe(false);
    expect(formatAmount(wrong?.expected ?? 0)).toBe('11.81');
  });

  it('allows for rounding on either side', () => {
    expect(pairs('1 in / 2.5 cm')[0]?.consistent).toBe(true);
    expect(pairs('5 lb (2.3 kg)')[0]?.consistent).toBe(true);
    expect(pairs('2.3 kg (5 lb)')[0]?.consistent).toBe(true);
    expect(pairs('1/2 in (13 mm)')[0]?.consistent).toBe(true);
    expect(pairs('1 l ≈ 34 fl oz')[0]?.consistent).toBe(true);
  });

  it('pairs dimensions and ranges value by value', () => {
    const sides = pairs('30 x 20 x 10 cm (11.8 x 7.9 x 3.9 in)');
    expect(sides.map((pair) => pair.consistent)).toEqual([true, true, true]);
    expect(pairs('30 x 20 x 10 cm (11.8 x 7.9 x 5.9 in)').map((pair) => pair.consistent)).toEqual([
      true,
      true,
      false,
    ]);
    expect(pairs('15–18 cm (6–7 in)').map((pair) => pair.consistent)).toEqual([true, true]);
  });

  it('reads ounces next to a volume as fluid ounces, pack counts included', () => {
    const [pair] = pairs('2 x 500 ml (2 x 16.9 oz)');
    expect(pair?.imperial.unit).toBe('fl oz');
    expect(pair?.imperial.text).toBe('16.9 fl oz');
    expect(pair?.consistent).toBe(true);
  });

  it('pairs nothing across dimensions, systems or other words', () => {
    expect(pairs('30 cm (2 lb)')).toEqual([]);
    expect(pairs('30 cm (20 mm)')).toEqual([]);
    expect(pairs('30 cm wide and 12 in deep')).toEqual([]);
  });
});

describe('measurementsOf', () => {
  it('keeps the quantities given in one system only, by dimension', () => {
    const result = measurementsOf(['30 cm (11.8 in) wide', 'Depth 12 in', 'Weight 2 kg']);
    expect(result.quantities).toHaveLength(4);
    expect(result.pairs).toHaveLength(1);
    expect(result.unpaired.get('LENGTH')?.map((quantity) => quantity.text)).toEqual(['12 in']);
    expect(result.unpaired.get('WEIGHT')?.map((quantity) => quantity.text)).toEqual(['2 kg']);
    expect(result.unpaired.has('VOLUME')).toBe(false);
  });

  it('formats amounts for evidence', () => {
    expect(formatAmount(12)).toBe('12');
    expect(formatAmount(11.811)).toBe('11.81');
    expect(formatAmount(2.5)).toBe('2.5');
  });
});

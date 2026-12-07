/**
 * Measurements in product copy (P8-05): quantities with metric or imperial units, the pairs a
 * text gives in both systems ("30 cm (11.8 in)"), and whether a pair's conversion holds. Pure text
 * parsing; the rules decide what's worth reporting.
 */

export type Dimension = 'LENGTH' | 'WEIGHT' | 'VOLUME';
export type UnitSystem = 'METRIC' | 'IMPERIAL';

interface UnitSpec {
  unit: string;
  dimension: Dimension;
  system: UnitSystem;
  /** Size of one unit in the dimension's base: millimetres, grams or millilitres. */
  factor: number;
}

const UNITS: Readonly<Record<string, UnitSpec>> = {
  mm: { unit: 'mm', dimension: 'LENGTH', system: 'METRIC', factor: 1 },
  cm: { unit: 'cm', dimension: 'LENGTH', system: 'METRIC', factor: 10 },
  m: { unit: 'm', dimension: 'LENGTH', system: 'METRIC', factor: 1000 },
  in: { unit: 'in', dimension: 'LENGTH', system: 'IMPERIAL', factor: 25.4 },
  ft: { unit: 'ft', dimension: 'LENGTH', system: 'IMPERIAL', factor: 304.8 },
  yd: { unit: 'yd', dimension: 'LENGTH', system: 'IMPERIAL', factor: 914.4 },
  mg: { unit: 'mg', dimension: 'WEIGHT', system: 'METRIC', factor: 0.001 },
  g: { unit: 'g', dimension: 'WEIGHT', system: 'METRIC', factor: 1 },
  kg: { unit: 'kg', dimension: 'WEIGHT', system: 'METRIC', factor: 1000 },
  oz: { unit: 'oz', dimension: 'WEIGHT', system: 'IMPERIAL', factor: 28.3495 },
  lb: { unit: 'lb', dimension: 'WEIGHT', system: 'IMPERIAL', factor: 453.592 },
  ml: { unit: 'ml', dimension: 'VOLUME', system: 'METRIC', factor: 1 },
  cl: { unit: 'cl', dimension: 'VOLUME', system: 'METRIC', factor: 10 },
  l: { unit: 'l', dimension: 'VOLUME', system: 'METRIC', factor: 1000 },
  'fl oz': { unit: 'fl oz', dimension: 'VOLUME', system: 'IMPERIAL', factor: 29.5735 },
  qt: { unit: 'qt', dimension: 'VOLUME', system: 'IMPERIAL', factor: 946.353 },
  gal: { unit: 'gal', dimension: 'VOLUME', system: 'IMPERIAL', factor: 3785.41 },
};

/**
 * Spellings → unit; the longest match wins. Single-letter units stay lowercase (3M, 5G and size M
 * aren't measurements); litres also take "L".
 */
const SPELLINGS: readonly [RegExp, string][] = [
  [/^fl\.?\s?oz\.?/i, 'fl oz'],
  [/^fluid\s+ounces?/i, 'fl oz'],
  [/^(?:millimet(?:re|er)s?|mm)/i, 'mm'],
  [/^(?:centimet(?:re|er)s?|cm)/i, 'cm'],
  [/^met(?:re|er)s?/i, 'm'],
  [/^m(?![²³])/, 'm'],
  [/^(?:inches|inch|in\.?)/i, 'in'],
  [/^["″]/, 'in'],
  [/^(?:feet|foot|ft)/i, 'ft'],
  [/^(?:yards?|yd)/i, 'yd'],
  [/^(?:milligrams?|mg)/i, 'mg'],
  [/^(?:kilograms?|kgs?)/i, 'kg'],
  [/^grams?/i, 'g'],
  [/^g/, 'g'],
  [/^(?:pounds?|lbs?)/i, 'lb'],
  [/^(?:ounces?|oz)/i, 'oz'],
  [/^(?:millilit(?:re|er)s?|ml)/i, 'ml'],
  [/^(?:centilit(?:re|er)s?|cl)/i, 'cl'],
  [/^(?:lit(?:re|er)s?|[lL])/i, 'l'],
  [/^(?:quarts?|qt)/i, 'qt'],
  [/^(?:gallons?|gal)/i, 'gal'],
];

export interface Quantity {
  value: number;
  unit: string;
  dimension: Dimension;
  system: UnitSystem;
  /** In the dimension's base unit (mm, g, ml). */
  base: number;
  /** The rounding step the value was written with: 0.1 for "11.8", 0.25 for "3/4". */
  step: number;
  /** The value with its unit, e.g. "11.8 in" (also for one value of "30 x 20 cm"). */
  text: string;
  start: number;
  end: number;
}

/** One measurement as written: a value, or values sharing a unit ("30 x 20 x 10 cm", "15–18 cm"). */
export interface Measure {
  quantities: Quantity[];
  start: number;
  end: number;
}

const VULGAR = '½⅓⅔¼¾⅛⅜⅝⅞';
const FRACTIONS: Readonly<Record<string, number>> = {
  '½': 1 / 2,
  '⅓': 1 / 3,
  '⅔': 2 / 3,
  '¼': 1 / 4,
  '¾': 3 / 4,
  '⅛': 1 / 8,
  '⅜': 3 / 8,
  '⅝': 5 / 8,
  '⅞': 7 / 8,
};

/** "11 3/4", "3/4", "1½", "½", "2,5", "1,000", "11.8" — fraction forms first. */
const NUMBER = new RegExp(`\\d+\\s\\d+/\\d+|\\d+/\\d+|\\d*[${VULGAR}]|\\d+(?:[.,]\\d+)*`, 'y');
const NUMBER_START = new RegExp(`[\\d${VULGAR}]`, 'g');

function parseNumber(raw: string): { value: number; step: number } | null {
  const vulgar = new RegExp(`^(\\d*)([${VULGAR}])$`).exec(raw);
  if (vulgar) {
    return { value: Number(vulgar[1] || 0) + (FRACTIONS[vulgar[2] ?? ''] ?? 0), step: 1 / 8 };
  }
  const fraction = /^(?:(\d+)\s)?(\d+)\/(\d+)$/.exec(raw);
  if (fraction) {
    const denominator = Number(fraction[3]);
    return denominator === 0
      ? null
      : {
          value: Number(fraction[1] ?? 0) + Number(fraction[2]) / denominator,
          step: 1 / denominator,
        };
  }
  const lastDot = raw.lastIndexOf('.');
  const lastComma = raw.lastIndexOf(',');
  let normalized: string;
  if (lastDot >= 0 && lastComma >= 0) {
    // "1,000.5" or "1.000,5": the last separator is the decimal one.
    normalized =
      lastDot > lastComma ? raw.replace(/,/g, '') : raw.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(?:,\d{3})+$/.test(raw)) {
    normalized = raw.replace(/,/g, ''); // "1,000"
  } else {
    normalized = raw.replace(',', '.'); // "2,5"
  }
  const decimals = normalized.includes('.') ? (normalized.split('.')[1]?.length ?? 0) : 0;
  const value = Number(normalized);
  return Number.isFinite(value) ? { value, step: 10 ** -decimals } : null;
}

/** The longest unit spelling the text starts with ("ml" over "m", "lbs" over "l"). */
function longestSpelling(tail: string): { word: string; unit: string } | null {
  let best: { word: string; unit: string } | null = null;
  for (const [pattern, unit] of SPELLINGS) {
    const word = pattern.exec(tail)?.[0];
    if (word && (best === null || word.length > best.word.length)) {
      best = { word, unit };
    }
  }
  return best;
}

/**
 * Bare "in" is also a preposition ("3 in 1", "10 in stock", "size 10 in black"): it counts as
 * inches only before punctuation, the end, "x"/"by" or a dimension word ("12 in wide").
 */
const AFTER_INCHES =
  /^(?:\s*$|\s*[^\p{L}\p{N}\s]|\s+(?:x|×|by|wide|long|tall|high|deep|thick|across|diameter|dia|length|width|height|depth|thickness|circumference|[lwhd])(?![\p{L}\p{N}]))/iu;

/** A '"' after the number closes a quotation when an opening quote came before ('the "Model 3"'). */
function closesQuote(text: string, at: number): boolean {
  let open = 0;
  for (let index = 0; index < at; index += 1) {
    if (text[index] === '"' && !/\d/.test(text[index - 1] ?? '')) {
      open += 1;
    }
  }
  return open % 2 === 1;
}

interface UnitHit {
  spec: UnitSpec;
  end: number;
}

/** A unit right after a number ("30 cm", "30cm", "12-inch", '12"'), or null. */
function unitAt(text: string, from: number): UnitHit | null {
  const rest = text.slice(from);
  const gap = /^(?:\s{1,2}|-)?/.exec(rest)?.[0] ?? '';
  const spelled = longestSpelling(rest.slice(gap.length));
  if (!spelled) {
    return null;
  }
  const { word, unit } = spelled;
  // The inch mark only counts right after the digits ('12"'), never as a quote.
  if (word === '"' && (gap !== '' || closesQuote(text, from))) {
    return null;
  }
  if (word === '″' && gap !== '') {
    return null;
  }
  const after = rest.slice(gap.length + word.length);
  if (/^[\p{L}\p{N}]/u.test(after) && !word.endsWith('.')) {
    return null; // "5 min", "3 gb", "cm²": a longer word, not a unit.
  }
  if (/^in$/i.test(word) && !AFTER_INCHES.test(after)) {
    return null;
  }
  const spec = UNITS[unit];
  return spec ? { spec, end: from + gap.length + word.length } : null;
}

/** Between the values of one measure: "30 x 20 cm" (lengths only), "15–18 cm", "2 to 3 kg". */
const DIMENSIONS_SEPARATOR = /^\s*[x×*]\s*(?=\d)/i;
const RANGE_SEPARATOR = new RegExp(`^(?:\\s*[-–—]\\s*|\\s+to\\s+)(?=[\\d${VULGAR}])`, 'i');

interface RawValue {
  raw: string;
  start: number;
  end: number;
  unit: UnitHit | null;
  /** How this value joins the next one, if it does. */
  next: 'DIMENSIONS' | 'RANGE' | null;
}

/** The values from `start` on joined by "x", "-" or "to", each with its own unit if written. */
function valueRun(text: string, start: number): RawValue[] {
  const run: RawValue[] = [];
  let position = start;
  for (;;) {
    NUMBER.lastIndex = position;
    const raw = NUMBER.exec(text)?.[0];
    if (!raw) {
      break;
    }
    const end = position + raw.length;
    const unit = unitAt(text, end);
    const rest = text.slice(unit?.end ?? end);
    const dimensions = DIMENSIONS_SEPARATOR.exec(rest);
    const range = dimensions ? null : RANGE_SEPARATOR.exec(rest);
    run.push({
      raw,
      start: position,
      end,
      unit,
      next: dimensions ? 'DIMENSIONS' : range ? 'RANGE' : null,
    });
    const separator = dimensions ?? range;
    if (!separator) {
      break;
    }
    position = (unit?.end ?? end) + separator[0].length;
  }
  return run;
}

/** Turns a run into measures: each value takes its own unit or the next one written after it. */
function measuresOf(run: readonly RawValue[]): Measure[] {
  const resolved: (UnitHit | null)[] = [];
  let following: UnitHit | null = null;
  for (let index = run.length - 1; index >= 0; index -= 1) {
    following = run[index]?.unit ?? following;
    resolved[index] = following;
  }
  const measures: Measure[] = [];
  let current: Quantity[] = [];
  let currentEnd = 0;
  const flush = () => {
    const first = current[0];
    if (first) {
      measures.push({ quantities: current, start: first.start, end: currentEnd });
    }
    current = [];
  };
  run.forEach((value, index) => {
    const unit = resolved[index];
    const parsed = parseNumber(value.raw);
    if (!unit || !parsed || parsed.value <= 0) {
      flush();
      return;
    }
    // "2 x 500 ml" is two bottles, not a 2 ml side: only lengths read "x" as dimensions.
    if (value.next === 'DIMENSIONS' && unit.spec.dimension !== 'LENGTH') {
      return;
    }
    const last = current.at(-1);
    if (last && (last.system !== unit.spec.system || last.dimension !== unit.spec.dimension)) {
      flush();
    }
    current.push({
      value: parsed.value,
      unit: unit.spec.unit,
      dimension: unit.spec.dimension,
      system: unit.spec.system,
      base: parsed.value * unit.spec.factor,
      step: parsed.step,
      text: `${value.raw} ${unit.spec.unit}`,
      start: value.start,
      end: value.unit?.end ?? value.end,
    });
    currentEnd = value.unit?.end ?? value.end;
  });
  flush();
  return measures;
}

/** Every measurement with a length, weight or volume unit, in text order. */
export function measuresIn(text: string): Measure[] {
  const measures: Measure[] = [];
  let consumed = 0;
  for (const match of text.matchAll(NUMBER_START)) {
    const start = match.index ?? 0;
    if (start < consumed) {
      continue;
    }
    const previous = text[start - 1] ?? '';
    // Inside a longer token ("A4", "v2", "3D") or a number already read: not a measurement.
    if (
      /[\p{L}\p{N}]/u.test(previous) ||
      (/[.,/]/.test(previous) && /\d/.test(text[start - 2] ?? ''))
    ) {
      consumed = start + 1;
      continue;
    }
    const run = valueRun(text, start);
    const last = run.at(-1);
    consumed = last ? (last.unit?.end ?? last.end) : start + 1;
    measures.push(...measuresOf(run));
  }
  return measures;
}

/** Every quantity with a length, weight or volume unit, in text order. */
export function quantitiesIn(text: string): Quantity[] {
  return measuresIn(text).flatMap((measure) => measure.quantities);
}

/** What may sit between a value and its conversion: "30 cm (11.8 in)", "2 x 500 ml / 2 x 16.9 fl oz". */
const PAIR_GAP = /^\s*(?:[([/|≈~=]|approx\.?|ca\.?)?\s*(?:approx\.?|ca\.?)?\s*(?:\d+\s*[x×]\s*)?$/i;

export interface MeasurementPair {
  metric: Quantity;
  imperial: Quantity;
  /** The imperial side converted from the metric one, in the imperial unit. */
  expected: number;
  /** False when the stated conversion is off by more than rounding and 5%. */
  consistent: boolean;
}

/** Ounces next to a volume are fluid ounces. */
function asVolume(quantity: Quantity): Quantity {
  if (quantity.unit !== 'oz') {
    return quantity;
  }
  const spec = UNITS['fl oz'] as UnitSpec;
  return {
    ...quantity,
    unit: spec.unit,
    dimension: spec.dimension,
    base: quantity.value * spec.factor,
    text: `${quantity.text.slice(0, -2)}fl oz`,
  };
}

function pairOf(first: Quantity, second: Quantity): MeasurementPair | null {
  const a = second.dimension === 'VOLUME' ? asVolume(first) : first;
  const b = first.dimension === 'VOLUME' ? asVolume(second) : second;
  if (a.dimension !== b.dimension || a.system === b.system) {
    return null;
  }
  const metric = a.system === 'METRIC' ? a : b;
  const imperial = a.system === 'METRIC' ? b : a;
  const imperialFactor = UNITS[imperial.unit]?.factor ?? 1;
  const metricFactor = UNITS[metric.unit]?.factor ?? 1;
  // Either side may be the rounded one: allow both rounding steps, or 5%, whichever is larger.
  const allowed = Math.max(
    0.05 * Math.max(metric.base, imperial.base),
    (metric.step / 2) * metricFactor + (imperial.step / 2) * imperialFactor,
  );
  return {
    metric,
    imperial,
    expected: metric.base / imperialFactor,
    consistent: Math.abs(metric.base - imperial.base) <= allowed,
  };
}

/** Measures written next to each other in both systems, value by value. */
export function pairsIn(text: string, measures: readonly Measure[]): MeasurementPair[] {
  const pairs: MeasurementPair[] = [];
  for (let index = 0; index + 1 < measures.length; index += 1) {
    const first = measures[index] as Measure;
    const second = measures[index + 1] as Measure;
    if (
      first.quantities.length !== second.quantities.length ||
      !PAIR_GAP.test(text.slice(first.end, second.start))
    ) {
      continue;
    }
    const matched = first.quantities.flatMap((quantity, at) => {
      const pair = pairOf(quantity, second.quantities[at] as Quantity);
      return pair ? [pair] : [];
    });
    if (matched.length === first.quantities.length) {
      pairs.push(...matched);
      index += 1;
    }
  }
  return pairs;
}

export interface Measurements {
  quantities: Quantity[];
  pairs: MeasurementPair[];
  /** Quantities given in one system only, by dimension. */
  unpaired: Map<Dimension, Quantity[]>;
}

/** All measurements of a set of texts (title, description, option values…). */
export function measurementsOf(texts: readonly string[]): Measurements {
  const quantities: Quantity[] = [];
  const pairs: MeasurementPair[] = [];
  const unpaired = new Map<Dimension, Quantity[]>();
  for (const text of texts) {
    const measures = measuresIn(text);
    const paired = pairsIn(text, measures);
    const inPairs = new Set(paired.flatMap((pair) => [pair.metric.start, pair.imperial.start]));
    for (const quantity of measures.flatMap((measure) => measure.quantities)) {
      quantities.push(quantity);
      if (!inPairs.has(quantity.start)) {
        const list = unpaired.get(quantity.dimension) ?? [];
        list.push(quantity);
        unpaired.set(quantity.dimension, list);
      }
    }
    pairs.push(...paired);
  }
  return { quantities, pairs, unpaired };
}

/** Rounded for evidence: "11.81". */
export const formatAmount = (value: number): string =>
  Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');

import type { Box, RowBand } from '@qa/core';
import pixelmatch from 'pixelmatch';
import sharp, { type Sharp } from 'sharp';
import { pixelsIn } from './images.js';
import { isMask } from './stabilize.js';

/**
 * A page's screenshot next to the picture of its reference design (P10-03): the design is laid over
 * the page, its rows where the page shows them, and the pixels are compared. Masked regions and
 * rows only one of them has are left out.
 */

export interface ReferencePicture {
  image: Buffer;
  /**
   * Which rows of the page show which rows of the design, when its layers tell. Without them (an
   * uploaded screenshot) the pictures themselves say it.
   */
  bands?: readonly RowBand[];
}

export interface ReferenceComparison {
  /** The design laid over the page (WebP, as large as the page in CSS px); blank where it has nothing. */
  aligned: Buffer;
  /** Differences over a faded page (WebP). */
  diff: Buffer;
  width: number;
  height: number;
  /** Share of the compared pixels that differ (0–1). */
  changedRatio: number;
  /** Share of the page that was compared (0–1). */
  comparedRatio: number;
}

const CHANNELS = 4;
/** Design tools and browsers smooth letters differently: that isn't a difference. */
const THRESHOLD = 0.2;

interface Picture {
  data: Buffer;
  width: number;
  height: number;
}

async function pixelsOf(image: Sharp): Promise<Picture> {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** As wide as the page: a screenshot is scaled (it may be 2×), a frame is laid over by its middle. */
async function asWideAs(width: number, { image, bands }: ReferencePicture): Promise<Picture> {
  const own = (await sharp(image).metadata()).width;
  if (own === width) {
    return pixelsOf(sharp(image));
  }
  if (!bands) {
    return pixelsOf(sharp(image).resize({ width }));
  }
  const missing = width - own;
  const left = Math.floor(Math.abs(missing) / 2);
  const right = Math.abs(missing) - left;
  return pixelsOf(
    missing > 0
      ? sharp(image)
          .ensureAlpha()
          .extend({ left, right, background: { r: 0, g: 0, b: 0, alpha: 0 } })
      : sharp(image).extract({
          left,
          top: 0,
          width,
          height: (await sharp(image).metadata()).height,
        }),
  );
}

export async function compareWithReference(
  screenshot: Buffer,
  reference: ReferencePicture,
  /** The page's width in CSS px: screenshots of phones have two or three pixels for each. */
  width: number,
  /** Where the page changes by itself (CSS px): not compared. */
  masks: readonly Box[] = [],
): Promise<ReferenceComparison> {
  const page = await pixelsOf(sharp(screenshot).resize({ width }));
  const design = await asWideAs(width, reference);
  const bands = reference.bands ?? (await matchingRows(page, design));
  const row = width * CHANNELS;
  const over = Buffer.alloc(page.data.length);
  for (const { top, height, from } of bands) {
    const rows = Math.min(height, page.height - top, design.height - from);
    if (rows > 0) {
      design.data.copy(over, top * row, from * row, (from + rows) * row);
    }
  }
  const aligned = await sharp(over, { raw: { width, height: page.height, channels: CHANNELS } })
    .webp({ quality: 80 })
    .toBuffer();

  // What isn't compared is made the same on both sides.
  for (const at of pixelsIn(masks, width, page.height)) {
    over[at + 3] = 0;
  }
  let compared = 0;
  for (let at = 0; at < over.length; at += CHANNELS) {
    if (over[at + 3] === 0 || isMask(page.data, at)) {
      page.data.copy(over, at, at, at + CHANNELS);
    } else {
      compared += 1;
    }
  }
  const output = Buffer.alloc(page.data.length);
  const changed = pixelmatch(page.data, over, output, width, page.height, {
    threshold: THRESHOLD,
    includeAA: false,
    alpha: 0.2,
  });
  const diff = await sharp(output, { raw: { width, height: page.height, channels: CHANNELS } })
    .webp({ quality: 70 })
    .toBuffer();
  return {
    aligned,
    diff,
    width,
    height: page.height,
    changedRatio: compared === 0 ? 0 : changed / compared,
    comparedRatio: compared / (width * page.height),
  };
}

// ---------- which rows show the same, judged by the pixels ----------

/** A picture's rows, each described by this many greys. */
const GREYS = 48;
/** Rows are paired in strips this high (px). */
const STRIP = 4;
/** A strip is seen with its neighbourhood (px), so that half a strip more or less hardly shows. */
const SIGHT = 12;
/**
 * What leaving a strip out costs, in grey levels (0–255): less than showing a strip next to one
 * that looks different, more than the little differences between renderings of the same thing.
 */
const SKIP = 12;
/** Shorter runs of matching strips are chance (px). */
const MIN_RUN = 24;
const STEP = { both: 0, page: 1, design: 2 } as const;

interface Rows {
  greys: Float32Array;
  count: number;
}

async function rowsOf(picture: Picture): Promise<Rows> {
  const greys = await sharp(picture.data, {
    raw: { width: picture.width, height: picture.height, channels: CHANNELS },
  })
    .flatten({ background: '#ffffff' })
    .greyscale()
    .resize(GREYS, picture.height, { fit: 'fill' })
    .raw()
    .toBuffer();
  return { greys: Float32Array.from(greys), count: picture.height };
}

function stripsOf({ greys, count }: Rows): Rows {
  const strips = Math.max(1, Math.floor(count / STRIP));
  const seen = new Float32Array(strips * GREYS);
  const margin = (SIGHT - STRIP) / 2;
  for (let strip = 0; strip < strips; strip += 1) {
    const from = Math.max(0, strip * STRIP - margin);
    const to = Math.min(count, strip * STRIP + STRIP + margin);
    for (let row = from; row < to; row += 1) {
      for (let column = 0; column < GREYS; column += 1) {
        const at = strip * GREYS + column;
        seen[at] = (seen[at] ?? 0) + (greys[row * GREYS + column] ?? 0) / (to - from);
      }
    }
  }
  return { greys: seen, count: strips };
}

/** How different two rows look, in grey levels. */
function strangeness(a: Rows, rowA: number, b: Rows, rowB: number): number {
  let sum = 0;
  for (let column = 0; column < GREYS; column += 1) {
    sum += Math.abs((a.greys[rowA * GREYS + column] ?? 0) - (b.greys[rowB * GREYS + column] ?? 0));
  }
  return sum / GREYS;
}

/**
 * Finds the rows that show the same in two pictures, in order from the top, like a text diff finds
 * common lines: the cheapest way down both, pairing strips that look alike and skipping the rest.
 */
async function matchingRows(page: Picture, design: Picture): Promise<RowBand[]> {
  const [a, b] = await Promise.all([rowsOf(page), rowsOf(design)]);
  const runs = cheapestWay(stripsOf(a), stripsOf(b)).filter(({ height }) => height >= MIN_RUN);
  return toThePixel(joined(runs, a.count, b.count), a, b);
}

/** Runs of paired strips along the cheapest way down both pictures, from the top. */
function cheapestWay(a: Rows, b: Rows): RowBand[] {
  const columns = b.count + 1;
  const steps = new Uint8Array((a.count + 1) * columns);
  steps.fill(STEP.design, 1, columns);
  let above = Float32Array.from({ length: columns }, (_, column) => column * SKIP);
  for (let i = 1; i <= a.count; i += 1) {
    const here = new Float32Array(columns);
    here[0] = i * SKIP;
    steps[i * columns] = STEP.page;
    for (let j = 1; j < columns; j += 1) {
      const both = (above[j - 1] ?? 0) + strangeness(a, i - 1, b, j - 1);
      const skipPage = (above[j] ?? 0) + SKIP;
      const skipDesign = (here[j - 1] ?? 0) + SKIP;
      here[j] = Math.min(both, skipPage, skipDesign);
      steps[i * columns + j] =
        both <= skipPage && both <= skipDesign
          ? STEP.both
          : skipPage <= skipDesign
            ? STEP.page
            : STEP.design;
    }
    above = here;
  }
  const runs: RowBand[] = [];
  let [i, j] = [a.count, b.count];
  let goesOn = false;
  while (i > 0 && j > 0) {
    const step = steps[i * columns + j];
    i -= step === STEP.design ? 0 : 1;
    j -= step === STEP.page ? 0 : 1;
    if (step === STEP.both) {
      const below = goesOn ? runs.shift() : undefined;
      runs.unshift({ top: i * STRIP, from: j * STRIP, height: (below?.height ?? 0) + STRIP });
    }
    goesOn = step === STEP.both;
  }
  return runs;
}

/**
 * Between two runs, what is in both pictures but looks different (another photo) is laid over each
 * other from the top; what only one of them has stays blank.
 */
function joined(runs: readonly RowBand[], pageHeight: number, designHeight: number): RowBand[] {
  const [first, ...others] = runs;
  if (!first) {
    return [{ top: 0, from: 0, height: Math.min(pageHeight, designHeight) }];
  }
  const lead = Math.min(first.top, first.from);
  let band = { top: first.top - lead, from: first.from - lead, height: first.height + lead };
  const bands = [band];
  const growUntil = (top: number, from: number) => {
    const free = Math.min(top - band.top, from - band.from) - band.height;
    band.height += Math.max(0, free);
  };
  for (const run of others) {
    growUntil(run.top, run.from);
    if (run.top - run.from === band.top - band.from && band.top + band.height >= run.top) {
      band.height = run.top + run.height - band.top;
    } else {
      band = { ...run };
      bands.push(band);
    }
  }
  growUntil(pageHeight, designHeight);
  return bands;
}

/** Strips are a few pixels high: moves each band to where its rows match best. */
function toThePixel(bands: readonly RowBand[], page: Rows, design: Rows): RowBand[] {
  return bands.map((band) => {
    let best = { band, cost: Number.POSITIVE_INFINITY };
    for (const move of [0, 1, -1, 2, -2, 3, -3]) {
      const from = band.from + move;
      // What would lie above the design's first row or below its last one falls away.
      const cut = Math.max(0, -from);
      const height = Math.min(band.height, design.count - from) - cut;
      const moved = { top: band.top + cut, from: from + cut, height };
      let cost = 0;
      for (let row = 0; row < height; row += 1) {
        cost += strangeness(page, moved.top + row, design, moved.from + row);
      }
      if (height > 0 && cost / height < best.cost) {
        best = { band: moved, cost: cost / height };
      }
    }
    return best.band;
  });
}

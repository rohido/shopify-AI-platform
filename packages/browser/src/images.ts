import type { Box } from '@qa/core';
import pixelmatch from 'pixelmatch';
import sharp from 'sharp';
import { isMask } from './stabilize.js';

/** The longest side a WebP image can have (the format's own limit). */
export const WEBP_MAX_SIDE = 16_383;

/**
 * Screenshots and design renders are stored as WebP (PRD cost rule): ~10× smaller than PNG at
 * this quality. What lies beyond the format's limit is cut off, not scaled down, so a very long
 * page keeps its scale (its top is what gets compared).
 */
export async function toWebp(
  png: Buffer,
  quality = 80,
): Promise<{ image: Buffer; width: number; height: number }> {
  const image = sharp(png);
  const { width = 0, height = 0 } = await image.metadata();
  const fits = width <= WEBP_MAX_SIDE && height <= WEBP_MAX_SIDE;
  const { data, info } = await (fits
    ? image
    : image.extract({
        left: 0,
        top: 0,
        width: Math.min(width, WEBP_MAX_SIDE),
        height: Math.min(height, WEBP_MAX_SIDE),
      })
  )
    .webp({ quality })
    .toBuffer({ resolveWithObject: true });
  return { image: data, width: info.width, height: info.height };
}

/**
 * How many pixels a picture unpacks to, from its header alone: a file of a few kilobytes can fill
 * gigabytes. Null when it is no picture.
 */
export async function pixelCount(file: Buffer): Promise<number | null> {
  const size = await sharp(file)
    .metadata()
    .catch(() => null);
  return size && size.width * size.height;
}

/** Gallery thumbnail: the top of the page, `width` px wide. */
export function thumbnail(png: Buffer, width = 360, height = 480): Promise<Buffer> {
  return sharp(png)
    .resize({ width, height, fit: 'cover', position: 'top' })
    .webp({ quality: 70 })
    .toBuffer();
}

export interface VisualDiff {
  width: number;
  height: number;
  changedPixels: number;
  /** Changed share of the compared area (0–1), page-height change included. */
  changedRatio: number;
  /** Highlighted differences over a faded current image (WebP). */
  diff: Buffer;
  /** Where pixels changed inside the compared area, largest change first (image px). */
  regions: DiffRegion[];
  /** How much taller (positive) or shorter the current image is than the baseline (image px). */
  heightChange: number;
}

/** A box of a screenshot where pixels changed. */
export interface DiffRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  changedPixels: number;
}

/** Colour the comparison paints changed pixels with (anti-aliasing gets yellow). */
const DIFF_COLOR: [number, number, number] = [255, 0, 0];
/** Grid the changed pixels are grouped on (image px). */
const REGION_CELL = 32;
/** A cell with fewer changed pixels holds a stray dot, not a change. */
const REGION_MIN_CELL_PIXELS = 4;
/** Changed cells up to this many cells apart belong to one region (the lines of a paragraph). */
const REGION_BRIDGE = 2;
const MAX_REGIONS = 20;

/**
 * Groups the changed pixels of a comparison's output into boxes, largest change first: cells of a
 * coarse grid with enough changed pixels, joined with the changed cells near them.
 */
export function changedRegions(output: Buffer, width: number, height: number): DiffRegion[] {
  const cols = Math.ceil(width / REGION_CELL);
  const rows = Math.ceil(height / REGION_CELL);
  const counts = new Uint32Array(cols * rows);
  for (let y = 0; y < height; y += 1) {
    const row = Math.floor(y / REGION_CELL) * cols;
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      if (
        output[at] === DIFF_COLOR[0] &&
        output[at + 1] === DIFF_COLOR[1] &&
        output[at + 2] === DIFF_COLOR[2]
      ) {
        const cell = row + Math.floor(x / REGION_CELL);
        counts[cell] = (counts[cell] ?? 0) + 1;
      }
    }
  }
  const changed = (cell: number) => (counts[cell] ?? 0) >= REGION_MIN_CELL_PIXELS;
  const seen = new Uint8Array(cols * rows);
  const regions: DiffRegion[] = [];
  for (let start = 0; start < counts.length; start += 1) {
    if (seen[start] || !changed(start)) {
      continue;
    }
    seen[start] = 1;
    const queue = [start];
    let [left, top, right, bottom, pixels] = [cols, rows, 0, 0, 0];
    for (let index = 0; index < queue.length; index += 1) {
      const cell = queue[index] as number;
      const cx = cell % cols;
      const cy = Math.floor(cell / cols);
      left = Math.min(left, cx);
      top = Math.min(top, cy);
      right = Math.max(right, cx);
      bottom = Math.max(bottom, cy);
      pixels += counts[cell] ?? 0;
      for (
        let ny = Math.max(0, cy - REGION_BRIDGE);
        ny <= Math.min(rows - 1, cy + REGION_BRIDGE);
        ny += 1
      ) {
        for (
          let nx = Math.max(0, cx - REGION_BRIDGE);
          nx <= Math.min(cols - 1, cx + REGION_BRIDGE);
          nx += 1
        ) {
          const near = ny * cols + nx;
          if (!seen[near] && changed(near)) {
            seen[near] = 1;
            queue.push(near);
          }
        }
      }
    }
    const x = left * REGION_CELL;
    const y = top * REGION_CELL;
    regions.push({
      x,
      y,
      width: Math.min(width, (right + 1) * REGION_CELL) - x,
      height: Math.min(height, (bottom + 1) * REGION_CELL) - y,
      changedPixels: pixels,
    });
  }
  return regions.sort((a, b) => b.changedPixels - a.changedPixels).slice(0, MAX_REGIONS);
}

export interface CompareOptions {
  /** What either screenshot's page changes by itself there, in the pixels of the images: not compared. */
  masks?: readonly Box[];
  threshold?: number;
}

/** Every pixel of `masks` in an image `width` × `height`, by its place in the RGBA data. */
export function* pixelsIn(
  masks: readonly Box[],
  width: number,
  height: number,
): Generator<number, void> {
  for (const mask of masks) {
    const right = Math.min(width, Math.ceil(mask.x + mask.width));
    const bottom = Math.min(height, Math.ceil(mask.y + mask.height));
    for (let y = Math.max(0, Math.floor(mask.y)); y < bottom; y += 1) {
      for (let x = Math.max(0, Math.floor(mask.x)); x < right; x += 1) {
        yield (y * width + x) * 4;
      }
    }
  }
}

/**
 * Pixel comparison of two screenshots (P5-05) with an anti-aliasing tolerant threshold. Rows that
 * exist in only one image (the page got taller or shorter) count as changed; what is masked in
 * either doesn't, as a project may have added the mask since the baseline was taken.
 */
export async function compareScreenshots(
  baseline: Buffer,
  current: Buffer,
  { masks = [], threshold = 0.1 }: CompareOptions = {},
): Promise<VisualDiff> {
  const [base, next] = await Promise.all([
    sharp(baseline).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(current).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  const width = Math.min(base.info.width, next.info.width);
  const height = Math.min(base.info.height, next.info.height);
  const crop = async (source: Buffer, w: number) =>
    w === width
      ? source.subarray(0, width * height * 4)
      : sharp(source, { raw: { width: w, height: source.length / (w * 4), channels: 4 } })
          .extract({ left: 0, top: 0, width, height })
          .raw()
          .toBuffer();
  const [a, b] = await Promise.all([
    crop(base.data, base.info.width),
    crop(next.data, next.info.width),
  ]);
  for (let at = 0; at < a.length; at += 4) {
    if (isMask(a, at) || isMask(b, at)) {
      b.copy(a, at, at, at + 4);
    }
  }
  for (const at of pixelsIn(masks, width, height)) {
    b.copy(a, at, at, at + 4);
  }
  const output = Buffer.alloc(width * height * 4);
  const changedPixels = pixelmatch(a, b, output, width, height, {
    threshold,
    includeAA: false,
    alpha: 0.2,
    diffColor: DIFF_COLOR,
  });
  const tallest =
    Math.max(base.info.height, next.info.height) * Math.max(base.info.width, next.info.width);
  const extra = tallest - width * height;
  const diff = await sharp(output, { raw: { width, height, channels: 4 } })
    .webp({ quality: 70 })
    .toBuffer();
  return {
    width,
    height,
    changedPixels: changedPixels + extra,
    changedRatio: tallest === 0 ? 0 : (changedPixels + extra) / tallest,
    diff,
    regions: changedPixels === 0 ? [] : changedRegions(output, width, height),
    heightChange: next.info.height - base.info.height,
  };
}

/**
 * A part of a screenshot for a vision model (P12-03): the box (in the units of `cssWidth`, the
 * image's width in CSS px, so boxes measured in the page fit any device resolution), cut to the
 * image, scaled down to fit `maxSide`, as JPEG, a format every provider reads.
 */
export async function cropImage(
  image: Buffer,
  box: { x: number; y: number; width: number; height: number },
  options: { maxSide: number; cssWidth?: number },
): Promise<{ data: Buffer; width: number; height: number }> {
  const { width = 0, height = 0 } = await sharp(image).metadata();
  const scale = options.cssWidth ? width / options.cssWidth : 1;
  const left = Math.min(Math.max(0, Math.round(box.x * scale)), Math.max(0, width - 1));
  const top = Math.min(Math.max(0, Math.round(box.y * scale)), Math.max(0, height - 1));
  const { data, info } = await sharp(image)
    .extract({
      left,
      top,
      width: Math.max(1, Math.min(Math.round(box.width * scale), width - left)),
      height: Math.max(1, Math.min(Math.round(box.height * scale), height - top)),
    })
    .resize({
      width: options.maxSide,
      height: options.maxSide,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 80 })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Width the edges of an image are measured at, so that what is found in different images compares. */
export const ANALYSIS_WIDTH = 512;

/** What P8-04 measures on a downloaded image (pure numbers; rules judge them). */
export interface ImageSignals {
  /** Size of the analysed file. */
  width: number;
  height: number;
  format: string | null;
  /**
   * How many pixels its crispest edges take from light to dark, in a copy ANALYSIS_WIDTH px wide: one
   * or two in a sharp picture, whatever it shows. Null when the file is narrower than that, or has too
   * few edges to say.
   */
  edgeWidth: number | null;
  /** 64-bit difference hash (16 hex digits): near-identical pictures differ in few bits. */
  hash: string;
  /**
   * A 4×4 colour thumbnail (48 RGB values, row by row), to tell apart same-shaped pictures in
   * different colours: the whole-image average is dominated by the background.
   */
  colors: number[];
}

/** Transparent areas show on the page background, assumed white like most storefronts. */
const BACKGROUND = { r: 255, g: 255, b: 255 };

/** An edge: the brightness (0–255) goes up or down by at least this much without turning back… */
const EDGE_RISE = 40;
/** …within this many pixels: what takes longer is shading, like the backdrop of a studio photo. */
const EDGE_REACH = 48;
/** Fewer crossings of an edge than this (both sides of something 25 px high, twice) say nothing. */
const EDGES_NEEDED = 100;
/** The crispest tenth speaks for the picture: much of it may be out of focus on purpose. */
const CRISPEST = 0.1;

/** Where, between two neighbouring pixels, the brightness passes `level`. */
const crossing = (index: number, before: number, after: number, level: number): number =>
  index - 1 + (after === before ? 0 : (level - before) / (after - before));

/**
 * The widths of the edges along one line of pixels: from a tenth to nine tenths of each rise or fall.
 * Counting edges would call a plain product on a white backdrop blurry; their width doesn't depend on
 * how many there are, or on how strong they are.
 */
function edgesAlong(at: (index: number) => number, length: number, widths: number[]): void {
  let from = 0;
  let direction = 0;
  const close = (to: number) => {
    const start = at(from);
    const change = at(to) - start;
    if (Math.abs(change) < EDGE_RISE) {
      return;
    }
    const risen = (index: number) => Math.abs(at(index) - start);
    const low = Math.abs(change) * 0.1;
    const high = Math.abs(change) * 0.9;
    let begin: number | null = null;
    for (let index = from + 1; index <= to; index += 1) {
      const [before, after] = [risen(index - 1), risen(index)];
      if (begin === null && after >= low) {
        begin = crossing(index, before, after, low);
      }
      if (begin !== null && after >= high) {
        const width = crossing(index, before, after, high) - begin;
        if (width <= EDGE_REACH) {
          widths.push(width);
        }
        return;
      }
    }
  };
  for (let index = 1; index < length; index += 1) {
    const step = Math.sign(at(index) - at(index - 1));
    if (step !== 0 && step !== direction) {
      if (direction !== 0) {
        close(index - 1);
      }
      from = index - 1;
      direction = step;
    }
  }
  if (direction !== 0) {
    close(length - 1);
  }
}

function edgeWidthOf(grey: Buffer, width: number, height: number): number | null {
  const widths: number[] = [];
  for (let y = 0; y < height; y += 1) {
    edgesAlong((x) => grey[y * width + x] ?? 0, width, widths);
  }
  for (let x = 0; x < width; x += 1) {
    edgesAlong((y) => grey[y * width + x] ?? 0, height, widths);
  }
  if (widths.length < EDGES_NEEDED) {
    return null;
  }
  widths.sort((a, b) => a - b);
  return widths[Math.floor(widths.length * CRISPEST)] ?? null;
}

/** How sharp an image file is, what it shows (as a perceptual hash) and in which colours. */
export async function imageSignals(file: Buffer): Promise<ImageSignals> {
  const source = sharp(file, { limitInputPixels: 50_000_000 })
    .rotate()
    .flatten({ background: BACKGROUND });
  const [grey, tiny, swatch] = await Promise.all([
    source
      .clone()
      .resize({ width: ANALYSIS_WIDTH, withoutEnlargement: true })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true }),
    // Difference hash: 9×8 grey pixels, one bit per horizontal neighbour pair.
    source.clone().resize(9, 8, { fit: 'fill' }).greyscale().raw().toBuffer(),
    source.clone().resize(4, 4, { fit: 'fill' }).removeAlpha().raw().toBuffer(),
  ]);
  const metadata = await sharp(file).metadata();
  let bits = 0n;
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const left = tiny[y * 9 + x] ?? 0;
      const right = tiny[y * 9 + x + 1] ?? 0;
      bits = (bits << 1n) | (left < right ? 1n : 0n);
    }
  }
  const { width, height } = grey.info;
  return {
    width: metadata.autoOrient?.width ?? metadata.width ?? width,
    height: metadata.autoOrient?.height ?? metadata.height ?? height,
    format: metadata.format ?? null,
    edgeWidth: width >= ANALYSIS_WIDTH ? edgeWidthOf(grey.data, width, height) : null,
    hash: bits.toString(16).padStart(16, '0'),
    colors: [...swatch],
  };
}

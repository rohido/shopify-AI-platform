import pixelmatch from 'pixelmatch';
import sharp from 'sharp';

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
}

/**
 * Pixel comparison of two screenshots (P5-05) with an anti-aliasing tolerant threshold. Rows that
 * exist in only one image (the page got taller or shorter) count as changed.
 */
export async function compareScreenshots(
  baseline: Buffer,
  current: Buffer,
  threshold = 0.1,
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
  const output = Buffer.alloc(width * height * 4);
  const changedPixels = pixelmatch(a, b, output, width, height, {
    threshold,
    includeAA: false,
    alpha: 0.2,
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
  };
}

/** Width the sharpness of an image is measured at, so scores of different images compare. */
export const ANALYSIS_WIDTH = 512;

/** What P8-04 measures on a downloaded image (pure numbers; rules judge them). */
export interface ImageSignals {
  /** Size of the analysed file. */
  width: number;
  height: number;
  format: string | null;
  /**
   * Variance of the Laplacian of the grey image at ANALYSIS_WIDTH px wide: few crisp edges give a
   * low value. Null when the file is narrower than that (scores wouldn't compare).
   */
  sharpness: number | null;
  /** Standard deviation of grey levels (0–255); near 0 is a flat, empty-looking image. */
  contrast: number;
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

function laplacianVariance(grey: Buffer, width: number, height: number): number {
  let sum = 0;
  let squares = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const value =
        (grey[i - width] ?? 0) +
        (grey[i + width] ?? 0) +
        (grey[i - 1] ?? 0) +
        (grey[i + 1] ?? 0) -
        4 * (grey[i] ?? 0);
      sum += value;
      squares += value * value;
      count += 1;
    }
  }
  if (count === 0) {
    return 0;
  }
  const mean = sum / count;
  return squares / count - mean * mean;
}

function standardDeviation(values: Buffer): number {
  if (values.length === 0) {
    return 0;
  }
  let sum = 0;
  for (const value of values) {
    sum += value;
  }
  const mean = sum / values.length;
  let squares = 0;
  for (const value of values) {
    squares += (value - mean) ** 2;
  }
  return Math.sqrt(squares / values.length);
}

/** Sharpness, contrast, a perceptual hash and the average colour of an image file. */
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
    sharpness: width >= ANALYSIS_WIDTH ? laplacianVariance(grey.data, width, height) : null,
    contrast: standardDeviation(grey.data),
    hash: bits.toString(16).padStart(16, '0'),
    colors: [...swatch],
  };
}

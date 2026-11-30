import pixelmatch from 'pixelmatch';
import sharp from 'sharp';

/** Screenshots are stored as WebP (PRD cost rule): ~10× smaller than PNG at this quality. */
export async function toWebp(
  png: Buffer,
  quality = 80,
): Promise<{ image: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(png).webp({ quality }).toBuffer({ resolveWithObject: true });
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

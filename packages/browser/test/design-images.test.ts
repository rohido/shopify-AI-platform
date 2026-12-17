import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { compareWithReference, MASK_COLOR } from '../src/index.js';

const WIDTH = 600;

interface Part {
  height: number;
  /** Lines of “text”: dark bars of uneven length, which follow the seed. */
  lines?: number;
  seed?: number;
  fill?: string;
}

/** A page made of parts below each other, drawn at `scale` pixels per CSS px. */
function picture(parts: readonly Part[], scale = 1, width = WIDTH): Promise<Buffer> {
  let y = 0;
  const shapes = parts.flatMap(({ height, lines = 0, seed = 0, fill = '#ffffff' }) => {
    const top = y;
    y += height;
    return [
      `<rect x="0" y="${top}" width="${width}" height="${height}" fill="${fill}"/>`,
      ...Array.from({ length: lines }, (_, line) => {
        const length = 120 + ((seed * 97 + line * 61) % 380);
        return `<rect x="${24 + ((seed * 31) % 60)}" y="${top + 16 + line * 24}" width="${length}" height="14" fill="#1a1a1a"/>`;
      }),
    ];
  });
  return sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${y * scale}" viewBox="0 0 ${width} ${y}">${shapes.join('')}</svg>`,
    ),
  )
    .png()
    .toBuffer();
}

const HEADER: Part = { height: 80, lines: 1, seed: 1 };
const TEXT: Part = { height: 240, lines: 8, seed: 2 };
const PHOTO: Part = { height: 300, fill: '#88aacc' };
const FOOTER: Part = { height: 160, lines: 4, seed: 3, fill: '#f0f0f0' };
const PAGE = [HEADER, TEXT, PHOTO, { ...TEXT, lines: 6, seed: 4 }, FOOTER];

const colorAt = async (image: Buffer, x: number, y: number) => {
  const { data } = await sharp(image)
    .ensureAlpha()
    .extract({ left: x, top: y, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data];
};

describe('a page laid over its reference design (P10-03)', () => {
  it('finds nothing on the same page, whatever the resolution of either picture', async () => {
    const result = await compareWithReference(
      await picture(PAGE, 2),
      { image: await picture(PAGE, 3) },
      WIDTH,
    );
    expect(result).toMatchObject({ width: WIDTH, height: 1020, comparedRatio: 1 });
    expect(result.changedRatio).toBeLessThan(0.005);
  });

  it('lays an uploaded screenshot where the page shows its parts', async () => {
    // A bar on top, a taller photo and one section fewer: everything below moves.
    const page = [{ height: 46, fill: '#cc2200' }, HEADER, TEXT, { ...PHOTO, height: 410 }, FOOTER];
    const design = [HEADER, TEXT, PHOTO, FOOTER];
    const [shown, wanted] = [await picture(page), await picture(design)];
    const result = await compareWithReference(shown, { image: wanted }, WIDTH);
    expect(result.changedRatio).toBeLessThan(0.02);
    // The bar is the page's alone, and so are the photo's extra rows.
    expect(result.comparedRatio).toBeCloseTo(1 - (46 + 110) / 936, 1);
    expect((await colorAt(result.aligned, 10, 20))[3]).toBe(0);
    expect((await colorAt(result.aligned, 10, 900))[0]).toBeGreaterThan(230);
  });

  it('shows another photo as a difference in its place', async () => {
    const page = [HEADER, TEXT, { ...PHOTO, fill: '#aa3355' }, FOOTER];
    const result = await compareWithReference(
      await picture(page),
      { image: await picture([HEADER, TEXT, PHOTO, FOOTER]) },
      WIDTH,
    );
    expect(result.comparedRatio).toBeGreaterThan(0.99);
    expect(result.changedRatio).toBeCloseTo(300 / 780, 1);
    const [red = 0, green = 0] = await colorAt(result.diff, 300, 450);
    expect(red).toBeGreaterThan(green + 60);
  });

  it('follows the rows a design’s layers give, and lays a narrower frame over the middle', async () => {
    const result = await compareWithReference(
      await picture([{ height: 100, fill: '#cc2200' }, TEXT]),
      {
        image: await picture([TEXT], 1, WIDTH - 40),
        bands: [{ top: 100, height: 240, from: 0 }],
      },
      WIDTH,
    );
    expect(result.comparedRatio).toBeCloseTo((240 / 340) * ((WIDTH - 40) / WIDTH), 2);
    expect((await colorAt(result.aligned, 5, 200))[3]).toBe(0);
    expect((await colorAt(result.aligned, 300, 50))[3]).toBe(0);
    expect((await colorAt(result.aligned, 560, 110))[3]).toBe(255);
  });

  it('leaves masked regions out', async () => {
    const page = [HEADER, { ...PHOTO, fill: MASK_COLOR }, TEXT];
    const result = await compareWithReference(
      await picture(page, 2),
      { image: await picture([HEADER, PHOTO, TEXT]), bands: [{ top: 0, height: 620, from: 0 }] },
      WIDTH,
    );
    expect(result.changedRatio).toBeLessThan(0.01);
    expect(result.comparedRatio).toBeCloseTo(320 / 620, 1);
  });

  it('leaves out what the page says changes by itself', async () => {
    const result = await compareWithReference(
      await picture([HEADER, { ...PHOTO, fill: '#123456' }, TEXT], 2),
      { image: await picture([HEADER, PHOTO, TEXT]), bands: [{ top: 0, height: 620, from: 0 }] },
      WIDTH,
      [{ x: 0, y: HEADER.height, width: WIDTH, height: PHOTO.height }],
    );
    expect(result.changedRatio).toBeLessThan(0.01);
    expect(result.comparedRatio).toBeCloseTo(320 / 620, 1);
  });

  it('copes with pictures that have nothing in common', async () => {
    const result = await compareWithReference(
      await picture([{ height: 500, fill: '#000000' }]),
      { image: await picture([{ height: 200, fill: '#ffffff' }]) },
      WIDTH,
    );
    expect(result.changedRatio).toBe(1);
    expect(result.comparedRatio).toBeCloseTo(0.4, 2);
  });
});

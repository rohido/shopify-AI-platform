import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { imageSignals, toWebp, WEBP_MAX_SIDE } from '../src/index.js';

/** A deterministic product-shot-like scene: shapes with crisp edges on a light background. */
function scene(seed: number, fill = '#1f3a5f', size = 800): Promise<Buffer> {
  let state = seed;
  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const shapes = Array.from({ length: 7 }, () => {
    const x = Math.round(next() * size * 0.7);
    const y = Math.round(next() * size * 0.7);
    const w = Math.round(40 + next() * size * 0.25);
    const h = Math.round(40 + next() * size * 0.25);
    return next() > 0.5
      ? `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`
      : `<circle cx="${x + w / 2}" cy="${y + h / 2}" r="${Math.min(w, h) / 2}" fill="${fill}" opacity="0.7"/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="#f6f4ef"/>${shapes}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}

const distance = (a: string, b: string): number => {
  let bits = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (bits > 0n) {
    count += Number(bits & 1n);
    bits >>= 1n;
  }
  return count;
};
/** Largest RGB distance between matching cells of two 4×4 colour thumbnails. */
const colorGap = (a: number[], b: number[]) => {
  let largest = 0;
  for (let cell = 0; cell < a.length; cell += 3) {
    const gap = Math.hypot(
      (a[cell] ?? 0) - (b[cell] ?? 0),
      (a[cell + 1] ?? 0) - (b[cell + 1] ?? 0),
      (a[cell + 2] ?? 0) - (b[cell + 2] ?? 0),
    );
    largest = Math.max(largest, gap);
  }
  return largest;
};

describe('image signals (P8-04)', () => {
  it('score a blurred copy far less sharp than the original', async () => {
    const original = await scene(1);
    const blurred = await sharp(original).blur(6).jpeg({ quality: 90 }).toBuffer();
    const [crisp, soft] = await Promise.all([imageSignals(original), imageSignals(blurred)]);
    expect(crisp).toMatchObject({ width: 800, height: 800, format: 'jpeg' });
    expect(crisp.sharpness).toBeGreaterThan(50);
    expect(soft.sharpness).toBeLessThan((crisp.sharpness ?? 0) * 0.25);
  });

  it('give re-encoded and resized copies the same hash, other pictures a different one', async () => {
    const original = await scene(2);
    const copy = await sharp(original).resize(600).jpeg({ quality: 60 }).toBuffer();
    const [a, b, other] = await Promise.all([
      imageSignals(original),
      imageSignals(copy),
      imageSignals(await scene(3)),
    ]);
    expect(distance(a.hash, b.hash)).toBeLessThanOrEqual(4);
    expect(colorGap(a.colors, b.colors)).toBeLessThan(24);
    expect(distance(a.hash, other.hash)).toBeGreaterThan(12);
  });

  it('tell same-layout pictures in different colours apart by colour', async () => {
    const [navy, red] = await Promise.all([
      imageSignals(await scene(4, '#1f3a5f')),
      imageSignals(await scene(4, '#d43c2f')),
    ]);
    expect(distance(navy.hash, red.hash)).toBeLessThanOrEqual(8);
    expect(colorGap(navy.colors, red.colors)).toBeGreaterThan(48);
  });

  it('report flat images by contrast and leave small ones unscored', async () => {
    const flat = await sharp({
      create: { width: 600, height: 600, channels: 3, background: '#f2f2f2' },
    })
      .png()
      .toBuffer();
    const small = await sharp(await scene(5))
      .resize(300)
      .toBuffer();
    const [blank, tiny] = await Promise.all([imageSignals(flat), imageSignals(small)]);
    expect(blank.contrast).toBeLessThan(1);
    expect(tiny).toMatchObject({ width: 300, sharpness: null });
  });
});

describe('WebP storage', () => {
  it('cuts what lies beyond the format’s limit instead of scaling the page down', async () => {
    const tall = await sharp({
      create: { width: 40, height: WEBP_MAX_SIDE + 600, channels: 3, background: '#336699' },
    })
      .png()
      .toBuffer();
    const stored = await toWebp(tall);
    expect([stored.width, stored.height]).toEqual([40, WEBP_MAX_SIDE]);
    const small = await toWebp(
      await sharp({ create: { width: 30, height: 20, channels: 3, background: '#000' } })
        .png()
        .toBuffer(),
    );
    expect([small.width, small.height]).toEqual([30, 20]);
  });
});

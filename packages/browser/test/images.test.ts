import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  compareScreenshots,
  cropImage,
  imageSignals,
  toWebp,
  WEBP_MAX_SIDE,
} from '../src/index.js';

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
  /** A plain product on a backdrop that gets darker towards the floor: few edges, all of them crisp. */
  const studio = () =>
    sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1600"><defs><linearGradient id="floor" x2="0" y2="1"><stop offset="0.3" stop-color="#fff"/><stop offset="1" stop-color="#b8b8b8"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#floor)"/><rect x="450" y="560" width="700" height="480" rx="20" fill="#d0a020"/></svg>`,
      ),
    )
      .jpeg({ quality: 85 })
      .toBuffer();

  it('tell soft edges from crisp ones, however few there are', async () => {
    const width = async (picture: Buffer) => (await imageSignals(picture)).edgeWidth ?? 0;
    for (const picture of [await scene(1), await studio()]) {
      const { width: size = 0 } = await sharp(picture).metadata();
      expect(await width(picture)).toBeLessThan(2);
      // Out of focus by two pixels in a copy 512 px wide, and by more.
      const blurred = (by: number) =>
        sharp(picture)
          .blur((by * size) / 512)
          .jpeg({ quality: 85 })
          .toBuffer();
      expect(await width(await blurred(2))).toBeGreaterThan(3.5);
      expect(await width(await blurred(4))).toBeGreaterThan(7);
      // A thumbnail stretched up to the size of a photo.
      const thumbnail = await sharp(picture).resize({ width: 100 }).toBuffer();
      const stretched = await sharp(thumbnail).resize({ width: size }).toBuffer();
      expect(await width(stretched)).toBeGreaterThan(3.5);
    }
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

  it('say nothing about the sharpness of flat pictures and of small ones', async () => {
    const flat = await sharp({
      create: { width: 600, height: 600, channels: 3, background: '#f2f2f2' },
    })
      .png()
      .toBuffer();
    const small = await sharp(await scene(5))
      .resize(300)
      .toBuffer();
    const [blank, tiny] = await Promise.all([imageSignals(flat), imageSignals(small)]);
    expect(blank.edgeWidth).toBeNull();
    expect(tiny).toMatchObject({ width: 300, edgeWidth: null });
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

/** A white page with dark boxes, as PNG. */
function page(boxes: { x: number; y: number; width: number; height: number }[], height = 600) {
  const rects = boxes
    .map(
      (box) =>
        `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="#111"/>`,
    )
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="${height}"><rect width="100%" height="100%" fill="#fff"/>${rects}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

describe('visual diff regions (P12-03)', () => {
  const banner = { x: 40, y: 40, width: 100, height: 60 };
  const price = { x: 200, y: 400, width: 120, height: 30 };
  const inside = (
    region: { x: number; y: number; width: number; height: number },
    box: typeof banner,
  ) =>
    region.x <= box.x &&
    region.y <= box.y &&
    region.x + region.width >= box.x + box.width &&
    region.y + region.height >= box.y + box.height;

  it('boxes each separate change, largest first', async () => {
    const diff = await compareScreenshots(await page([]), await page([banner, price]));
    expect(diff.heightChange).toBe(0);
    expect(diff.regions).toHaveLength(2);
    const [first, second] = diff.regions;
    expect(first && inside(first, banner)).toBe(true);
    expect(second && inside(second, price)).toBe(true);
    expect(first?.changedPixels).toBe(banner.width * banner.height);
    // Boxes follow the grid, so they stay close to the change.
    expect(first && first.width * first.height).toBeLessThan(4 * banner.width * banner.height);
  });

  it('joins nearby changes into one region and leaves stray dots out', async () => {
    const lines = [0, 1, 2].map((line) => ({ x: 40, y: 200 + line * 24, width: 300, height: 8 }));
    const dot = { x: 380, y: 20, width: 1, height: 2 };
    const diff = await compareScreenshots(await page([]), await page([...lines, dot]));
    expect(diff.regions).toHaveLength(1);
    expect(
      diff.regions[0] && inside(diff.regions[0], { x: 40, y: 200, width: 300, height: 56 }),
    ).toBe(true);
    expect((await compareScreenshots(await page([]), await page([]))).regions).toEqual([]);
  });

  it('leaves out what either page changes by itself', async () => {
    const [before, after] = [await page([banner]), await page([price])];
    const diff = await compareScreenshots(before, after, { masks: { before: [], now: [banner] } });
    expect(diff.regions).toHaveLength(1);
    expect(diff.regions[0] && inside(diff.regions[0], price)).toBe(true);
    // A mask may reach beyond the picture, or lie outside of it.
    const off = { x: -50, y: 590, width: 9_000, height: 9_000 };
    const all = await compareScreenshots(before, after, {
      masks: { before: [banner, off], now: [price] },
    });
    expect(all).toMatchObject({ changedPixels: 0, regions: [] });
  });

  describe('below what changes by itself', () => {
    /** Suggested products of this height, and a footer under them. */
    const shop = (height: number, footer = { x: 40, width: 120 }) => {
      const suggested = { x: 0, y: 100, width: 400, height };
      const top = suggested.y + height;
      return {
        region: suggested,
        picture: page(
          [
            { x: 20, y: 20, width: 80, height: 20 },
            { x: 30 + height / 10, y: 120, width: 60, height: height - 40 },
            { ...footer, y: top + 60, height: 40 },
            { x: 300, y: top + 90, width: 60, height: 12 },
          ],
          top + 200,
        ),
      };
    };
    const compare = async (before: ReturnType<typeof shop>, now: ReturnType<typeof shop>) =>
      compareScreenshots(await before.picture, await now.picture, {
        masks: { before: [before.region], now: [now.region] },
      });

    it('doesn’t take a footer that moved along for a change', async () => {
      for (const [before, now] of [
        [shop(318), shop(300)],
        [shop(300), shop(318)],
      ] as const) {
        expect(await compare(before, now)).toMatchObject({ changedPixels: 0, regions: [] });
      }
    });

    it('still finds what changed down there, and only that', async () => {
      const diff = await compare(shop(318), shop(300, { x: 40, width: 200 }));
      expect(diff.regions).toHaveLength(1);
      expect(
        diff.regions[0] && inside(diff.regions[0], { x: 160, y: 460, width: 80, height: 40 }),
      ).toBe(true);
      expect(diff.changedPixels).toBe(80 * 40);
    });

    it('leaves the page where it is when the region only lies over it', async () => {
      const bar = (height: number) => ({ x: 0, y: 0, width: 400, height });
      const same = [await page([price]), await page([price])] as const;
      const diff = await compareScreenshots(...same, {
        masks: { before: [bar(40)], now: [bar(60)] },
      });
      expect(diff.changedPixels).toBe(0);
      const changed = await compareScreenshots(same[0], await page([{ ...price, width: 60 }]), {
        masks: { before: [bar(40)], now: [bar(60)] },
      });
      expect(changed.changedPixels).toBe(60 * price.height);
    });
  });

  it('reports a page that got taller', async () => {
    const diff = await compareScreenshots(await page([]), await page([], 700));
    expect(diff.heightChange).toBe(100);
    expect(diff.regions).toEqual([]);
  });

  it('crops a box for a vision model, cut to the image, scaled to fit, in CSS px', async () => {
    const image = await page([banner]);
    const crop = await cropImage(
      image,
      { x: 300, y: 500, width: 400, height: 400 },
      { maxSide: 64 },
    );
    expect([crop.width, crop.height]).toEqual([64, 64]);
    expect((await sharp(crop.data).metadata()).format).toBe('jpeg');
    const small = await cropImage(image, { x: 0, y: 0, width: 50, height: 20 }, { maxSide: 768 });
    expect([small.width, small.height]).toEqual([50, 20]);
    // The same image taken at 2×: a box in CSS px covers twice the pixels.
    const sharp2x = await sharp(image).resize({ width: 800 }).png().toBuffer();
    const css = await cropImage(sharp2x, banner, { maxSide: 768, cssWidth: 400 });
    expect([css.width, css.height]).toEqual([banner.width * 2, banner.height * 2]);
  });
});

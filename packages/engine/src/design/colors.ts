/** Colors here are `#rrggbb`, or `#rrggbbaa` when translucent: how designs and pages report them. */

type Lab = readonly [lightness: number, a: number, b: number];

const channel = (color: string, at: number) => Number.parseInt(color.slice(at, at + 2), 16);

export const alphaOf = (color: string): number =>
  color.length === 9 ? channel(color, 7) / 255 : 1;

/** What a color looks like on an opaque one below it. */
export function flatten(color: string, below: string): string {
  const alpha = alphaOf(color);
  if (alpha === 1) {
    return color.slice(0, 7);
  }
  const mixed = [1, 3, 5].map((at) =>
    Math.round(channel(color, at) * alpha + channel(below, at) * (1 - alpha))
      .toString(16)
      .padStart(2, '0'),
  );
  return `#${mixed.join('')}`;
}

/** sRGB (D65) to CIELAB. */
function labOf(color: string): Lab {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const value = channel(color, at) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const [x = 0, y = 0, z = 0] = [
    (0.4124564 * red + 0.3575761 * green + 0.1804375 * blue) / 0.95047,
    0.2126729 * red + 0.7151522 * green + 0.072175 * blue,
    (0.0193339 * red + 0.119192 * green + 0.9503041 * blue) / 1.08883,
  ].map((value) =>
    value > 216 / 24389 ? Math.cbrt(value) : (24389 / 27 / 116) * value + 16 / 116,
  );
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const degrees = (radians: number) => (radians * 180) / Math.PI;
const radians = (angle: number) => (angle * Math.PI) / 180;

/**
 * How different two Lab colors look (CIEDE2000): about 1 is the least people notice side by side,
 * 2 to 3 shows at a glance.
 */
export function labDistance([l1, a1, b1]: Lab, [l2, a2, b2]: Lab): number {
  const meanChroma = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const g = 0.5 * (1 - Math.sqrt(meanChroma ** 7 / (meanChroma ** 7 + 25 ** 7)));
  const [c1, c2] = [Math.hypot((1 + g) * a1, b1), Math.hypot((1 + g) * a2, b2)];
  const hue = (a: number, b: number) =>
    a === 0 && b === 0 ? 0 : (degrees(Math.atan2(b, (1 + g) * a)) + 360) % 360;
  const [h1, h2] = [hue(a1, b1), hue(a2, b2)];
  const grey = c1 * c2 === 0;
  let hueStep = grey ? 0 : h2 - h1;
  if (Math.abs(hueStep) > 180) {
    hueStep += hueStep > 0 ? -360 : 360;
  }
  let meanHue = h1 + h2;
  if (!grey) {
    meanHue /= 2;
    if (Math.abs(h1 - h2) > 180) {
      meanHue += h1 + h2 < 360 ? 180 : -180;
    }
  }
  const meanLightness = (l1 + l2) / 2;
  const meanC = (c1 + c2) / 2;
  const t =
    1 -
    0.17 * Math.cos(radians(meanHue - 30)) +
    0.24 * Math.cos(radians(2 * meanHue)) +
    0.32 * Math.cos(radians(3 * meanHue + 6)) -
    0.2 * Math.cos(radians(4 * meanHue - 63));
  const lightness =
    (l2 - l1) /
    (1 + (0.015 * (meanLightness - 50) ** 2) / Math.sqrt(20 + (meanLightness - 50) ** 2));
  const chroma = (c2 - c1) / (1 + 0.045 * meanC);
  const turn = (2 * Math.sqrt(c1 * c2) * Math.sin(radians(hueStep / 2))) / (1 + 0.015 * meanC * t);
  const rotation =
    -Math.sin(radians(60 * Math.exp(-(((meanHue - 275) / 25) ** 2)))) *
    2 *
    Math.sqrt(meanC ** 7 / (meanC ** 7 + 25 ** 7));
  return Math.sqrt(lightness ** 2 + chroma ** 2 + turn ** 2 + rotation * chroma * turn);
}

/** Rounding, and design files kept in another color space (Display P3), move a channel by as much. */
const ROUNDING = 3;

/** How different two opaque colors look, see `labDistance`; 0 when only rounding sets them apart. */
export const colorDistance = (a: string, b: string): number =>
  [1, 3, 5].every((at) => Math.abs(channel(a, at) - channel(b, at)) <= ROUNDING)
    ? 0
    : labDistance(labOf(a), labOf(b));

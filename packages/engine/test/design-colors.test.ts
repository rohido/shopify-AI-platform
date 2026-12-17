import { describe, expect, it } from 'vitest';
import { colorDistance, flatten, labDistance } from '../src/design/colors.js';

describe('colors of designs and pages (P10-03)', () => {
  it('measures differences as CIEDE2000 (published test data, Sharma et al. 2005)', () => {
    const pairs: [[number, number, number], [number, number, number], number][] = [
      [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
      [[50, 0, 0], [50, -1, 2], 2.3669],
      [[50, 2.49, -0.001], [50, -2.49, 0.0009], 7.1792],
      [[50, 2.49, -0.001], [50, -2.49, 0.0011], 7.2195],
      [[50, 2.5, 0], [73, 25, -18], 27.1492],
      [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
      [[22.7233, 20.0904, -46.694], [23.0331, 14.973, -42.5619], 2.0373],
      [[90.8027, -2.0831, 1.441], [91.1528, -1.6435, 0.0447], 1.4441],
      [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
    ];
    for (const [a, b, distance] of pairs) {
      expect(labDistance(a, b)).toBeCloseTo(distance, 3);
      expect(labDistance(b, a)).toBeCloseTo(distance, 3);
    }
  });

  it('tells colors people see as different from those they don’t', () => {
    expect(colorDistance('#111111', '#111111')).toBe(0);
    expect(colorDistance('#111111', '#131313')).toBeLessThan(1);
    expect(colorDistance('#111111', '#333333')).toBeGreaterThan(5);
    // Rounding, and files in another color space: nobody sees that. A pale grey next to white shows.
    expect(colorDistance('#f3ebe1', '#f2ece0')).toBe(0);
    expect(colorDistance('#ffffff', '#f5f5f5')).toBeGreaterThan(1.5);
    expect(colorDistance('#1f6feb', '#2563eb')).toBeGreaterThan(3);
    expect(colorDistance('#ffffff', '#000000')).toBeCloseTo(100, 0);
  });

  it('shows translucent colors as they look on what is below', () => {
    expect(flatten('#00000080', '#ffffff')).toBe('#7f7f7f');
    expect(flatten('#123456', '#ffffff')).toBe('#123456');
    expect(flatten('#ff000000', '#336699')).toBe('#336699');
  });
});

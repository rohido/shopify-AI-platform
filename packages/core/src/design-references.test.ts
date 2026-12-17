import { describe, expect, it } from 'vitest';
import { screenOfDesign } from './design-references.js';

describe('screenOfDesign', () => {
  const desktop = { name: 'desktop', width: 1440, height: 900 };

  it('is as wide as the frame, so that like is compared with like', () => {
    expect(screenOfDesign(desktop, { width: 1920 })).toEqual({ ...desktop, width: 1920 });
    expect(screenOfDesign(desktop, { width: 1279.6 })).toEqual({ ...desktop, width: 1280 });
    expect(screenOfDesign(desktop, { width: 1440 })).toEqual(desktop);
  });

  it('stays as it is when the frame was drawn for another kind of screen', () => {
    expect(screenOfDesign(desktop, { width: 390 })).toEqual(desktop);
    expect(screenOfDesign({ width: 390, height: 844 }, { width: 1440 }).width).toBe(390);
  });
});

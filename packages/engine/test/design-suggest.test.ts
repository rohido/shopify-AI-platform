import { DEFAULT_AUDIT_CONFIGURATION, namedViewports } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { type SuggestibleFrame, suggestDesignReferences } from '../src/index.js';

const viewports = namedViewports(DEFAULT_AUDIT_CONFIGURATION);
let next = 0;
const frame = (name: string, width: number, more: Partial<SuggestibleFrame> = {}) => {
  next += 1;
  return { id: `f${next}`, name, page: 'Screens', section: null, width, height: 2000, ...more };
};
const suggested = (...frames: SuggestibleFrame[]) =>
  suggestDesignReferences(frames, viewports).map(({ pageType, viewport, frameId }) => [
    pageType,
    viewport,
    frames.find(({ id }) => id === frameId)?.name,
  ]);

describe('suggestDesignReferences', () => {
  it('goes by the names designers use, and by the width', () => {
    expect(
      suggested(
        frame('Home – Desktop', 1440),
        frame('Homepage/Mobile', 375),
        frame('PDP_desktop_v3', 1920),
        frame('ProductListing', 1280),
        frame('All collections', 1440),
        frame('Cart', 390),
        frame('Blog post', 1440),
        frame('Journal', 1440),
        frame('About us', 820),
        frame('Privacy policy', 1440),
      ),
    ).toEqual([
      ['HOME', 'desktop', 'Home – Desktop'],
      ['HOME', 'mobile', 'Homepage/Mobile'],
      ['COLLECTION', 'desktop', 'ProductListing'],
      ['PRODUCT', 'desktop', 'PDP_desktop_v3'],
      ['CART', 'mobile', 'Cart'],
      ['COLLECTION_LIST', 'desktop', 'All collections'],
      ['PAGE', 'tablet', 'About us'],
      ['BLOG', 'desktop', 'Journal'],
      ['ARTICLE', 'desktop', 'Blog post'],
      ['POLICY', 'desktop', 'Privacy policy'],
    ]);
  });

  it('reads the section or page a frame lies in when its own name says nothing', () => {
    expect(
      suggested(
        frame('Desktop', 1440, { section: 'Product' }),
        frame('Frame 12', 390, { page: 'Home' }),
        frame('Frame 13', 1440),
      ),
    ).toEqual([
      ['HOME', 'mobile', 'Frame 12'],
      ['PRODUCT', 'desktop', 'Desktop'],
    ]);
  });

  it('leaves out parts of screens, leftovers, and widths no screen has', () => {
    expect(
      suggested(
        frame('Product card', 1440),
        frame('Home', 1440, { page: 'Archive' }),
        frame('Cart drawer', 390),
        frame('Home / hover state', 1440),
        frame('Home', 3200),
        frame('Home banner', 1440, { height: 300 }),
      ),
    ).toEqual([]);
  });

  it('takes the likeliest frame for each place', () => {
    const names = (...frames: SuggestibleFrame[]) => suggested(...frames).map(([, , name]) => name);
    expect(names(frame('Home', 1600), frame('Home final', 1440))).toEqual(['Home final']);
    expect(names(frame('Home mobile', 1440), frame('Home big', 1440))).toEqual(['Home big']);
    const short = frame('Home A', 1440, { height: 900 });
    expect(names(short, frame('Home B', 1440, { height: 4000 }))).toEqual(['Home B']);
  });
});

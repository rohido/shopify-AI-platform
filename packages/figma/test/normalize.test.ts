import { describe, expect, it } from 'vitest';
import { fileResponse } from '../src/api.js';
import { designFramesOf } from '../src/normalize.js';
import { storeDesign } from '../src/testing/store-design.js';

const frames = () =>
  designFramesOf(
    fileResponse.parse({ name: 'Demo store', version: '1', document: storeDesign(1) }),
  );

describe('Figma designs, normalized', () => {
  it('finds every screen, those in sections too, and nothing else', () => {
    expect(
      frames().map(({ id, name, page, section, width, height, background }) => ({
        id,
        name,
        page,
        section,
        size: [width, height],
        background,
      })),
    ).toEqual([
      {
        id: '1:1',
        name: 'Home – Desktop',
        page: 'Desktop',
        section: null,
        size: [1440, 2000],
        background: '#ffffff',
      },
      {
        id: '1:20',
        name: 'Product – Desktop',
        page: 'Desktop',
        section: null,
        size: [1440, 1600],
        background: '#ffffff',
      },
      {
        id: '2:2',
        name: 'Home – Mobile',
        page: 'Mobile',
        section: 'Phone screens',
        size: [390, 2400],
        background: '#ffffff',
      },
      {
        id: '3:1',
        name: 'Old home',
        page: 'Archive',
        section: null,
        size: [1280, 900],
        background: '#fafafa',
      },
    ]);
  });

  it('keeps the visible layers that paint something, in paint order', () => {
    const home = frames()[0];
    expect(home?.nodes.map((node) => [node.name, node.kind])).toEqual([
      ['Header', 'CONTAINER'],
      ['Logo', 'TEXT'],
      ['Nav / Shop', 'TEXT'],
      ['Hero image', 'IMAGE'],
      ['Hero heading', 'TEXT'],
      ['Button / Primary', 'CONTAINER'],
      ['Label', 'TEXT'],
      // The group paints nothing itself; the hidden promo is left out with its text.
      ['Card 1', 'SHAPE'],
      ['Card 1 / Title', 'TEXT'],
      ['Gradient band', 'SHAPE'],
    ]);
  });

  it('reads type styles, colors, strokes, radii and shadows', () => {
    const home = frames()[0];
    const byName = (name: string) => home?.nodes.find((node) => node.name === name);
    expect(byName('Header')).toMatchObject({
      fills: ['#ffffff'],
      stroke: { color: '#e5e5e5', weight: 1 },
      radius: null,
      shadows: [],
    });
    expect(byName('Hero heading')?.text).toEqual({
      characters: 'Summer collection',
      style: {
        fontFamily: 'Inter',
        fontWeight: 600,
        fontSize: 48,
        italic: false,
        lineHeight: 56,
        letterSpacing: -0.5,
        textCase: 'ORIGINAL',
        decoration: 'NONE',
        align: 'CENTER',
        color: '#ffffff',
      },
      mixed: false,
    });
    // Uppercase with automatic line height (CSS `normal`).
    expect(byName('Label')?.text?.style).toMatchObject({
      textCase: 'UPPER',
      lineHeight: null,
      letterSpacing: 1,
    });
    expect(byName('Card 1 / Title')?.text?.mixed).toBe(true);
    expect(byName('Button / Primary')).toMatchObject({
      fills: ['#111111'],
      radius: 8,
      shadows: [{ inset: false, color: '#00000026', x: 0, y: 4, blur: 12, spread: 0 }],
    });
    expect(byName('Card 1')?.radius).toEqual([12, 12, 0, 0]);
    expect(byName('Gradient band')).toMatchObject({ fills: [], gradient: true });
    expect(byName('Hero image')).toMatchObject({ kind: 'IMAGE', fills: [] });
  });

  it('measures layers from their own screen’s corner', () => {
    const product = frames()[1];
    expect(product?.nodes.find((node) => node.name === 'Product title')?.box).toEqual({
      x: 760,
      y: 120,
      width: 520,
      height: 40,
    });
  });
});

import { describe, expect, it } from 'vitest';
import { fileResponse } from '../src/api.js';
import { designFramesOf } from '../src/normalize.js';
import { box, frame, type Json, solid, text } from '../src/testing/nodes.js';
import { storeDesign } from '../src/testing/store-design.js';

const frames = () =>
  designFramesOf(
    fileResponse.parse({ name: 'Demo store', version: '1', document: storeDesign(1) }),
  );

/** A screen of 1000 × 800 px at (100, 50) with these layers; their places are the canvas's. */
const layersOf = (children: Json[]) => {
  const document = {
    id: '0:0',
    name: 'Document',
    type: 'DOCUMENT',
    children: [
      {
        id: '0:1',
        name: 'Page',
        type: 'CANVAS',
        children: [frame('1:1', 'Home', [100, 50, 1000, 800], '#ffffff', children)],
      },
    ],
  };
  const [screen] = designFramesOf(fileResponse.parse({ name: 'Shop', version: '1', document }));
  return screen?.nodes ?? [];
};
const photo = (name: string, at: [number, number, number, number]): Json => ({
  id: name,
  name,
  type: 'RECTANGLE',
  ...box(...at),
  fills: [{ type: 'IMAGE', scaleMode: 'FILL' }],
});
const label = (name: string, at: [number, number, number, number]) =>
  text({ id: name, name, text: name, at, font: ['Inter', 400, 16, 24], color: '#111111' });
const clipping = (at: [number, number, number, number], children: Json[]): Json => ({
  id: 'clip',
  name: 'Clip',
  type: 'FRAME',
  ...box(...at),
  clipsContent: true,
  fills: [],
  children,
});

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

  it('leaves out what its frame, a mask or the screen cuts off', () => {
    const nodes = layersOf([
      clipping(
        [100, 50, 500, 300],
        [label('In the row', [120, 60, 100, 24]), label('Next slide', [620, 60, 100, 24])],
      ),
      label('Beside the screen', [1100, 60, 100, 24]),
      {
        id: 'group',
        name: 'Mask group',
        type: 'GROUP',
        ...box(100, 400, 600, 300),
        children: [
          label('Below the mask', [400, 420, 100, 24]),
          { id: 'mask', name: 'Mask', type: 'ELLIPSE', isMask: true, ...box(100, 400, 200, 200) },
          label('Through the mask', [120, 420, 100, 24]),
          label('Masked away', [400, 460, 100, 24]),
        ],
      },
    ]);
    expect(nodes.map(({ name }) => name)).toEqual([
      'In the row',
      'Below the mask',
      'Through the mask',
    ]);
  });

  it('gives pictures the size their frame crops them to, not where they only leave it', () => {
    const sizes = layersOf([
      // Larger than its frame on every side, and aligned to its top-left corner.
      clipping([200, 100, 300, 400], [photo('Cropped', [180, 80, 340, 440])]),
      clipping([600, 100, 300, 400], [photo('Cropped to the corner', [600, 100, 300, 500])]),
      // The last card of a row the screen cuts off.
      clipping([900, 600, 300, 200], [photo('Last card', [900, 600, 300, 200])]),
    ]).map(({ name, box: { width, height } }) => [name, width, height]);
    expect(sizes).toEqual([
      ['Cropped', 300, 400],
      ['Cropped to the corner', 300, 400],
      ['Last card', 300, 200],
    ]);
  });

  it('lets groups fade their layers, and hide them', () => {
    const group = (name: string, opacity: number, children: Json[]): Json => ({
      id: name,
      name,
      type: 'GROUP',
      ...box(100, 50, 400, 300),
      opacity,
      children,
    });
    const nodes = layersOf([
      group('Faded', 0.5, [
        { ...label('Half of half', [120, 60, 100, 24]), opacity: 0.5 },
        label('Half', [120, 90, 100, 24]),
      ]),
      group('Gone', 0, [label('Nobody sees this', [120, 60, 100, 24])]),
    ]);
    expect(nodes.map(({ name, opacity }) => [name, opacity])).toEqual([
      ['Half of half', 0.25],
      ['Half', 0.5],
    ]);
  });

  it('takes a boolean layer for one shape, whatever it is made of', () => {
    const shape = (id: string, type: string, children?: Json[]): Json => ({
      id,
      name: id,
      type,
      ...box(200, 100, 24, 24),
      fills: solid('#111111'),
      ...(children ? { children } : {}),
    });
    const nodes = layersOf([
      shape('Icon', 'BOOLEAN_OPERATION', [shape('Circle', 'ELLIPSE'), shape('Bar', 'RECTANGLE')]),
    ]);
    expect(nodes.map(({ name, kind }) => [name, kind])).toEqual([['Icon', 'SHAPE']]);
  });

  it('takes a border at one side for a line, not for a box', () => {
    const bordered = (name: string, weights: [number, number, number, number]): Json => ({
      id: name,
      name,
      type: 'FRAME',
      ...box(200, 100, 300, 48),
      strokes: solid('#cccccc'),
      strokeWeight: 1,
      individualStrokeWeights: {
        top: weights[0],
        right: weights[1],
        bottom: weights[2],
        left: weights[3],
      },
      children: [],
    });
    const nodes = layersOf([
      bordered('Underlined', [0, 0, 2, 0]),
      bordered('Open at the top', [0, 1, 1, 1]),
    ]);
    expect(nodes).toMatchObject([
      {
        name: 'Underlined',
        kind: 'SHAPE',
        box: { x: 100, y: 96, width: 300, height: 2 },
        fills: ['#cccccc'],
        stroke: null,
      },
      { name: 'Open at the top', kind: 'CONTAINER', stroke: { color: '#cccccc', weight: 1 } },
    ]);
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

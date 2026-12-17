import { box, frame, type Json, solid, text } from './nodes.js';

/**
 * The design the fixture shop (`@qa/browser/testing`) was built from, and drifted away from since:
 * its home page on desktop and phone and a product page. What differs, for tests and the demo:
 *
 * - home: an announcement and a “View all products” button the shop never got, a smaller title,
 *   a lighter menu, a paragraph in another grey, flatter product photos, square-cornered sign-up;
 * - product: a plain price, a narrow “Add to cart” button, no promise about returns;
 * - phone: a larger title than drawn. It is drawn for a screen narrower than the one audits use.
 */

type Place = [x: number, y: number, width: number, height: number];
type Layer =
  | {
      words: string;
      at: Place;
      size?: [size: number, lineHeight: number];
      weight?: number;
      color?: string;
    }
  | {
      box: string;
      at: Place;
      fill?: string;
      stroke?: [color: string, weight: number];
      radius?: number;
    }
  | { photo: string; at: Place };

const INK = '#1a1a1a';
const WHITE = '#ffffff';
/** What designers draw the system font with. */
const FONT = 'SF Pro Text';

function screen(
  page: number,
  name: string,
  [left, top, width, height]: Place,
  layers: Layer[],
): Json {
  const children = layers.map((layer, index): Json => {
    const id = `${page}:${index + 2}`;
    const [x, y, w, h] = layer.at;
    const at: Place = [left + x, top + y, w, h];
    if ('words' in layer) {
      const [size, lineHeight] = layer.size ?? [16, 24];
      return text({
        id,
        name: layer.words,
        text: layer.words,
        at,
        font: [FONT, layer.weight ?? 400, size, lineHeight],
        color: layer.color ?? INK,
      });
    }
    if ('photo' in layer) {
      return {
        id,
        name: layer.photo,
        type: 'RECTANGLE',
        ...box(...at),
        fills: [{ type: 'IMAGE', scaleMode: 'FILL', imageRef: layer.photo }],
      };
    }
    return {
      id,
      name: layer.box,
      type: 'FRAME',
      ...box(...at),
      fills: layer.fill ? solid(layer.fill) : [],
      ...(layer.stroke ? { strokes: solid(layer.stroke[0]), strokeWeight: layer.stroke[1] } : {}),
      ...(layer.radius ? { cornerRadius: layer.radius } : {}),
      children: [],
    };
  });
  return frame(`${page}:1`, name, [left, top, width, height], WHITE, children);
}

const header = (y: number): Layer[] => [
  { box: 'Header', at: [0, y, 1440, 77], fill: WHITE },
  { words: 'Fixture Shop', at: [24, y + 23, 119, 30], size: [20, 30], weight: 700 },
  { words: 'Shop', at: [632, y + 26, 38, 24], weight: 500 },
  { words: 'Help', at: [698, y + 26, 34, 24], weight: 500 },
  { words: 'About', at: [784, y + 26, 44, 24], weight: 500 },
  { words: 'Cart', at: [855, y + 26, 31, 24], weight: 500 },
];

const footer = (y: number): Layer[] => [
  { words: 'About us', at: [24, y, 65, 24] },
  { words: 'Search', at: [105, y, 51, 24] },
  { words: 'Refunds', at: [171, y, 60, 24] },
  { words: 'Contact', at: [247, y, 58, 24] },
];

const card = (x: number, y: number, width: number, height: number): Layer[] => [
  { box: 'Product card', at: [x, y, width + 26, height + 138], stroke: ['#eeeeee', 1], radius: 8 },
  { photo: 'Product photo', at: [x + 13, y + 13, width, height] },
  { words: 'Product title', at: [x + 13, y + height + 32, 120, 28], size: [19, 28], weight: 700 },
  { words: '$00.00', at: [x + 13, y + height + 80, 60, 24] },
];

const story = (y: number, lines: number, width: number): Layer[] => [
  { words: 'Our story', at: [x24(width), y, 105, 36], size: [24, 36], weight: 700 },
  {
    words: 'We make everyday clothing from natural fibres, in small runs.',
    at: [x24(width), y + 52, width, lines * 24],
    color: '#666666',
  },
];
/** Phones have narrower margins. */
const x24 = (width: number) => (width < 400 ? 24 : 194);

const HOME: Layer[] = [
  { box: 'Announcement', at: [0, 0, 1440, 40], fill: INK },
  {
    words: 'Free shipping on orders over $100',
    at: [590, 10, 260, 20],
    size: [14, 20],
    color: WHITE,
  },
  ...header(40),
  { words: 'Fixture Shop', at: [194, 162, 235, 48], size: [40, 48], weight: 700 },
  { words: 'New here? Read our story before you shop.', at: [194, 232, 313, 24] },
  ...[194, 462, 730].flatMap((x) => card(x, 272, 222, 296)),
  { box: 'Button', at: [194, 750, 180, 44], fill: INK, radius: 6 },
  { words: 'View all products', at: [214, 760, 140, 24], color: WHITE },
  ...story(840, 1, 440),
  ...footer(1000),
  { words: 'Join our email list', at: [24, 1080, 126, 24] },
  { box: 'Field', at: [24, 1108, 360, 44], fill: WHITE, stroke: ['#767676', 2] },
  { words: 'Email', at: [34, 1118, 340, 24], color: '#757575' },
  { box: 'Button', at: [396, 1106, 110, 48], fill: INK, radius: 24 },
  { words: 'Sign up', at: [424, 1118, 54, 24], color: WHITE },
];

const PRODUCT: Layer[] = [
  ...header(0),
  { words: 'Linen shirt', at: [194, 122, 161, 48], size: [32, 48], weight: 700 },
  { words: 'Home', at: [194, 204, 38, 21], size: [14, 21] },
  { words: 'All products', at: [240, 204, 78, 21], size: [14, 21] },
  { photo: 'Photo', at: [194, 249, 248, 248] },
  { words: '$48.00', at: [462, 262, 70, 30], size: [20, 30], weight: 600 },
  { words: 'Size', at: [462, 305, 30, 24] },
  { box: 'Field', at: [462, 333, 75, 44], fill: WHITE, stroke: ['#767676', 1] },
  { words: 'Small', at: [471, 343, 57, 24] },
  { box: 'Button', at: [462, 393, 240, 48], fill: INK, radius: 6 },
  { words: 'Add to cart', at: [543, 405, 78, 24], color: WHITE },
  { words: 'Soft, breathable and made to last.', at: [462, 456, 245, 24] },
  { words: 'Free returns within 30 days', at: [462, 496, 210, 24] },
  ...footer(604),
];

const PHONE_HOME: Layer[] = [
  { words: 'Fixture Shop', at: [24, 23, 119, 30], size: [20, 30], weight: 700 },
  { box: 'Menu', at: [307, 16, 44, 44], fill: WHITE, stroke: ['#cccccc', 1], radius: 6 },
  { words: 'Fixture Shop', at: [24, 128, 165, 36], size: [28, 36], weight: 700 },
  { words: 'New here? Read our story before you shop.', at: [24, 192, 313, 24] },
  ...card(24, 232, 301, 301),
  ...story(745, 2, 327),
  ...footer(945),
];

/** The document of `GET /v1/files/:key`. */
export function fixtureShopDesign(): Json {
  return {
    id: '0:0',
    name: 'Document',
    type: 'DOCUMENT',
    children: [
      {
        id: '1:0',
        name: 'Screens',
        type: 'CANVAS',
        children: [
          screen(1, 'Home – Desktop', [0, 0, 1440, 1240], HOME),
          screen(2, 'Product – Desktop', [1600, 0, 1440, 900], PRODUCT),
          screen(3, 'Home – Mobile', [3200, 0, 375, 1045], PHONE_HOME),
        ],
      },
    ],
  };
}

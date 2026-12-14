/**
 * A small store design as Figma's REST API returns it (GET /v1/files/:key), for tests and the
 * local demo: a desktop home page and product page, a phone home page in a section, and an
 * archive page. It covers what normalization must handle: text styles (mixed ones too), image and
 * gradient fills, strokes, per-corner radii, shadows, a hidden layer and a group that paints
 * nothing itself.
 */

type Json = Record<string, unknown>;

const rgb = (hex: string, a = 1) => ({
  r: Number.parseInt(hex.slice(1, 3), 16) / 255,
  g: Number.parseInt(hex.slice(3, 5), 16) / 255,
  b: Number.parseInt(hex.slice(5, 7), 16) / 255,
  a,
});
const solid = (hex: string) => [{ type: 'SOLID', color: rgb(hex) }];
const box = (x: number, y: number, width: number, height: number) => ({
  absoluteBoundingBox: { x, y, width, height },
});

interface TextSpec {
  id: string;
  name: string;
  text: string;
  at: [number, number, number, number];
  font: [family: string, weight: number, size: number, lineHeight: number];
  color: string;
  extra?: Json;
}

const text = ({ id, name, text: characters, at, font, color, extra }: TextSpec): Json => ({
  id,
  name,
  type: 'TEXT',
  ...box(...at),
  fills: solid(color),
  characters,
  style: {
    fontFamily: font[0],
    fontWeight: font[1],
    fontSize: font[2],
    lineHeightPx: font[3],
    lineHeightUnit: 'PIXELS',
    letterSpacing: 0,
    textAlignHorizontal: 'LEFT',
    ...extra,
  },
});

const frame = (
  id: string,
  name: string,
  at: [number, number, number, number],
  background: string,
  children: Json[],
): Json => ({ id, name, type: 'FRAME', ...box(...at), fills: solid(background), children });

/** The design at a given version; later versions rename the archived frame. */
export function storeDesign(version: number): Json {
  const desktopHome = frame('1:1', 'Home – Desktop', [0, 0, 1440, 2000], '#ffffff', [
    {
      id: '1:2',
      name: 'Header',
      type: 'FRAME',
      ...box(0, 0, 1440, 80),
      fills: solid('#ffffff'),
      strokes: solid('#e5e5e5'),
      strokeWeight: 1,
      children: [
        text({
          id: '1:3',
          name: 'Logo',
          text: 'Demo Shop',
          at: [40, 24, 140, 32],
          font: ['Inter', 700, 24, 32],
          color: '#111111',
        }),
        text({
          id: '1:4',
          name: 'Nav / Shop',
          text: 'Shop',
          at: [600, 28, 40, 24],
          font: ['Inter', 500, 16, 24],
          color: '#333333',
        }),
      ],
    },
    {
      id: '1:5',
      name: 'Hero image',
      type: 'RECTANGLE',
      ...box(0, 80, 1440, 640),
      fills: [{ type: 'IMAGE', scaleMode: 'FILL', imageRef: 'hero' }],
    },
    text({
      id: '1:6',
      name: 'Hero heading',
      text: 'Summer collection',
      at: [420, 300, 600, 56],
      font: ['Inter', 600, 48, 56],
      color: '#ffffff',
      extra: { letterSpacing: -0.5, textAlignHorizontal: 'CENTER' },
    }),
    {
      id: '1:7',
      name: 'Button / Primary',
      type: 'INSTANCE',
      ...box(620, 400, 200, 48),
      fills: solid('#111111'),
      cornerRadius: 8,
      effects: [
        {
          type: 'DROP_SHADOW',
          visible: true,
          color: rgb('#000000', 0.15),
          offset: { x: 0, y: 4 },
          radius: 12,
          spread: 0,
        },
      ],
      children: [
        text({
          id: '1:8',
          name: 'Label',
          text: 'Shop now',
          at: [660, 412, 120, 24],
          font: ['Inter', 500, 16, 24],
          color: '#ffffff',
          extra: { textCase: 'UPPER', letterSpacing: 1, lineHeightUnit: 'INTRINSIC_%' },
        }),
      ],
    },
    {
      id: '1:9',
      name: 'Products',
      type: 'GROUP',
      ...box(40, 800, 1360, 400),
      children: [
        {
          id: '1:10',
          name: 'Card 1',
          type: 'RECTANGLE',
          ...box(40, 800, 320, 400),
          fills: solid('#f5f5f5'),
          rectangleCornerRadii: [12, 12, 0, 0],
        },
        {
          ...text({
            id: '1:11',
            name: 'Card 1 / Title',
            text: 'Linen shirt',
            at: [56, 1150, 288, 24],
            font: ['Inter', 400, 16, 24],
            color: '#111111',
          }),
          // Part of the title is bold: the text's style is the base, marked as mixed.
          characterStyleOverrides: [0, 0, 0, 0, 0, 1],
          styleOverrideTable: { 1: { fontWeight: 700 } },
        },
      ],
    },
    {
      id: '1:12',
      name: 'Hidden promo',
      type: 'FRAME',
      visible: false,
      ...box(0, 1300, 1440, 120),
      fills: solid('#ff0000'),
      children: [
        text({
          id: '1:13',
          name: 'Promo text',
          text: 'Never shown',
          at: [40, 1340, 400, 24],
          font: ['Inter', 400, 16, 24],
          color: '#ffffff',
        }),
      ],
    },
    {
      id: '1:14',
      name: 'Gradient band',
      type: 'RECTANGLE',
      ...box(0, 1900, 1440, 100),
      fills: [{ type: 'GRADIENT_LINEAR', gradientStops: [] }],
    },
  ]);
  const desktopProduct = frame('1:20', 'Product – Desktop', [1600, 0, 1440, 1600], '#ffffff', [
    text({
      id: '1:21',
      name: 'Product title',
      text: 'Linen shirt',
      at: [2360, 120, 520, 40],
      font: ['Inter', 600, 32, 40],
      color: '#111111',
    }),
    text({
      id: '1:22',
      name: 'Price',
      text: '$48.00',
      at: [2360, 176, 200, 28],
      font: ['Inter', 400, 20, 28],
      color: '#333333',
    }),
    {
      id: '1:23',
      name: 'Add to cart',
      type: 'RECTANGLE',
      ...box(2360, 260, 400, 52),
      fills: solid('#111111'),
      cornerRadius: 8,
    },
  ]);

  const mobileHome = frame('2:2', 'Home – Mobile', [0, 0, 390, 2400], '#ffffff', [
    text({
      id: '2:3',
      name: 'Logo',
      text: 'Demo Shop',
      at: [16, 20, 120, 28],
      font: ['Inter', 700, 20, 28],
      color: '#111111',
    }),
    {
      id: '2:4',
      name: 'Menu button',
      type: 'RECTANGLE',
      ...box(334, 16, 40, 40),
      fills: solid('#111111'),
      cornerRadius: 4,
    },
  ]);

  return {
    id: '0:0',
    name: 'Document',
    type: 'DOCUMENT',
    children: [
      { id: '1:0', name: 'Desktop', type: 'CANVAS', children: [desktopHome, desktopProduct] },
      {
        id: '2:0',
        name: 'Mobile',
        type: 'CANVAS',
        children: [{ id: '2:1', name: 'Phone screens', type: 'SECTION', children: [mobileHome] }],
      },
      {
        id: '3:0',
        name: 'Archive',
        type: 'CANVAS',
        children: [
          frame(
            '3:1',
            version > 1 ? `Old home (v${version})` : 'Old home',
            [0, 0, 1280, 900],
            '#fafafa',
            [],
          ),
          // A note lying on the page is not a screen.
          text({
            id: '3:2',
            name: 'Loose note',
            text: 'Ask the client',
            at: [1400, 0, 200, 24],
            font: ['Inter', 400, 16, 24],
            color: '#111111',
          }),
        ],
      },
    ],
  };
}

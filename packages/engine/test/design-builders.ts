import type {
  Box,
  DesignFrame,
  DesignNode,
  DesignTextStyle,
  PageAppearance,
  PageText,
} from '@qa/core';

/**
 * A home page as a design and as the store shows it, piece by piece, for the comparison's tests:
 * `designOf` draws the pieces as a frame, `pageOf` as a page that follows it to the pixel.
 */

export interface TextPiece {
  kind: 'text';
  text: string;
  box: [x: number, y: number, width: number, height: number];
  style?: Partial<DesignTextStyle>;
  heading?: number;
  /** Inside a link or button. */
  interactive?: boolean;
  mixed?: boolean;
}
export interface BoxPiece {
  kind: 'box';
  name: string;
  box: [x: number, y: number, width: number, height: number];
  fill?: string;
  radius?: number;
  stroke?: { color: string; weight: number };
  shadow?: boolean;
}
export interface PicturePiece {
  kind: 'picture';
  name: string;
  box: [x: number, y: number, width: number, height: number];
}
export type Piece = TextPiece | BoxPiece | PicturePiece;

const BASE: DesignTextStyle = {
  fontFamily: 'Inter',
  fontWeight: 400,
  fontSize: 16,
  italic: false,
  lineHeight: 24,
  letterSpacing: 0,
  textCase: 'ORIGINAL',
  decoration: 'NONE',
  align: 'LEFT',
  color: '#111111',
};
const SHADOW = { inset: false, color: '#00000026', x: 0, y: 4, blur: 12, spread: 0 };
const toBox = ([x, y, width, height]: [number, number, number, number]): Box => ({
  x,
  y,
  width,
  height,
});

export function designOf(
  pieces: readonly Piece[],
  size: { width?: number; height?: number } = {},
): DesignFrame {
  return {
    id: '1:1',
    name: 'Home – Desktop',
    page: 'Desktop',
    section: null,
    width: size.width ?? 1440,
    height: size.height ?? 2000,
    background: '#ffffff',
    nodes: pieces.map((piece, index): DesignNode => {
      const common = {
        id: `1:${index + 2}`,
        name: piece.kind === 'text' ? piece.text : piece.name,
        box: toBox(piece.box),
        opacity: 1,
        gradient: false,
        stroke: null,
        radius: null,
        shadows: [],
        fills: [],
        text: null,
      };
      switch (piece.kind) {
        case 'text':
          return {
            ...common,
            kind: 'TEXT',
            text: {
              characters: piece.text,
              style: { ...BASE, ...piece.style },
              mixed: piece.mixed ?? false,
            },
          };
        case 'picture':
          return { ...common, kind: 'IMAGE' };
        default:
          return {
            ...common,
            kind: 'CONTAINER',
            fills: piece.fill ? [piece.fill] : [],
            stroke: piece.stroke ?? null,
            radius: piece.radius ?? null,
            shadows: piece.shadow ? [SHADOW] : [],
          };
      }
    }),
  };
}

export function pageOf(pieces: readonly Piece[]): PageAppearance {
  const boxes: PageAppearance['boxes'] = [];
  const pictures: PageAppearance['pictures'] = [];
  const texts: PageText[] = [];
  const contains = (outer: Box, inner: Box) =>
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height;
  for (const piece of pieces) {
    const box = toBox(piece.box);
    if (piece.kind === 'picture') {
      pictures.push({ selector: `img.${piece.name}`, box });
    } else if (piece.kind === 'box') {
      boxes.push({
        selector: `.${piece.name}`,
        box,
        fill: piece.fill ?? null,
        gradient: false,
        stroke: piece.stroke ?? null,
        radius: piece.radius ?? null,
        shadows: piece.shadow ? [SHADOW] : [],
      });
    } else {
      const { textCase, ...style } = { ...BASE, ...piece.style };
      const around = boxes.findLastIndex((each) => contains(each.box, box));
      const behind = boxes.findLast((each) => each.fill && contains(each.box, box));
      const picture = pictures.some((each) => contains(each.box, box));
      texts.push({
        selector: piece.heading ? `h${piece.heading}` : `p:nth-of-type(${texts.length + 1})`,
        text: textCase === 'UPPER' ? piece.text.toUpperCase() : piece.text.replace(/\s+/g, ' '),
        box,
        lines: Math.max(1, Math.round(box.height / (style.lineHeight ?? style.fontSize * 1.2))),
        style,
        background: behind?.fill ?? (picture ? null : '#ffffff'),
        paintedBy: around === -1 ? null : around,
        heading: piece.heading ?? null,
        interactive: piece.interactive ?? false,
        floating: false,
        partOf: null,
      });
    }
  }
  return { texts, boxes, pictures };
}

/** Moves everything from a row on further down, as longer content above it does. */
export const movedDown = (pieces: readonly Piece[], from: number, by: number): Piece[] =>
  pieces.map((piece) => {
    const [x, y, width, height] = piece.box;
    return y >= from ? { ...piece, box: [x, y + by, width, height] } : piece;
  });

const WHITE = { color: '#ffffff' };
const HEADING = { fontSize: 32, fontWeight: 600, lineHeight: 40 };

/** Header, banner, product cards, a section with two columns, footer. */
export const HOME: readonly Piece[] = [
  {
    kind: 'text',
    text: 'Demo Shop',
    box: [40, 24, 140, 32],
    style: { fontSize: 24, fontWeight: 700, lineHeight: 32 },
    interactive: true,
  },
  { kind: 'text', text: 'Shop', box: [620, 28, 40, 24], interactive: true },
  { kind: 'text', text: 'About', box: [692, 28, 44, 24], interactive: true },
  { kind: 'text', text: 'Contact', box: [768, 28, 58, 24], interactive: true },
  { kind: 'picture', name: 'hero', box: [0, 80, 1440, 640] },
  {
    kind: 'text',
    text: 'Summer collection',
    box: [420, 300, 600, 56],
    style: { ...WHITE, fontSize: 48, fontWeight: 600, lineHeight: 56, align: 'CENTER' },
    heading: 1,
  },
  {
    kind: 'box',
    name: 'button',
    box: [620, 400, 200, 48],
    fill: '#111111',
    radius: 8,
    shadow: true,
  },
  {
    kind: 'text',
    text: 'Shop now',
    box: [680, 412, 80, 24],
    style: { ...WHITE, textCase: 'UPPER', fontWeight: 500 },
    interactive: true,
  },
  { kind: 'text', text: 'Best sellers', box: [40, 800, 200, 40], style: HEADING, heading: 2 },
  ...[40, 380, 720, 1060].flatMap((x, index): Piece[] => [
    { kind: 'picture', name: `card-${index}`, box: [x, 864, 320, 400] },
    { kind: 'text', text: `Product title`, box: [x, 1276, 160, 24], interactive: true },
    { kind: 'text', text: `$${index + 1}0.00`, box: [x, 1304, 60, 24], interactive: true },
  ]),
  { kind: 'box', name: 'band', box: [0, 1400, 1440, 280], fill: '#f5f5f5' },
  { kind: 'text', text: 'Made to last', box: [40, 1448, 220, 40], style: HEADING, heading: 2 },
  {
    kind: 'text',
    text: 'We repair what we sell, for as long as you wear it, in our own workshop.',
    box: [40, 1504, 480, 48],
  },
  {
    kind: 'box',
    name: 'outline',
    box: [40, 1576, 160, 44],
    stroke: { color: '#111111', weight: 1 },
    radius: 4,
  },
  { kind: 'text', text: 'Our story', box: [84, 1586, 72, 24], interactive: true },
  { kind: 'text', text: 'Free returns', box: [40, 1760, 100, 24], interactive: true },
  { kind: 'text', text: 'Size guide', box: [40, 1796, 80, 24], interactive: true },
];

/** The store's version of the cards: its own products, in the same places. */
export const STORE: readonly Piece[] = HOME.map((piece) =>
  piece.kind === 'text' && piece.text === 'Product title'
    ? { ...piece, text: `Linen shirt no. ${piece.box[0]}` }
    : piece.kind === 'text' && piece.text.startsWith('$')
      ? { ...piece, text: '$48.50' }
      : piece,
);

/** Changes the pieces with this text (or name). */
export const changed = (
  pieces: readonly Piece[],
  name: string,
  change: (piece: Piece) => Piece | null,
): Piece[] =>
  pieces.flatMap((piece) =>
    (piece.kind === 'text' ? piece.text : piece.name) === name ? (change(piece) ?? []) : [piece],
  );

export const restyled =
  (style: Partial<DesignTextStyle>) =>
  (piece: Piece): Piece =>
    piece.kind === 'text' ? { ...piece, style: { ...piece.style, ...style } } : piece;

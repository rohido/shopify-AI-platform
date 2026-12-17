import type { DesignDifference, DesignedPageType, DesignFrame, DesignNode } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { designDifferences, factsOf } from '../src/index.js';
import {
  changed,
  designOf,
  HOME,
  movedDown,
  type Piece,
  pageOf,
  restyled,
  STORE,
} from './design-builders.js';

const SCREEN = { width: 1440, height: 900 };

function compare(
  page: readonly Piece[],
  options: { frame?: DesignFrame; pageType?: DesignedPageType; width?: number } = {},
) {
  return factsOf({
    frame: options.frame ?? designOf(HOME),
    pageType: options.pageType ?? 'HOME',
    appearance: pageOf(page),
    screen: { ...SCREEN, width: options.width ?? SCREEN.width },
    pageHeight: 2000,
  });
}
/** Each difference in one line: aspect, elements, changes. */
const lines = (differences: readonly DesignDifference[]) =>
  differences.map(
    ({ aspect, elements, changes }) =>
      `${aspect} ${elements.map(({ label }) => label).join(', ')}: ${changes
        .map(({ property, design, page }) => `${property} ${design} → ${page}`)
        .join('; ')}`,
  );
const judge = (page: readonly Piece[], options?: Parameters<typeof compare>[1]) =>
  lines(designDifferences(compare(page, options), {}));

describe('a page next to its design (P10-03)', () => {
  it('finds nothing on a page built as designed, whatever products its cards show', () => {
    expect(judge(HOME)).toEqual([]);
    expect(judge(STORE)).toEqual([]);
    expect(compare(STORE)).toMatchObject({ alike: true, texts: { found: 12, of: 12 } });
  });

  it('doesn’t mind that content above moved the rest down', () => {
    const page = movedDown(movedDown(STORE, 0, 40), 1400, 300);
    expect(judge(page)).toEqual([]);
  });

  it('puts what differs in the same way into one difference', () => {
    let page: Piece[] = [...STORE];
    for (const name of ['Shop', 'About', 'Contact']) {
      page = changed(page, name, restyled({ fontSize: 14, fontWeight: 500 }));
    }
    page = changed(page, 'Best sellers', restyled({ fontFamily: 'Assistant', lineHeight: 48 }));
    expect(judge(page)).toEqual([
      'TYPOGRAPHY “Shop”, “About”, “Contact”: Size 16 px → 14 px; Weight 400 → 500',
      'TYPOGRAPHY “Best sellers”: Font Inter → Assistant; Line height 40 px → 48 px',
    ]);
  });

  it('overlooks what the eye does: a pixel, a shade, the spelling of a font’s name', () => {
    let page = changed(STORE, 'Best sellers', restyled({ fontSize: 31.5, color: '#131313' }));
    page = changed(page, 'Made to last', restyled({ fontFamily: 'inter-regular' }));
    page = changed(page, 'Shop', restyled({ letterSpacing: 0.2, lineHeight: null }));
    expect(judge(page)).toEqual([]);
  });

  it('compares letter case, italics, underlines and letter spacing', () => {
    let page = changed(STORE, 'Shop now', restyled({ textCase: 'ORIGINAL' }));
    page = changed(page, 'Free returns', restyled({ decoration: 'UNDERLINE', italic: true }));
    page = changed(page, 'About', restyled({ letterSpacing: 2 }));
    expect(judge(page)).toEqual([
      'TYPOGRAPHY “About”: Letter spacing 0 px → 2 px',
      'TYPOGRAPHY “Shop now”: Letter case UPPERCASE → Sentence case',
      'TYPOGRAPHY “Free returns”: Style upright → italic; Line none → underline',
    ]);
  });

  it('leaves the weight of partly bold texts alone', () => {
    const frame = designOf(
      changed(HOME, 'Free returns', (piece) => ({ ...piece, mixed: true }) as Piece),
    );
    const page = changed(STORE, 'Free returns', restyled({ fontWeight: 700 }));
    expect(judge(page, { frame })).toEqual([]);
  });

  it('accepts a line drawn under a text as its underline, and doesn’t demand one', () => {
    const frame = designOf(HOME);
    const [x, y, width] = [40, 1785, 100];
    const line = {
      ...(frame.nodes[0] as DesignNode),
      id: '9:1',
      name: 'Line',
      kind: 'SHAPE' as const,
      box: { x, y, width, height: 1 },
      fills: ['#111111'],
      text: null,
    };
    const lined = { ...frame, nodes: [...frame.nodes, line] };
    const underlined = changed(STORE, 'Free returns', restyled({ decoration: 'UNDERLINE' }));
    expect(judge(underlined, { frame: lined })).toEqual([]);
    expect(judge(STORE, { frame: lined })).toEqual([]);
    expect(judge(underlined)).toEqual(['TYPOGRAPHY “Free returns”: Line none → underline']);
  });

  it('compares colors of letters and of what they stand on', () => {
    let page = changed(STORE, 'Best sellers', restyled({ color: '#1f6feb' }));
    page = changed(page, 'band', (piece) => ({ ...piece, fill: '#ffffff' }) as Piece);
    page = changed(page, 'button', (piece) => ({ ...piece, fill: '#cc0000' }) as Piece);
    expect(judge(page)).toEqual([
      'COLORS “SHOP NOW”: Background #111111 → #cc0000',
      'COLORS “Best sellers”: Text color #111111 → #1f6feb',
      // A section's color shows behind every text in it.
      'COLORS “Made to last”, “We repair what we sell, for as long as you wear it, in our…”, “Our story”: Background #f5f5f5 → #ffffff',
    ]);
  });

  it('sees translucent letters as they look', () => {
    const page = changed(STORE, 'Best sellers', restyled({ color: '#000000bf' }));
    const frame = designOf(changed(HOME, 'Best sellers', restyled({ color: '#404040' })));
    expect(judge(page, { frame })).toEqual([]);
  });

  it('compares buttons and boxes: size, corners, border, shadow', () => {
    let page = changed(
      STORE,
      'button',
      (piece) => ({ ...piece, box: [620, 405, 200, 38], radius: 0, shadow: false }) as Piece,
    );
    page = changed(
      page,
      'outline',
      (piece) => ({ ...piece, stroke: { color: '#111111', weight: 3 }, radius: 5 }) as Piece,
    );
    expect(judge(page)).toEqual([
      'BOXES “SHOP NOW”: Height 48 px → 38 px; Corners 8 px → 0 px; Shadow 0 4 12 #00000026 → none',
      'BOXES “Our story”: Border 1 px #111111 → 3 px #111111',
    ]);
  });

  it('doesn’t mind a fully round button that is higher, or a label drawn as high as its button', () => {
    const round = (pieces: readonly Piece[], height: number) =>
      changed(
        pieces,
        'button',
        (piece) => ({ ...piece, box: [620, 400, 200, height], radius: height / 2 }) as Piece,
      );
    expect(judge(round(STORE, 60), { frame: designOf(round(HOME, 48)) })).toEqual([
      'BOXES “SHOP NOW”: Height 48 px → 60 px',
    ]);
    const tall = changed(
      HOME,
      'Shop now',
      (piece) => ({ ...piece, box: [680, 400, 80, 48] }) as Piece,
    );
    expect(judge(STORE, { frame: designOf(tall) })).toEqual([]);
  });

  it('doesn’t quarrel over a border that can hardly be seen', () => {
    const bordered = (color: string) =>
      changed(
        STORE,
        'outline',
        (piece) => ({ ...piece, fill: '#faf6f0', stroke: { color, weight: 1 } }) as Piece,
      );
    const frame = (color: string) =>
      designOf(
        changed(
          HOME,
          'outline',
          (piece) => ({ ...piece, fill: '#faf6f0', stroke: { color, weight: 1 } }) as Piece,
        ),
      );
    // As good as the fill's color on the page, a shade darker in the design.
    expect(judge(bordered('#f9f4ee'), { frame: frame('#f3ebe1') })).toEqual([]);
    expect(judge(bordered('#f9f4ee'), { frame: frame('#b9a88f') })).toEqual([
      'BOXES “Our story”: Border 1 px #b9a88f → none',
    ]);
  });

  it('says when a button became plain text, and the other way round', () => {
    let page = changed(STORE, 'outline', () => null);
    page = [
      ...changed(page, 'Size guide', () => null),
      {
        kind: 'box',
        name: 'chip',
        box: [28, 1790, 104, 36],
        fill: '#ffffff',
        stroke: { color: '#111111', weight: 1 },
      },
      { kind: 'text', text: 'Size guide', box: [40, 1796, 80, 24], interactive: true },
    ];
    expect(judge(page)).toEqual([
      'BOXES “Our story”: Button 160 × 44 px → plain text',
      'BOXES “Size guide”: Button plain text → 104 × 36 px',
    ]);
  });

  it('finds what moved sideways, a menu as a whole', () => {
    const aside = (by: number) => (piece: Piece) => {
      const [x, y, width, height] = piece.box;
      return { ...piece, box: [x + by, y, width, height] } as Piece;
    };
    let page = changed(STORE, 'Summer collection', aside(-300));
    // A wider font spreads the menu around the same middle: still in its place.
    page = changed(page, 'Shop', aside(-20));
    page = changed(page, 'Contact', aside(26));
    expect(judge(page)).toEqual([
      'PLACEMENT “Summer collection”: Position in its place → 300 px further left',
    ]);
    const menu = ['Shop', 'About', 'Contact'].reduce<Piece[]>(
      (pieces, name) => changed(pieces, name, aside(400)),
      [...STORE],
    );
    expect(judge(menu)).toEqual([
      'PLACEMENT “Shop”, “About”, “Contact”: Position in its place → 400 px further right',
    ]);
  });

  it('judges a centred text by its middle: its layer is wider than its words', () => {
    const quote = (box: [number, number, number, number]): Piece[] => [
      ...changed(STORE, 'Summer collection', () => null),
      {
        kind: 'text',
        text: 'Objects with stories. Art with soul.',
        box,
        style: { fontSize: 48, lineHeight: 56, align: 'CENTER', color: '#ffffff' },
        heading: 1,
      },
    ];
    const frame = designOf(quote([420, 200, 600, 112]));
    expect(judge(quote([500, 200, 440, 112]), { frame })).toEqual([]);
    expect(judge(quote([440, 200, 440, 112]), { frame })).toEqual([
      'PLACEMENT “Objects with stories. Art with soul.”: Position in its place → 60 px further left',
    ]);
  });

  it('doesn’t ask for the place of what the screen cuts off, like a running line', () => {
    const words = 'Free shipping on all orders, and returns within thirty days';
    const line = (x: number): Piece[] => [
      ...STORE,
      { kind: 'text', text: words, box: [x, 1900, 1600, 24] },
    ];
    expect(judge(line(-300), { frame: designOf([...HOME, ...line(40).slice(-1)]) })).toEqual([]);
  });

  it('takes a screen a little wider than the frame in its stride', () => {
    const frame = designOf(
      [
        {
          kind: 'text',
          text: 'Summer collection',
          box: [40, 300, 295, 40],
          style: { align: 'CENTER' },
        },
        { kind: 'text', text: 'Best sellers', box: [16, 500, 120, 24] },
        { kind: 'text', text: 'View all', box: [299, 500, 60, 24] },
      ],
      { width: 375, height: 800 },
    );
    const page: Piece[] = [
      {
        kind: 'text',
        text: 'Summer collection',
        box: [50, 300, 290, 40],
        style: { align: 'CENTER' },
      },
      { kind: 'text', text: 'Best sellers', box: [16, 500, 120, 24] },
      { kind: 'text', text: 'View all', box: [314, 500, 60, 24] },
    ];
    expect(judge(page, { frame, width: 390 })).toEqual([]);
  });

  it('compares the space between neighbours, not how far down they are', () => {
    const page = changed(
      movedDown(STORE, 1500, 80),
      'band',
      (piece) => ({ ...piece, box: [0, 1400, 1440, 360] }) as Piece,
    );
    expect(judge(page)).toEqual([
      'PLACEMENT “Made to last” to “We repair what we sell, for as long as you wear it, in our…”: Space between 16 px → 96 px',
    ]);
  });

  it('finds sections that changed places', () => {
    const swap = (piece: Piece): Piece => {
      const [x, y, width, height] = piece.box;
      const to = y >= 1400 && y < 1700 ? y - 620 : y >= 780 && y < 1400 ? y + 300 : y;
      return { ...piece, box: [x, to, width, height] };
    };
    const found = judge(STORE.map(swap)).filter((line) => line.includes('Order'));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(
      /“Best sellers”: Order above “Made to last” → below “Made to last”|“Made to last”: Order below “Best sellers” → above “Best sellers”/,
    );
  });

  it('compares pictures by their place', () => {
    let page = changed(STORE, 'hero', (piece) => ({ ...piece, box: [0, 80, 1440, 480] }) as Piece);
    for (const index of [0, 1, 2, 3]) {
      page = changed(page, `card-${index}`, (piece) => {
        const [x, , width] = piece.box;
        return { ...piece, box: [x, 944, width, 320] } as Piece;
      });
    }
    expect(judge(page)).toEqual([
      'PICTURES Picture “hero”: Size 1440 × 640 px → 1440 × 480 px',
      'PICTURES Picture “card-0”, Picture “card-1”, Picture “card-2”, Picture “card-3”: Size 320 × 400 px → 320 × 320 px',
    ]);
  });

  it('lets a picture that fills the first screen be as high as that', () => {
    const page = changed(
      STORE,
      'hero',
      (piece) => ({ ...piece, box: [0, 80, 1440, SCREEN.height - 80] }) as Piece,
    );
    expect(judge(page)).toEqual([]);
  });

  it('lists what is missing and what came instead', () => {
    let page = changed(STORE, 'Our story', (piece) => ({ ...piece, text: 'Discover' }) as Piece);
    page = changed(page, 'Size guide', () => null);
    page = changed(page, 'hero', () => null);
    page = changed(
      page,
      'We repair what we sell, for as long as you wear it, in our own workshop.',
      (piece) =>
        ({
          ...piece,
          text: 'We repair what we sell, for as long as you wear it, in our workshop.',
        }) as Piece,
    );
    const facts = compare(page);
    expect(lines(designDifferences(facts, {}))).toEqual(
      expect.arrayContaining([
        'MISSING Picture “hero”, 1440 × 640 px: Picture shown → missing',
        'MISSING “We repair what we sell, for as long as you wear it, in our…”: Wording “…it, in our own workshop.” → “…it, in our workshop.”',
        'MISSING “Our story”: Button shown → “Discover” instead',
        'MISSING “Size guide”: Text shown → missing',
      ]),
    );
    // What came instead isn't additional as well.
    expect(facts.additional).toEqual([]);
  });

  it('takes the store’s own words for a placeholder', () => {
    const featured = (text: string): Piece[] => [
      ...STORE,
      { kind: 'text', text, box: [700, 1448, 220, 40], style: { fontSize: 24 }, heading: 3 },
    ];
    const frame = designOf([...HOME, ...featured('Product name').slice(-1)]);
    expect(judge(featured('Linen shirt'), { frame })).toEqual([]);
  });

  it('lists headings and buttons the design doesn’t have', () => {
    const page: Piece[] = [
      ...STORE,
      {
        kind: 'text',
        text: 'Join the club',
        box: [900, 1448, 220, 40],
        style: { fontSize: 32 },
        heading: 2,
      },
      { kind: 'box', name: 'join', box: [900, 1520, 160, 44], fill: '#111111' },
      {
        kind: 'text',
        text: 'Sign up',
        box: [950, 1530, 60, 24],
        style: { color: '#ffffff' },
        interactive: true,
      },
      { kind: 'text', text: 'Some words', box: [900, 1600, 160, 24] },
    ];
    expect(judge(page)).toEqual([
      'ADDITIONAL “Join the club”: Heading not there → shown',
      'ADDITIONAL “Sign up”: Button not there → shown',
    ]);
  });

  it('reads a footer drawn as one layer, line by line', () => {
    const frame = designOf([
      ...HOME.filter(
        (piece) => !(piece.kind === 'text' && ['Free returns', 'Size guide'].includes(piece.text)),
      ),
      { kind: 'text', text: 'Free returns\nSize guide\nGift cards', box: [40, 1760, 120, 72] },
    ]);
    expect(judge(STORE, { frame })).toEqual(['MISSING “Gift cards”: Text shown → missing']);
  });

  it('matches repeated words with the nearest place', () => {
    const twice = (pieces: readonly Piece[], y: number): Piece[] => [
      ...pieces,
      {
        kind: 'text',
        text: 'Shop',
        box: [400, y, 40, 24],
        style: { fontSize: 12, lineHeight: 18 },
        interactive: true,
      },
    ];
    expect(judge(twice(STORE, 1900), { frame: designOf(twice(HOME, 1900)) })).toEqual([]);
  });

  it('compares the title and price of a product page, not their words', () => {
    const product = (title: string, price: string, size: number): Piece[] => [
      { kind: 'text', text: 'Demo Shop', box: [40, 24, 140, 32] },
      {
        kind: 'text',
        text: title,
        box: [760, 120, 520, 40],
        style: { fontSize: size, lineHeight: 40 },
        heading: 1,
      },
      { kind: 'text', text: price, box: [760, 176, 100, 28], style: { fontSize: 20 } },
      { kind: 'text', text: 'Add to cart', box: [760, 260, 100, 24], interactive: true },
      { kind: 'text', text: 'Shipping', box: [760, 320, 80, 24], interactive: true },
    ];
    const frame = designOf(product('Linen shirt', '$48.00', 32));
    const page = product('Trail sneaker with grippy soles', 'Rs. 8,900', 24);
    expect(judge(page, { frame, pageType: 'PRODUCT' })).toEqual([
      'TYPOGRAPHY “Trail sneaker with grippy soles”: Size 32 px → 24 px',
    ]);
  });

  it('doesn’t compare a page with a frame that shows something else', () => {
    const frame = designOf([
      {
        kind: 'text',
        text: 'Returns and refunds',
        box: [40, 100, 400, 40],
        style: { fontSize: 32 },
      },
      { kind: 'text', text: 'Thirty days to think about it', box: [40, 200, 400, 24] },
      { kind: 'text', text: 'Start a return', box: [40, 300, 200, 24] },
      { kind: 'text', text: 'Damaged on arrival', box: [40, 400, 200, 24] },
      { kind: 'text', text: 'Contact', box: [40, 500, 200, 24] },
    ]);
    const facts = compare(STORE, { frame });
    expect(facts).toMatchObject({ alike: false, texts: { found: 1, of: 5 } });
    expect(designDifferences(facts, {})).toEqual([]);
  });

  it('follows the project’s tolerances and switched-off checks', () => {
    let page = changed(STORE, 'Best sellers', restyled({ fontSize: 36, color: '#1f6feb' }));
    page = changed(page, 'Size guide', () => null);
    const facts = compare(page);
    expect(
      lines(
        designDifferences(facts, {
          'ui.design.typography': { options: { sizePx: 6 } },
          'ui.design.missing': { enabled: false },
        }),
      ),
    ).toEqual(['COLORS “Best sellers”: Text color #111111 → #1f6feb']);
  });

  it('lays the design’s rows where the page shows them', () => {
    const page = movedDown(movedDown(STORE, 0, 40), 1400, 300);
    const { alignment } = compare(page).matching;
    // The space above the moved section is the page's alone.
    expect(alignment.bands).toEqual([
      { top: 40, height: expect.any(Number), from: 0 },
      { top: expect.any(Number), height: expect.any(Number), from: expect.any(Number) },
    ]);
    const [first, second] = alignment.bands;
    expect((second?.top ?? 0) - (second?.from ?? 0)).toBe(340);
    expect((first?.top ?? 0) + (first?.height ?? 0)).toBeLessThan(second?.top ?? 0);
    expect(alignment.place({ x: 40, y: 1448, width: 220, height: 40 }).y).toBe(1788);
    expect(alignment.place({ x: 40, y: 800, width: 200, height: 40 }).y).toBe(840);
    // The page starts further down the design: what lies above is marked at its top.
    const cut = compare(movedDown(STORE, 0, -20)).matching.alignment;
    expect(cut.place({ x: 0, y: 4, width: 1440, height: 10 }).y).toBe(0);
  });
});

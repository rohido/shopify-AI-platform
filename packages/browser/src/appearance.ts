import type { Box, DesignShadow, DesignTextDecoration, PageAppearance, PageText } from '@qa/core';
import type { PageTools } from './page-tools.js';

/**
 * Runs in the page (see `inPage`): every text a shopper sees with the style it is drawn in, the
 * painted boxes around them, and the pictures (P10-03). Neighbouring inline pieces make one text,
 * like a text layer of a design; a longer text's pieces follow it as its parts. What lies in an
 * ignored region (a project's masks) is left out. The eye decides, not what screen readers are told:
 * themes hide an animated heading's letters and labels on photos from those. Scrolls the page to look
 * at what lies under its texts, and back.
 */
export function collectAppearance(
  { style, drawnPart, cropped, box, selectorOf }: PageTools,
  { ignore }: { ignore: string[] },
): PageAppearance {
  const MAX_TEXTS = 800;
  const MAX_TEXT_LENGTH = 300;
  const MAX_ELEMENTS = 6_000;
  /** Icons and swatches aren't pictures worth comparing. */
  const MIN_PICTURE_SIDE = 40;
  const root = document.body;
  const screenWidth = document.documentElement.clientWidth;

  const remembered = <T>(read: (el: Element) => T) => {
    const known = new Map<Element, T>();
    return (el: Element): T => {
      if (!known.has(el)) {
        known.set(el, read(el));
      }
      return known.get(el) as T;
    };
  };
  const part = remembered(drawnPart);
  const ignored = remembered((el) => ignore.some((selector) => el.closest(selector) !== null));

  // ---- colors, as `#rrggbb` or `#rrggbbaa` ----
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const hexes = new Map<string, string>();
  const byte = (value: number) =>
    Math.round(Math.min(255, Math.max(0, value)))
      .toString(16)
      .padStart(2, '0');
  const channels = (color: string): number[] => {
    const plain = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(color);
    if (plain) {
      const alpha = plain[4] === undefined ? 255 : Number(plain[4]) * 255;
      return [Number(plain[1]), Number(plain[2]), Number(plain[3]), alpha];
    }
    if (!pen) {
      return [0, 0, 0, 0];
    }
    // `oklch()`, `color()` and the like: drawn once, the browser says which screen color that is.
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = color;
    pen.fillRect(0, 0, 1, 1);
    return [...pen.getImageData(0, 0, 1, 1).data];
  };
  const hex = (color: string): string => {
    let value = hexes.get(color);
    if (value === undefined) {
      const [red = 0, green = 0, blue = 0, alpha = 0] = channels(color);
      value = `#${byte(red)}${byte(green)}${byte(blue)}${alpha >= 254 ? '' : byte(alpha)}`;
      hexes.set(color, value);
    }
    return value;
  };
  const alphaOf = (color: string) =>
    color.length === 9 ? Number.parseInt(color.slice(7), 16) / 255 : 1;
  const faded = (color: string, opacity: number): string => {
    const alpha = alphaOf(color) * opacity * 255;
    return `${color.slice(0, 7)}${alpha >= 254 ? '' : byte(alpha)}`;
  };
  /** How much of it is left to see: what is around it may be translucent, too. */
  const opacityOf: (el: Element) => number = remembered(
    (el) => Number(style(el).opacity) * (el.parentElement ? opacityOf(el.parentElement) : 1),
  );
  const over = (top: string, below: string): string => {
    const alpha = alphaOf(top);
    const mixed = [1, 3, 5].map(
      (at) =>
        Number.parseInt(top.slice(at, at + 2), 16) * alpha +
        Number.parseInt(below.slice(at, at + 2), 16) * (1 - alpha),
    );
    return `#${mixed.map(byte).join('')}`;
  };

  // ---- painted boxes ----
  const shadowsOf = (value: string): DesignShadow[] =>
    value === 'none'
      ? []
      : value.split(/,(?![^(]*\))/).flatMap((part) => {
          const color = /[a-z-]+\([^)]*\)/i.exec(part)?.[0] ?? 'rgb(0, 0, 0)';
          const lengths = (part.replace(color, '').match(/-?[\d.]+px/g) ?? []).map(
            Number.parseFloat,
          );
          const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
          const shadow = { inset: part.includes('inset'), color: hex(color), x, y, blur, spread };
          return alphaOf(shadow.color) === 0 || lengths.every((length) => length === 0)
            ? []
            : [shadow];
        });
  const radiusOf = (s: CSSStyleDeclaration, width: number): PaintedRadius => {
    const corner = (value: string) => {
      const size = Number.parseFloat(value) || 0;
      const isShare = value.split(' ')[0]?.endsWith('%') ?? false;
      return Math.round((isShare ? (size / 100) * width : size) * 10) / 10;
    };
    const corners: [number, number, number, number] = [
      corner(s.borderTopLeftRadius),
      corner(s.borderTopRightRadius),
      corner(s.borderBottomRightRadius),
      corner(s.borderBottomLeftRadius),
    ];
    return corners.every((size) => size === corners[0]) ? corners[0] || null : corners;
  };
  type PaintedRadius = PageAppearance['boxes'][number]['radius'];
  /** The picture or gradient it has in its back; a line or an icon is only a detail on it. */
  const backdropOf = (s: CSSStyleDeclaration): string => {
    const isDetail =
      s.backgroundRepeat.split(', ').every((repeat) => /^(no-repeat|repeat-x)/.test(repeat)) &&
      s.backgroundSize
        .split(', ')
        .every((size) =>
          size
            .split(' ')
            .some((side) => side.endsWith('px') && Number.parseFloat(side) < MIN_PICTURE_SIDE),
        );
    return isDetail ? 'none' : s.backgroundImage;
  };
  const borderOf = (s: CSSStyleDeclaration) => {
    const sides = [
      [s.borderTopWidth, s.borderTopStyle, s.borderTopColor],
      [s.borderRightWidth, s.borderRightStyle, s.borderRightColor],
      [s.borderBottomWidth, s.borderBottomStyle, s.borderBottomColor],
      [s.borderLeftWidth, s.borderLeftStyle, s.borderLeftColor],
    ].flatMap(([width = '', line = 'none', color = '']) => {
      const weight = Number.parseFloat(width) || 0;
      return weight > 0 && line !== 'none' && line !== 'hidden' && alphaOf(hex(color)) > 0
        ? [{ weight, color: hex(color) }]
        : [];
    });
    // A line along one side separates; it doesn't make a box.
    return sides.length >= 3 ? (sides[0] ?? null) : null;
  };
  /** Layers of its own that an element draws over itself. */
  const layersOf = (el: Element) =>
    ['::before', '::after']
      .map((layer) => getComputedStyle(el, layer))
      .filter((layer) => layer.content !== 'none' && layer.position === 'absolute');
  /** Effects for a pointer have theirs wait out of sight, to slide in. */
  const isAtRest = (layer: CSSStyleDeclaration): boolean =>
    layer.visibility === 'visible' &&
    Number(layer.opacity) > 0 &&
    ['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(layer.transform) &&
    [layer.scale, layer.translate, layer.clipPath].every((value) => value === 'none');
  /** Such a layer gives the element its color when it fills it. */
  const isFilledBy = (el: Element, layer: CSSStyleDeclaration): boolean => {
    const rect = el.getBoundingClientRect();
    return (
      style(el).position !== 'static' &&
      isAtRest(layer) &&
      Number.parseFloat(layer.width) >= rect.width - 8 &&
      Number.parseFloat(layer.height) >= rect.height - 8
    );
  };
  /** The colors an element is filled with, the uppermost first; null for a picture or a gradient. */
  const fillsOf = remembered((el): string[] | null => {
    const s = style(el);
    const layers = layersOf(el).filter((layer) => isFilledBy(el, layer));
    return [s, ...layers].some((each) => backdropOf(each) !== 'none')
      ? null
      : [
          ...layers.map((layer) => faded(hex(layer.backgroundColor), Number(layer.opacity))),
          hex(s.backgroundColor),
        ]
          .map((fill) => faded(fill, opacityOf(el)))
          .filter((fill) => alphaOf(fill) > 0);
  });
  const boxes: PageAppearance['boxes'] = [];
  /** The element's place in `boxes`, or null when it paints nothing. */
  const painted = remembered((el): number | null => {
    const s = style(el);
    const rect = el.getBoundingClientRect();
    const [fill = null] = fillsOf(el) ?? [];
    // Themes often draw a button's outline on a layer laid over it, as a border or a shadow without blur.
    const layers = layersOf(el);
    const shadows = [s, ...layers].flatMap((layer) => shadowsOf(layer.boxShadow));
    const isRing = ({ x, y, blur, spread }: DesignShadow) =>
      x === 0 && y === 0 && blur === 0 && spread > 0;
    const ring = shadows.find(isRing);
    const outline = layers.filter((layer) => isFilledBy(el, layer)).map(borderOf);
    const stroke =
      borderOf(s) ??
      outline.find((border) => border !== null) ??
      (ring ? { weight: ring.spread, color: ring.color } : null);
    const gradient = backdropOf(s).includes('gradient(');
    const cast = shadows.filter((shadow) => !isRing(shadow));
    if (fill === null && !stroke && !gradient && cast.length === 0) {
      return null;
    }
    boxes.push({
      selector: selectorOf(el),
      box: box(rect),
      fill,
      gradient,
      stroke,
      radius: radiusOf(s, rect.width),
      shadows: cast,
    });
    return boxes.length - 1;
  });

  // ---- what lies on what ----
  const PICTURES = new Set(['IMG', 'VIDEO', 'IFRAME', 'CANVAS']);
  const isPicture = (el: Element) =>
    PICTURES.has(el.tagName) || backdropOf(style(el)).includes('url(');
  const start = { left: window.scrollX, top: window.scrollY };
  /** Decorations let clicks through to what is under them; looked at, they are there. */
  const solid = new CSSStyleSheet();
  solid.replaceSync('*{pointer-events:auto!important}');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, solid];
  interface Spot {
    x: number;
    y: number;
  }
  /** The middle of what the screen shows of it, in document coordinates. */
  const middleOf = ({ left, right, top, height }: DOMRect): Spot => ({
    x: (Math.max(left, 0) + Math.min(right, screenWidth)) / 2 + window.scrollX,
    y: top + height / 2 + window.scrollY,
  });
  /** Everything that is drawn at a spot, from the top down. Scrolls there when it has to. */
  const drawnAt = ({ x, y }: Spot): Element[] => {
    if (y < window.scrollY || y >= window.scrollY + window.innerHeight) {
      window.scrollTo(start.left, y - window.innerHeight / 2);
    }
    return document
      .elementsFromPoint(x - window.scrollX, y - window.scrollY)
      .filter((el) => opacityOf(el) > 0);
  };
  const covers = (el: Element) =>
    isPicture(el) || (fillsOf(el) ?? []).some((fill) => alphaOf(fill) === 1);
  const isHiddenFromReaders = remembered(
    (el) => el.closest('[aria-hidden="true"], [inert]') !== null,
  );
  /** On the screen; what the page itself calls hidden may lie under something, like a slide that waits. */
  const isSeen = (el: Element, rect: DOMRect): boolean => {
    if (rect.right <= 0 || rect.left >= screenWidth) {
      return false;
    }
    if (!isHiddenFromReaders(el)) {
      return true;
    }
    const stack = drawnAt(middleOf(rect));
    window.scrollTo(start);
    const at = stack.findIndex((each) => el.contains(each));
    return at !== -1 && !stack.slice(0, at).some(covers);
  };
  /**
   * The page's own background, the body's unless the document has one, is painted under everything,
   * also under what a theme sends behind the page (`z-index: -1`).
   */
  const ground = fillsOf(document.documentElement)?.length === 0 ? root : document.documentElement;
  /** The color behind a text, be it of what is around the text or of what only lies behind it. */
  const backgroundOf = (under: readonly Element[]): string | null => {
    const fills: string[] = [];
    for (const el of [...under.filter((each) => each !== ground), ground]) {
      const own = isPicture(el) ? null : fillsOf(el);
      if (own === null) {
        return null;
      }
      fills.push(...own);
      if (own.some((fill) => alphaOf(fill) === 1)) {
        break;
      }
    }
    return fills.reduceRight((below, top) => over(top, below), '#ffffff');
  };
  /** What a layer fills is this much larger at most. */
  const FILLED = 1.5;
  /** The painted box a text is in: what is around it, or a layer that only lies behind it. */
  const paintedBy = (owner: Element, under: readonly Element[], text: Box): number | null => {
    const holders = under.flatMap((el) => {
      const index = el === root || el === document.documentElement ? null : painted(el);
      const { width = 0, height = 0 } = index === null ? {} : (boxes[index]?.box ?? {});
      return index !== null && width >= text.width - 4 && height >= text.height - 4
        ? [{ el, index, area: width * height }]
        : [];
    });
    const [first] = holders;
    // A layer that fills a box with a border of its own: the box is what the eye sees.
    const box = holders.find(
      ({ el, area }) => el.contains(owner) && area <= (first?.area ?? 0) * FILLED,
    );
    return (box ?? first)?.index ?? null;
  };

  // ---- pictures ----
  const pictures = [...root.querySelectorAll('*')].slice(0, MAX_ELEMENTS).flatMap((el) => {
    const visible = isPicture(el) && !ignored(el) ? part(el) : null;
    if (!visible || !isSeen(el, visible)) {
      return [];
    }
    const rect = cropped(el);
    return Math.min(rect.width, rect.height) >= MIN_PICTURE_SIDE ? [{ el, box: box(rect) }] : [];
  });

  // ---- texts ----
  interface Run {
    owner: Element;
    text: string;
    rects: DOMRect[];
  }
  interface Unit {
    block: Element;
    runs: Run[];
  }
  const cased = (text: string, transform: string): string => {
    switch (transform) {
      case 'uppercase':
        return text.toUpperCase();
      case 'lowercase':
        return text.toLowerCase();
      case 'capitalize':
        return text.replace(
          /(^|[^\p{L}\p{N}'’])(\p{L})/gu,
          (_match, before: string, letter: string) => before + letter.toUpperCase(),
        );
      default:
        return text;
    }
  };
  const CONTROLS = 'a[href], button, [role="button"], summary, label, input, select, textarea';
  /** A heading cut into words or letters, to be animated one by one: each is a block on the line. */
  const isPiece = remembered(
    (el): boolean =>
      style(el).display === 'inline-block' &&
      !!el.parentElement?.closest('h1, h2, h3, h4, h5, h6, p, [role="heading"]') &&
      !el.matches(CONTROLS) &&
      !el.querySelector(`${CONTROLS}, svg, img, video, iframe, canvas`) &&
      [...el.children].every(flows) &&
      painted(el) === null,
  );
  const flows = (el: Element): boolean =>
    ['inline', 'contents'].includes(style(el).display) || isPiece(el);
  const blockOf = (el: Element): Element => {
    let node = el;
    while (node !== root && node.parentElement && flows(node)) {
      node = node.parentElement;
    }
    return node;
  };
  /** A line under the words that isn't text decoration: a border, a thin picture or a layer. */
  const hasLine = (el: Element): boolean => {
    const s = style(el);
    const isThin = (size: string | undefined) => {
      const height = Number.parseFloat(size ?? '');
      return height > 0 && height <= 4;
    };
    const [width = '', height] = s.backgroundSize.split(/ (?=\S+$)/);
    return (
      // One that waits for the pointer is there, but transparent.
      (isThin(s.borderBottomWidth) &&
        Number.parseFloat(s.borderTopWidth) === 0 &&
        alphaOf(hex(s.borderBottomColor)) > 0) ||
      (s.backgroundImage.includes('gradient(') &&
        isThin(height) &&
        Number.parseFloat(width) !== 0) ||
      layersOf(el).some(
        (layer) =>
          isAtRest(layer) &&
          isThin(layer.height) &&
          alphaOf(hex(layer.backgroundColor)) > 0 &&
          Number.parseFloat(layer.width) >= el.getBoundingClientRect().width * 0.8,
      )
    );
  };
  const decorationOf = (
    el: Element,
    block: Element,
    { width, lines }: { width: number; lines: number },
  ): DesignTextDecoration => {
    // Underlines reach into the elements inside, though those don't say so themselves.
    for (let node: Element | null = el; node; node = node.parentElement) {
      const s = style(node);
      if (s.textDecorationLine.includes('line-through')) {
        return 'STRIKETHROUGH';
      }
      // A line much wider than the words, or under a paragraph, separates them from what follows.
      const isItsOwn =
        flows(node) || (lines === 1 && node.getBoundingClientRect().width <= width * 1.2 + 8);
      if (s.textDecorationLine.includes('underline') || (isItsOwn && hasLine(node))) {
        return 'UNDERLINE';
      }
      if (node === block) {
        break;
      }
    }
    return 'NONE';
  };
  const alignOf = ({ textAlign, direction }: CSSStyleDeclaration): PageText['style']['align'] => {
    if (textAlign.includes('center')) {
      return 'CENTER';
    }
    if (textAlign === 'justify') {
      return 'JUSTIFIED';
    }
    const ends = textAlign === 'right' || textAlign === (direction === 'rtl' ? 'start' : 'end');
    return ends ? 'RIGHT' : 'LEFT';
  };
  const familyOf = (value: string) =>
    (/^\s*(?:"([^"]*)"|'([^']*)'|([^,]*))/.exec(value) ?? [])
      .slice(1)
      .find((name) => name !== undefined)
      ?.trim() ?? '';
  const lengthOf = (value: string) => Math.round((Number.parseFloat(value) || 0) * 100) / 100;
  const styleOf = (
    el: Element,
    block: Element,
    letters: CSSStyleDeclaration,
    size: { width: number; lines: number },
  ) => {
    const s = style(el);
    return {
      fontFamily: familyOf(s.fontFamily),
      fontWeight: Number.parseInt(s.fontWeight, 10) || 400,
      fontSize: lengthOf(s.fontSize),
      italic: s.fontStyle !== 'normal',
      lineHeight: s.lineHeight === 'normal' ? null : lengthOf(s.lineHeight),
      letterSpacing: s.letterSpacing === 'normal' ? 0 : lengthOf(s.letterSpacing),
      decoration: decorationOf(el, block, size),
      align: alignOf(style(block)),
      color: faded(hex(letters.color), opacityOf(el)),
    };
  };
  const headingOf = (el: Element): number | null => {
    const heading = el.closest('h1, h2, h3, h4, h5, h6, [role="heading"]');
    const level = heading?.getAttribute('aria-level') ?? heading?.tagName.slice(1);
    return heading ? Number(level) || 2 : null;
  };
  const isFloating = remembered((el): boolean => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (style(node).position === 'fixed') {
        return true;
      }
    }
    return false;
  });
  const texts: PageText[] = [];
  /** Where to look for what lies under each text. */
  const spots: { text: PageText; owner: Element; spot: Spot }[] = [];
  const add = (
    block: Element,
    runs: readonly Run[],
    partOf: number | null,
    letters?: CSSStyleDeclaration,
  ): boolean => {
    const text = runs
      .map((run) => run.text)
      .join('')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_TEXT_LENGTH);
    const rects = runs.flatMap((run) => run.rects).sort((a, b) => a.top - b.top);
    const [first] = rects;
    if (text === '' || !first) {
      return false;
    }
    const left = Math.min(...rects.map((rect) => rect.left));
    const right = Math.max(...rects.map((rect) => rect.right));
    const bottom = Math.max(...rects.map((rect) => rect.bottom));
    const around = new DOMRect(left, first.top, right - left, bottom - first.top);
    if (right <= 0 || left >= screenWidth) {
      return false;
    }
    let lines = 1;
    let line = first;
    for (const rect of rects) {
      if (rect.top > line.top + line.height / 2) {
        lines += 1;
        line = rect;
      }
    }
    // The style most of its letters have.
    const main = [...runs].sort((a, b) => b.text.trim().length - a.text.trim().length)[0] as Run;
    const entry: PageText = {
      selector: selectorOf(main.owner),
      text,
      box: box(around),
      lines,
      style: styleOf(main.owner, block, letters ?? style(main.owner), {
        width: around.width,
        lines,
      }),
      background: null,
      paintedBy: null,
      heading: headingOf(main.owner),
      interactive: main.owner.closest(CONTROLS) !== null,
      floating: isFloating(main.owner),
      partOf,
    };
    texts.push(entry);
    spots.push({
      text: entry,
      owner: holderOf(main.owner),
      spot: middleOf(main.rects[0] ?? around),
    });
    return true;
  };

  /** The box a text's element has: `display: contents` leaves that to its parent. */
  const holderOf = (owner: Element): Element =>
    style(owner).display === 'contents' ? (owner.parentElement ?? owner) : owner;
  const isInPiece = (owner: Element): boolean => {
    for (let node: Element | null = owner; node && flows(node); node = node.parentElement) {
      if (isPiece(node)) {
        return true;
      }
    }
    return false;
  };
  let wholes = 0;
  let open: Unit | null = null;
  /** Ends the text under way: whatever comes next stands apart from it. */
  const close = () => {
    const unit = open;
    open = null;
    if (!unit || wholes >= MAX_TEXTS) {
      return;
    }
    const index = texts.length;
    if (!add(unit.block, unit.runs, null)) {
      return;
    }
    wholes += 1;
    const owners = [...new Set(unit.runs.map((run) => run.owner))];
    if (owners.length > 1) {
      for (const owner of owners) {
        const runs = unit.runs.filter((run) => run.owner === owner);
        // Letters that were cut apart say nothing by themselves.
        if (runs.some(({ text }) => text.trim().length > 2) || !isInPiece(owner)) {
          add(unit.block, runs, index);
        }
      }
    }
  };
  const addText = (node: Text, owner: Element) => {
    const last: Run | undefined = open?.runs.at(-1);
    if (!/\S/.test(node.data)) {
      if (last) {
        last.text += ' ';
      }
      return;
    }
    const holder = holderOf(owner);
    if (!part(holder) || ignored(owner)) {
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0.5 && rect.height > 1);
    const [first] = rects;
    if (!first || !isSeen(holder, first)) {
      return;
    }
    const block = blockOf(owner);
    if (open?.block !== block) {
      close();
      open = { block, runs: [] };
    }
    const { runs } = open as Unit;
    const before = runs.at(-1);
    const end = before?.rects.at(-1);
    if (before && end && isInPiece(owner)) {
      // Words that only a margin or the end of a line keeps apart.
      const gap = Math.max(first.left - end.right, end.left - first.right);
      if (gap > Number.parseFloat(style(owner).fontSize) * 0.15 || first.top >= end.bottom) {
        before.text += ' ';
      }
    }
    runs.push({ owner, text: cased(node.data, style(owner).textTransform), rects });
  };
  /** What a field shows: its value, or the hint in it. */
  const addField = (el: Element) => {
    const field = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    const isButton =
      field instanceof HTMLInputElement && /^(submit|button|reset)$/.test(field.type);
    const visible = part(el);
    if (
      !visible ||
      !isSeen(el, visible) ||
      ignored(el) ||
      (field instanceof HTMLInputElement &&
        /^(checkbox|radio|range|color|file|image|hidden)$/.test(field.type))
    ) {
      return;
    }
    const value =
      field instanceof HTMLSelectElement ? (field.selectedOptions[0]?.label ?? '') : field.value;
    const hint = field instanceof HTMLSelectElement ? '' : field.placeholder;
    const s = style(el);
    const rect = el.getBoundingClientRect();
    const inset = (side: string, line: string) =>
      (Number.parseFloat(side) || 0) + (Number.parseFloat(line) || 0);
    const left = inset(s.paddingLeft, s.borderLeftWidth);
    const room = Math.max(1, rect.width - left - inset(s.paddingRight, s.borderRightWidth));
    const height = Math.min(rect.height, (Number.parseFloat(s.fontSize) || 16) * 1.2);
    // One line stands in the middle of its field; a large one fills from the top.
    const isLow = isButton || !(field instanceof HTMLTextAreaElement);
    const top = isLow ? (rect.height - height) / 2 : inset(s.paddingTop, s.borderTopWidth);
    const letters = !value && hint ? getComputedStyle(el, '::placeholder') : s;
    const text = cased(value || hint, s.textTransform);
    if (pen) {
      pen.font = s.font;
    }
    const width = Math.min(room, pen?.measureText(text).width ?? room);
    const aside = { LEFT: 0, JUSTIFIED: 0, CENTER: 0.5, RIGHT: 1 }[
      isButton ? 'CENTER' : alignOf(s)
    ];
    const content = new DOMRect(
      rect.left + left + (room - width) * aside,
      rect.top + top,
      width,
      height,
    );
    if (wholes < MAX_TEXTS && add(el, [{ owner: el, text, rects: [content] }], null, letters)) {
      wholes += 1;
    }
  };
  const FIELDS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
  const WITHOUT_TEXT = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'OBJECT',
    'AUDIO',
    'SVG',
    ...PICTURES,
    ...FIELDS,
  ]);
  const walk = (parent: Element) => {
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        addText(node as Text, parent);
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        const tag = el.tagName.toUpperCase();
        if (style(el).display === 'none') {
          continue;
        }
        const last: Run | undefined = open?.runs.at(-1);
        if (tag === 'BR' && last) {
          last.text += ' ';
        }
        // An icon sits in its sentence; a field, a picture or a block ends it.
        const apart = !flows(el) || PICTURES.has(tag) || FIELDS.has(tag);
        if (apart) {
          close();
        }
        if (FIELDS.has(tag)) {
          addField(el);
        } else if (!WITHOUT_TEXT.has(tag)) {
          walk(el);
        }
        if (apart) {
          close();
        }
      }
    }
  };
  walk(root);
  close();

  const aroundOf = (el: Element): Element[] =>
    el.parentElement ? [el, ...aroundOf(el.parentElement)] : [el];
  for (const { text, owner, spot } of spots.sort((a, b) => a.spot.y - b.spot.y)) {
    const stack = drawnAt(spot);
    const at = stack.indexOf(owner);
    // Where the browser doesn't find it, what it is part of lies under it in any case.
    const under = at === -1 ? aroundOf(owner) : stack.slice(at);
    text.background = backgroundOf(under);
    text.paintedBy = paintedBy(owner, under, text.box);
  }
  window.scrollTo(start);
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== solid);

  return {
    texts,
    boxes,
    pictures: pictures.map((picture) => ({ selector: selectorOf(picture.el), box: picture.box })),
  };
}

/** Runs in the page: the selectors CSS understands; a typo in a project's masks breaks nothing. */
export function usableSelectors(selectors: string[]): string[] {
  return selectors.filter((selector) => {
    try {
      document.querySelector(selector);
      return true;
    } catch {
      return false;
    }
  });
}

import type { DesignShadow, DesignTextDecoration, PageAppearance, PageText } from '@qa/core';
import type { PageTools } from './page-tools.js';

/**
 * Runs in the page (see `inPage`): every text a shopper sees with the style it is drawn in, the
 * painted boxes around them, and the pictures (P10-03). Neighbouring inline pieces make one text,
 * like a text layer of a design; a longer text's pieces follow it as its parts. What lies in an
 * ignored region (a project's masks) is left out.
 */
export function collectAppearance(
  { style, shown: isShown, box, selectorOf }: PageTools,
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
  const shown = remembered(isShown);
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
  const boxes: PageAppearance['boxes'] = [];
  /** The element's place in `boxes`, or null when it paints nothing. */
  const painted = remembered((el): number | null => {
    const s = style(el);
    const rect = el.getBoundingClientRect();
    const fill = hex(s.backgroundColor);
    // Themes often draw a button's outline as a shadow without blur, on a layer laid over it.
    const layers = ['::before', '::after']
      .map((layer) => getComputedStyle(el, layer))
      .filter((layer) => layer.content !== 'none' && layer.position === 'absolute');
    const shadows = [s, ...layers].flatMap((layer) => shadowsOf(layer.boxShadow));
    const isRing = ({ x, y, blur, spread }: DesignShadow) =>
      x === 0 && y === 0 && blur === 0 && spread > 0;
    const ring = shadows.find(isRing);
    const stroke = borderOf(s) ?? (ring ? { weight: ring.spread, color: ring.color } : null);
    const gradient = s.backgroundImage.includes('gradient(');
    const cast = shadows.filter((shadow) => !isRing(shadow));
    if (alphaOf(fill) === 0 && !stroke && !gradient && cast.length === 0) {
      return null;
    }
    boxes.push({
      selector: selectorOf(el),
      box: box(rect),
      fill: alphaOf(fill) === 0 ? null : fill,
      gradient,
      stroke,
      radius: radiusOf(s, rect.width),
      shadows: cast,
    });
    return boxes.length - 1;
  });
  const paintedBy = (el: Element): number | null => {
    for (let node: Element | null = el; node && node !== root; node = node.parentElement) {
      const index = painted(node);
      if (index !== null) {
        return index;
      }
    }
    return null;
  };

  // ---- pictures ----
  const PICTURES = new Set(['IMG', 'VIDEO', 'IFRAME', 'CANVAS']);
  const pictures = [...root.querySelectorAll('*')].slice(0, MAX_ELEMENTS).flatMap((el) => {
    if (!PICTURES.has(el.tagName) && !style(el).backgroundImage.includes('url(')) {
      return [];
    }
    const rect = el.getBoundingClientRect();
    return Math.min(rect.width, rect.height) >= MIN_PICTURE_SIDE && shown(el) && !ignored(el)
      ? [{ el, rect }]
      : [];
  });
  /** What a text stands on; null when that isn't one color (a picture, a gradient). */
  const backgroundOf = (el: Element, rect: DOMRect): string | null => {
    const [x, y] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
    const beneath = pictures.filter(
      (picture) =>
        picture.rect.left <= x &&
        picture.rect.right >= x &&
        picture.rect.top <= y &&
        picture.rect.bottom >= y,
    );
    const fills: string[] = [];
    let from: Element | null = null;
    for (let node: Element | null = el; node; node = node.parentElement) {
      const inside = from;
      // Laid behind the text by position: a banner's photo next to its content.
      if (beneath.some((picture) => node?.contains(picture.el) && !inside?.contains(picture.el))) {
        return null;
      }
      const s = style(node);
      if (s.backgroundImage !== 'none') {
        return null;
      }
      const fill = hex(s.backgroundColor);
      if (alphaOf(fill) > 0) {
        fills.push(fill);
      }
      if (alphaOf(fill) === 1) {
        break;
      }
      from = node;
    }
    return fills.reduceRight((below, top) => over(top, below), '#ffffff');
  };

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
  const flows = (el: Element) => ['inline', 'contents'].includes(style(el).display);
  const blockOf = (el: Element): Element => {
    let node = el;
    while (node !== root && node.parentElement && flows(node)) {
      node = node.parentElement;
    }
    return node;
  };
  const decorationOf = (el: Element, block: Element): DesignTextDecoration => {
    // Underlines reach into the elements inside, though those don't say so themselves.
    for (let node: Element | null = el; node; node = node.parentElement) {
      const s = style(node);
      if (s.textDecorationLine.includes('line-through')) {
        return 'STRIKETHROUGH';
      }
      const lined = flows(node) && Number.parseFloat(s.borderBottomWidth) > 0;
      if (s.textDecorationLine.includes('underline') || lined) {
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
  const styleOf = (el: Element, block: Element, letters: CSSStyleDeclaration) => {
    const s = style(el);
    return {
      fontFamily: familyOf(s.fontFamily),
      fontWeight: Number.parseInt(s.fontWeight, 10) || 400,
      fontSize: lengthOf(s.fontSize),
      italic: s.fontStyle !== 'normal',
      lineHeight: s.lineHeight === 'normal' ? null : lengthOf(s.lineHeight),
      letterSpacing: s.letterSpacing === 'normal' ? 0 : lengthOf(s.letterSpacing),
      decoration: decorationOf(el, block),
      align: alignOf(style(block)),
      color: hex(letters.color),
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
    texts.push({
      selector: selectorOf(main.owner),
      text,
      box: box(around),
      lines,
      style: styleOf(main.owner, block, letters ?? style(main.owner)),
      background: backgroundOf(main.owner, around),
      paintedBy: paintedBy(main.owner),
      heading: headingOf(main.owner),
      interactive:
        main.owner.closest(
          'a[href], button, [role="button"], summary, label, input, select, textarea',
        ) !== null,
      floating: isFloating(main.owner),
      partOf,
    });
    return true;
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
        add(
          unit.block,
          unit.runs.filter((run) => run.owner === owner),
          index,
        );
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
    const holder = style(owner).display === 'contents' ? (owner.parentElement ?? owner) : owner;
    if (!shown(holder) || ignored(owner)) {
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0.5 && rect.height > 1);
    if (rects.length === 0) {
      return;
    }
    const block = blockOf(owner);
    if (open?.block !== block) {
      close();
      open = { block, runs: [] };
    }
    (open as Unit).runs.push({
      owner,
      text: cased(node.data, style(owner).textTransform),
      rects,
    });
  };
  /** What a field shows: its value, or the hint in it. */
  const addField = (el: Element) => {
    const field = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    const isButton =
      field instanceof HTMLInputElement && /^(submit|button|reset)$/.test(field.type);
    if (
      !shown(el) ||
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

  return {
    texts,
    boxes,
    pictures: pictures.map(({ el, rect }) => ({ selector: selectorOf(el), box: box(rect) })),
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

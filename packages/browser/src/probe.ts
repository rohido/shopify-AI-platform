import type { Box, ElementFact, ImageFact, LayoutFacts } from '@qa/core';
import type { PageTools } from './page-tools.js';

/** Layout facts measured inside the page (P5-04); the contract lives in @qa/core (ui-models). */
export type { Box, ElementFact, ImageFact, LayoutFacts };

/**
 * Runs in the page (see `inPage`): must stay self-contained — no imports, no closures over Node
 * values. Lists are capped so evidence stays small.
 */
export function collectLayout(
  { style, visible, shown, box, selectorOf }: PageTools,
  /** What changes by itself, as selectors, and which of it holds products that are others on every visit. */
  { changing, suggested }: { changing: readonly string[]; suggested: readonly string[] },
): Omit<LayoutFacts, 'captureVersion'> {
  const MAX = 50;
  const MOBILE = window.innerWidth < 600;
  const vw = document.documentElement.clientWidth;
  const textOf = (el: Element): string =>
    // innerText on purpose: the rendered text a shopper sees (textContent includes hidden text).
    // biome-ignore lint/performance/useDomNodeTextContent: rendered text is what evidence should show
    ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 80);
  const fact = (el: Element): ElementFact => ({
    selector: selectorOf(el),
    tag: el.tagName.toLowerCase(),
    text: textOf(el),
    box: box(el.getBoundingClientRect()),
  });
  const ownText = (el: Element): string =>
    [...el.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? '')
      .join('')
      .trim();
  /** Inside something that contains it horizontally: a clip/scroll box (not the page) or fixed layer. */
  const contained = (el: Element): boolean => {
    for (
      let p = el.parentElement;
      p && p !== document.body && p !== document.documentElement;
      p = p.parentElement
    ) {
      const s = style(p);
      if (s.position === 'fixed' || ['hidden', 'clip', 'auto', 'scroll'].includes(s.overflowX)) {
        return true;
      }
    }
    return false;
  };

  const all = [...document.body.querySelectorAll('*')].slice(0, 6000);

  // ---- horizontal overflow ----
  const overflowSet = new Set<Element>();
  for (const el of all) {
    if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') {
      continue;
    }
    const r = el.getBoundingClientRect();
    if (
      r.right > vw + 1 &&
      r.width > 0 &&
      style(el).position !== 'fixed' &&
      visible(el) &&
      !contained(el)
    ) {
      overflowSet.add(el);
    }
  }
  const overflowing = [...overflowSet]
    .filter((el) => !el.parentElement || !overflowSet.has(el.parentElement))
    .slice(0, MAX)
    .map((el) => {
      const r = el.getBoundingClientRect();
      return { ...fact(el), overflowPx: Math.round(r.right - vw), partlyVisible: r.left < vw - 1 };
    });

  // ---- controls covered by other controls ----
  const controlSelector =
    'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], summary';
  const controls = [...document.querySelectorAll(controlSelector)].filter(shown).slice(0, 400);
  const obscuredControls: LayoutFacts['obscuredControls'] = [];
  /** A footer fixed behind the page shows once the page has scrolled off it. */
  const isUncoveredBelow = (el: Element): boolean => {
    let fixed = false;
    for (let node: Element | null = el; node && !fixed; node = node.parentElement) {
      fixed = style(node).position === 'fixed';
    }
    if (!fixed) {
      return false;
    }
    window.scrollTo(0, document.documentElement.scrollHeight);
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && el.contains(hit);
  };
  const area = (r: DOMRect) => r.width * r.height;
  /** The layer an element is pinned to the screen with, if any: a bar, a bubble, a sheet. */
  const layerOf = (el: Element): Element | null => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (['fixed', 'sticky'].includes(style(node).position)) {
        return node;
      }
    }
    return null;
  };
  /**
   * One bar in the place of another, like “Buy now” over the menu at the bottom of a product page: meant,
   * when the whole bar goes. A chat bubble on a bar hides a piece of it.
   */
  const takesThePlaceOf = (above: Element, below: Element): boolean => {
    const [upper, lower] = [layerOf(above), layerOf(below)];
    if (!upper || !lower || upper.contains(lower) || lower.contains(upper)) {
      return false;
    }
    const u = upper.getBoundingClientRect();
    const l = lower.getBoundingClientRect();
    const shared =
      Math.max(0, Math.min(u.right, l.right) - Math.max(u.left, l.left)) *
      Math.max(0, Math.min(u.bottom, l.bottom) - Math.max(u.top, l.top));
    return shared >= area(l) * 0.9;
  };
  for (let i = 0; i < controls.length && obscuredControls.length < MAX; i += 1) {
    for (let j = i + 1; j < controls.length && obscuredControls.length < MAX; j += 1) {
      const a = controls[i];
      const b = controls[j];
      if (!a || !b || a.contains(b) || b.contains(a)) {
        continue;
      }
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (w <= 0 || h <= 0 || (w * h) / Math.min(area(ra), area(rb)) < 0.3) {
        continue;
      }
      // Confirm with hit-testing: is the smaller control's centre actually covered?
      const [small, big] = area(ra) <= area(rb) ? [a, b] : [b, a];
      small.scrollIntoView({ block: 'center', inline: 'center' });
      const sr = small.getBoundingClientRect();
      const hit = document.elementFromPoint(sr.left + sr.width / 2, sr.top + sr.height / 2);
      if (
        hit &&
        !small.contains(hit) &&
        (big === hit || big.contains(hit)) &&
        !takesThePlaceOf(big, small) &&
        !isUncoveredBelow(small)
      ) {
        obscuredControls.push({ control: fact(small), coveredBy: fact(big) });
      }
    }
  }
  window.scrollTo(0, 0);

  // ---- clipped text ----
  const clippedText: ElementFact[] = [];
  /**
   * Whether letters run past the edge the box cuts at. A box may hold something larger than itself
   * that is only decoration (a shape that fills a button on hover), or its words a second time,
   * to roll in.
   */
  const lettersCut = (el: Element, across: boolean, down: boolean): boolean => {
    const edge = el.getBoundingClientRect();
    const whole = new Set<string>();
    const cut = new Set<string>();
    const range = document.createRange();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const words = node.data.replace(/\s+/g, ' ').trim();
      if (words === '' || !node.parentElement || !visible(node.parentElement)) {
        continue;
      }
      range.selectNodeContents(node);
      const isCut = [...range.getClientRects()].some(
        (r) =>
          (across && (r.right > edge.right + 2 || r.left < edge.left - 2)) ||
          // Tight lines reach a little past their box without losing anything.
          (down && r.bottom > edge.bottom + Math.max(2, r.height * 0.25)),
      );
      (isCut ? cut : whole).add(words);
    }
    return [...cut].some((words) => !whole.has(words));
  };
  for (const el of document.querySelectorAll(
    'h1,h2,h3,h4,h5,h6,p,a,button,label,li,span,td,th,dt,dd',
  )) {
    if (clippedText.length >= MAX || ownText(el) === '' || !shown(el)) {
      continue;
    }
    const s = style(el);
    const clamp = s.getPropertyValue('-webkit-line-clamp');
    const clipsX =
      ['hidden', 'clip'].includes(s.overflowX) &&
      el.scrollWidth > el.clientWidth + 1 &&
      s.textOverflow !== 'ellipsis';
    const clipsY =
      ['hidden', 'clip'].includes(s.overflowY) &&
      el.scrollHeight > el.clientHeight + 1 &&
      (clamp === '' || clamp === 'none');
    if ((clipsX || clipsY) && lettersCut(el, clipsX, clipsY)) {
      clippedText.push(fact(el));
    }
  }

  // ---- mobile: tap targets and text size ----
  const smallTargets: ElementFact[] = [];
  const smallText: LayoutFacts['smallText'] = [];
  if (MOBILE) {
    for (const el of controls) {
      if (smallTargets.length >= MAX) {
        break;
      }
      const r = el.getBoundingClientRect();
      const type = el.getAttribute('type');
      const inlineTextLink =
        el.tagName === 'A' &&
        style(el).display === 'inline' &&
        (el.parentElement?.textContent?.trim().length ?? 0) >
          (el.textContent?.trim().length ?? 0) + 1;
      if (
        (r.width < 24 || r.height < 24) &&
        !inlineTextLink &&
        type !== 'checkbox' &&
        type !== 'radio'
      ) {
        smallTargets.push(fact(el));
      }
    }
    for (const el of all) {
      if (smallText.length >= MAX) {
        break;
      }
      if (el.tagName === 'SUP' || el.tagName === 'SUB' || ownText(el) === '' || !shown(el)) {
        continue;
      }
      const size = Number.parseFloat(style(el).fontSize);
      if (size > 0 && size < 12) {
        smallText.push({ ...fact(el), fontSize: Math.round(size * 10) / 10 });
      }
    }
  }

  // ---- images ----
  /** Whether the part of an image outside its container lies on something else a shopper sees. */
  const coversNeighbours = (img: Element, parent: Element): boolean => {
    const inner = parent.getBoundingClientRect();
    const outer = img.getBoundingClientRect();
    const spills = [
      { left: inner.right, right: outer.right, top: outer.top, bottom: outer.bottom },
      { left: outer.left, right: outer.right, top: inner.bottom, bottom: outer.bottom },
    ].filter((spill) => spill.right - spill.left > 2 && spill.bottom - spill.top > 2);
    return all.some((other) => {
      if (parent.contains(other) || other.contains(img)) {
        return false;
      }
      if (other.tagName !== 'IMG' && ownText(other) === '') {
        return false;
      }
      const r = other.getBoundingClientRect();
      return (
        spills.some(
          (spill) =>
            Math.min(r.right, spill.right) - Math.max(r.left, spill.left) > 4 &&
            Math.min(r.bottom, spill.bottom) - Math.max(r.top, spill.top) > 4,
        ) && shown(other)
      );
    });
  };
  /**
   * Whether the browser knows the room an image takes before its file has come: by its attributes, or by a box
   * that is out of the flow or has a height of its own. Otherwise the page jumps when it arrives.
   */
  const hasPlace = (img: Element): boolean => {
    if (img.hasAttribute('width') && img.hasAttribute('height')) {
      return true;
    }
    for (let el: Element | null = img; el && el !== document.body; el = el.parentElement) {
      const { aspectRatio, display, position } = style(el);
      if (!aspectRatio.startsWith('auto') || position === 'absolute' || position === 'fixed') {
        return true;
      }
      if (el !== img && ['inline', 'contents'].includes(display)) {
        // `<picture>`, a link around it: no box a share could be of.
        continue;
      }
      // As the style sheet says it: `getComputedStyle` tells the height it came to.
      const height = String(el.computedStyleMap().get('height'));
      if (!height.includes('%')) {
        return height !== 'auto';
      }
      // A share of whatever holds it.
    }
    return false;
  };
  const images: ImageFact[] = [];
  for (const img of [...document.images].slice(0, 300)) {
    if (images.length >= 150 || !visible(img)) {
      continue;
    }
    const r = img.getBoundingClientRect();
    const parent = img.parentElement;
    const pr = parent?.getBoundingClientRect();
    const ps = parent ? style(parent) : null;
    const src = img.currentSrc || img.getAttribute('src') || '';
    images.push({
      ...fact(img),
      src: src.slice(0, 500),
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      responsive: img.hasAttribute('srcset') || parent?.tagName === 'PICTURE',
      objectFit: style(img).objectFit,
      broken: src !== '' && img.complete && img.naturalWidth === 0,
      hasDimensions: hasPlace(img),
      suggested: img.closest(suggested.join(',')) !== null,
      overflowsContainer:
        parent !== null &&
        !!pr &&
        !!ps &&
        ps.overflow === 'visible' &&
        (r.right > pr.right + 2 || r.bottom > pr.bottom + 2) &&
        pr.width > 0 &&
        shown(img) &&
        coversNeighbours(img, parent),
    });
  }

  // ---- what changes by itself ----
  const masks: Box[] = [];
  for (const el of document.querySelectorAll(changing.join(','))) {
    const b = box(el.getBoundingClientRect());
    const inside = (outer: Box) =>
      b.x >= outer.x &&
      b.y >= outer.y &&
      b.x + b.width <= outer.x + outer.width &&
      b.y + b.height <= outer.y + outer.height;
    if (
      b.width > 1 &&
      b.height > 1 &&
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      !masks.some(inside)
    ) {
      masks.push(b);
    }
  }

  return {
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: window.devicePixelRatio,
    },
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    overflowing,
    obscuredControls,
    clippedText,
    smallTargets,
    smallText,
    images,
    masks: masks.slice(0, 200),
  };
}

/**
 * Runs in the page after `collectLayout`: the real pixel size of each image file. With `srcset`
 * or `<picture>`, `naturalWidth` is density-corrected (an 800 px file picked at 2× reports 400),
 * so the file is decoded again from the cache, without srcset, to read its pixels. The page is held
 * still by now (see `holdStill`): no timers.
 */
export async function fileDimensions(sources: string[]): Promise<Record<string, [number, number]>> {
  const sizes: Record<string, [number, number]> = {};
  const late = new Promise<never>((_resolve, reject) => {
    AbortSignal.timeout(3_000).addEventListener('abort', () => reject(new Error('timeout')));
  });
  late.catch(() => undefined);
  await Promise.all(
    [...new Set(sources)].map(async (source) => {
      const image = new Image();
      image.src = source;
      try {
        await Promise.race([image.decode(), late]);
        sizes[source] = [image.naturalWidth, image.naturalHeight];
      } catch {
        // Keep the layout's own value.
      }
    }),
  );
  return sizes;
}

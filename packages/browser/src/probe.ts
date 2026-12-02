import type { Box, ElementFact, ImageFact, LayoutFacts } from '@qa/core';

/** Layout facts measured inside the page (P5-04); the contract lives in @qa/core (ui-models). */
export type { Box, ElementFact, ImageFact, LayoutFacts };

/**
 * Runs in the page (`page.evaluate(collectLayout)`): must stay self-contained — no imports, no
 * closures over Node values. Lists are capped so evidence stays small.
 */
export function collectLayout(): LayoutFacts {
  const MAX = 50;
  const MOBILE = window.innerWidth < 600;
  const vw = document.documentElement.clientWidth;
  const style = (el: Element) => getComputedStyle(el);
  const hiddenByAncestor = (el: Element): boolean =>
    el.closest('[aria-hidden="true"], [inert]') !== null;
  const visible = (el: Element): boolean => {
    const s = style(el);
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) {
      return false;
    }
    // Also false inside closed <details>, content-visibility: hidden or transparent ancestors.
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      return false;
    }
    const r = el.getBoundingClientRect();
    // Screen-reader-only text (`.visually-hidden`: 1×1 px, clipped) is invisible on purpose.
    return r.width > 1 && r.height > 1 && !hiddenByAncestor(el);
  };
  const CLIPPING = ['hidden', 'clip', 'auto', 'scroll'];
  /**
   * Cut off by its overflow-clipping ancestors (collapsed accordions, carousel slides off the
   * track): nothing of it is on screen. Fixed layers are not clipped by their ancestors.
   */
  const clippedAway = (el: Element): boolean => {
    if (style(el).position === 'fixed') {
      return false;
    }
    const r = el.getBoundingClientRect();
    let { left, top, right, bottom } = r;
    for (
      let p = el.parentElement;
      p && p !== document.body && p !== document.documentElement;
      p = p.parentElement
    ) {
      const s = style(p);
      const clipX = CLIPPING.includes(s.overflowX);
      const clipY = CLIPPING.includes(s.overflowY);
      if (clipX || clipY) {
        const pr = p.getBoundingClientRect();
        if (clipX) {
          left = Math.max(left, pr.left);
          right = Math.min(right, pr.right);
        }
        if (clipY) {
          top = Math.max(top, pr.top);
          bottom = Math.min(bottom, pr.bottom);
        }
        if (right - left <= 1 || bottom - top <= 1) {
          return true;
        }
      }
      if (s.position === 'fixed') {
        break;
      }
    }
    return false;
  };
  /** Visible and actually on screen: what a shopper can see and tap. */
  const shown = (el: Element): boolean => visible(el) && !clippedAway(el);
  // Current scroll offset at measurement time: hit-testing below scrolls the page.
  const box = (r: DOMRect): Box => ({
    x: Math.round(r.left + window.scrollX),
    y: Math.round(r.top + window.scrollY),
    width: Math.round(r.width),
    height: Math.round(r.height),
  });
  const ident = /^[A-Za-z][\w-]*$/;
  const selectorOf = (el: Element): string => {
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node !== document.body && parts.length < 4) {
      if (node.id && ident.test(node.id)) {
        parts.unshift(`#${node.id}`);
        break;
      }
      let part = node.tagName.toLowerCase();
      const classes = [...node.classList].filter((c) => ident.test(c)).slice(0, 2);
      if (classes.length > 0) {
        part += `.${classes.join('.')}`;
      }
      const parent: Element | null = node.parentElement;
      if (parent) {
        const tag = node.tagName;
        const same = [...parent.children].filter((child) => child.tagName === tag);
        if (same.length > 1) {
          part += `:nth-of-type(${same.indexOf(node) + 1})`;
        }
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ');
  };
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
  const area = (r: DOMRect) => r.width * r.height;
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
      if (hit && !small.contains(hit) && (big === hit || big.contains(hit))) {
        obscuredControls.push({ control: fact(small), coveredBy: fact(big) });
      }
    }
  }
  window.scrollTo(0, 0);

  // ---- clipped text ----
  const clippedText: ElementFact[] = [];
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
    if (clipsX || clipsY) {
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
      hasDimensions:
        (img.hasAttribute('width') && img.hasAttribute('height')) ||
        !style(img).aspectRatio.startsWith('auto'),
      overflowsContainer:
        !!pr &&
        !!ps &&
        ps.overflow === 'visible' &&
        (r.right > pr.right + 2 || r.bottom > pr.bottom + 2) &&
        pr.width > 0,
    });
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
  };
}

/**
 * Runs in the page after `collectLayout`: the real pixel size of each image file. With `srcset`
 * or `<picture>`, `naturalWidth` is density-corrected (an 800 px file picked at 2× reports 400),
 * so the file is decoded again from the cache, without srcset, to read its pixels.
 */
export async function fileDimensions(sources: string[]): Promise<Record<string, [number, number]>> {
  const sizes: Record<string, [number, number]> = {};
  await Promise.all(
    [...new Set(sources)].map(async (source) => {
      const image = new Image();
      image.src = source;
      try {
        await Promise.race([
          image.decode(),
          new Promise((_resolve, reject) => setTimeout(() => reject(new Error('timeout')), 3_000)),
        ]);
        sizes[source] = [image.naturalWidth, image.naturalHeight];
      } catch {
        // Keep the layout's own value.
      }
    }),
  );
  return sizes;
}

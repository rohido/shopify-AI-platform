import type { Box } from '@qa/core';
import type { Page } from 'playwright-core';

/** What every probe of a rendered page needs; `pageTools` builds it inside the page. */
export interface PageTools {
  style(el: Element): CSSStyleDeclaration;
  /** Rendered, and not hidden from sight on purpose (screen-reader texts). */
  visible(el: Element): boolean;
  /** Visible and actually on screen: what a shopper can see and tap. */
  shown(el: Element): boolean;
  /** In document coordinates, at the scroll offset of the moment: probes may scroll. */
  box(rect: DOMRect): Box;
  /** A short CSS path: id, or a chain of tags with classes. */
  selectorOf(el: Element): string;
  /** What scrolls the page: the document, or on some sites an element in it that fills the window. */
  scroller(): Element;
}

/**
 * Runs a probe in the page with its tools. Only their source code gets there, so both must stay
 * self-contained: no imports, no closures over Node values.
 */
export function inPage<Args, Result>(
  page: Page,
  probe: (tools: PageTools, args: Args) => Result,
  args: Args,
): Promise<Result> {
  return page.evaluate<Result>(
    `(${probe.toString()})((${pageTools.toString()})(), ${JSON.stringify(args)})`,
  );
}

export function pageTools(): PageTools {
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
  const scroller = (): Element => {
    const root = document.scrollingElement ?? document.documentElement;
    const scrolls = (el: Element) => el.scrollHeight - el.clientHeight > window.innerHeight * 0.1;
    const held = [document.documentElement, document.body].some((el) =>
      ['hidden', 'clip'].includes(style(el).overflowY),
    );
    // Held back, the window may still have more than it shows: labels for screen readers are laid out there.
    if (scrolls(root) && !held) {
      return root;
    }
    // A dialog over a page that is held back scrolls, too, but it isn't the page.
    const main = document.querySelector('main, [role="main"], h1');
    const inner = [...document.body.querySelectorAll('*')].find((el) => {
      if (!['auto', 'scroll'].includes(style(el).overflowY) || !scrolls(el)) {
        return false;
      }
      const r = el.getBoundingClientRect();
      const fills = r.width >= window.innerWidth * 0.9 && r.height >= window.innerHeight * 0.5;
      return (
        fills &&
        (main === null || el.contains(main)) &&
        el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      );
    });
    return inner ?? root;
  };
  return { style, visible, shown, box, selectorOf, scroller };
}

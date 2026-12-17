import type { Box } from '@qa/core';
import type { Page } from 'playwright-core';

/** What every probe of a rendered page needs; `pageTools` builds it inside the page. */
export interface PageTools {
  style(el: Element): CSSStyleDeclaration;
  /** Rendered, and not hidden from sight on purpose (screen-reader texts). */
  visible(el: Element): boolean;
  /** Visible and actually on screen: what a shopper can see and tap. */
  shown(el: Element): boolean;
  /**
   * What is on screen of it, for the eye: what screen readers are told to skip counts too (an animated
   * heading's letters, a label on a photo). Null when nothing is. Something may still lie over it.
   */
  drawnPart(el: Element): DOMRect | null;
  /**
   * The size its frames give a picture that is larger than them. One that only leaves a frame at one
   * side, like the last card of a row, keeps its own.
   */
  cropped(el: Element): DOMRect;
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
  const rendered = (el: Element): boolean => {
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
    return r.width > 1 && r.height > 1;
  };
  const visible = (el: Element): boolean => rendered(el) && !hiddenByAncestor(el);
  const CLIPPING = ['hidden', 'clip', 'auto', 'scroll'];
  interface Frame {
    left: number;
    top: number;
    right: number;
    bottom: number;
  }
  /**
   * Its overflow-clipping ancestors, the innermost first; endless where they don't clip. Fixed layers
   * are not clipped by theirs.
   */
  const framesOf = (el: Element): Frame[] => {
    const frames: Frame[] = [];
    for (let node: Element | null = el; node && style(node).position !== 'fixed'; ) {
      node = node.parentElement;
      if (!node || node === document.body || node === document.documentElement) {
        break;
      }
      const s = style(node);
      const [clipsX, clipsY] = [CLIPPING.includes(s.overflowX), CLIPPING.includes(s.overflowY)];
      if (clipsX || clipsY) {
        const r = node.getBoundingClientRect();
        frames.push({
          left: clipsX ? r.left : Number.NEGATIVE_INFINITY,
          top: clipsY ? r.top : Number.NEGATIVE_INFINITY,
          right: clipsX ? r.right : Number.POSITIVE_INFINITY,
          bottom: clipsY ? r.bottom : Number.POSITIVE_INFINITY,
        });
      }
    }
    return frames;
  };
  /** Null when nothing is left of it: collapsed accordions, carousel slides off the track. */
  const clipped = (el: Element): DOMRect | null => {
    const { left, top, right, bottom } = framesOf(el).reduce<Frame>(
      (part, frame) => ({
        left: Math.max(part.left, frame.left),
        top: Math.max(part.top, frame.top),
        right: Math.min(part.right, frame.right),
        bottom: Math.min(part.bottom, frame.bottom),
      }),
      el.getBoundingClientRect(),
    );
    return right - left <= 1 || bottom - top <= 1
      ? null
      : new DOMRect(left, top, right - left, bottom - top);
  };
  const cropped = (el: Element): DOMRect => {
    const side = (from: number, to: number, start: number, end: number): [number, number] =>
      (from > start + 1 && to > end + 1) || (from < start - 1 && to < end - 1)
        ? [from, to]
        : [Math.max(from, start), Math.min(to, end)];
    const screen = {
      left: 0,
      top: Number.NEGATIVE_INFINITY,
      right: document.documentElement.clientWidth,
      bottom: Number.POSITIVE_INFINITY,
    };
    let { left, top, right, bottom } = el.getBoundingClientRect();
    for (const frame of [...framesOf(el), screen]) {
      [left, right] = side(left, right, frame.left, frame.right);
      [top, bottom] = side(top, bottom, frame.top, frame.bottom);
    }
    return new DOMRect(left, top, right - left, bottom - top);
  };
  /** Visible and actually on screen: what a shopper can see and tap. */
  const shown = (el: Element): boolean => visible(el) && clipped(el) !== null;
  const drawnPart = (el: Element): DOMRect | null => (rendered(el) ? clipped(el) : null);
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
  return { style, visible, shown, drawnPart, cropped, box, selectorOf, scroller };
}

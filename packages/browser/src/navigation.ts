import type { Locator, Page } from 'playwright-core';
import { StoreBlockedError } from './blocked.js';
import { inPage } from './page-tools.js';
import { PAGE_FETCH_MS, waitForQuietNetwork } from './stabilize.js';
import {
  type Ctx,
  inSession,
  inSessionSteps,
  type Outcome,
  open,
  type RecordStep,
  skipped,
} from './ux-session.js';
import type { UxTestResult } from './ux-types.js';

/**
 * Navigation journeys (P5-06, P9-04): header and footer links resolve, the mobile menu opens and
 * reaches every menu item, header submenus open, breadcrumbs lead where they say, and a sticky
 * header doesn't cover where in-page links jump to.
 */

export const MENU_TOGGLES = [
  'header summary[aria-label*="menu" i]',
  'header button[aria-label*="menu" i]',
  'header [aria-controls][aria-expanded]',
  'header [class*="menu-toggle" i]',
  'header [class*="hamburger" i]',
  'button[aria-label*="menu" i]',
  // Headers without the element for one, buttons without a role or a name.
  '[class*="hamburger" i]',
  '[class*="burger" i]',
  '[class*="menu-toggle" i], [class*="menuToggle" i], [class*="nav-toggle" i]',
  '[class*="menu-btn" i], [class*="menu-button" i], [class*="menu-icon" i], [class*="menuIcon" i]',
];
/** As many links as make a menu: a logo and a cart don't. */
const MIN_MENU_LINKS = 2;

/** A link check's answer for links that redirect off the hosts this audit may load. */
const LEAVES_STORE = -1;

export async function linksResolve(ctx: Ctx): Promise<UxTestResult> {
  return inSession(
    ctx,
    ctx.plan.desktop,
    'nav.links_resolve',
    'Header and footer links work',
    async ({ page }) => {
      await open(ctx, page, `${ctx.plan.origin}/`);
      const hrefs = await page.$$eval('header a[href], footer a[href]', (links) =>
        [...new Set(links.map((a) => (a as HTMLAnchorElement).href))].filter((href) =>
          href.startsWith('http'),
        ),
      );
      const internal = hrefs
        .filter((href) => ctx.options.isAllowedHost(new URL(href).hostname))
        .slice(0, 30);
      if (internal.length === 0) {
        return skipped('Header/footer links on the home page', 'No header or footer links found');
      }
      const broken: string[] = [];
      const leaving: string[] = [];
      let throttled = 0;
      for (const href of internal) {
        // Asked from the page, like a shopper's browser (D-046), and paced like page loads.
        const ask = async () => {
          await ctx.options.gate?.navigation(new URL(href).hostname);
          return page.evaluate(
            async ({ url, leavesStore, timeoutMs }) => {
              const ask = (method: string, redirect: RequestRedirect) =>
                fetch(url, {
                  method,
                  redirect,
                  credentials: 'include',
                  signal: AbortSignal.timeout(timeoutMs),
                });
              try {
                let response = await ask('HEAD', 'manual');
                if (response.type === 'opaqueredirect') {
                  try {
                    response = await ask('HEAD', 'follow');
                  } catch {
                    // The redirect leaves the hosts this audit may load (e.g. the platform's sign-in).
                    return leavesStore;
                  }
                }
                // Some servers don't answer HEAD: ask for the page then.
                return response.status === 405
                  ? (await ask('GET', 'follow')).status
                  : response.status;
              } catch {
                return 0;
              }
            },
            { url: href, leavesStore: LEAVES_STORE, timeoutMs: PAGE_FETCH_MS },
          );
        };
        // No answer at all may be the connection, not the link: it gets a second chance.
        let status = await ask();
        if (status === 0) {
          status = await ask();
        }
        if (status === LEAVES_STORE) {
          leaving.push(href);
        } else if (status === 429) {
          throttled += 1;
        } else if (status === 0 || status >= 400) {
          broken.push(`${status || 'network error'} ${href}`);
        }
      }
      // Links the store refused to answer weren't checked: say so rather than call them broken.
      if (throttled > 0 && broken.length === 0) {
        throw new StoreBlockedError(
          `rate limited, HTTP 429 for ${throttled} of ${internal.length} links`,
        );
      }
      return {
        status: broken.length === 0 ? 'PASSED' : 'FAILED',
        preconditions: 'Home page header and footer',
        pageUrl: `${ctx.plan.origin}/`,
        target: 'header a, footer a',
        action: `Follow ${internal.length} internal navigation links`,
        expected: 'Every link resolves (status below 400)',
        actual:
          (broken.length === 0
            ? `${internal.length - leaving.length} links resolve`
            : `${broken.length} of ${internal.length} broken`) +
          (leaving.length > 0 ? `; ${leaving.length} lead off the store (not followed)` : ''),
        failureReason: broken.length === 0 ? null : 'Navigation links lead to errors',
        details: [...broken, ...leaving.map((href) => `leads off the store: ${href}`)],
      };
    },
  );
}

export async function mobileMenu(ctx: Ctx): Promise<UxTestResult> {
  return inSession(
    ctx,
    ctx.plan.mobile,
    'nav.mobile_menu',
    'Mobile menu opens and lists links',
    async ({ page }) => {
      await open(ctx, page, `${ctx.plan.origin}/`);
      const visibleLinks = () =>
        page.$$eval(
          'a[href]',
          (links) =>
            links.filter((a) => {
              const r = a.getBoundingClientRect();
              const s = getComputedStyle(a);
              return (
                r.width > 0 &&
                r.height > 0 &&
                r.right > 0 &&
                r.left < window.innerWidth &&
                s.visibility !== 'hidden' &&
                Number(s.opacity) > 0
              );
            }).length,
        );
      let toggle = null;
      let selector: string | null = null;
      for (const candidate of MENU_TOGGLES) {
        const locator = page.locator(candidate).first();
        if (await locator.isVisible().catch(() => false)) {
          toggle = locator;
          selector = candidate;
          break;
        }
      }
      if (!toggle) {
        return withoutMenuButton(page, `${ctx.plan.origin}/`);
      }
      const before = await visibleLinks();
      await toggle.click();
      await page.waitForTimeout(400);
      const after = await visibleLinks();
      const opened = after >= before + 2;
      return {
        status: opened ? 'PASSED' : 'FAILED',
        preconditions: 'Home page at mobile width',
        pageUrl: `${ctx.plan.origin}/`,
        target: selector,
        action: 'Tap the menu button',
        expected: 'The menu opens and shows navigation links',
        actual: `${before} visible links before, ${after} after`,
        failureReason: opened ? null : 'Tapping the menu button did not reveal navigation links',
        details: [],
      };
    },
  );
}

/**
 * No menu button was recognized. The header may list its links openly; it may have something to tap
 * that only looks like a button, which the audit can't tell from a logo; or there is no way in.
 */
async function withoutMenuButton(page: Page, pageUrl: string): Promise<Outcome> {
  const open = new Set(
    (await seenLinks(page))
      .filter(
        (link) => link.visible && link.inHeader && link.key !== '/' && !UTILITY.test(link.key),
      )
      .map((link) => link.key),
  ).size;
  const tappable = await page.evaluate(() => {
    const TOP = 140;
    const [SMALLEST, LARGEST] = [16, 96];
    return [...document.querySelectorAll<HTMLElement>('body *')].filter((element) => {
      const box = element.getBoundingClientRect();
      return (
        box.top >= 0 &&
        box.bottom <= TOP &&
        box.width >= SMALLEST &&
        box.width <= LARGEST &&
        box.height >= SMALLEST / 2 &&
        element.closest('a[href]') === null &&
        getComputedStyle(element).cursor === 'pointer' &&
        element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })
      );
    }).length;
  });
  const base = {
    preconditions: 'Home page at mobile width',
    pageUrl,
    target: MENU_TOGGLES.join(', '),
    action: 'Look for the menu button',
    expected: 'A visible menu button, or the links themselves in the header',
    failureReason: null,
    details: [],
  };
  if (open >= MIN_MENU_LINKS) {
    return { ...base, status: 'PASSED', actual: `The header shows ${open} links without a menu` };
  }
  if (tappable > 0) {
    return {
      ...base,
      status: 'SKIPPED',
      actual:
        'Something at the top can be tapped, but nothing says that it opens a menu: no button, name or role',
    };
  }
  return {
    ...base,
    status: 'FAILED',
    actual: 'No menu button found',
    failureReason: 'Shoppers on phones have no way to open the navigation',
  };
}

// ---------- P9-04: menus, breadcrumbs, sticky header ----------

const DRAWER_MARK = 'data-qa-drawer';
const SEEN_MARK = 'data-qa-seen';
const TOGGLE_MARK = 'data-qa-toggle';
const EXPANDED_MARK = 'data-qa-expanded';
const SUBMENU_MARK = 'data-qa-submenu';
const PANEL_MARK = 'data-qa-submenu-panel';
/** The submenu toggle or “back” control the mobile journey taps next (value: the step). */
const NEXT_MARK = 'data-qa-next';
/** “Back” controls already tapped: each submenu panel has its own. */
const BACK_MARK = 'data-qa-back';
/** Submenu toggles tried in the mobile menu, and header submenus opened on desktop, at most. */
const MAX_EXPANDERS = 15;
const MAX_SUBMENUS = 6;
const CLICK_MS = 2_000;
/** Paths that are tools, not menu items. */
const UTILITY = /^\/(cart|account|search|customer_authentication|customer_identity)(\/|$)/;

/** A link's path as the store means it: lowercase, without trailing slash, query or hash. */
export function pathKey(url: string, origin: string): string | null {
  try {
    const parsed = new URL(url, origin);
    if (parsed.origin !== new URL(origin).origin) {
      return null;
    }
    const path = decodeURIComponent(parsed.pathname).replace(/\/+$/, '').toLowerCase();
    return path === '' ? '/' : path;
  } catch {
    return null;
  }
}

/** A link on the page: where it goes, its text, and whether a shopper can see it now. */
export interface SeenLink {
  key: string;
  text: string;
  visible: boolean;
  inHeader: boolean;
  inDrawer: boolean;
}

function seenLinks(page: Page): Promise<SeenLink[]> {
  return page.evaluate(
    ({ drawer }) =>
      [...document.querySelectorAll<HTMLAnchorElement>('a[href]')]
        .filter((link) => link.origin === location.origin)
        .map((link) => {
          const box = link.getBoundingClientRect();
          const path = decodeURIComponent(link.pathname).replace(/\/+$/, '').toLowerCase();
          return {
            key: path === '' ? '/' : path,
            text: (link.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
            visible:
              link.checkVisibility({ checkVisibilityCSS: true }) &&
              box.width > 0 &&
              box.height > 0 &&
              box.right > 0 &&
              box.left < innerWidth,
            inHeader: link.closest('header') !== null,
            inDrawer: link.closest(`[${drawer}]`) !== null,
          };
        }),
    { drawer: DRAWER_MARK },
  );
}

/** What the mobile menu must reach: where the reference came from and its items. */
export interface MenuReference {
  source: 'menu' | 'header' | 'drawer';
  items: { key: string; title: string }[];
}

/**
 * The items the mobile menu must reach. The merchant's main menu when it's synced and the page
 * shows it (a theme may use another menu: then fewer than half its items appear); else the
 * desktop menu the page carries hidden at phone width; else the drawer's own links. Parent items
 * aren't required (themes often render them as toggles), their children are.
 */
export function menuReference(
  menu: readonly { title: string; url: string; leaf: boolean }[] | null | undefined,
  links: readonly SeenLink[],
  origin: string,
): MenuReference | null {
  const unique = (items: { key: string; title: string }[]) => [
    ...new Map(items.map((item) => [item.key, item])).values(),
  ];
  const present = new Set(links.map((link) => link.key));
  const fromMenu = unique(
    (menu ?? []).flatMap((item) => {
      const key = item.leaf ? pathKey(item.url, origin) : null;
      return key && !UTILITY.test(key) ? [{ key, title: item.title }] : [];
    }),
  );
  if (
    fromMenu.length > 0 &&
    fromMenu.filter((item) => present.has(item.key)).length * 2 >= fromMenu.length
  ) {
    return { source: 'menu', items: fromMenu };
  }
  const named = (link: SeenLink) => ({ key: link.key, title: link.text || link.key });
  const desktop = unique(
    links
      .filter((link) => link.inHeader && !link.inDrawer && !link.visible && !UTILITY.test(link.key))
      .map(named),
  );
  if (desktop.length > 0) {
    return { source: 'header', items: desktop };
  }
  const drawer = unique(
    links.filter((link) => link.inDrawer && !UTILITY.test(link.key)).map(named),
  );
  return drawer.length > 0 ? { source: 'drawer', items: drawer } : null;
}

/** The first visible menu button, by the toggles' order. */
async function menuToggle(page: Page): Promise<{ selector: string; locator: Locator } | null> {
  for (const selector of MENU_TOGGLES) {
    const locator = page.locator(selector).first();
    if (await locator.isVisible().catch(() => false)) {
      return { selector, locator };
    }
  }
  return null;
}

/** Marks the links visible now, so the menu's own (newly shown) links can be told apart. */
function markSeen(page: Page): Promise<void> {
  return page.evaluate((mark) => {
    for (const link of document.querySelectorAll('a[href]')) {
      const box = link.getBoundingClientRect();
      if (
        link.checkVisibility({ checkVisibilityCSS: true }) &&
        box.width > 0 &&
        box.height > 0 &&
        box.right > 0 &&
        box.left < innerWidth
      ) {
        link.setAttribute(mark, '');
      }
    }
  }, SEEN_MARK);
}

/** Marks the opened menu: the smallest element holding every newly shown link. */
function markDrawer(page: Page): Promise<boolean> {
  return page.evaluate(
    ({ seen, drawer }) => {
      const fresh = [...document.querySelectorAll(`a[href]:not([${seen}])`)].filter((link) => {
        const box = link.getBoundingClientRect();
        return (
          link.checkVisibility({ checkVisibilityCSS: true }) &&
          box.width > 0 &&
          box.height > 0 &&
          box.right > 0 &&
          box.left < innerWidth
        );
      });
      let root: Element | null = fresh[0] ?? null;
      while (root && !fresh.every((link) => root?.contains(link))) {
        root = root.parentElement;
      }
      if (!root || root === document.body || root === document.documentElement) {
        return false;
      }
      root.setAttribute(drawer, '');
      return true;
    },
    { seen: SEEN_MARK, drawer: DRAWER_MARK },
  );
}

/**
 * Lets the theme's animations finish (menu items fading in one after another, sliding panels),
 * at most 1.5 s: Horizon keeps each drawer item hidden until its turn, 0.1 s after the previous.
 */
const settle = (page: Page) =>
  page
    .evaluate(
      (ms) =>
        Promise.race([
          Promise.all(
            document
              .getAnimations()
              .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
              .map((animation) => animation.finished.catch(() => undefined)),
          ),
          new Promise((resolve) => setTimeout(resolve, ms)),
        ]),
      1_500,
    )
    .catch(() => undefined);

/** Tools in a menu, not submenus: opening one covers the menu (search, cart, account, close). */
const NOT_A_SUBMENU = /\b(search|cart|bag|basket|account|log ?in|sign ?in|close)\b/i;

/**
 * Marks the next submenu toggle a shopper can tap in the open menu: shown and not covered, since
 * drill-down menus slide the open submenu over the list. Each toggle is tapped once.
 */
function markNextToggle(page: Page, step: number): Promise<boolean> {
  return page.evaluate(
    ({ drawer, toggle, expanded, next, skip, step }) => {
      const candidates = document.querySelectorAll(
        `[${drawer}] :is(summary, [aria-expanded="false"], button[aria-haspopup]):not([${expanded}]):not([${toggle}])`,
      );
      const name = (element: Element) =>
        element.getAttribute('aria-label') ?? element.textContent ?? '';
      const tool = new RegExp(skip, 'i');
      for (const element of candidates) {
        if (!element.checkVisibility({ checkVisibilityCSS: true }) || tool.test(name(element))) {
          continue;
        }
        element.scrollIntoView({ block: 'center' });
        const box = element.getBoundingClientRect();
        const hit =
          box.width > 0 && box.height > 0
            ? document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
            : null;
        if (hit && element.contains(hit)) {
          element.setAttribute(expanded, '');
          element.setAttribute(next, String(step));
          return true;
        }
      }
      return false;
    },
    {
      drawer: DRAWER_MARK,
      toggle: TOGGLE_MARK,
      expanded: EXPANDED_MARK,
      next: NEXT_MARK,
      skip: NOT_A_SUBMENU.source,
      step,
    },
  );
}

/**
 * Marks the way back from an open submenu: a button named or classed “back” (Horizon's is an
 * icon labelled “Back to main menu”), else an expanded one (Dawn's shows the parent's title).
 * Never a link (it would leave the page) or a “close” button (it would close the whole menu).
 */
function markBack(page: Page, step: number): Promise<boolean> {
  return page.evaluate(
    ({ drawer, toggle, back, next, step }) => {
      const candidates = [
        ...document.querySelectorAll(
          `[${drawer}] :is(button, [role="button"]):not([${toggle}]):not([${back}])`,
        ),
      ].filter((element) => {
        if (!element.checkVisibility({ checkVisibilityCSS: true })) {
          return false;
        }
        const box = element.getBoundingClientRect();
        const hit =
          box.width > 0 && box.height > 0
            ? document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
            : null;
        return hit !== null && element.contains(hit);
      });
      const name = (element: Element) =>
        element.getAttribute('aria-label') ?? element.textContent ?? '';
      const found =
        candidates.find(
          (element) =>
            /^\s*(back|previous|go back|return)\b/i.test(name(element)) ||
            /(^|[-_\s])back([-_\s]|$)/i.test(element.getAttribute('class') ?? ''),
        ) ??
        candidates.find(
          (element) =>
            element.getAttribute('aria-expanded') === 'true' &&
            !/\b(close|dismiss)\b/i.test(name(element)),
        );
      if (!found) {
        return false;
      }
      found.setAttribute(back, '');
      found.setAttribute(next, String(step));
      return true;
    },
    { drawer: DRAWER_MARK, toggle: TOGGLE_MARK, back: BACK_MARK, next: NEXT_MARK, step },
  );
}

/** Menu links a shopper can see now: in the header, or in the opened menu (not page content). */
const visibleKeys = async (page: Page) =>
  (await seenLinks(page))
    .filter((link) => link.visible && (link.inHeader || link.inDrawer))
    .map((link) => link.key);

/**
 * Mobile menu reachability (P9-04): opens the menu at phone width, then every submenu in it
 * (accordions, drill-down panels with their “back” button), and checks each menu item was shown.
 */
export async function mobileReach(ctx: Ctx): Promise<UxTestResult> {
  return inSession(
    ctx,
    ctx.plan.mobile,
    'nav.mobile_reach',
    'Every menu item can be reached on a phone',
    async ({ page }) => {
      const home = `${ctx.plan.origin}/`;
      await open(ctx, page, home);
      const toggle = await menuToggle(page);
      if (!toggle) {
        return {
          ...skipped('Home page at phone width', 'No menu button (see “Mobile menu opens”)'),
          pageUrl: home,
        };
      }
      await markSeen(page);
      const reach = new Set(await visibleKeys(page));
      await toggle.locator.evaluate((element, mark) => element.setAttribute(mark, ''), TOGGLE_MARK);
      await toggle.locator.click({ timeout: CLICK_MS }).catch(() => undefined);
      await page.waitForTimeout(400);
      await waitForQuietNetwork(page, 300, 3_000);
      await settle(page);
      if (!(await markDrawer(page))) {
        return {
          ...skipped('Home page at phone width', 'The menu didn’t open (see “Mobile menu opens”)'),
          pageUrl: home,
        };
      }
      for (const key of await visibleKeys(page)) {
        reach.add(key);
      }
      // Depth first: every submenu toggle in sight, then back out of a drill-down submenu, which
      // shows in place of the list, to the toggles it covered.
      let opened = 0;
      for (let step = 0; step < MAX_EXPANDERS * 2; step += 1) {
        const toggled = opened < MAX_EXPANDERS && (await markNextToggle(page, step));
        if (!toggled && !(await markBack(page, step))) {
          break;
        }
        opened += toggled ? 1 : 0;
        await page
          .locator(`[${NEXT_MARK}="${step}"]`)
          .click({ timeout: CLICK_MS })
          .catch(() => undefined);
        await page.waitForTimeout(300);
        await settle(page);
        for (const key of await visibleKeys(page)) {
          reach.add(key);
        }
      }
      const reference = menuReference(ctx.plan.menu, await seenLinks(page), ctx.plan.origin);
      if (!reference) {
        return {
          ...skipped('Home page at phone width', 'No menu items to look for'),
          pageUrl: home,
        };
      }
      const missing = reference.items.filter((item) => !reach.has(item.key));
      const source = {
        menu: 'the main menu in the store admin',
        header: 'the desktop header’s menu',
        drawer: 'the mobile menu’s own links',
      }[reference.source];
      return {
        status: missing.length === 0 ? 'PASSED' : 'FAILED',
        preconditions: `${reference.items.length} menu items, from ${source}`,
        pageUrl: home,
        target: toggle.selector,
        action: 'Open the menu at phone width, then each of its submenus',
        expected: 'Every menu item can be shown and tapped',
        actual:
          missing.length === 0
            ? `All ${reference.items.length} menu items reachable`
            : `${missing.length} of ${reference.items.length} menu items unreachable`,
        failureReason:
          missing.length === 0 ? null : 'Shoppers on phones can’t reach some menu items',
        details: missing.map((item) => `“${item.title}” (${item.key}) never appears in the menu`),
      };
    },
  );
}

/** Header submenus at desktop width: which trigger, what kind, how many links each holds. */
interface Submenu {
  index: number;
  title: string;
  kind: 'details' | 'button' | 'hover';
  links: number;
}

function submenus(page: Page): Promise<Submenu[]> {
  return page.evaluate(
    ({ mark, panelMark, max }) => {
      const header = document.querySelector('header') ?? document.body;
      const shown = (element: Element) => {
        const box = element.getBoundingClientRect();
        return element.checkVisibility({ checkVisibilityCSS: true }) && box.width > 0;
      };
      const found: Submenu[] = [];
      const add = (trigger: Element | null, panel: Element | null, kind: Submenu['kind']) => {
        if (!trigger || !panel || !shown(trigger) || found.length >= max) {
          return;
        }
        const links = [...panel.querySelectorAll('a[href]')].filter(
          (link) => !trigger.contains(link),
        );
        if (links.length === 0 || trigger.hasAttribute(mark)) {
          return;
        }
        trigger.setAttribute(mark, String(found.length));
        panel.setAttribute(panelMark, String(found.length));
        found.push({
          index: found.length,
          title: (trigger.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Menu',
          kind,
          links: links.length,
        });
      };
      for (const details of header.querySelectorAll('details')) {
        add(details.querySelector(':scope > summary'), details, 'details');
      }
      for (const trigger of header.querySelectorAll(
        '[aria-haspopup="true"], [aria-haspopup="menu"], button[aria-expanded]',
      )) {
        const id = trigger.getAttribute('aria-controls');
        add(trigger, id ? document.getElementById(id) : trigger.nextElementSibling, 'button');
      }
      for (const item of header.querySelectorAll('li')) {
        const link = item.querySelector(':scope > a[href]');
        const nested = item.querySelector(':scope > ul, :scope > div, :scope > nav');
        add(link, nested, 'hover');
      }
      return found;
    },
    { mark: SUBMENU_MARK, panelMark: PANEL_MARK, max: MAX_SUBMENUS },
  );
}

const shownInPanel = (page: Page, index: number) =>
  page.evaluate(
    ({ panelMark, at }) =>
      [
        ...(document.querySelector(`[${panelMark}="${at}"]`)?.querySelectorAll('a[href]') ?? []),
      ].filter((link) => {
        const box = link.getBoundingClientRect();
        // Closed hover menus are often only hidden or transparent, not removed.
        return (
          link.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) &&
          box.width > 0 &&
          box.height > 0 &&
          box.bottom > 0 &&
          box.top < innerHeight
        );
      }).length,
    { panelMark: PANEL_MARK, at: index },
  );

/** Header submenus (P9-04): each one opens on hover or click and shows its links. */
async function megaMenuStep(page: Page): Promise<Outcome> {
  const found = await submenus(page);
  if (found.length === 0) {
    return skipped('Home page at desktop width', 'The header menu has no submenus');
  }
  const closed: Submenu[] = [];
  for (const menu of found) {
    const trigger = page.locator(`[${SUBMENU_MARK}="${menu.index}"]`).first();
    await trigger.hover({ timeout: CLICK_MS }).catch(() => undefined);
    await page.waitForTimeout(400);
    await settle(page);
    let shown = await shownInPanel(page, menu.index);
    // A top-level link would leave the page: only dropdown toggles are clicked.
    if (shown === 0 && menu.kind !== 'hover') {
      await trigger.click({ timeout: CLICK_MS }).catch(() => undefined);
      await page.waitForTimeout(400);
      await settle(page);
      shown = await shownInPanel(page, menu.index);
    }
    if (shown === 0) {
      closed.push(menu);
    }
    await page.keyboard.press('Escape').catch(() => undefined);
    await page.mouse.move(0, 0);
    await page
      .evaluate((mark) => {
        for (const details of document.querySelectorAll<HTMLDetailsElement>(
          `details[${mark}], details:has(> summary[${mark}])`,
        )) {
          details.open = false;
        }
      }, SUBMENU_MARK)
      .catch(() => undefined);
  }
  return {
    status: closed.length === 0 ? 'PASSED' : 'FAILED',
    preconditions: `${found.length} submenus in the header`,
    pageUrl: null,
    target: 'Header submenus',
    action: 'Hover each submenu, or click it when it’s a toggle',
    expected: 'Each submenu opens and shows its links',
    actual:
      closed.length === 0
        ? `All ${found.length} submenus open`
        : `${closed.length} of ${found.length} submenus don’t open`,
    failureReason: closed.length === 0 ? null : 'Some header submenus don’t open',
    details: closed.map((menu) => `“${menu.title}” doesn’t open (0 of ${menu.links} links shown)`),
  };
}

/** The bar a sticky or fixed header leaves at the top of the window, or null. */
function stickyBar(page: Page): Promise<{ bottom: number } | null> {
  return page.evaluate(() => {
    let element = document.elementFromPoint(innerWidth / 2, 2);
    while (element && element !== document.body && element !== document.documentElement) {
      const position = getComputedStyle(element).position;
      if (position === 'sticky' || position === 'fixed') {
        const box = element.getBoundingClientRect();
        return box.top <= 2 && box.bottom > 0 ? { bottom: box.bottom } : null;
      }
      element = element.parentElement;
    }
    return null;
  });
}

/** In-page links (`#id`) whose target exists: skip links, “jump to reviews”, tables of contents. */
function anchors(page: Page): Promise<{ id: string; label: string }[]> {
  return page.evaluate(() => {
    const targets = new Map<string, string>();
    for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
      const id = decodeURIComponent(link.hash.slice(1));
      if (id && !targets.has(id) && document.getElementById(id)) {
        targets.set(
          id,
          (link.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || `#${id}`,
        );
      }
    }
    return [...targets].slice(0, 4).map(([id, label]) => ({ id, label }));
  });
}

/**
 * Where the target's content starts on screen after the jump: its first words that can be read, else itself.
 * Labels for screen readers alone often stand at the very start, and nobody sees them covered.
 */
function contentTop(page: Page, id: string): Promise<{ top: number; text: string } | null> {
  return inPage(
    page,
    ({ visible }, { target }) => {
      const element = document.getElementById(target);
      if (!element) {
        return null;
      }
      const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (words.nextNode()) {
        const text = (words.currentNode.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (
          text !== '' &&
          words.currentNode.parentElement &&
          visible(words.currentNode.parentElement)
        ) {
          const range = document.createRange();
          range.selectNodeContents(words.currentNode);
          return { top: range.getBoundingClientRect().top, text: text.slice(0, 40) };
        }
      }
      return { top: element.getBoundingClientRect().top, text: '' };
    },
    { target: id },
  );
}

const scrollPageTo = (page: Page, top: number): Promise<void> =>
  inPage(page, ({ scroller }, { y }) => scroller().scrollTo(0, y), { y: top });

/**
 * Sticky header vs jump targets (P9-04): a header that stays on screen must leave room for where
 * in-page links land (`scroll-margin-top`/`scroll-padding-top`), or it covers their start.
 */
async function stickyStep(page: Page): Promise<Outcome> {
  await scrollPageTo(page, 800);
  await page.waitForTimeout(400);
  if (!(await stickyBar(page))) {
    return skipped('Home page at desktop width', 'The header scrolls away with the page');
  }
  const targets = await anchors(page);
  if (targets.length === 0) {
    return skipped('Home page at desktop width', 'No in-page links to jump to');
  }
  const covered: string[] = [];
  for (const target of targets) {
    await scrollPageTo(page, 0);
    await page.evaluate((id) => {
      location.hash = id;
    }, target.id);
    // Let a smooth scroll finish.
    let last = -1;
    for (let wait = 0; wait < 20; wait += 1) {
      await page.waitForTimeout(100);
      const now = await inPage(page, ({ scroller }) => scroller().scrollTop, null);
      if (now === last) {
        break;
      }
      last = now;
    }
    const [bar, content] = await Promise.all([stickyBar(page), contentTop(page, target.id)]);
    const hidden = bar && content ? Math.round(bar.bottom - content.top) : 0;
    if (hidden > 4 && content) {
      covered.push(
        `“${target.label}” (#${target.id}): ${hidden} px of “${content.text}” is under the header`,
      );
    }
  }
  await page.evaluate(() => history.replaceState(null, '', location.pathname + location.search));
  return {
    status: covered.length === 0 ? 'PASSED' : 'FAILED',
    preconditions: `A sticky header and ${targets.length} in-page links`,
    pageUrl: null,
    target: 'a[href^="#"]',
    action: 'Follow each in-page link',
    expected: 'Where each link lands is visible below the sticky header',
    actual:
      covered.length === 0
        ? `All ${targets.length} jump targets visible`
        : `${covered.length} of ${targets.length} jump targets start under the header`,
    failureReason:
      covered.length === 0 ? null : 'The sticky header covers where in-page links jump to',
    details: covered,
  };
}

/** A breadcrumb trail: its links in order and the current page's crumb. */
interface Trail {
  links: { text: string; href: string }[];
  current: string;
  heading: string;
}

function trailOf(page: Page): Promise<Trail | null> {
  return page.evaluate(() => {
    const container = [
      ...document.querySelectorAll(
        'nav[aria-label*="breadcrumb" i], [class*="breadcrumb" i], ol[itemtype*="BreadcrumbList" i]',
      ),
    ].find((element) => (element.checkVisibility ? element.checkVisibility() : true));
    if (!container) {
      return null;
    }
    const clean = (node: Element | null | undefined) =>
      (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const items = [...container.querySelectorAll('li')];
    return {
      links: [...container.querySelectorAll<HTMLAnchorElement>('a[href]')].map((link) => ({
        text: clean(link),
        href: link.href,
      })),
      current: clean(container.querySelector('[aria-current]') ?? items[items.length - 1]),
      heading: clean(document.querySelector('main h1, h1')),
    };
  });
}

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((word) => word.length > 2);

/** Whether a crumb's text names the page it leads to (most of its words are in the title). */
export function crumbMatches(text: string, title: string): boolean {
  const crumb = words(text);
  const page = new Set(words(title));
  return crumb.length === 0 || crumb.filter((word) => page.has(word)).length * 2 >= crumb.length;
}

/** Where each crumb leads: status and page title, read from the page (one GET each). */
function destinations(page: Page, hrefs: readonly string[]) {
  return page.evaluate(
    ({ list, timeoutMs }) =>
      Promise.all(
        list.map(async (href) => {
          try {
            const response = await fetch(href, { signal: AbortSignal.timeout(timeoutMs) });
            const html = response.ok ? await response.text() : '';
            const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '';
            return { status: response.status, title: title.replace(/\s+/g, ' ').trim() };
          } catch {
            return { status: 0, title: '' };
          }
        }),
      ),
    { list: [...hrefs], timeoutMs: PAGE_FETCH_MS },
  );
}

/** Breadcrumbs (P9-04): every crumb leads to the page it names; the last one is this page. */
async function breadcrumbsStep(ctx: Ctx, page: Page): Promise<Outcome> {
  const candidates = ['PRODUCT', 'COLLECTION'].flatMap((type) => {
    const found = ctx.plan.pages.find((entry) => entry.pageType === type);
    return found ? [found.url] : [];
  });
  for (const url of candidates) {
    await open(ctx, page, url);
    const trail = await trailOf(page);
    if (!trail || trail.links.length === 0) {
      continue;
    }
    const reached = await destinations(
      page,
      trail.links.map((link) => link.href),
    );
    const problems = trail.links.flatMap((link, index) => {
      const destination = reached[index];
      if (!destination || destination.status === 0 || destination.status >= 400) {
        return [
          `“${link.text}” leads to an error (${destination?.status || 'no answer'}): ${link.href}`,
        ];
      }
      const home = pathKey(link.href, ctx.plan.origin) === '/';
      return home || crumbMatches(link.text, destination.title)
        ? []
        : [`“${link.text}” leads to “${destination.title}”: ${link.href}`];
    });
    if (
      trail.current &&
      trail.heading &&
      !crumbMatches(trail.current, trail.heading) &&
      !crumbMatches(trail.heading, trail.current)
    ) {
      problems.push(`The last crumb “${trail.current}” isn’t this page (“${trail.heading}”)`);
    }
    return {
      status: problems.length === 0 ? 'PASSED' : 'FAILED',
      preconditions: `Breadcrumbs with ${trail.links.length} links`,
      pageUrl: url,
      target: 'Breadcrumbs',
      action: 'Follow each crumb (read from the page) and compare with where it leads',
      expected: 'Each crumb leads to the page it names; the last one is this page',
      actual:
        problems.length === 0
          ? `${trail.links.length} crumbs lead where they say`
          : `${problems.length} problem${problems.length === 1 ? '' : 's'}`,
      failureReason: problems.length === 0 ? null : 'Breadcrumbs lead to the wrong or broken pages',
      details: problems,
    };
  }
  return skipped('A product or collection page', 'The theme shows no breadcrumbs');
}

const DESKTOP_STEPS = [
  { testId: 'nav.mega_menu', name: 'Header submenus open and show their links' },
  { testId: 'nav.sticky_header', name: 'Sticky header doesn’t cover jump targets' },
  { testId: 'nav.breadcrumbs', name: 'Breadcrumbs lead where they say' },
] as const;

/** Menus at both widths, the sticky header and breadcrumbs (P9-04). */
export async function navigationJourneys(ctx: Ctx): Promise<UxTestResult[]> {
  const mobile = await mobileReach(ctx);
  const desktop = await inSessionSteps(
    ctx,
    ctx.plan.desktop,
    DESKTOP_STEPS,
    async ({ page }, record: RecordStep) => {
      const home = `${ctx.plan.origin}/`;
      await open(ctx, page, home);
      await record('nav.mega_menu', { ...(await megaMenuStep(page)), pageUrl: home });
      // Start over: no menu left open, at the top.
      await open(ctx, page, home);
      await record('nav.sticky_header', { ...(await stickyStep(page)), pageUrl: home });
      await record('nav.breadcrumbs', await breadcrumbsStep(ctx, page));
    },
  );
  return [mobile, ...desktop];
}

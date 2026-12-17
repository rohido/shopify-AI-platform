import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';

export interface FixtureShop {
  /** `http://<publicHost>` — what crawls and browsers should request. */
  origin: string;
  /** Address the server is bound to (pair with `port` for connect overrides). */
  address: string;
  port: number;
  carts: Map<string, { variantId: number; quantity: number }[]>;
  /** Contact and newsletter submissions that reached the store (only refusable ones may). */
  formPosts: { formType: string; email: string }[];
  /** How often the theme asset was downloaded (browser cache checks). */
  themeScriptRequests(): number;
  /** How often a path was requested, any method (page cache checks). */
  requestCount(path: string): number;
  /**
   * From the next request for `path` on, every request gets the bot check for `forMs`: what a
   * store does when an audit looks like a bot halfway through.
   */
  challengeFrom(path: string, forMs: number): void;
  /** Every request so far with its `Signature` header, null without one (crawler access, P9-09). */
  signatures: { host: string; path: string; signature: string | null }[];
  /** Requests that changed a cart, checkout included: what real stores watch most closely. */
  cartWrites(): number;
  /** Requests that arrived while the bot check was on (a polite audit stops after the first). */
  challengedRequests(): number;
  setTheme(theme: 'default' | 'sale'): void;
  setFaults(faults: Partial<FixtureFaults>): void;
  close(): Promise<void>;
}

export interface FixtureShopOptions {
  /** Hostname the shop is reached by; absolute URLs in its pages use it (default: bound address). */
  publicHost?: string;
  /** Port to listen on (default: a free port). */
  port?: number;
  /** Where `/go-away` redirects — an off-site URL the request guard must refuse (else a 404). */
  offsiteUrl?: string;
  /** A storefront password, like a store that isn't open yet: pages redirect to `/password`. */
  password?: string;
}

/** The fixture only ever listens on IPv4 loopback. */
const LOOPBACK = '127.0.0.1';
/** schema.org vocabulary base: a standard identifier, not a location the shop depends on. */
const SCHEMA_ORG = 'https://schema.org';

/** Storefront routes the fixture serves — Shopify's standard paths, defined once. */
const ROUTES = {
  home: '/',
  all: '/collections/all',
  allJson: '/collections/all/products.json',
  about: '/pages/about',
  contact: '/pages/contact',
  /** Where the platform's contact and newsletter forms post. */
  contactForm: '/contact',
  refunds: '/policies/refund-policy',
  search: '/search',
  cart: '/cart',
  cartAddForm: '/cart/add',
  cartJs: '/cart.js',
  cartAdd: '/cart/add.js',
  cartClear: '/cart/clear.js',
  cartChange: '/cart/change.js',
  cartUpdate: '/cart/update.js',
  checkouts: '/checkouts/',
  checkout: (token: string) => `/checkouts/cn/${token}`,
  robots: '/robots.txt',
  password: '/password',
  /** Where every page reports a page view, like Shopify's analytics (the guard drops it). */
  analytics: '/api/collect',
  /** An app's endpoint on the store's domain (Shopify app proxy), read on every page. */
  appConfig: '/apps/fixture-rewards/config.json',
  /** A theme asset where Shopify serves them (`/cdn/shop/…`), cached by the browser guard. */
  themeScript: '/cdn/shop/t/1/assets/theme.js',
  images: '/images/',
  image: (file: string) => `/images/${file}`,
  product: (handle: string) => `/products/${handle}`,
  productJson: (handle: string) => `/products/${handle}.js`,
  goAbout: '/go-about',
  goAway: '/go-away',
} as const;

const PRODUCTS = [
  {
    handle: 'linen-shirt',
    title: 'Linen Shirt',
    variants: [41, 42],
    price: '48.00',
    vendor: 'Fixture Mills',
    type: 'Shirts',
    tags: ['linen', 'summer'],
  },
  {
    handle: 'canvas-tote',
    title: 'Canvas Tote',
    variants: [51],
    price: '24.00',
    vendor: 'Fixture Mills',
    type: 'Bags',
    tags: ['canvas'],
  },
  {
    handle: 'wool-beanie',
    title: 'Wool Beanie',
    variants: [61],
    price: '19.00',
    vendor: 'North Knits',
    type: 'Hats',
    tags: ['wool', 'winter'],
  },
  {
    handle: 'broken-layout',
    title: 'Broken Layout Tee',
    variants: [71],
    price: '30.00',
    vendor: 'Fixture Mills',
    type: 'Shirts',
    tags: ['cotton'],
  },
  {
    handle: 'trail-sneaker',
    title: 'Trail Sneaker',
    variants: [81, 82, 83],
    price: '89.00',
    vendor: 'Trail Co',
    type: 'Shoes',
    tags: ['outdoor'],
  },
];
/** “All products” shows this many per page, like a theme's pagination setting. */
const COLLECTION_PAGE_SIZE = 3;

/** Listed in “All products” only, so the home page stays as the layout checks expect. */
const COLLECTION_ONLY = new Set(['broken-layout', 'trail-sneaker']);

/**
 * The product with a variant picker (P9-01): two options, a price per variant, a sold-out
 * variant and a variant with its own photo. Selecting updates price, stock, photo and the link.
 */
const SNEAKER = {
  handle: 'trail-sneaker',
  options: ['Color', 'Size'],
  variants: [
    { id: 81, options: ['Black', '42'], price: '89.00', available: true, image: 'trail-sneaker' },
    { id: 82, options: ['Black', '43'], price: '89.00', available: false, image: 'trail-sneaker' },
    {
      id: 83,
      options: ['Sand', '42'],
      price: '94.00',
      available: true,
      image: 'trail-sneaker-sand',
    },
  ],
} as const;

/** Prices in minor units (cents) per variant, as the platform's cart reports them. */
const VARIANT_PRICES = new Map<number, number>([
  ...PRODUCTS.flatMap((product) =>
    product.variants.map((id) => [id, Math.round(Number(product.price) * 100)] as const),
  ),
  ...SNEAKER.variants.map(
    (variant) => [variant.id, Math.round(Number(variant.price) * 100)] as const,
  ),
]);
/** Orders from this total (cents) ship free; the cart page shows the progress. */
const FREE_SHIPPING_CENTS = 10_000;
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

const CSS = `
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#1a1a1a}
header{display:flex;align-items:center;justify-content:space-between;padding:16px 24px;border-bottom:1px solid #eee;position:sticky;top:0;background:#fff;z-index:10}
.nav-dropdown{display:inline-block;position:relative;margin-left:20px}.nav-dropdown summary{display:inline-block;min-height:44px;padding:10px 4px;cursor:pointer}
.nav-dropdown__panel{position:absolute;top:100%;left:0;min-width:200px;padding:8px 16px;background:#fff;border:1px solid #eee;z-index:20}.nav-dropdown__panel a{display:block;margin:0;padding:10px 0}
.drawer summary{display:block;min-height:44px;padding:12px 0;font-size:18px;cursor:pointer}
.nav-hover{display:inline-block;position:relative}.nav-hover__disclosure{min-width:24px;min-height:24px;border:0;background:none;cursor:pointer}
.nav-hover__panel{visibility:hidden;position:absolute;top:100%;left:0;min-width:200px;padding:8px 16px;background:#fff;border:1px solid #eee;z-index:20}.nav-hover__panel a{display:block;margin:0;padding:10px 0}
.drawer-panel{position:absolute;inset:0;background:#fff;padding:24px;z-index:1}.drawer-panel__title{font-weight:600;margin:0 0 8px}
.drawer-panel__back-button{min-width:44px;min-height:44px;border:0;background:none;cursor:pointer}
.newsletter{margin:16px 0}.newsletter label,.contact-form label{display:block;margin:12px 0 4px}
.newsletter input,.contact-form input,.contact-form textarea{min-height:44px;font-size:16px;padding:8px;width:min(100%,360px)}
.contact-form__error,.newsletter__message{color:#b91c1c;margin:8px 0}.contact-form__success,.newsletter__success{color:#166534;margin:8px 0}
.breadcrumbs ol{display:flex;flex-wrap:wrap;gap:8px;list-style:none;margin:0 0 12px;padding:0;font-size:14px}.breadcrumbs a{display:inline-block;min-height:44px;padding:12px 0;color:inherit}
header .logo{font-weight:700;font-size:20px;color:inherit;text-decoration:none}
.desktop-nav a{margin-left:20px;color:inherit;text-decoration:none;padding:10px 4px;display:inline-block}
.menu-toggle{display:none;min-width:44px;min-height:44px;border:1px solid #ccc;background:#fff;border-radius:6px}
.cart-toggle{min-width:44px;min-height:44px;padding:8px 14px;border:1px solid #ccc;background:#fff;border-radius:6px;font-size:16px}
.cart-drawer{margin:0 0 0 auto;width:min(420px,100vw);height:100vh;max-height:none;border:0;padding:24px;box-shadow:-2px 0 12px #0003}
.cart-drawer li{padding:8px 0}.cart-drawer__close{min-height:44px;padding:8px 16px;font-size:16px}
.cart-items{border-collapse:collapse;width:100%}.cart-items td{padding:8px;border-bottom:1px solid #eee}
.quantity{display:inline-flex;align-items:center;gap:4px}.qty-btn{min-width:44px;min-height:44px;font-size:18px;background:#fff;border:1px solid #ccc;border-radius:6px}
.qty-input{width:64px;min-height:44px;font-size:16px;text-align:center}.cart-item__remove{min-height:44px;padding:8px 12px;font-size:16px;background:none;border:0;text-decoration:underline;cursor:pointer}
.cart-discount summary{display:block;min-height:44px;padding:10px 0;cursor:pointer}.cart-discount input{min-height:44px;font-size:16px;padding:8px}
.cart-discount__error{color:#b91c1c}
.facets{display:flex;flex-wrap:wrap;gap:16px;align-items:center;margin-bottom:16px}.facet summary{display:block;min-height:44px;padding:10px 0;cursor:pointer}
.facet ul{list-style:none;padding:0;margin:0}.facet label{display:block;min-height:44px;padding:10px 0}
.pagination a{display:inline-block;min-height:44px;padding:10px 16px;margin-top:16px}
.story{min-height:1200px;padding-top:24px}
.drawer{position:fixed;top:0;left:0;bottom:0;width:280px;background:#fff;box-shadow:2px 0 12px #0003;transform:translateX(-100%);padding:24px;z-index:20}
.drawer.open{transform:none}.drawer a{display:block;padding:12px 0;color:inherit;font-size:18px}
main{max-width:1100px;margin:0 auto;padding:24px}
.variant-option{border:0;padding:0;margin:12px 0}.variant-option label{display:inline-block;min-width:44px;min-height:44px;padding:10px 14px;margin:4px 4px 0 0;border:1px solid #ccc;border-radius:6px;cursor:pointer}
.variant-option input:checked+label{border-color:#111;font-weight:600}.btn:disabled{background:#6b7280;cursor:not-allowed}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:20px}
.card{display:block;border:1px solid #eee;border-radius:8px;padding:12px;color:inherit;text-decoration:none}
.card img,.product-media img{width:100%;height:auto;aspect-ratio:1/1;object-fit:cover;border-radius:6px}
.btn{display:inline-block;min-height:44px;padding:10px 20px;background:#111;color:#fff;border:0;border-radius:6px;font-size:16px;cursor:pointer}
form label{display:block;margin:12px 0 4px}select,input[type=search]{min-height:44px;font-size:16px;padding:8px}
footer{border-top:1px solid #eee;padding:24px;margin-top:40px}footer a{margin-right:16px;color:inherit;padding:12px 0;display:inline-block}
.cookie{position:fixed;left:16px;right:16px;bottom:16px;background:#222;color:#fff;padding:16px;border-radius:8px;display:flex;gap:12px;align-items:center;z-index:30}
.cookie button{min-height:44px;padding:8px 16px}
.visually-hidden{position:absolute!important;overflow:hidden;width:1px;height:1px;margin:-1px;padding:0;border:0;clip:rect(0 0 0 0);white-space:nowrap}
.accordion-toggle{display:block;min-height:44px;padding:10px 0;background:none;border:0;font-size:16px}
.accordion-panel{height:0;overflow:hidden}.accordion-panel a{display:block;padding:4px 0;font-size:13px}
footer details summary{display:block;min-height:44px;padding:10px 0;cursor:pointer}
@media (max-width:700px){.desktop-nav{display:none}.menu-toggle{display:inline-block}}
`;

const CARET =
  '<svg aria-hidden="true" focusable="false" width="10" height="6" viewBox="0 0 10 6"><path d="m1 1 4 4 4-4" fill="none" stroke="currentColor"/></svg>';
const MENU_ICON =
  '<svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 20 20"><path d="M2 5h16M2 10h16M2 15h16" stroke="currentColor"/></svg>';
const HEART_ICON =
  '<svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 20 20"><path d="M10 17 3 10a4 4 0 0 1 7-5 4 4 0 0 1 7 5z" fill="none" stroke="currentColor"/></svg>';
const CARET_BACK =
  '<svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor"/></svg>';

let activeTheme: 'default' | 'sale' = 'default';

export interface FixtureFaults {
  cart: boolean;
  mobileMenu: boolean;
  search: boolean;
  /** Everything answers 429 with a Retry-After, like the platform's own rate limit. */
  rateLimit: boolean;
  /** Everything answers with Cloudflare's bot check: 429, `cf-mitigated`, no Retry-After. */
  challenge: boolean;
  /** Only `/cart.js` is throttled: it answers with the 429 page instead of the cart. */
  cartRateLimit: boolean;
  /** An app's own endpoint is over its limit: not the store's. */
  appRateLimit: boolean;
  /** The variant picker leaves the price as it was. */
  variantPrice: boolean;
  /** The add-to-cart button stays enabled for a sold-out variant. */
  variantStock: boolean;
  /** Selecting doesn't update `?variant=`, and a `?variant=` link isn't preselected. */
  variantUrl: boolean;
  /** The photo stays the same whatever variant is selected. */
  variantImage: boolean;
  /** `/cart/add.js` answers only after `SLOW_CART_MS`, like a busy real store. */
  slowCart: boolean;
  /** `/cart/change.js` breaks the connection instead of answering, or never answers. */
  cartChange: false | 'drop' | 'hold';
  /** The cart page's +/− buttons do nothing. */
  cartQuantity: boolean;
  /** The cart page's total isn't updated after a change. */
  cartTotal: boolean;
  /** The remove button does nothing. */
  cartRemove: boolean;
  /** The second visit to the cart page finds it emptied (an app clearing carts). */
  cartPersistence: boolean;
  /** “Spend $X more” ignores the quantity. */
  freeShipping: boolean;
  /** An invalid discount code gets no message. */
  discountMessage: boolean;
  /** The header's cart button opens nothing. */
  cartDrawer: boolean;
  /** “Price, low to high” orders by title instead. */
  collectionSort: boolean;
  /** The product type filter is ignored. */
  collectionFilter: boolean;
  /** Page 2 of a collection repeats page 1. */
  collectionPages: boolean;
  /** The header's “Shop” dropdown doesn't open, and its “Help” hover menu never shows. */
  megaMenu: boolean;
  /** The mobile menu leaves out “Canvas tote”, which the desktop menu has. */
  mobileMenuItem: boolean;
  /** The “All products” breadcrumb leads to the about page. */
  breadcrumbs: boolean;
  /** The sticky header leaves no room above where in-page links land. */
  stickyCover: boolean;
  /**
   * The forms check nothing: the newsletter signup claims success whatever is typed, the contact
   * page drops the store's error message.
   */
  formErrors: boolean;
  /**
   * Accessibility barriers on the home page: an icon button and the phone menu button without a
   * name, an image without alt text, text too faint to read.
   */
  accessibility: boolean;
  /** Every page keeps the browser's thread busy for ever, shortly after it has loaded. */
  frozen: boolean;
}
const SLOW_CART_MS = 1_500;
/** The theme opens the cart page after the add, the shopper opens it, then comes back to it. */
const LOST_ON_VIEW = 3;
const NO_FAULTS: FixtureFaults = {
  cart: false,
  mobileMenu: false,
  search: false,
  rateLimit: false,
  challenge: false,
  cartRateLimit: false,
  appRateLimit: false,
  variantPrice: false,
  variantStock: false,
  variantUrl: false,
  variantImage: false,
  slowCart: false,
  cartChange: false,
  cartQuantity: false,
  cartTotal: false,
  cartRemove: false,
  cartPersistence: false,
  freeShipping: false,
  discountMessage: false,
  cartDrawer: false,
  collectionSort: false,
  collectionFilter: false,
  collectionPages: false,
  megaMenu: false,
  mobileMenuItem: false,
  breadcrumbs: false,
  stickyCover: false,
  formErrors: false,
  accessibility: false,
  frozen: false,
};

/** What a suspected bot gets instead of the page (as a real store answered on 2026-12-11). */
const CHALLENGE_PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Verifying your connection...</title></head>' +
  '<body><h1>Your connection needs to be verified before you can proceed</h1>' +
  '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';
let faults: FixtureFaults = { ...NO_FAULTS };
/**
 * A footer link that leaves the store, like account pages on the platform's sign-in service;
 * only when the shop has somewhere off-site to send it (`offsiteUrl`).
 */
let accountLink = '';

/** What the store says after a contact or newsletter submission (read from where it redirects). */
interface FormNotice {
  formType: string;
  error: string | null;
  posted: boolean;
}

/** The platform's messages for the email it requires. */
const FORM_ERRORS: Record<string, string> = {
  blank: 'Email can’t be blank.',
  invalid: 'Email is invalid.',
};

function formNotice(params: URLSearchParams): FormNotice | null {
  if (params.get('contact_posted') === 'true') {
    return { formType: 'contact', error: null, posted: true };
  }
  if (params.get('customer_posted') === 'true') {
    return { formType: 'customer', error: null, posted: true };
  }
  const formType = params.get('form_type');
  const error = params.get('form_error');
  return formType && error
    ? { formType, error: FORM_ERRORS[error] ?? 'Something went wrong.', posted: false }
    : null;
}

/** The footer signup, like Horizon's: a required email field (unless the fault drops the checks). */
function newsletterForm(notice: FormNotice | null): string {
  const mine = notice?.formType === 'customer' && !faults.formErrors ? notice : null;
  const message = mine?.error
    ? `<p class="newsletter__message" id="newsletter-error" role="alert">${mine.error}</p>`
    : mine?.posted
      ? '<p class="newsletter__success">Thanks for subscribing!</p>'
      : '';
  return `<form method="post" action="${ROUTES.contactForm}#newsletter" class="newsletter" id="newsletter"${faults.formErrors ? ' novalidate' : ''}>
<input type="hidden" name="form_type" value="customer"><input type="hidden" name="utf8" value="✓"><input type="hidden" name="contact[tags]" value="newsletter">
<label for="NewsletterEmail">Join our email list</label><input id="NewsletterEmail" type="email" name="contact[email]" autocomplete="email" placeholder="Email"${faults.formErrors ? '' : ' required'}${mine?.error ? ' aria-invalid="true" aria-describedby="newsletter-error"' : ''}>
<button type="submit" class="btn">Sign up</button>${message}</form>`;
}

/** The contact page's form, like Horizon's: the email is only `aria-required`, the store checks it. */
function contactPage(notice: FormNotice | null): string {
  const mine = notice?.formType === 'contact' && !faults.formErrors ? notice : null;
  const message = mine?.error
    ? `<div class="contact-form__error" id="ContactForm-email-error">${mine.error}</div>`
    : mine?.posted
      ? '<div class="contact-form__success">Thanks for contacting us.</div>'
      : '';
  return `<form method="post" action="${ROUTES.contactForm}#ContactForm" id="ContactForm" class="contact-form"${faults.formErrors ? ' novalidate' : ''}>
<input type="hidden" name="form_type" value="contact"><input type="hidden" name="utf8" value="✓">${message}
<label for="ContactForm-name">Name</label><input id="ContactForm-name" type="text" name="contact[name]" autocomplete="name">
<label for="ContactForm-email">Email <span aria-hidden="true">*</span></label><input id="ContactForm-email" type="email" name="contact[email]" autocomplete="email" aria-required="true"${mine?.error ? ' aria-invalid="true" aria-describedby="ContactForm-email-error"' : ''}>
<label for="ContactForm-phone">Phone number</label><input id="ContactForm-phone" type="tel" name="contact[phone]" autocomplete="tel" pattern="[0-9\\-]*">
<label for="ContactForm-body">Comment</label><textarea id="ContactForm-body" name="contact[body]" rows="5"></textarea>
<p><button type="submit" class="btn">Send</button></p></form>`;
}

/** Store notices show on the home and contact pages, where the form journeys submit. */
function layout(
  title: string,
  template: string,
  body: string,
  notice: FormNotice | null = null,
): string {
  const banner =
    activeTheme === 'sale'
      ? '<div class="sale-banner" style="background:#dc2626;color:#fff;padding:24px;text-align:center;font-size:20px">Winter sale — 30% off everything</div>'
      : '';
  const shirts = `<a href="${ROUTES.all}">Shop all</a><a href="${ROUTES.product('linen-shirt')}">Linen shirt</a>`;
  const tote = `<a href="${ROUTES.product('canvas-tote')}">Canvas tote</a>`;
  const refunds = `<a href="${ROUTES.refunds}">Refund policy</a>`;
  // Desktop: a dropdown, and a hover menu like Horizon's (a hidden panel and a disclosure button).
  const desktopNav = `<details class="nav-dropdown"><summary>Shop</summary><div class="nav-dropdown__panel">${shirts}${tote}</div></details><span class="nav-hover"><a href="${ROUTES.refunds}">Help</a><button class="nav-hover__disclosure" type="button" aria-controls="help-menu" aria-expanded="false"><span class="visually-hidden">Show Help menu</span>${CARET}</button><div class="nav-hover__panel" id="help-menu">${refunds}</div></span><a href="${ROUTES.about}">About</a><a href="${ROUTES.cart}">Cart</a>`;
  // Phone: an accordion, and submenus that slide over the list with an icon “back” button (Horizon).
  const drill = (title: string, links: string) =>
    `<details class="drawer-drill"><summary>${title}</summary><div class="drawer-panel"><button class="drawer-panel__back-button" type="button" aria-label="Back to main menu">${CARET_BACK}</button><p class="drawer-panel__title">${title}</p>${links}</div></details>`;
  const drawerNav = `<details class="drawer-group"><summary>Shop</summary><div>${shirts}</div></details>${drill('Help', refunds)}${drill('Bags', faults.mobileMenuItem ? '' : tote)}<a href="${ROUTES.about}">About</a><a href="${ROUTES.cart}">Cart</a><a href="${ROUTES.search}">Search</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} — Fixture Shop</title>
<style>${CSS}</style>${faults.stickyCover ? '' : '<style>html{scroll-padding-top:96px}</style>'}${faults.megaMenu ? '' : '<style>.nav-hover:hover>.nav-hover__panel,.nav-hover__disclosure[aria-expanded="true"]+.nav-hover__panel{visibility:visible}</style>'}<script src="${ROUTES.themeScript}" defer></script></head><body class="template-${template}">
<a class="visually-hidden" href="#main">Skip to content</a>${banner}
<header><a class="logo" href="${ROUTES.home}">Fixture Shop</a>
<nav class="desktop-nav" aria-label="Main">${desktopNav}</nav>
<button class="cart-toggle" type="button" aria-label="Open cart" aria-controls="cart-drawer" aria-haspopup="dialog">Cart</button>
${faults.accessibility ? `<button class="menu-toggle" aria-controls="drawer" aria-expanded="false">${MENU_ICON}</button>` : '<button class="menu-toggle" aria-label="Open menu" aria-controls="drawer" aria-expanded="false">☰</button>'}</header>
<nav id="drawer" class="drawer" aria-label="Mobile">${drawerNav}</nav>
<main id="main"><h1>${title}</h1>${body}</main>
<footer><h2 class="visually-hidden">Footer navigation</h2><a href="${ROUTES.about}">About us</a><a href="${ROUTES.search}">Search</a><a href="${ROUTES.refunds}">Refunds</a><a href="${ROUTES.contact}">Contact</a>
<div class="accordion"><button class="accordion-toggle" type="button" aria-expanded="false">Help</button><div class="accordion-panel"><a href="${ROUTES.about}">Shipping</a><a href="${ROUTES.refunds}">Returns</a></div></div>
<details><summary>More</summary><a href="${ROUTES.about}">Careers</a></details>${accountLink}${newsletterForm(notice)}</footer>
<div class="cookie" role="dialog" aria-label="Cookie consent"><span>We use cookies.</span><button type="button">Accept</button></div>
<dialog id="cart-drawer" class="cart-drawer" aria-label="Your cart"><div class="cart-drawer__body"></div><button type="button" class="cart-drawer__close">Close</button></dialog>
<script>
${faults.cartDrawer ? '' : `document.querySelector('.cart-toggle').addEventListener('click',function(){fetch('${ROUTES.cartJs}').then(function(r){return r.json()}).then(function(cart){var d=document.getElementById('cart-drawer');d.querySelector('.cart-drawer__body').innerHTML='<h2>Your cart</h2>'+(cart.items.length?'<ul>'+cart.items.map(function(i){return '<li class="cart-drawer__line">'+i.product_title+' × '+i.quantity+'</li>'}).join('')+'</ul>':'<p>Your cart is empty.</p>')+'<p><a class="btn" href="${ROUTES.cart}">View cart</a></p>';d.showModal();});});`}
document.querySelector('.cart-drawer__close').addEventListener('click',function(){document.getElementById('cart-drawer').close();});
${faults.megaMenu ? "document.querySelector('.nav-dropdown summary').addEventListener('click',function(event){event.preventDefault();});" : ''}
document.querySelectorAll('.nav-hover__disclosure').forEach(function(b){b.addEventListener('click',function(){b.setAttribute('aria-expanded',String(b.getAttribute('aria-expanded')!=='true'));});});
document.querySelectorAll('.drawer-panel__back-button').forEach(function(b){b.addEventListener('click',function(){b.closest('details').open=false;});});
${faults.formErrors ? "document.querySelector('.newsletter').addEventListener('submit',function(e){e.preventDefault();var m=document.createElement('p');m.className='newsletter__success';m.textContent='Thanks for subscribing!';this.appendChild(m);});" : ''}
${faults.mobileMenu ? '' : "document.querySelector('.menu-toggle').addEventListener('click',function(){var d=document.getElementById('drawer');var o=d.classList.toggle('open');this.setAttribute('aria-expanded',String(o));});"}
var c=document.querySelector('.cookie');if(document.cookie.indexOf('consent=1')>=0){c.remove();}
c&&c.querySelector('button').addEventListener('click',function(){document.cookie='consent=1;path=/';c.remove();});
fetch('${ROUTES.analytics}',{method:'POST',body:'{"event":"page_viewed"}'}).catch(function(){});
fetch('${ROUTES.appConfig}').catch(function(){});
${faults.frozen ? "addEventListener('load',function(){setTimeout(function(){for(;;){}},200);});" : ''}
</script></body></html>`;
}

interface CartPageLine {
  title: string;
  url: string;
  price: number;
  quantity: number;
  final_line_price: number;
}

const freeShippingText = (total: number) =>
  total < FREE_SHIPPING_CENTS
    ? `Spend ${money(FREE_SHIPPING_CENTS - total)} more for free shipping`
    : 'You’ve unlocked free shipping!';

/**
 * The cart page (P9-02): lines with +/− and remove, the total, free-shipping progress and a
 * discount field (no code is valid here), updated through the cart API like a theme does.
 */
function cartPage(lines: readonly CartPageLine[]): string {
  if (lines.length === 0) {
    return `<p class="cart-empty">Your cart is empty.</p><p><a class="btn" href="${ROUTES.all}">Continue shopping</a></p>`;
  }
  const total = lines.reduce((sum, line) => sum + line.final_line_price, 0);
  const rows = lines
    .map(
      (line, index) => `<tr class="cart-item" data-line="${index + 1}">
<td><a href="${line.url}">${line.title}</a></td><td class="cart-item__price">${money(line.price)}</td>
<td><div class="quantity"><button type="button" class="qty-btn" name="minus" aria-label="Decrease quantity for ${line.title}">−</button><input class="qty-input" type="number" name="updates[]" value="${line.quantity}" min="0" aria-label="Quantity for ${line.title}"><button type="button" class="qty-btn" name="plus" aria-label="Increase quantity for ${line.title}">+</button></div></td>
<td class="cart-item__line-total">${money(line.final_line_price)}</td>
<td><button type="button" class="cart-item__remove" aria-label="Remove ${line.title}">Remove</button></td></tr>`,
    )
    .join('');
  // The freeShipping fault counts one unit of the first line, whatever the quantity.
  const shippingBase = faults.freeShipping
    ? 'cart.items[0]?cart.items[0].price:0'
    : 'cart.total_price';
  const script = `(function(){
var money=function(c){return '$'+(c/100).toFixed(2)};
function render(cart){
if(cart.item_count===0){location.reload();return;}
document.querySelectorAll('.cart-item').forEach(function(row){var item=cart.items[Number(row.getAttribute('data-line'))-1];if(!item){row.remove();return;}row.querySelector('input[name="updates[]"]').value=item.quantity;row.querySelector('.cart-item__line-total').textContent=money(item.final_line_price);});
${faults.cartTotal ? '' : "document.querySelector('.cart-total').textContent=money(cart.total_price)+' USD';"}
var left=${FREE_SHIPPING_CENTS}-(${shippingBase});
document.querySelector('.free-shipping').textContent=left>0?'Spend '+money(left)+' more for free shipping':'You’ve unlocked free shipping!';
}
function change(line,quantity){return fetch('${ROUTES.cartChange}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({line:line,quantity:quantity})}).then(function(r){return r.json()}).then(render);}
document.querySelectorAll('.cart-item').forEach(function(row){
var line=Number(row.getAttribute('data-line'));var input=row.querySelector('input[name="updates[]"]');
${faults.cartQuantity ? '' : "row.querySelector('[name=\"plus\"]').addEventListener('click',function(){change(line,Number(input.value)+1);});row.querySelector('[name=\"minus\"]').addEventListener('click',function(){change(line,Math.max(0,Number(input.value)-1));});"}
input.addEventListener('change',function(){change(line,Number(input.value));});
${faults.cartRemove ? '' : "row.querySelector('.cart-item__remove').addEventListener('click',function(){change(line,0);});"}
});
var form=document.querySelector('.cart-discount__form');
form.addEventListener('submit',function(event){event.preventDefault();var code=form.querySelector('[name="discount"]').value.trim();
fetch('${ROUTES.cartUpdate}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({discount:code})}).then(function(r){return r.json()}).then(function(cart){
var applied=cart.discount_codes.some(function(d){return d.code===code&&d.applicable;});
${faults.discountMessage ? '' : "if(!applied){var error=document.querySelector('.cart-discount__error');error.textContent=code+' isn’t a valid discount code';error.hidden=false;}"}
});});
// Like Horizon's accordion, the field shows a moment after the summary is clicked.
var details=document.querySelector('.cart-discount');var content=details.querySelector('.cart-discount__content');
details.addEventListener('toggle',function(){content.style.visibility='hidden';setTimeout(function(){content.style.visibility='';},150);});
})();`;
  return `<form action="${ROUTES.cart}" method="post" class="cart-form">
<table class="cart-items"><tbody>${rows}</tbody></table>
<p class="free-shipping" role="status">${freeShippingText(total)}</p>
<p class="cart-totals">Subtotal <span class="cart-total">${money(total)} USD</span></p>
<button class="btn" type="submit" name="checkout">Check out</button></form>
<details class="cart-discount"><summary>Discount code</summary><div class="cart-discount__content"><form class="cart-discount__form">
<label for="cart-discount">Discount code</label><input id="cart-discount" name="discount" placeholder="Discount code">
<button class="btn" type="submit">Apply</button></form><p class="cart-discount__error" role="alert" hidden></p></div></details>
<script>${script}</script>`;
}

/** Product photos come in three widths, picked by the browser like a theme's `image_url` srcset. */
const SIZES = [400, 800, 1200] as const;
const productImage = (handle: string, size: number) =>
  ROUTES.image(size === 1200 ? `${handle}.png` : `${handle}-${size}.png`);
const srcset = (handle: string) =>
  SIZES.map((size) => `${productImage(handle, size)} ${size}w`).join(', ');

const card = (p: (typeof PRODUCTS)[number]) =>
  `<a class="card" href="${ROUTES.product(p.handle)}"><img src="${productImage(p.handle, 400)}" srcset="${srcset(p.handle)}" sizes="(min-width: 700px) 280px, 100vw" width="600" height="600" alt="${p.title}"><h3>${p.title}</h3><p class="price">${p.handle === SNEAKER.handle ? 'From ' : ''}$${p.price}</p></a>`;

const SORTS = [
  ['manual', 'Featured'],
  ['price-ascending', 'Price, low to high'],
  ['price-descending', 'Price, high to low'],
  ['title-ascending', 'Alphabetically, A-Z'],
] as const;
const lowestPrice = (p: (typeof PRODUCTS)[number]) =>
  Math.min(...p.variants.map((id) => VARIANT_PRICES.get(id) ?? 0));

/**
 * “All products” (P9-03): storefront filters (product type, availability), sorting and
 * pagination, answered by the server like Shopify's collection template; the form submits itself
 * when a filter or the sort changes.
 */
function collectionPage(params: URLSearchParams): string {
  const types = params.getAll('filter.p.product_type');
  const filtered = PRODUCTS.filter(
    (p) => types.length === 0 || faults.collectionFilter || types.includes(p.type),
  );
  const sort = params.get('sort_by') ?? 'manual';
  const byTitle = (a: (typeof PRODUCTS)[number], b: (typeof PRODUCTS)[number]) =>
    a.title.localeCompare(b.title);
  const sorted = [...filtered].sort((a, b) => {
    if (sort === 'price-ascending') {
      return faults.collectionSort ? byTitle(a, b) : lowestPrice(a) - lowestPrice(b);
    }
    if (sort === 'price-descending') {
      return lowestPrice(b) - lowestPrice(a);
    }
    return sort === 'title-ascending' ? byTitle(a, b) : 0;
  });
  const pages = Math.max(1, Math.ceil(sorted.length / COLLECTION_PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number(params.get('page')) || 1));
  const start = faults.collectionPages ? 0 : (page - 1) * COLLECTION_PAGE_SIZE;
  const shown = sorted.slice(start, start + COLLECTION_PAGE_SIZE);
  const next = new URLSearchParams(params);
  next.set('page', String(page + 1));
  const typeOptions = [...new Set(PRODUCTS.map((p) => p.type))]
    .map(
      (type) =>
        `<li><label><input type="checkbox" name="filter.p.product_type" value="${type}"${types.includes(type) ? ' checked' : ''}> ${type} (${PRODUCTS.filter((p) => p.type === type).length})</label></li>`,
    )
    .join('');
  const sortOptions = SORTS.map(
    ([value, label]) =>
      `<option value="${value}"${value === sort ? ' selected' : ''}>${label}</option>`,
  ).join('');
  const inStock = params.get('filter.v.availability') === '1' ? ' checked' : '';
  return `<form class="facets" action="${ROUTES.all}" method="get">
<details class="facet"><summary>Product type</summary><ul>${typeOptions}</ul></details>
<details class="facet"><summary>Availability</summary><ul><li><label><input type="checkbox" name="filter.v.availability" value="1"${inStock}> In stock (${PRODUCTS.length})</label></li></ul></details>
<label for="sort-by">Sort by</label><select id="sort-by" name="sort_by">${sortOptions}</select></form>
<p class="collection-count">${sorted.length} products</p>
<div class="grid">${shown.map(card).join('')}</div>
${page < pages ? `<nav class="pagination" aria-label="Pagination"><a rel="next" href="${ROUTES.all}?${next}">Next page</a></nav>` : ''}
<script>document.querySelector('.facets').addEventListener('change',function(event){event.currentTarget.submit();});</script>`;
}

/**
 * Product JSON-LD the way Shopify themes print it, with absolute URLs on the shop's own origin
 * (P7-01 demo). The broken-layout product carries malformed values: a formatted price and a
 * rating outside its scale.
 */
function productJsonLd(p: (typeof PRODUCTS)[number], origin: string): string {
  const broken = p.handle === 'broken-layout';
  const data = {
    '@context': SCHEMA_ORG,
    '@type': 'Product',
    name: p.title,
    image: new URL(ROUTES.image(`${p.handle}.png`), origin).href,
    description: 'Soft, breathable and made to last.',
    brand: { '@type': 'Brand', name: 'Fixture Shop' },
    sku: `FS-${p.variants[0]}`,
    offers: p.variants.map((id) => {
      const url = new URL(ROUTES.product(p.handle), origin);
      url.searchParams.set('variant', String(id));
      return {
        '@type': 'Offer',
        price: broken ? `$${p.price}` : p.price,
        priceCurrency: 'USD',
        availability: `${SCHEMA_ORG}/InStock`,
        url: url.href,
      };
    }),
    ...(broken
      ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: 6, reviewCount: 4 } }
      : {}),
  };
  return `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
}

/** The product pages' trail (P9-04); the fault points “All products” at the about page. */
function breadcrumbs(title: string): string {
  return `<nav class="breadcrumbs" aria-label="Breadcrumb"><ol><li><a href="${ROUTES.home}">Home</a></li><li><a href="${faults.breadcrumbs ? ROUTES.about : ROUTES.all}">All products</a></li><li aria-current="page">${title}</li></ol></nav>`;
}

function productPage(
  p: (typeof PRODUCTS)[number],
  origin: string,
  selectedId: number | null = null,
): string {
  // A `?variant=` link preselects that variant, like a theme does.
  const options = p.variants
    .map(
      (id, i) =>
        `<option value="${id}"${id === selectedId ? ' selected' : ''}>${['Small', 'Large'][i] ?? 'Default'}</option>`,
    )
    .join('');
  const defects =
    p.handle === 'broken-layout'
      ? `<div class="promo" style="width:520px;background:#fde68a;padding:12px">Free shipping on orders over $50 — this banner has a fixed width.</div>
<div style="position:relative;height:60px;margin:16px 0"><a href="${ROUTES.about}" style="display:inline-block;padding:16px">Size guide</a>
<button type="button" style="position:absolute;left:0;top:0;width:150px;height:56px">Chat with us</button></div>
<p class="clipped" style="height:24px;overflow:hidden;width:220px">This care description is much longer than the box that is supposed to hold it, so it is cut off.</p>
<p><a href="${ROUTES.about}" style="display:inline-block;width:16px;height:16px;font-size:10px">i</a> <a href="${ROUTES.about}" style="display:inline-block;width:16px;height:16px;font-size:10px">?</a></p>
<p class="fine-print" style="font-size:10px">Prices include VAT where applicable.</p>
<img class="missing" src="${ROUTES.image('missing.png')}" width="120" height="120" alt="Missing">
<img class="distorted" src="${ROUTES.image('wide.png')}" style="width:200px;height:200px" alt="Distorted">
<img class="upscaled" src="${ROUTES.image('tiny.png')}" width="300" height="300" alt="Upscaled">
<img class="no-dims" src="${ROUTES.image('square.png')}" alt="No dimensions">
<div style="display:flex"><div class="box" style="width:150px;flex:none"><img class="overflowing" src="${ROUTES.image('square.png')}" width="300" height="300" alt="Overflowing"></div><p>Washed at thirty degrees.</p></div>`
      : '';
  const addToCart = faults.cart
    ? "this.querySelector('button').textContent='Added!';"
    : `fetch('${ROUTES.cartAdd}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:Number(document.getElementById('variant').value),quantity:1})}).then(function(r){return r.json()}).then(function(){location.href='${ROUTES.cart}';});`;
  return layout(
    p.title,
    'product',
    `${breadcrumbs(p.title)}
<div class="grid"><div class="product-media"><img src="${productImage(p.handle, 800)}" srcset="${srcset(p.handle)}" sizes="(min-width: 700px) 600px, 100vw" width="600" height="600" alt="${p.title}"></div>
<div><p class="price">$${p.price}</p><form action="${ROUTES.cartAddForm}" method="post" class="product-form">
<label for="variant">Size</label><select id="variant" name="id">${options}</select>
<input type="hidden" name="quantity" value="1"><p><button class="btn" type="submit" name="add">Add to cart</button></p></form>
<p>Soft, breathable and made to last.</p></div></div>${defects}${productJsonLd(p, origin)}
<script>
document.querySelector('.product-form').addEventListener('submit',function(e){e.preventDefault();
${addToCart}});
document.getElementById('variant').addEventListener('change',function(){history.replaceState(null,'',location.pathname+'?variant='+this.value);});
</script>`,
  );
}

type PickerVariant = (typeof SNEAKER.variants)[number];

/** Client script of the picker page: what selecting a variant updates (unless a fault is on). */
function pickerScript(): string {
  const srcsets = Object.fromEntries(
    SNEAKER.variants.map((variant) => [variant.image, srcset(variant.image)]),
  );
  const flags = {
    price: faults.variantPrice,
    stock: faults.variantStock,
    url: faults.variantUrl,
    image: faults.variantImage,
  };
  return [
    `var VARIANTS=${JSON.stringify(SNEAKER.variants)};`,
    `var SRCSETS=${JSON.stringify(srcsets)};`,
    `var FAULTS=${JSON.stringify(flags)};`,
    "var form=document.querySelector('.product-form');",
    'function selected(){',
    "  var values=Array.prototype.map.call(form.querySelectorAll('fieldset'),function(f){var c=f.querySelector('input:checked');return c?c.value:null;});",
    '  return VARIANTS.find(function(v){return v.options.every(function(o,i){return o===values[i];});})||null;',
    '}',
    'function render(v){',
    "  form.querySelector('[name=\"id\"]').value=v?String(v.id):'';",
    '  var button=form.querySelector(\'[name="add"]\');',
    "  if(!FAULTS.stock){button.disabled=!v||!v.available;button.textContent=v&&v.available?'Add to cart':(v?'Sold out':'Unavailable');}",
    "  if(!FAULTS.price&&v){document.querySelector('.price').textContent='$'+v.price;}",
    `  if(!FAULTS.image&&v){var img=document.querySelector('.main-image');img.srcset=SRCSETS[v.image];img.src='${ROUTES.images}'+v.image+'-800.png';}`,
    "  if(!FAULTS.url&&v){history.replaceState(null,'',location.pathname+'?variant='+v.id);}",
    '}',
    "form.addEventListener('change',function(){render(selected());});",
    "form.addEventListener('submit',function(e){e.preventDefault();",
    `  fetch('${ROUTES.cartAdd}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:Number(form.querySelector('[name="id"]').value),quantity:1})}).then(function(){location.href='${ROUTES.cart}';});`,
    '});',
  ].join('\n');
}

/** The picker product page, with `selectedId` preselected (a `?variant=` link) or the first variant. */
function pickerPage(p: (typeof PRODUCTS)[number], selectedId: number | null): string {
  const linked = faults.variantUrl
    ? undefined
    : SNEAKER.variants.find((variant) => variant.id === selectedId);
  const chosen: PickerVariant = linked ?? SNEAKER.variants[0];
  const fieldsets = SNEAKER.options
    .map((name, index) => {
      const values = [...new Set(SNEAKER.variants.map((variant) => variant.options[index] ?? ''))];
      const inputs = values
        .map((value) => {
          const id = `option-${name}-${value}`.toLowerCase();
          const checked = chosen.options[index] === value ? ' checked' : '';
          return `<input class="visually-hidden" type="radio" id="${id}" name="${name}" value="${value}"${checked}><label for="${id}">${value}</label>`;
        })
        .join('');
      return `<fieldset class="variant-option"><legend>${name}</legend>${inputs}</fieldset>`;
    })
    .join('');
  const image = faults.variantImage ? SNEAKER.variants[0].image : chosen.image;
  const button = chosen.available
    ? '<button class="btn" type="submit" name="add">Add to cart</button>'
    : '<button class="btn" type="submit" name="add" disabled>Sold out</button>';
  return layout(
    p.title,
    'product',
    `${breadcrumbs(p.title)}
<div class="grid"><div class="product-media"><img class="main-image" src="${productImage(image, 800)}" srcset="${srcset(image)}" sizes="(min-width: 700px) 600px, 100vw" width="600" height="600" alt="${p.title}"></div>
<div><p class="price">$${chosen.price}</p><form action="${ROUTES.cartAddForm}" method="post" class="product-form">${fieldsets}
<input type="hidden" name="id" value="${chosen.id}"><input type="hidden" name="quantity" value="1">
<p>${button}</p></form>
<p>Grippy soles for muddy trails.</p></div></div>
<script>window.Shopify={currency:{active:'USD',rate:'1.0'}};
${pickerScript()}</script>`,
  );
}

/** What Shopify's `/products/<handle>.js` returns: prices in cents, each variant's photo. */
function productJson(p: (typeof PRODUCTS)[number]): string {
  const variants =
    p.handle === SNEAKER.handle
      ? SNEAKER.variants.map((variant) => ({ ...variant, options: [...variant.options] }))
      : p.variants.map((id, index) => ({
          id,
          options: [['Small', 'Large'][index] ?? 'Default Title'],
          price: p.price,
          available: true,
          image: p.handle,
        }));
  return JSON.stringify({
    handle: p.handle,
    title: p.title,
    vendor: p.vendor,
    type: p.type,
    tags: p.tags,
    available: variants.some((variant) => variant.available),
    options: p.handle === SNEAKER.handle ? SNEAKER.options : ['Size'],
    featured_image: productImage(p.handle, 1200),
    variants: variants.map((variant) => ({
      id: variant.id,
      title: variant.options.join(' / '),
      options: variant.options,
      price: Math.round(Number(variant.price) * 100),
      available: variant.available,
      featured_image: { src: productImage(variant.image, 1200) },
    })),
  });
}

async function images(): Promise<Record<string, Buffer>> {
  const solid = (width: number, height: number, color: string) =>
    sharp({ create: { width, height, channels: 3, background: color } })
      .png()
      .toBuffer();
  // Every srcset width of each product photo, so no slot downloads far more than it shows.
  const entries = await Promise.all([
    ...PRODUCTS.flatMap((p, i) =>
      SIZES.map(
        async (size) =>
          [
            size === 1200 ? `${p.handle}.png` : `${p.handle}-${size}.png`,
            await solid(
              size,
              size,
              ['#c7d2fe', '#bbf7d0', '#fecaca', '#fde68a', '#1f2937'][i] ?? '#ddd',
            ),
          ] as const,
      ),
    ),
    // The sneaker's “Sand” variant has its own photo (P9-01).
    ...SIZES.map(
      async (size) =>
        [
          size === 1200 ? 'trail-sneaker-sand.png' : `trail-sneaker-sand-${size}.png`,
          await solid(size, size, '#e7d3b0'),
        ] as const,
    ),
    (async () => ['wide.png', await solid(400, 200, '#a5b4fc')] as const)(),
    (async () => ['tiny.png', await solid(100, 100, '#f9a8d4')] as const)(),
    (async () => ['square.png', await solid(300, 300, '#99f6e4')] as const)(),
  ]);
  return Object.fromEntries(entries);
}

export async function startFixtureShop(options: FixtureShopOptions = {}): Promise<FixtureShop> {
  accountLink = options.offsiteUrl ? `<a href="${ROUTES.goAway}">Account</a>` : '';
  const files = await images();
  const carts = new Map<string, { variantId: number; quantity: number }[]>();
  const formPosts: FixtureShop['formPosts'] = [];
  let challengeTrap: { path: string; forMs: number } | null = null;
  let challengedUntil = 0;
  let challengedRequests = 0;
  let cartWrites = 0;
  const signatures: FixtureShop['signatures'] = [];
  /** Discount codes entered per cart (none is valid in this shop). */
  const codes = new Map<string, string[]>();
  /** Cart page visits per cart (the `cartPersistence` fault empties it on the way back). */
  const cartViews = new Map<string, number>();
  let themeScriptRequests = 0;
  const requestCounts = new Map<string, number>();
  // Set once the server is bound, before the first request can arrive.
  let origin = '';

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? ROUTES.home, origin);
    const path = url.pathname;
    requestCounts.set(path, (requestCounts.get(path) ?? 0) + 1);
    const signature = req.headers.signature;
    signatures.push({
      host: req.headers.host ?? '',
      path: `${path}${url.search}`,
      signature: typeof signature === 'string' ? signature : null,
    });
    const cookieHeader = req.headers.cookie ?? '';
    let token = /(?:^|;\s*)cart=([a-f0-9]+)/.exec(cookieHeader)?.[1];
    const setCookie: string[] = [];
    const cart = () => {
      if (!token) {
        token = randomBytes(8).toString('hex');
        setCookie.push(`cart=${token}; Path=/; SameSite=Lax`);
      }
      const items = carts.get(token) ?? [];
      carts.set(token, items);
      return items;
    };
    const send = (
      status: number,
      body: string | Buffer,
      type = 'text/html; charset=utf-8',
      extra: Record<string, string> = {},
    ) => {
      res.writeHead(status, {
        'content-type': type,
        ...(setCookie.length > 0 ? { 'set-cookie': setCookie } : {}),
        ...extra,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const readBody = async (): Promise<string> => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      return Buffer.concat(chunks).toString('utf8');
    };
    const cartLines = () =>
      (token ? (carts.get(token) ?? []) : []).map((item) => {
        const product = PRODUCTS.find((p) => p.variants.includes(item.variantId));
        const price = VARIANT_PRICES.get(item.variantId) ?? 0;
        return {
          id: item.variantId,
          variant_id: item.variantId,
          key: `${item.variantId}:fixture`,
          quantity: item.quantity,
          title: product?.title ?? 'Item',
          product_title: product?.title ?? 'Item',
          url: product ? ROUTES.product(product.handle) : ROUTES.home,
          price,
          line_price: price * item.quantity,
          final_line_price: price * item.quantity,
        };
      });
    // Shopify's cart JSON: amounts in cents, the visitor's currency.
    const cartJson = () => {
      const lines = cartLines();
      const total = lines.reduce((sum, line) => sum + line.final_line_price, 0);
      return JSON.stringify({
        token: token ?? null,
        item_count: lines.reduce((sum, line) => sum + line.quantity, 0),
        items: lines,
        total_price: total,
        items_subtotal_price: total,
        original_total_price: total,
        total_discount: 0,
        currency: 'USD',
        discount_codes: (token ? (codes.get(token) ?? []) : []).map((code) => ({
          code,
          applicable: false,
        })),
      });
    };

    if (options.password) {
      const unlocked = cookieHeader.includes('storefront_digest=ok');
      if (path === ROUTES.password && req.method === 'POST') {
        const ok = new URLSearchParams(await readBody()).get('password') === options.password;
        return send(302, '', 'text/plain', {
          location: ok ? ROUTES.home : ROUTES.password,
          ...(ok ? { 'set-cookie': 'storefront_digest=ok; Path=/; HttpOnly' } : {}),
        });
      }
      if (path === ROUTES.password) {
        return send(
          200,
          // Like Dawn and Horizon: the form waits in a closed dialog ("Enter using password").
          '<!doctype html><html lang="en"><head><title>Opening soon</title></head><body class="template-password">' +
            `<details><summary>Enter using password</summary><form method="post" action="${ROUTES.password}">` +
            '<input type="hidden" name="form_type" value="storefront_password">' +
            '<input type="password" name="password" aria-label="Password" required><button type="submit">Enter</button>' +
            '</form></details></body></html>',
        );
      }
      if (!unlocked) {
        return send(302, '', 'text/plain', { location: ROUTES.password });
      }
    }
    if (path.startsWith(ROUTES.images)) {
      const file = files[path.slice(ROUTES.images.length)];
      return file ? send(200, file, 'image/png') : send(404, 'Not found', 'text/plain');
    }
    if (path === ROUTES.themeScript) {
      themeScriptRequests += 1;
      return send(200, 'window.fixtureTheme = true;', 'text/javascript', {
        'cache-control': 'public, max-age=31536000, immutable',
      });
    }
    if (req.method === 'POST' && (path === ROUTES.cart || path.startsWith(`${ROUTES.cart}/`))) {
      cartWrites += 1;
    }
    if (challengeTrap?.path === path) {
      challengedUntil = Date.now() + challengeTrap.forMs;
      challengeTrap = null;
    }
    if (faults.challenge || Date.now() < challengedUntil) {
      challengedRequests += 1;
      return send(429, CHALLENGE_PAGE, 'text/html; charset=utf-8', { 'cf-mitigated': 'challenge' });
    }
    if (
      faults.rateLimit ||
      (faults.cartRateLimit && path === ROUTES.cartJs) ||
      (faults.appRateLimit && path === ROUTES.appConfig)
    ) {
      return send(429, 'local_rate_limited', 'text/plain', { 'retry-after': '1' });
    }
    if (path === ROUTES.appConfig) {
      return send(200, '{}', 'application/json');
    }
    // Redirect fixtures: one stays on the store, one tries to leave it.
    if (path === ROUTES.goAbout) {
      return send(302, '', 'text/plain', { location: ROUTES.about });
    }
    if (path === ROUTES.goAway && options.offsiteUrl) {
      return send(302, '', 'text/plain', { location: options.offsiteUrl });
    }
    if (path === ROUTES.robots) {
      return send(
        200,
        `User-agent: *\nDisallow: ${ROUTES.cart}\nDisallow: ${ROUTES.checkouts}\n`,
        'text/plain',
      );
    }
    if (path === ROUTES.cartJs) {
      return send(200, cartJson(), 'application/json');
    }
    if (path === ROUTES.cartAdd && req.method === 'POST') {
      if (faults.slowCart) {
        await new Promise((resolve) => setTimeout(resolve, SLOW_CART_MS));
      }
      const raw = await readBody();
      let id = 0;
      let quantity = 1;
      try {
        const body = JSON.parse(raw) as { id?: number; quantity?: number };
        id = Number(body.id);
        quantity = Number(body.quantity ?? 1);
      } catch {
        const form = new URLSearchParams(raw);
        id = Number(form.get('id'));
        quantity = Number(form.get('quantity') ?? 1);
      }
      if (!PRODUCTS.some((p) => p.variants.includes(id))) {
        return send(
          422,
          JSON.stringify({ status: 422, description: 'Cannot find variant' }),
          'application/json',
        );
      }
      const items = cart();
      const line = items.find((item) => item.variantId === id);
      if (line) {
        line.quantity += quantity;
      } else {
        items.push({ variantId: id, quantity });
      }
      return send(200, JSON.stringify({ id, variant_id: id, quantity }), 'application/json');
    }
    if (path === ROUTES.cartChange && faults.cartChange) {
      if (faults.cartChange === 'drop') {
        req.socket.destroy();
      }
      return;
    }
    if (path === ROUTES.cartChange && req.method === 'POST') {
      const raw = await readBody();
      const body = (() => {
        try {
          return JSON.parse(raw) as { line?: number; id?: number | string; quantity?: number };
        } catch {
          const form = new URLSearchParams(raw);
          return { line: Number(form.get('line')), quantity: Number(form.get('quantity')) };
        }
      })();
      const items = cart();
      const index =
        body.line !== undefined
          ? body.line - 1
          : items.findIndex((item) => String(item.variantId) === String(body.id));
      const item = items[index];
      if (!item || body.quantity === undefined || body.quantity < 0) {
        return send(
          400,
          JSON.stringify({ status: 400, description: 'No such line' }),
          'application/json',
        );
      }
      if (body.quantity === 0) {
        items.splice(index, 1);
      } else {
        item.quantity = body.quantity;
      }
      return send(200, cartJson(), 'application/json');
    }
    if (path === ROUTES.cartUpdate && req.method === 'POST') {
      const body = JSON.parse((await readBody()) || '{}') as { discount?: string };
      cart();
      if (token && body.discount !== undefined) {
        codes.set(
          token,
          body.discount
            .split(',')
            .map((code) => code.trim())
            .filter(Boolean),
        );
      }
      return send(200, cartJson(), 'application/json');
    }
    if (path === ROUTES.cartClear && req.method === 'POST') {
      if (token) {
        carts.set(token, []);
      }
      return send(200, cartJson(), 'application/json');
    }
    if (path === ROUTES.contactForm && req.method === 'POST') {
      // Like the platform: the email is required and checked, then back to the form's page.
      const form = new URLSearchParams(await readBody());
      const formType = form.get('form_type') ?? '';
      const email = (form.get('contact[email]') ?? '').trim();
      formPosts.push({ formType, email });
      const error = !email ? 'blank' : /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? null : 'invalid';
      const back = new URL(req.headers.referer ?? ROUTES.home, origin);
      const target = new URL(back.pathname, origin);
      if (error) {
        target.searchParams.set('form_type', formType);
        target.searchParams.set('form_error', error);
      } else {
        target.searchParams.set(
          formType === 'contact' ? 'contact_posted' : 'customer_posted',
          'true',
        );
      }
      return send(302, '', 'text/plain', { location: `${target.pathname}${target.search}` });
    }
    if (path === ROUTES.contact) {
      const notice = formNotice(url.searchParams);
      return send(200, layout('Contact', 'page', contactPage(notice), notice));
    }
    if (path === ROUTES.cart && req.method === 'POST') {
      // Shopify sends the checkout button here; it redirects to the checkout.
      return send(302, '', 'text/plain', { location: ROUTES.checkout(token ?? 'empty') });
    }
    if (path === ROUTES.cart) {
      if (token && faults.cartPersistence) {
        const views = (cartViews.get(token) ?? 0) + 1;
        cartViews.set(token, views);
        if (views === LOST_ON_VIEW) {
          carts.set(token, []);
        }
      }
      return send(200, layout('Your cart', 'cart', cartPage(cartLines())));
    }
    if (path === ROUTES.search) {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const found =
        q && !faults.search ? PRODUCTS.filter((p) => p.title.toLowerCase().includes(q)) : [];
      return send(
        200,
        layout(
          'Search',
          'search',
          `<form action="${ROUTES.search}"><input type="search" name="q" aria-label="Search" value="${q.replace(/"/g, '')}"> <button class="btn">Search</button></form>
${q ? `<p class="results-count">${found.length} results</p><div class="grid search-results">${found.map(card).join('')}</div>` : ''}`,
        ),
      );
    }
    if (path === ROUTES.home) {
      const visible = PRODUCTS.filter((p) => !COLLECTION_ONLY.has(p.handle));
      return send(
        200,
        layout(
          'Fixture Shop',
          'index',
          `<p>New here? <a href="#story">Read our story</a> before you shop.</p>${faults.accessibility ? `<p><button type="button" class="wishlist">${HEART_ICON}</button> <img src="${ROUTES.image('square.png')}" width="80" height="80"></p><p style="color:#c8c8c8">Free returns within 30 days.</p>` : ''}<div class="grid">${visible.map(card).join('')}</div>
<section id="story" class="story"><h2>Our story</h2><p>We make everyday clothing from natural fibres, in small runs.</p></section>`,
          formNotice(url.searchParams),
        ),
      );
    }
    if (path === ROUTES.all) {
      return send(200, layout('All products', 'collection', collectionPage(url.searchParams)));
    }
    if (path === ROUTES.allJson) {
      const products = PRODUCTS.map((p) => ({
        handle: p.handle,
        title: p.title,
        vendor: p.vendor,
        product_type: p.type,
      }));
      return send(200, JSON.stringify({ products }), 'application/json');
    }
    const json = PRODUCTS.find((p) => path === ROUTES.productJson(p.handle));
    if (json) {
      return send(200, productJson(json), 'application/json');
    }
    const product = PRODUCTS.find((p) => path === ROUTES.product(p.handle));
    if (product) {
      return send(
        200,
        product.handle === SNEAKER.handle
          ? pickerPage(product, Number(url.searchParams.get('variant')) || null)
          : productPage(product, origin, Number(url.searchParams.get('variant')) || null),
      );
    }
    if (path === ROUTES.about || path === ROUTES.refunds) {
      return send(
        200,
        layout(
          path === ROUTES.about ? 'About us' : 'Refund policy',
          'page',
          '<p>We make everyday clothing from natural fibres.</p>',
        ),
      );
    }
    return send(404, layout('Page not found', '404', '<p>Sorry, that page does not exist.</p>'));
  };

  const server = createServer((req, res) => {
    handler(req, res).catch(() => {
      res.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, LOOPBACK, resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://${options.publicHost ?? `${LOOPBACK}:${port}`}`;
  return {
    origin,
    address: LOOPBACK,
    port,
    carts,
    formPosts,
    themeScriptRequests: () => themeScriptRequests,
    requestCount: (path) => requestCounts.get(path) ?? 0,
    challengeFrom: (path, forMs) => {
      challengeTrap = { path, forMs };
      challengedRequests = 0;
    },
    signatures,
    cartWrites: () => cartWrites,
    challengedRequests: () => challengedRequests,
    setTheme: (theme) => {
      activeTheme = theme;
    },
    setFaults: (next) => {
      faults = { ...faults, ...next };
    },
    close: () =>
      new Promise((resolve) => {
        activeTheme = 'default';
        faults = { ...NO_FAULTS };
        server.close(() => resolve());
      }),
  };
}

import { describe, expect, it } from 'vitest';
import { HostGate, isForbiddenUx, isTelemetry, retryAfterMs } from '../src/index.js';

const HOST = 'shop.test';
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('host gate', () => {
  it('keeps at most the allowed number of requests per host in flight', async () => {
    const gate = new HostGate(2);
    let active = 0;
    let peak = 0;
    const task = () =>
      gate.run(HOST, async () => {
        active += 1;
        peak = Math.max(peak, active);
        await sleep(20);
        active -= 1;
      });
    // Another host isn't held back by this one.
    let otherRan = false;
    await Promise.all([
      ...Array.from({ length: 6 }, task),
      gate.run('other.test', async () => {
        otherRan = true;
      }),
    ]);
    expect(peak).toBe(2);
    expect(otherRan).toBe(true);
  });

  it('holds the whole host back after a 429', async () => {
    const gate = new HostGate(4);
    gate.pause(HOST, 120);
    expect(gate.pausedFor(HOST)).toBeGreaterThan(0);
    const started = Date.now();
    await gate.run(HOST, async () => undefined);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    expect(gate.pausedFor(HOST)).toBe(0);
    // The host still counts as throttling us for a while after the pause.
    expect(gate.throttledRecently(HOST)).toBe(true);
    expect(gate.throttledRecently(HOST, 0)).toBe(false);
    expect(gate.throttledRecently('other.test')).toBe(false);
  });

  it('spaces out page loads to one host', async () => {
    const gate = new HostGate(4, 80);
    const started = Date.now();
    await Promise.all([gate.navigation(HOST), gate.navigation(HOST), gate.navigation(HOST)]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    // Other hosts have their own schedule.
    const other = Date.now();
    await gate.navigation('other.test');
    expect(Date.now() - other).toBeLessThan(50);
  });

  it('reads Retry-After as seconds or a date, within bounds', () => {
    const now = Date.parse('2026-12-07T10:00:00Z');
    expect(retryAfterMs('5', now)).toBe(5_000);
    expect(retryAfterMs(new Date(now + 20_000).toUTCString(), now)).toBe(20_000);
    expect(retryAfterMs(undefined, now)).toBe(10_000);
    expect(retryAfterMs('soon', now)).toBe(10_000);
    expect(retryAfterMs('0', now)).toBe(1_000);
    expect(retryAfterMs('600', now)).toBe(60_000);
  });
});

describe('telemetry', () => {
  it('recognises the platform’s analytics calls and nothing else', () => {
    const on = (path: string) => isTelemetry(new URL(path, 'https://shop.test'));
    expect(on('/.well-known/shopify/monorail/unstable/produce_batch')).toBe(true);
    expect(on('/.well-known/shopify/fec/produce')).toBe(true);
    expect(on('/api/collect')).toBe(true);
    expect(on('/api/event/collect')).toBe(true);
    expect(on('/web-pixels@d4a53066/custom/sandbox/')).toBe(true);
    expect(on('/services/login_with_shop/authorize?x=1')).toBe(true);
    expect(on('/checkouts/internal/preloads.js?locale=en')).toBe(true);
    // What themes and apps need keeps working.
    expect(on('/cart.js')).toBe(false);
    expect(on('/api/2026-01/graphql.json')).toBe(false);
    expect(on('/?section_id=header')).toBe(false);
    expect(on('/products/collect-cup')).toBe(false);
  });
});

describe('journey safety', () => {
  const forbidden = (path: string, method = 'POST') =>
    isForbiddenUx(new URL(path, 'https://shop.test'), method);

  it('lets journeys post to the cart and the Storefront API only', () => {
    expect(forbidden('/cart/add.js')).toBe(false);
    expect(forbidden('/cart/change')).toBe(false);
    expect(forbidden('/cart')).toBe(false);
    // Menus and recommendations themes and the platform's components read on every page.
    expect(forbidden('/api/2026-01/graphql.json')).toBe(false);
    expect(forbidden('/api/unstable/graphql.json')).toBe(false);
    expect(forbidden('/contact')).toBe(true);
    expect(forbidden('/account/login')).toBe(true);
    expect(forbidden('/api/2026-01/other.json')).toBe(true);
  });

  it('lets a form submission through only when the platform is sure to refuse it (P9-05)', () => {
    const post = (path: string, body: string) =>
      isForbiddenUx(new URL(path, 'https://shop.test'), 'POST', new URLSearchParams(body));
    // The contact form and the newsletter signup with the email empty or without an “@”.
    expect(post('/contact', 'form_type=contact&contact%5Bemail%5D=&contact%5Bbody%5D=Hi')).toBe(
      false,
    );
    expect(post('/contact', 'form_type=customer&contact%5Bemail%5D=qa-invalid-email')).toBe(false);
    expect(post('/fr/contact', 'form_type=customer&contact%5Bemail%5D=')).toBe(false);
    // Anything the store could accept, or not one of its own forms, stays in the browser.
    expect(post('/contact', 'form_type=contact&contact%5Bemail%5D=a%40b.co')).toBe(true);
    expect(post('/contact', 'form_type=customer&contact%5Bemail%5D=&email2=a%40b.co')).toBe(true);
    expect(post('/contact', 'form_type=contact&contact%5Bbody%5D=Hi')).toBe(true);
    expect(post('/contact', 'form_type=create_customer&customer%5Bemail%5D=')).toBe(true);
    expect(post('/account', 'form_type=customer&contact%5Bemail%5D=')).toBe(true);
    expect(forbidden('/contact')).toBe(true);
  });

  it('follows the cart under a market’s language prefix', () => {
    expect(forbidden('/fr/cart/add.js')).toBe(false);
    expect(forbidden('/en-ca/cart/change')).toBe(false);
    expect(forbidden('/fr/account/login')).toBe(true);
  });

  it('never goes to checkout or payment', () => {
    expect(forbidden('/checkouts/cn/abc', 'GET')).toBe(true);
    expect(forbidden('/checkout', 'GET')).toBe(true);
    expect(isForbiddenUx(new URL('https://shop.app/pay'), 'GET')).toBe(true);
    expect(forbidden('/products/checkout-bag', 'GET')).toBe(false);
  });
});

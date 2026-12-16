import { describe, expect, it } from 'vitest';
import { HostGate, isForbiddenUx, isTelemetry, refusalOf, retryAfterMs } from '../src/index.js';

const HOST = 'shop.test';

describe('host gate', () => {
  it('spaces out page loads to one host, and slows down after each block', async () => {
    const gate = new HostGate({ navigationIntervalMs: 80, challengeCooldownsMs: [1, 1] });
    const took = async (work: () => Promise<unknown>) => {
      const started = Date.now();
      await work();
      return Date.now() - started;
    };
    const three = () =>
      Promise.all([gate.navigation(HOST), gate.navigation(HOST), gate.navigation(HOST)]);
    expect(await took(three)).toBeGreaterThanOrEqual(150);
    // Other hosts have their own schedule.
    expect(await took(() => gate.navigation('other.test'))).toBeLessThan(50);
    gate.block(HOST, 'CHALLENGE');
    await gate.open(HOST);
    // Half the pace: 160 ms between loads.
    expect(await took(three)).toBeGreaterThanOrEqual(310);
  });

  it('closes a host for everyone until its cool-down is over (P9-08)', async () => {
    const gate = new HostGate({ challengeCooldownsMs: [120, 120] });
    expect(gate.closed(HOST)).toBeNull();
    expect(await gate.open(HOST)).toBe(true);
    // The cool-down counts from here, however long this machine takes for the lines below.
    const started = Date.now();
    gate.block(HOST, 'CHALLENGE');
    // The other refused requests of the same burst are the same block.
    gate.block(HOST, 'CHALLENGE');
    expect(gate.blocks(HOST)).toBe(1);
    expect(gate.closed(HOST)).toBe('CHALLENGE');
    expect(gate.closed('other.test')).toBeNull();
    // The store's other address is the same store.
    expect(gate.closed(`www.${HOST}`)).toBe('CHALLENGE');
    const waits: string[] = [];
    const onWait = (until: Date, kind: string) => {
      waits.push(kind);
      expect(until.getTime()).toBeGreaterThan(started);
    };
    expect(await gate.open(HOST, { onWait })).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    expect(waits).toEqual(['CHALLENGE']);
    expect(gate.closed(HOST)).toBeNull();
  });

  it('gives up on a host that keeps refusing, and stops waiting for a cancelled audit', async () => {
    const gate = new HostGate({ challengeCooldownsMs: [1], giveUpMs: 60_000 });
    gate.block(HOST, 'CHALLENGE');
    expect(await gate.open(HOST)).toBe(true);
    gate.block(HOST, 'CHALLENGE');
    const started = Date.now();
    expect(await gate.open(HOST)).toBe(false);
    expect(Date.now() - started).toBeLessThan(50);
    const patient = new HostGate({ challengeCooldownsMs: [60_000] });
    patient.block(HOST, 'CHALLENGE');
    expect(await patient.open(HOST, { shouldStop: async () => true })).toBe(false);
  });

  it('waits as long as a rate limit asks, but not for ever', async () => {
    const gate = new HostGate();
    gate.block(HOST, 'RATE_LIMIT', 60);
    expect(await gate.open(HOST)).toBe(true);
    // Asking for an hour means no: the host is left alone.
    gate.block(HOST, 'RATE_LIMIT', 3_600_000);
    expect(await gate.open(HOST)).toBe(false);
  });

  it('reads Retry-After as seconds or a date', () => {
    const now = Date.parse('2026-12-07T10:00:00Z');
    expect(retryAfterMs('5', now)).toBe(5_000);
    expect(retryAfterMs(new Date(now + 20_000).toUTCString(), now)).toBe(20_000);
    expect(retryAfterMs(undefined, now)).toBeNull();
    expect(retryAfterMs('soon', now)).toBeNull();
    expect(retryAfterMs('0', now)).toBe(1_000);
    expect(retryAfterMs('600', now)).toBe(600_000);
  });

  it('tells a bot check from a rate limit, and an app’s limit from the store’s', () => {
    const answer = (status: number, headers: Record<string, string> = {}) => ({
      status: () => status,
      headers: () => headers,
    });
    const on = (path: string) => new URL(path, 'https://shop.test');
    expect(refusalOf(on('/cart'), answer(429, { 'cf-mitigated': 'challenge' }))).toBe('CHALLENGE');
    expect(refusalOf(on('/'), answer(403, { 'cf-mitigated': 'challenge' }))).toBe('CHALLENGE');
    expect(refusalOf(on('/cart.js'), answer(429))).toBe('RATE_LIMIT');
    expect(refusalOf(on('/apps/rewards/config.json'), answer(429))).toBeNull();
    expect(refusalOf(on('/fr/a/reviews'), answer(429))).toBeNull();
    expect(refusalOf(on('/products/tee'), answer(404))).toBeNull();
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

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Browser } from 'playwright-core';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CAPTURE_VERSION,
  type CaptureResult,
  capturePage,
  type EgressProxy,
  launchBrowser,
  runUxTests,
  startEgressProxy,
  type UxPlan,
  type UxTestResult,
} from '../src/index.js';
import { mobileMenu } from '../src/navigation.js';

/** A company's website: no shop, no theme, its own way with intros, menus and buttons. */
const HOST = 'agency.test';
const LOOPBACK = '127.0.0.1';
const DESKTOP = { name: 'desktop', width: 1280, height: 800 };
const MOBILE = { name: 'mobile', width: 390, height: 844 };
const INTRO_MS = 2_000;

const page = (body: string, style = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Agency</title><link rel="icon" href="data:,"><style>*{box-sizing:border-box}body{margin:0;font:16px/1.5 sans-serif;background:#ffffff}${style}</style></head><body>${body}</body></html>`;

const HEADER =
  '<header style="display:flex;gap:16px;padding:16px"><a href="/">Agency</a><a href="/work">Work</a><a href="/about">About</a></header>';

/** Counts up over the whole screen, then goes; a chat button floats above it all along. */
const INTRO = `<div id="intro" style="position:fixed;inset:0;background:#000;color:#fff;z-index:9">Loading <b>0</b></div>
<a href="/chat" style="position:fixed;right:16px;bottom:16px;width:48px;height:48px;z-index:10;background:#25d366" aria-label="Chat"></a>
<script>(function(){var n=0,t=setInterval(function(){n+=1;document.querySelector('#intro b').textContent=n;if(n===20){clearInterval(t);document.getElementById('intro').remove();}},${INTRO_MS / 20});})()</script>`;

const MAIN = '<main style="padding:16px"><h1>We build shops</h1><p>For brands.</p></main>';

describe('websites that aren’t a theme', () => {
  let server: Server;
  let proxy: EgressProxy;
  let browser: Browser;
  let pages: Record<string, string> = {};
  let requested: string[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      const path = request.url ?? '/';
      requested.push(path);
      const body = pages[path];
      response.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
      response.end(body ?? page('<h1>Not found</h1>'));
    });
    await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
    proxy = await startEgressProxy({
      isAllowedHost: (host) => host === HOST,
      connectOverrides: {
        [HOST]: { host: LOOPBACK, port: (server.address() as AddressInfo).port },
      },
    });
    browser = await launchBrowser();
  });
  afterAll(async () => {
    await browser?.close();
    await proxy?.close();
    await new Promise((resolve) => server?.close(resolve));
  });
  beforeEach(() => {
    pages = {};
    requested = [];
  });

  const options = () => ({
    proxyUrl: proxy.url,
    isAllowedHost: (host: string) => host === HOST,
    userAgent: 'QA-Test/1.0',
  });
  const capture = (body: string, style = '', viewport = DESKTOP): Promise<CaptureResult> => {
    pages['/'] = page(body, style);
    return capturePage(browser, { url: `http://${HOST}/`, viewport, ...options() });
  };
  const plan: UxPlan = {
    origin: `http://${HOST}`,
    pages: [{ url: `http://${HOST}/`, pageType: 'HOME' }],
    searchTerm: null,
    shop: false,
    desktop: DESKTOP,
    mobile: MOBILE,
  };
  const menu = (header: string): Promise<UxTestResult> => {
    pages['/'] = page(`${header}${MAIN}`);
    return mobileMenu({ browser, plan, options: options(), waited: { ms: 0 } });
  };

  describe('behind a loading screen', () => {
    it('are captured once it has gone', async () => {
      const result = await capture(`${INTRO}${HEADER}${MAIN}`);
      expect(result.error).toBeNull();
      expect(result.durationMs).toBeGreaterThan(INTRO_MS);
      const { data } = await sharp(result.screenshot ?? Buffer.alloc(0))
        .extract({ left: 640, top: 400, width: 1, height: 1 })
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect([...data].slice(0, 3)).toEqual([255, 255, 255]);
    });

    it('aren’t waited for when there is nothing to come', async () => {
      const still = await capture('<main><h1>Back soon</h1></main>');
      expect(still.error).toBeNull();
      expect(still.durationMs).toBeLessThan(9_000);
    });
  });

  describe('drawn in their own way', () => {
    it('may hold more in a button than its words, or its words twice', async () => {
      const { layout } = await capture(
        `${HEADER}<a class="fill" href="/a">Book a call</a><a class="roll" href="/b"><span>Let’s talk</span><span>Let’s talk</span></a><p class="cut">These words are longer than the box that is supposed to hold them.</p>`,
        '.fill{position:relative;display:inline-block;overflow:hidden;padding:12px 24px}.fill::before{content:"";position:absolute;left:0;top:0;width:200%;height:300%;background:#eee;z-index:-1}.roll{display:inline-block;overflow:hidden;height:24px}.roll span{display:block}.cut{width:160px;height:24px;overflow:hidden}',
      );
      expect(layout?.clippedText.map(({ selector }) => selector)).toEqual([
        expect.stringContaining('p.cut'),
      ]);
    });

    it('may keep their footer behind the page until it has scrolled away', async () => {
      const covered =
        '<textarea style="position:absolute;left:16px;bottom:0;width:300px;height:200px"></textarea>';
      const reveal = await capture(
        `<div style="position:relative;height:1400px;margin-bottom:200px;background:#fff;z-index:1">${HEADER}<div style="position:absolute;left:0;top:600px;width:400px;height:200px"><textarea style="width:300px;height:190px"></textarea></div></div><footer style="position:fixed;left:0;bottom:0;width:100%;height:200px;background:#222"><a href="/terms" style="position:absolute;left:40px;top:80px;color:#fff">Terms of Service</a></footer>`,
      );
      expect(reveal.layout?.obscuredControls).toEqual([]);
      const broken = await capture(
        `${HEADER}<div style="position:relative;height:300px"><a href="/terms" style="position:absolute;left:40px;bottom:80px">Terms of Service</a>${covered}</div>`,
      );
      expect(broken.layout?.obscuredControls[0]?.control.text).toBe('Terms of Service');
    });

    it('may let pictures out of their box, as long as they cover nothing', async () => {
      const logo =
        'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="200" height="60"/%3E';
      const picture = (neighbour: string) =>
        capture(
          `${HEADER}<div style="display:flex;gap:120px"><div style="width:100px;flex:none"><img src='${logo}' width="200" height="60" alt="Client" style="max-width:none"></div><p>${neighbour}</p></div>`,
        );
      expect((await picture('Far away')).layout?.images[0]?.overflowsContainer).toBe(false);
      const { layout } = await capture(
        `${HEADER}<div style="display:flex"><div style="width:100px;flex:none"><img src='${logo}' width="200" height="60" alt="Client" style="max-width:none"></div><p>Right here</p></div>`,
      );
      expect(layout?.images[0]?.overflowsContainer).toBe(true);
    });
  });

  describe('that scroll inside an element', () => {
    /** The window is the frame, an element in it is the page: seen on a real store's home page. */
    const SHELL =
      'html,body{height:100%;overflow:hidden}.shell{height:100%;overflow:auto}.bar{position:sticky;top:0;height:60px;background:#fff}';
    const shell = (rest: string) =>
      `<div class="shell"><div class="bar">${HEADER}</div>${MAIN}<div style="height:2400px"></div>${rest}</div>`;

    it('are seen to their end, not only as far as the window', async () => {
      const result = await capture(
        shell(
          `<p id="late" hidden>Came when somebody got here</p><div id="end" style="width:1500px;height:40px">Wide</div><script>new IntersectionObserver(([end]) => { if (end.isIntersecting) document.getElementById('late').hidden = false; }).observe(document.getElementById('end'));</script>`,
        ),
        SHELL,
      );
      expect(result.fullHeight).toBeGreaterThan(2_500);
      const { height } = await sharp(result.screenshot ?? Buffer.alloc(0)).metadata();
      expect(height).toBe(result.fullHeight);
      expect(result.layout?.overflowing.map(({ selector }) => selector)).toEqual(['#end']);
      // What waits for somebody to scroll there has come.
      expect(result.fullHeight).toBeGreaterThan(2_400 + 60 + 40 + 40);
    });

    it('are told from a dialog that holds the page back', async () => {
      const { layout, fullHeight } = await capture(
        `${HEADER}${MAIN}<div style="height:1500px"></div><div style="position:fixed;inset:0;overflow:auto;background:#fff"><p style="height:6000px">Our terms have changed</p></div>`,
        'body{overflow:hidden}',
      );
      expect(layout?.captureVersion).toBe(CAPTURE_VERSION);
      expect(fullHeight).toBeGreaterThan(1_500);
      expect(fullHeight).toBeLessThan(2_500);
    });

    it('are left alone when the window scrolls, whatever else does', async () => {
      const { layout } = await capture(
        `${HEADER}${MAIN}<div style="height:600px;overflow:auto;border:1px solid"><div style="height:5000px">Terms</div></div><div style="height:900px"></div>`,
      );
      expect(layout?.scrollHeight).toBeLessThan(2_500);
    });

    it('have a header that stays, and links that jump below it or not', async () => {
      const step = async (style: string) => {
        pages['/'] = page(
          shell(
            '<section id="team"><b class="label">Section</b><h2 id="title">The team</h2></section><div style="height:900px"></div>',
          ).replace('<main', '<a href="#team">Team</a><main'),
          `${SHELL}.label{position:absolute;width:1px;height:1px;overflow:hidden}h2{margin:0}${style}`,
        );
        const results = await runUxTests(browser, plan, options());
        return results.find(({ testId }) => testId === 'nav.sticky_header');
      };
      expect(await step('')).toMatchObject({
        status: 'FAILED',
        details: [expect.stringContaining('of “The team” is under the header')],
      });
      expect(await step('#team{scroll-margin-top:80px}')).toMatchObject({ status: 'PASSED' });
      // A label only screen readers read is the first thing there: nobody misses it.
      expect(await step('#title{padding-top:90px}')).toMatchObject({ status: 'PASSED' });
    });
  });

  it('may put one bar in the place of another, but not a bubble on a button', async () => {
    const menu =
      '<nav style="position:fixed;left:0;bottom:0;width:100%;height:64px;display:flex;background:#eee"><a href="/" style="flex:1">Home</a><a href="/cart" style="flex:1">Cart</a></nav>';
    const over = (style: string) =>
      capture(
        `${HEADER}${MAIN}${menu}<div style="position:fixed;z-index:9;${style}"><button style="width:100%;height:100%">Buy now</button></div>`,
        '',
        MOBILE,
      );
    const bar = await over('left:0;bottom:0;width:100%;height:70px;background:#fff');
    expect(bar.layout?.obscuredControls).toEqual([]);
    const bubble = await over('right:0;bottom:0;width:220px;height:64px');
    expect(bubble.layout?.obscuredControls[0]?.control.text).toBe('Cart');
  });

  it('keep the room for a picture by its attributes, or by a box of its own', async () => {
    const dot =
      'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="400" height="200"/%3E';
    const { layout } = await capture(
      `${HEADER}<img id="sized" src='${dot}' width="400" height="200" alt="">
<div class="hero"><img id="hero" src='${dot}' alt=""></div>
<div class="hero"><picture><img id="art" src='${dot}' alt=""></picture></div>
<div style="position:relative;height:200px"><img id="laid" style="position:absolute;inset:0" src='${dot}' alt=""></div>
<div><img id="share" style="width:100%;height:100%" src='${dot}' alt=""></div>
<img id="jumps" style="width:100%;height:auto;object-fit:cover" src='${dot}' alt="">`,
      '.hero{height:300px}.hero img{width:100%;height:100%;object-fit:cover}',
    );
    expect(
      layout?.images.filter((image) => !image.hasDimensions).map(({ selector }) => selector),
    ).toEqual(['#share', '#jumps']);
  });

  it('suggest other products every time, which is no change of the page', async () => {
    const { layout } = await capture(
      `${HEADER}${MAIN}<img alt="" width="90" height="90" src="data:,"><product-recommendations style="display:block;height:120px">You may also like <img alt="" width="90" height="90" src="data:,"></product-recommendations><section class="recently-viewed" style="height:80px">Seen before</section>`,
    );
    expect(layout?.masks.map(({ height }) => height).sort()).toEqual([120, 80]);
    expect(layout?.images.map(({ suggested }) => suggested)).toEqual([false, true]);
    expect(layout?.captureVersion).toBe(CAPTURE_VERSION);
  });

  it('show a bar only while its button is out of sight above: back at the top, it is gone', async () => {
    const { layout } = await capture(
      `${HEADER}<main style="height:1500px"></main><button id="buy">Buy now</button><div style="height:3000px"></div>
<div id="bar" style="position:fixed;bottom:0;width:100%;visibility:hidden"><img id="barred" alt="" width="90" height="40" src="data:,"></div>
<script>new IntersectionObserver(([entry]) => {
  bar.style.visibility = !entry.isIntersecting && entry.boundingClientRect.top < 0 ? 'visible' : 'hidden';
}).observe(buy);</script>`,
    );
    expect(layout?.images.map(({ selector }) => selector)).not.toContain('#barred');
  });

  it('show their carousels in pictures, with a note that they change by themselves', async () => {
    const { layout, screenshot } = await capture(
      `${HEADER}<div class="slideshow" style="height:200px;background:#0a7d4b"><div class="slideshow-track" style="height:100px">One</div></div>
<div class="popup-slider" style="position:fixed;inset:0;visibility:hidden">Later</div>${MAIN}`,
    );
    expect(layout?.masks).toEqual([expect.objectContaining({ x: 0, width: 1280, height: 200 })]);
    const { y = 0 } = layout?.masks[0] ?? {};
    const { data } = await sharp(screenshot ?? Buffer.alloc(0))
      .extract({ left: 640, top: y + 150, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([...data].slice(0, 3)).toEqual([10, 125, 75]);
  });

  it('have no shop: its journeys aren’t walked, and nothing about them is broken', async () => {
    pages['/'] = page(`${HEADER}${MAIN}`);
    const results = await runUxTests(browser, plan, options());
    const shop = results.filter(({ absent }) => absent);
    expect(new Set(shop.map(({ status }) => status))).toEqual(new Set(['SKIPPED']));
    expect(shop.map(({ testId }) => testId)).toEqual(
      expect.arrayContaining(['search.results', 'cart.empty_state', 'variant.matrix']),
    );
    expect(results.filter(({ status }) => status === 'FAILED').map(({ testId }) => testId)).toEqual(
      ['nav.links_resolve'],
    );
    expect(requested.filter((path) => /cart|search/.test(path))).toEqual([]);
  });

  describe('on a phone', () => {
    it('may open their menu with something that isn’t a button, behind an intro', async () => {
      const opened = await menu(
        `${INTRO}<div class="top"><div class="hamburger" style="width:40px;height:40px;cursor:pointer" onclick="document.getElementById('menu').hidden=false">≡</div><a href="/">Agency</a></div><nav id="menu" hidden><a href="/work">Work</a> <a href="/about">About</a> <a href="/contact">Contact</a></nav>`,
      );
      expect(opened).toMatchObject({ status: 'PASSED', actual: expect.stringContaining('after') });
    });

    it('may show their links without a menu', async () => {
      expect(await menu(HEADER)).toMatchObject({
        status: 'PASSED',
        actual: 'The header shows 2 links without a menu',
      });
    });

    it('aren’t called closed when something at the top can be tapped', async () => {
      expect(
        await menu(
          '<div><div style="width:40px;height:40px;cursor:pointer">≡</div></div><a href="/" style="display:block;margin-top:200px">Agency</a>',
        ),
      ).toMatchObject({ status: 'SKIPPED', failureReason: null });
      expect(await menu('<header><a href="/">Agency</a></header>')).toMatchObject({
        status: 'FAILED',
        failureReason: 'Shoppers on phones have no way to open the navigation',
      });
    });
  });
});

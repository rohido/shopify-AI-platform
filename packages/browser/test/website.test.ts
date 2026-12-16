import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Browser } from 'playwright-core';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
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

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchBrowser } from '../src/index.js';
import { holdStill } from '../src/stabilize.js';

/** A slider that moves on by itself, with its script's own animation, and a line that never stops. */
const slider = (pauseMs: number, withRunningLine: boolean) => `<!doctype html><html><body>
<div style="height:200px;overflow:hidden"><div id="track">
  <h2 style="height:200px;margin:0">One</h2><h2 style="height:200px;margin:0">Two</h2>
  <h2 style="height:200px;margin:0">Three</h2><h2 style="height:200px;margin:0">Four</h2>
</div></div>
<p id="line" style="position:relative;left:0">Free shipping</p>
<script>
  let slide = 0;
  setInterval(() => {
    slide = (slide + 1) % 4;
    const from = performance.now();
    const start = -parseFloat(track.style.marginTop || 0);
    const step = (now) => {
      const part = Math.min(1, (now - from) / 200);
      track.style.marginTop = -(start + (slide * 200 - start) * part) + 'px';
      if (part < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, ${pauseMs});
  ${withRunningLine ? "let x = 0; setInterval(() => { line.style.left = --x + 'px'; }, 16);" : ''}
</script></body></html>`;

describe('holding a page still', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await launchBrowser();
  });
  afterAll(() => browser.close());

  const places = (page: Page) =>
    page.evaluate(() => [
      Math.round(Number.parseFloat(document.getElementById('track')?.style.marginTop || '0')),
      document.getElementById('line')?.style.left,
    ]);
  const open = async (html: string) => {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    await page.setContent(html);
    return page;
  };

  it('waits for a slide to arrive, and lets no other follow', async () => {
    const page = await open(slider(700, false));
    await page.waitForTimeout(760);
    await holdStill(page);
    const [top] = await places(page);
    // Not halfway between two slides.
    expect(Math.abs(Number(top) % 200)).toBe(0);
    await page.waitForTimeout(1_000);
    expect((await places(page))[0]).toBe(top);
    await page.close();
  });

  it('holds what never rests, after a while', async () => {
    const page = await open(slider(60_000, true));
    const started = Date.now();
    await holdStill(page, 500);
    expect(Date.now() - started).toBeLessThan(3_000);
    const held = await places(page);
    await page.waitForTimeout(300);
    expect(await places(page)).toEqual(held);
    await page.close();
  });
});

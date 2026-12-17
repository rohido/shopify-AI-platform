import type { PageAppearance } from '@qa/core';
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectAppearance, usableSelectors } from '../src/appearance.js';
import { launchBrowser } from '../src/index.js';
import { inPage } from '../src/page-tools.js';

/** A one-pixel picture: pages here load nothing. */
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const PAGE = `<!doctype html><html><head><style>
*{box-sizing:border-box}body{margin:0;background:#fafafa;font:16px/24px Inter,sans-serif;color:#222222}
nav a{margin-right:12px}
.banner{position:relative;height:300px;background:#ffffff}
.banner img{position:absolute;inset:0;width:100%;height:100%}
.banner h1{position:relative;margin:0;padding:100px 0 0;text-align:center;font:600 48px/56px "Playfair Display",serif;letter-spacing:-0.5px;color:#ffffff}
.btn{display:inline-flex;align-items:center;height:48px;padding:0 32px;background:#111111;color:#ffffff;border-radius:8px;text-transform:uppercase;font-weight:500;text-decoration:none;box-shadow:0 4px 12px rgba(0,0,0,.2)}
.outline{position:relative;display:inline-block;padding:10px 20px;border-radius:50%;color:oklch(0.55 0.2 27)}
.outline::after{content:"";position:absolute;inset:0;box-shadow:0 0 0 2px #cc0000}
.section{background:#f0f0f0;padding:40px;border-bottom:1px solid #dddddd}
.soft{width:300px;color:rgba(0,0,0,.5)}
.field{width:300px;height:44px;padding:8px 12px;border:1px solid #cccccc;font-size:14px}
.field::placeholder{color:#777777}
.visually-hidden{position:absolute;overflow:hidden;width:1px;height:1px;clip:rect(0 0 0 0)}
.chat{position:fixed;right:16px;bottom:16px}
</style></head><body>
<nav><a href="#">Shop</a><a href="#">About us</a></nav>
<div class="banner"><img src="${PIXEL}"><h1>Summer <em>collection</em></h1></div>
<a class="btn" href="#"><svg width="12" height="12"></svg><span>Shop now</span></a>
<a class="outline" href="#">Sale</a>
<div class="section">
  <p class="soft">Free returns<br>within thirty days of delivery, wherever in the world your order went.</p>
  <p>Was <s>$60.00</s> now $48.00</p>
  <input class="field" type="email" placeholder="Email address">
</div>
<details><summary>Care</summary><p>Wash cold</p></details>
<p class="visually-hidden">Skip to content</p>
<p hidden>Not here</p>
<div class="reviews"><p>Great shirt!</p></div>
<button class="chat">Chat</button>
</body></html>`;

/** The ways themes have of drawing things, from stores audited so far. */
const THEMED = `<!doctype html><html><head><style>
*{box-sizing:border-box}body{margin:0;background:#f3ebe1;font:16px/24px Inter,sans-serif;color:#222222}
a{color:inherit;text-decoration:none}section{position:relative;min-height:80px;padding:20px 40px}
.back{position:absolute;inset:0;z-index:-2;background:#2f1d11}
.visually-hidden{position:absolute;overflow:hidden;width:1px;height:1px;clip:rect(0 0 0 0)}
.tall{height:1200px}
.word{display:inline-block;margin-right:5px}.letter{display:inline-block}
.layered{position:relative;display:inline-block;padding:12px 32px}
.layered i{position:absolute;inset:0;z-index:0;background:#111111;border-radius:8px}
.layered span{position:relative;color:#ffffff}
.filled,.waiting{position:relative;z-index:0;display:inline-block;padding:12px 32px}
.filled::before,.waiting::before{content:"";position:absolute;inset:0;z-index:-1;background:#336699}
.waiting::before{transform:scaleX(0)}
.outlined{position:relative;display:inline-block;padding:12px 32px}
.outlined::after{content:"";position:absolute;inset:0;border:2px solid #cc0000}
.chooser{position:relative;display:inline-block;padding:12px 32px;border:1px solid #333333;background:#ffffff}
.chooser i{position:absolute;inset:2px;background:#fdfaf5}.chooser span{position:relative}
.line{display:inline-block;background:linear-gradient(#222222,#222222) no-repeat 0 100%/100% 1px}
.later{display:inline-block;background:linear-gradient(#222222,#222222) no-repeat 0 100%/0 1px}
.layer-line{position:relative;display:inline-block}
.layer-line::after{content:"";position:absolute;left:0;bottom:0;width:100%;height:1px;background:#222222}
.quiet{border-bottom:1px solid transparent}.bordered{border-bottom:1px solid #222222}
.divided{background:linear-gradient(#cccccc,#cccccc) no-repeat 50% 0/calc(100% - 80px) 1px}
.photo{position:relative;width:300px;height:200px;overflow:hidden}
.photo img{width:340px;height:260px;margin:-20px}
.tag{position:absolute;left:12px;bottom:12px;padding:4px 8px;background:#ffffff;pointer-events:none}
.slides{position:relative;height:100px}.slide{position:absolute;inset:0;background:#ffffff}
.row{display:flex;width:600px;overflow:hidden}.row img{flex:none;width:250px;height:100px}
.faded{opacity:.5}
.drawer{position:fixed;top:0;left:100%;width:300px;height:300px}
</style></head><body>
<section><div class="back"></div><p>On a layer behind the page</p></section>
<div class="tall"></div>
<section class="divided"><h2><span class="visually-hidden">Explore by Category</span><span aria-hidden="true"
  ><span class="word"><span class="letter">E</span><span class="letter">x</span><span class="letter">plore</span></span
  ><span class="word">by</span><span class="word">Category</span></span></h2></section>
<section>
  <a class="layered" href="#"><i></i><span>Buy now</span></a>
  <a class="filled" href="#">Filled</a>
  <a class="waiting" href="#">Waiting</a>
  <a class="outlined" href="#">Outlined</a>
  <label class="chooser"><i></i><span>Large</span></label>
</section>
<section>
  <a class="line" href="#">View all</a>
  <a class="later" href="#">Only when pointed at</a>
  <a class="layer-line" href="#">Our story</a>
  <p><a class="bordered" href="#">Read more</a></p>
  <p><a class="quiet" href="#">Plain until pointed at</a></p>
</section>
<section>
  <div class="photo"><img src="${PIXEL}"><span class="tag" aria-hidden="true">Full view</span></div>
  <div class="slides">
    <div class="slide" aria-hidden="true">The slide below</div>
    <div class="slide">The slide on top</div>
  </div>
  <div class="row"><img src="${PIXEL}"><img src="${PIXEL}"><img src="${PIXEL}"><img src="${PIXEL}"></div>
</section>
<section class="faded"><p>Half there</p></section>
<div class="drawer"><img src="${PIXEL}" width="200" height="200"><p>In the drawer</p></div>
</body></html>`;

describe('what a page looks like (P10-03)', () => {
  let browser: Browser;
  let page: PageAppearance;
  const text = (words: string) => page.texts.find((each) => each.text === words);
  const boxOf = (words: string) => page.boxes[text(words)?.paintedBy ?? -1];

  beforeAll(async () => {
    browser = await launchBrowser();
    const tab = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await tab.setContent(PAGE);
    page = await inPage(tab, collectAppearance, { ignore: ['.reviews'] });
    await tab.close();
  });
  afterAll(() => browser.close());

  it('reads texts as a shopper does: whole, with their parts, hidden and masked ones left out', () => {
    expect(page.texts.filter(({ partOf }) => partOf === null).map((each) => each.text)).toEqual([
      'ShopAbout us',
      'Summer collection',
      'SHOP NOW',
      'Sale',
      'Free returns within thirty days of delivery, wherever in the world your order went.',
      'Was $60.00 now $48.00',
      'Email address',
      'Care',
      'Chat',
    ]);
    const nav = page.texts.findIndex((each) => each.text === 'ShopAbout us');
    expect(text('Shop')?.partOf).toBe(nav);
    expect(text('About us')).toMatchObject({ partOf: nav, interactive: true, heading: null });
    expect(text('$60.00')?.style.decoration).toBe('STRIKETHROUGH');
  });

  it('measures the style letters are drawn in, and where', () => {
    expect(text('Summer collection')).toMatchObject({
      heading: 1,
      lines: 1,
      interactive: false,
      style: {
        fontFamily: 'Playfair Display',
        fontWeight: 600,
        fontSize: 48,
        lineHeight: 56,
        letterSpacing: -0.5,
        italic: true,
        align: 'CENTER',
        color: '#ffffff',
      },
    });
    const heading = text('Summer collection')?.box;
    expect(Math.abs((heading?.x ?? 0) + (heading?.width ?? 0) / 2 - 600)).toBeLessThanOrEqual(1);
    const paragraph = page.texts.find((each) => each.text.startsWith('Free returns'));
    expect(paragraph?.lines).toBeGreaterThanOrEqual(3);
    expect(paragraph?.box.width).toBeLessThanOrEqual(300);
    const field = text('Email address');
    expect(field).toMatchObject({ interactive: true, style: { fontSize: 14, color: '#777777' } });
    // A field's words are where they start, not as wide as the field.
    expect(field?.box.x).toBe(53);
    expect(field?.box.width).toBeLessThan(140);
    expect(text('Chat')?.floating).toBe(true);
  });

  it('knows what a text stands on', () => {
    // A photo laid behind the banner's heading isn't one color.
    expect(text('Summer collection')?.background).toBeNull();
    expect(text('SHOP NOW')?.background).toBe('#111111');
    expect(text('Was $60.00 now $48.00')?.background).toBe('#f0f0f0');
    expect(text('Care')?.background).toBe('#fafafa');
    expect(page.texts.find((each) => each.text.startsWith('Free returns'))?.style.color).toBe(
      '#00000080',
    );
  });

  it('finds the painted box around a text, outlines drawn as shadows included', () => {
    expect(boxOf('SHOP NOW')).toMatchObject({
      selector: expect.stringContaining('a.btn'),
      fill: '#111111',
      stroke: null,
      radius: 8,
      shadows: [{ inset: false, color: '#00000033', x: 0, y: 4, blur: 12, spread: 0 }],
      box: { height: 48 },
    });
    const outline = boxOf('Sale');
    expect(outline).toMatchObject({ fill: null, stroke: { weight: 2, color: '#cc0000' } });
    expect(outline?.shadows).toEqual([]);
    expect(outline?.radius).toBeCloseTo((outline?.box.width ?? 0) / 2, 0);
    expect(boxOf('Email address')?.stroke).toEqual({ weight: 1, color: '#cccccc' });
    // A line under a section separates it; the fill is what makes it a box.
    expect(boxOf('Was $60.00 now $48.00')).toMatchObject({ fill: '#f0f0f0', stroke: null });
    expect(text('Care')?.paintedBy).toBeNull();
    expect(page.pictures).toEqual([
      { selector: expect.stringContaining('img'), box: expect.objectContaining({ height: 300 }) },
    ]);
  });

  it('turns modern color notations into screen colors', () => {
    expect(text('Sale')?.style.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(text('Sale')?.style.color).not.toBe('#000000');
  });

  describe('drawn the way themes do', () => {
    let themed: PageAppearance;
    let left: { scrollY: number; sheets: number };
    const find = (words: string) => themed.texts.find((each) => each.text === words);
    const around = (words: string) => themed.boxes[find(words)?.paintedBy ?? -1];

    beforeAll(async () => {
      const tab = await browser.newPage({ viewport: { width: 1200, height: 900 } });
      await tab.setContent(THEMED);
      themed = await inPage(tab, collectAppearance, { ignore: [] });
      left = await tab.evaluate(() => ({
        scrollY: window.scrollY,
        sheets: document.adoptedStyleSheets.length,
      }));
      await tab.close();
    });

    it('reads what the eye sees, not what screen readers are told', () => {
      const texts = themed.texts.filter(({ partOf }) => partOf === null).map(({ text }) => text);
      // A heading cut into words and letters is one text; a label on a photo is there.
      expect(texts).toContain('Explore by Category');
      expect(texts).toContain('Full view');
      expect(find('Explore by Category')?.heading).toBe(2);
      // A slide under another one isn't, nor a drawer beside the screen.
      expect(texts).toContain('The slide on top');
      expect(texts).not.toContain('The slide below');
      expect(texts).not.toContain('In the drawer');
      expect(themed.texts.filter(({ text }) => text.length === 1)).toEqual([]);
    });

    it('finds the color behind a text wherever the theme puts it', () => {
      expect(find('On a layer behind the page')?.background).toBe('#2f1d11');
      expect(find('Buy now')?.background).toBe('#111111');
      expect(find('Filled')?.background).toBe('#336699');
      expect(find('Full view')?.background).toBe('#ffffff');
      // A fill that waits for the pointer isn't there, and a thin line is no background.
      expect(find('Waiting')?.background).toBe('#f3ebe1');
      expect(find('Explore by Category')?.background).toBe('#f3ebe1');
    });

    it('finds the box around a text when a layer draws it', () => {
      expect(around('Buy now')).toMatchObject({ fill: '#111111', radius: 8, box: { height: 48 } });
      expect(around('Filled')).toMatchObject({ fill: '#336699' });
      expect(around('Outlined')).toMatchObject({ stroke: { weight: 2, color: '#cc0000' } });
      expect(find('Waiting')?.paintedBy).toBeNull();
      // The box is the one with the border, not the highlight that fills it.
      expect(around('Large')).toMatchObject({ stroke: { weight: 1, color: '#333333' } });
      expect(find('Large')?.background).toBe('#fdfaf5');
    });

    it('knows an underline however it is drawn, and doesn’t take it for a box', () => {
      for (const words of ['View all', 'Our story', 'Read more']) {
        expect(find(words)).toMatchObject({ paintedBy: null, style: { decoration: 'UNDERLINE' } });
      }
      for (const words of ['Only when pointed at', 'Plain until pointed at']) {
        expect(find(words)?.style.decoration).toBe('NONE');
      }
    });

    it('measures pictures as their frame shows them, and whole where they leave the row', () => {
      expect(themed.pictures.map(({ box: { width, height } }) => [width, height])).toEqual([
        [300, 200],
        [250, 100],
        [250, 100],
        [250, 100],
      ]);
    });

    it('sees translucent texts as they look', () => {
      expect(find('Half there')?.style.color).toBe('#22222280');
    });

    it('leaves the page as it was', () => {
      expect(left).toEqual({ scrollY: 0, sheets: 0 });
    });
  });

  it('skips mask selectors with a typo', async () => {
    const tab = await browser.newPage();
    await tab.setContent('<p class="a">x</p>');
    expect(await tab.evaluate(usableSelectors, ['.a', '..b', '#c[', 'text=x', 'p > em'])).toEqual([
      '.a',
      'p > em',
    ]);
    await tab.close();
  });
});

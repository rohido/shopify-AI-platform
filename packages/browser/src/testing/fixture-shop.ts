import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';

export interface FixtureShop {
  origin: string;
  port: number;
  carts: Map<string, { variantId: number; quantity: number }[]>;
  setTheme(theme: 'default' | 'sale'): void;
  setFaults(faults: Partial<FixtureFaults>): void;
  close(): Promise<void>;
}

const PRODUCTS = [
  { handle: 'linen-shirt', title: 'Linen Shirt', variants: [41, 42], price: '48.00' },
  { handle: 'canvas-tote', title: 'Canvas Tote', variants: [51], price: '24.00' },
  { handle: 'wool-beanie', title: 'Wool Beanie', variants: [61], price: '19.00' },
  { handle: 'broken-layout', title: 'Broken Layout Tee', variants: [71], price: '30.00' },
];

const CSS = `
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#1a1a1a}
header{display:flex;align-items:center;justify-content:space-between;padding:16px 24px;border-bottom:1px solid #eee}
header .logo{font-weight:700;font-size:20px;color:inherit;text-decoration:none}
.desktop-nav a{margin-left:20px;color:inherit;text-decoration:none;padding:10px 4px;display:inline-block}
.menu-toggle{display:none;min-width:44px;min-height:44px;border:1px solid #ccc;background:#fff;border-radius:6px}
.drawer{position:fixed;top:0;left:0;bottom:0;width:280px;background:#fff;box-shadow:2px 0 12px #0003;transform:translateX(-100%);padding:24px;z-index:20}
.drawer.open{transform:none}.drawer a{display:block;padding:12px 0;color:inherit;font-size:18px}
main{max-width:1100px;margin:0 auto;padding:24px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:20px}
.card{display:block;border:1px solid #eee;border-radius:8px;padding:12px;color:inherit;text-decoration:none}
.card img,.product-media img{width:100%;height:auto;aspect-ratio:1/1;object-fit:cover;border-radius:6px}
.btn{display:inline-block;min-height:44px;padding:10px 20px;background:#111;color:#fff;border:0;border-radius:6px;font-size:16px;cursor:pointer}
form label{display:block;margin:12px 0 4px}select,input[type=search]{min-height:44px;font-size:16px;padding:8px}
footer{border-top:1px solid #eee;padding:24px;margin-top:40px}footer a{margin-right:16px;color:inherit;padding:12px 0;display:inline-block}
.cookie{position:fixed;left:16px;right:16px;bottom:16px;background:#222;color:#fff;padding:16px;border-radius:8px;display:flex;gap:12px;align-items:center;z-index:30}
.cookie button{min-height:44px;padding:8px 16px}
@media (max-width:700px){.desktop-nav{display:none}.menu-toggle{display:inline-block}}
`;

let activeTheme: 'default' | 'sale' = 'default';

export interface FixtureFaults {
  cart: boolean;
  mobileMenu: boolean;
  search: boolean;
}
const NO_FAULTS: FixtureFaults = { cart: false, mobileMenu: false, search: false };
let faults: FixtureFaults = { ...NO_FAULTS };

function layout(title: string, template: string, body: string): string {
  const banner =
    activeTheme === 'sale'
      ? '<div class="sale-banner" style="background:#dc2626;color:#fff;padding:24px;text-align:center;font-size:20px">Winter sale — 30% off everything</div>'
      : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} — Fixture Shop</title>
<style>${CSS}</style></head><body class="template-${template}">${banner}
<header><a class="logo" href="/">Fixture Shop</a>
<nav class="desktop-nav" aria-label="Main"><a href="/collections/all">Shop all</a><a href="/products/linen-shirt">Linen shirt</a><a href="/pages/about">About</a><a href="/cart">Cart</a></nav>
<button class="menu-toggle" aria-label="Open menu" aria-controls="drawer" aria-expanded="false">☰</button></header>
<nav id="drawer" class="drawer" aria-label="Mobile"><a href="/collections/all">Shop all</a><a href="/products/linen-shirt">Linen shirt</a><a href="/pages/about">About</a><a href="/cart">Cart</a></nav>
<main><h1>${title}</h1>${body}</main>
<footer><a href="/pages/about">About us</a><a href="/search">Search</a><a href="/policies/refund-policy">Refunds</a></footer>
<div class="cookie" role="dialog" aria-label="Cookie consent"><span>We use cookies.</span><button type="button">Accept</button></div>
<script>
${faults.mobileMenu ? '' : "document.querySelector('.menu-toggle').addEventListener('click',function(){var d=document.getElementById('drawer');var o=d.classList.toggle('open');this.setAttribute('aria-expanded',String(o));});"}
var c=document.querySelector('.cookie');if(document.cookie.indexOf('consent=1')>=0){c.remove();}
c&&c.querySelector('button').addEventListener('click',function(){document.cookie='consent=1;path=/';c.remove();});
</script></body></html>`;
}

const card = (p: (typeof PRODUCTS)[number]) =>
  `<a class="card" href="/products/${p.handle}"><img src="/images/${p.handle}.png" width="600" height="600" alt="${p.title}"><h3>${p.title}</h3><p>$${p.price}</p></a>`;

function productPage(p: (typeof PRODUCTS)[number]): string {
  const options = p.variants
    .map((id, i) => `<option value="${id}">${['Small', 'Large'][i] ?? 'Default'}</option>`)
    .join('');
  const defects =
    p.handle === 'broken-layout'
      ? `<div class="promo" style="width:520px;background:#fde68a;padding:12px">Free shipping on orders over $50 — this banner has a fixed width.</div>
<div style="position:relative;height:60px;margin:16px 0"><a href="/pages/about" style="display:inline-block;padding:16px">Size guide</a>
<button type="button" style="position:absolute;left:0;top:0;width:150px;height:56px">Chat with us</button></div>
<p class="clipped" style="height:24px;overflow:hidden;width:220px">This care description is much longer than the box that is supposed to hold it, so it is cut off.</p>
<p><a href="/pages/about" style="display:inline-block;width:16px;height:16px;font-size:10px">i</a> <a href="/pages/about" style="display:inline-block;width:16px;height:16px;font-size:10px">?</a></p>
<p class="fine-print" style="font-size:10px">Prices include VAT where applicable.</p>
<img class="missing" src="/images/missing.png" width="120" height="120" alt="Missing">
<img class="distorted" src="/images/wide.png" style="width:200px;height:200px" alt="Distorted">
<img class="upscaled" src="/images/tiny.png" width="300" height="300" alt="Upscaled">
<img class="no-dims" src="/images/square.png" alt="No dimensions">
<div class="box" style="width:150px"><img class="overflowing" src="/images/square.png" width="300" height="300" alt="Overflowing"></div>`
      : '';
  return layout(
    p.title,
    'product',
    `<div class="grid"><div class="product-media"><img src="/images/${p.handle}.png" width="600" height="600" alt="${p.title}"></div>
<div><p class="price">$${p.price}</p><form action="/cart/add" method="post" class="product-form">
<label for="variant">Size</label><select id="variant" name="id">${options}</select>
<input type="hidden" name="quantity" value="1"><p><button class="btn" type="submit" name="add">Add to cart</button></p></form>
<p>Soft, breathable and made to last.</p></div></div>${defects}
<script>
document.querySelector('.product-form').addEventListener('submit',function(e){e.preventDefault();
${
  faults.cart
    ? "this.querySelector('button').textContent='Added!';"
    : "fetch('/cart/add.js',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:Number(document.getElementById('variant').value),quantity:1})}).then(function(r){return r.json()}).then(function(){location.href='/cart';});"
}});
</script>`,
  );
}

async function images(): Promise<Record<string, Buffer>> {
  const solid = (width: number, height: number, color: string) =>
    sharp({ create: { width, height, channels: 3, background: color } })
      .png()
      .toBuffer();
  // Product sources are 1200 px: sharp at 600 CSS px on 2× mobile screens, like a theme's srcset.
  const entries = await Promise.all([
    ...PRODUCTS.map(
      async (p, i) =>
        [
          `${p.handle}.png`,
          await solid(1200, 1200, ['#c7d2fe', '#bbf7d0', '#fecaca', '#fde68a'][i] ?? '#ddd'),
        ] as const,
    ),
    (async () => ['wide.png', await solid(400, 200, '#a5b4fc')] as const)(),
    (async () => ['tiny.png', await solid(100, 100, '#f9a8d4')] as const)(),
    (async () => ['square.png', await solid(300, 300, '#99f6e4')] as const)(),
  ]);
  return Object.fromEntries(entries);
}

export async function startFixtureShop(
  options: { port?: number; publicHost?: string } = {},
): Promise<FixtureShop> {
  const files = await images();
  const carts = new Map<string, { variantId: number; quantity: number }[]>();

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://fixture.local');
    const path = url.pathname;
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
    const cartJson = () => {
      const items = token ? (carts.get(token) ?? []) : [];
      return JSON.stringify({
        token: token ?? null,
        item_count: items.reduce((sum, item) => sum + item.quantity, 0),
        items: items.map((item) => ({
          id: item.variantId,
          variant_id: item.variantId,
          quantity: item.quantity,
          title: PRODUCTS.find((p) => p.variants.includes(item.variantId))?.title ?? 'Item',
        })),
      });
    };

    if (path.startsWith('/images/')) {
      const file = files[path.slice('/images/'.length)];
      return file ? send(200, file, 'image/png') : send(404, 'Not found', 'text/plain');
    }
    // Redirect fixtures: one stays on the store, one tries to leave it.
    if (path === '/go-about') {
      return send(302, '', 'text/plain', { location: '/pages/about' });
    }
    if (path === '/go-away') {
      return send(302, '', 'text/plain', { location: 'http://elsewhere.test/landing' });
    }
    if (path === '/robots.txt') {
      return send(200, 'User-agent: *\nDisallow: /cart\nDisallow: /checkouts/\n', 'text/plain');
    }
    if (path === '/cart.js') {
      return send(200, cartJson(), 'application/json');
    }
    if (path === '/cart/add.js' && req.method === 'POST') {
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
    if (path === '/cart/clear.js' && req.method === 'POST') {
      if (token) {
        carts.set(token, []);
      }
      return send(200, cartJson(), 'application/json');
    }
    if (path === '/cart' && req.method === 'POST') {
      // Shopify sends the checkout button here; it redirects to the checkout.
      return send(302, '', 'text/plain', { location: `/checkouts/cn/${token ?? 'empty'}` });
    }
    if (path === '/cart') {
      const items = token ? (carts.get(token) ?? []) : [];
      const lines = items
        .map((item) => {
          const product = PRODUCTS.find((p) => p.variants.includes(item.variantId));
          return `<tr class="cart-item" data-variant-id="${item.variantId}"><td>${product?.title ?? 'Item'}</td><td>${item.quantity}</td></tr>`;
        })
        .join('');
      return send(
        200,
        layout(
          'Your cart',
          'cart',
          items.length === 0
            ? '<p class="cart-empty">Your cart is empty.</p><p><a class="btn" href="/collections/all">Continue shopping</a></p>'
            : `<table class="cart-items"><tbody>${lines}</tbody></table><form action="/cart" method="post"><button class="btn" type="submit" name="checkout">Check out</button></form>`,
        ),
      );
    }
    if (path === '/search') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const found =
        q && !faults.search ? PRODUCTS.filter((p) => p.title.toLowerCase().includes(q)) : [];
      return send(
        200,
        layout(
          'Search',
          'search',
          `<form action="/search"><input type="search" name="q" aria-label="Search" value="${q.replace(/"/g, '')}"> <button class="btn">Search</button></form>
${q ? `<p class="results-count">${found.length} results</p><div class="grid search-results">${found.map(card).join('')}</div>` : ''}`,
        ),
      );
    }
    if (path === '/' || path === '/collections/all') {
      const visible = PRODUCTS.filter(
        (p) => p.handle !== 'broken-layout' || path === '/collections/all',
      );
      return send(
        200,
        layout(
          path === '/' ? 'Fixture Shop' : 'All products',
          path === '/' ? 'index' : 'collection',
          `<div class="grid">${visible.map(card).join('')}</div>`,
        ),
      );
    }
    const product = PRODUCTS.find((p) => path === `/products/${p.handle}`);
    if (product) {
      return send(200, productPage(product));
    }
    if (path === '/pages/about' || path === '/policies/refund-policy') {
      return send(
        200,
        layout(
          path.includes('about') ? 'About us' : 'Refund policy',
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
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://${options.publicHost ?? `127.0.0.1:${port}`}`,
    port,
    carts,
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

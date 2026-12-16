import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';

/**
 * A tiny Shopify-like storefront for tests: analytics metadata, robots.txt, a sitemap index with a
 * gzipped child, redirect chains/loops, 404s, a large page, an optional storefront password.
 */
export interface FixtureStore {
  origin: string;
  port: number;
  requests: {
    method: string;
    path: string;
    userAgent: string | undefined;
    /** `Origin`: browsers send it with every form POST, our crawler doesn't. */
    origin: string | undefined;
  }[];
  close(): Promise<void>;
}

interface FixtureOptions {
  password?: string;
  /** Paths that take a request and never answer it. */
  silent?: readonly string[];
  /** Paths answered with this status instead, as `/path` or `POST /path`. */
  answers?: Readonly<Record<string, number>>;
  /** Every request is answered 429 (a store throttling us). */
  rateLimited?: boolean;
  /** Hostname used inside generated absolute URLs (defaults to 127.0.0.1:port). */
  publicHost?: string;
  /** Port to listen on (default: random free port). */
  port?: number;
}

function page(title: string, pageType: string, body: string, resourceId?: number): string {
  const meta = JSON.stringify({
    page: { pageType, ...(resourceId ? { resourceType: pageType, resourceId } : {}) },
  });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${title}</title><meta name="description" content="${title} description">
<link rel="canonical" href="/canonical-of-${pageType}">
<script>window.ShopifyAnalytics = window.ShopifyAnalytics || {}; var meta = ${meta};
Shopify.shop = "fixture-store.myshopify.com";</script>
<script src="https://cdn.shopify.com/s/files/theme.js" defer></script>
</head><body class="template-${pageType}"><header><nav><a href="/">Home</a></nav></header>
<main><h1>${title}</h1>${body}</main>
<footer><a href="/pages/about">About us</a></footer></body></html>`;
}

const PRODUCT_IDS: Record<string, number> = { alpha: 101, beta: 102, gamma: 103, orphan: 104 };

export async function startFixtureStore(options: FixtureOptions = {}): Promise<FixtureStore> {
  const requests: FixtureStore['requests'] = [];
  let origin = '';
  const url = (path: string) => `${origin}${path}`;

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    requests.push({
      method: req.method ?? 'GET',
      path,
      userAgent: req.headers['user-agent'],
      origin: req.headers.origin,
    });
    const send = (
      status: number,
      body: string | Buffer,
      type = 'text/html; charset=utf-8',
      headers: Record<string, string> = {},
    ) => {
      res.writeHead(status, { 'content-type': type, ...headers });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const redirect = (status: number, location: string) => {
      res.writeHead(status, { location });
      res.end();
    };

    if (options.silent?.includes(path)) {
      return;
    }
    const status = options.answers?.[`${req.method} ${path}`] ?? options.answers?.[path];
    if (status !== undefined) {
      send(status, `HTTP ${status}`, 'text/plain');
      return;
    }
    if (options.rateLimited) {
      send(429, 'Too Many Requests', 'text/plain', { 'retry-after': '1' });
      return;
    }
    if (options.password) {
      const unlocked = (req.headers.cookie ?? '').includes('storefront_digest=ok');
      if (path === '/password' && req.method === 'POST') {
        let data = '';
        req.on('data', (chunk: Buffer) => {
          data += chunk.toString();
        });
        req.on('end', () => {
          const ok = new URLSearchParams(data).get('password') === options.password;
          res.writeHead(302, {
            location: ok ? '/' : '/password',
            ...(ok ? { 'set-cookie': 'storefront_digest=ok; path=/; HttpOnly' } : {}),
          });
          res.end();
        });
        return;
      }
      if (path === '/password') {
        send(
          200,
          '<html><body class="template-password"><form method="post" action="/password"><input type="hidden" name="form_type" value="storefront_password"><input name="password"></form></body></html>',
        );
        return;
      }
      if (!unlocked && path !== '/robots.txt') {
        redirect(302, '/password');
        return;
      }
    }

    switch (path) {
      case '/robots.txt':
        send(
          200,
          `User-agent: *\nDisallow: /cart\nDisallow: /private\nSitemap: ${url('/sitemap.xml')}\n`,
          'text/plain',
        );
        return;
      case '/sitemap.xml':
        send(
          200,
          `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<sitemap><loc>${url('/sitemap_products_1.xml')}</loc></sitemap>
<sitemap><loc>${url('/sitemap_blogs_1.xml.gz')}</loc></sitemap>
<sitemap><loc>https://elsewhere.example/sitemap.xml</loc></sitemap>
</sitemapindex>`,
          'application/xml',
        );
        return;
      case '/sitemap_products_1.xml':
        send(
          200,
          `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${url('/products/alpha')}</loc><lastmod>2026-11-01</lastmod></url>
<url><loc>${url('/products/beta')}</loc></url>
<url><loc>${url('/products/orphan')}</loc></url>
</urlset>`,
          'application/xml',
        );
        return;
      case '/sitemap_blogs_1.xml.gz':
        send(
          200,
          gzipSync(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${url('/blogs/news/hello')}</loc></url></urlset>`),
          'application/gzip',
        );
        return;
      case '/':
        send(
          200,
          page(
            'Home',
            'home',
            `
<a href="/collections/all">Shop all</a>
<a href="/collections/all?utm_source=newsletter">Shop all (tracked)</a>
<a href="/products/alpha">Alpha</a><a href="/products/alpha?variant=123">Alpha blue</a>
<a href="/blogs/news">News</a><a href="/cart">Cart</a><a href="/private/secret">Secret</a>
<a href="/old-path">Old link</a><a href="/missing">Broken</a><a href="/loop-a">Loop</a>
<a href="https://external.example/page" rel="nofollow noopener">External</a>
<a href="mailto:hi@example.com">Mail</a><a href="#top">Top</a><a href="javascript:void(0)">JS</a>
<img src="/cdn/shop/files/hero.jpg" alt="Hero"><img src="/cdn/shop/files/badge.png">
<script type="application/ld+json">{"@type":"Organization","name":"Fixture"}</script>
<script type="application/ld+json">{ broken json </script>`,
          ),
        );
        return;
      case '/collections/all':
        send(
          200,
          page(
            'All products',
            'collection',
            `
<a href="/products/alpha">Alpha</a><a href="/products/beta">Beta</a>
<a href="/collections/all/products/gamma">Gamma</a>`,
            900,
          ),
        );
        return;
      case '/blogs/news':
        send(200, page('News', 'blog', '<a href="/blogs/news/hello">Hello world</a>'));
        return;
      case '/blogs/news/hello':
        send(
          200,
          page(
            'Hello world',
            'article',
            '<p>One two three four five.</p><a href="/deep/1">Deep</a>',
          ),
        );
        return;
      case '/pages/about':
        send(200, page('About', 'page', '<p>About the store.</p>'));
        return;
      case '/old-path':
        redirect(301, '/older');
        return;
      case '/older':
        redirect(302, '/products/alpha');
        return;
      case '/loop-a':
        redirect(301, '/loop-b');
        return;
      case '/loop-b':
        redirect(301, '/loop-a');
        return;
      case '/missing':
        send(404, page('Not found', '404', '<p>Missing</p>'));
        return;
      case '/big':
        send(200, `<html><body>${'x'.repeat(6 * 1024 * 1024)}</body></html>`);
        return;
      case '/gzip':
        send(
          200,
          gzipSync('<html><head><title>Zipped</title></head><body>ok</body></html>'),
          'text/html',
          {
            'content-encoding': 'gzip',
          },
        );
        return;
      case '/head-not-allowed':
        if (req.method === 'HEAD') {
          send(405, '');
        } else {
          send(200, 'ok', 'text/plain');
        }
        return;
      case '/to-private-ip':
        redirect(302, 'http://169.254.169.254/latest/meta-data/');
        return;
      case '/to-internal-host':
        redirect(302, 'http://internal.corp.example/admin');
        return;
      case '/set-cookie':
        send(200, 'ok', 'text/plain', { 'set-cookie': 'session=abc; Path=/' });
        return;
      case '/echo-cookie':
        send(200, req.headers.cookie ?? '', 'text/plain');
        return;
      default: {
        const product = /^\/(?:collections\/[^/]+\/)?products\/([^/]+)$/.exec(path)?.[1];
        if (product && PRODUCT_IDS[product]) {
          send(
            200,
            page(`Product ${product}`, 'product', '<p>Great product.</p>', PRODUCT_IDS[product]),
          );
          return;
        }
        const deep = /^\/deep\/(\d+)$/.exec(path)?.[1];
        if (deep) {
          const next = Number(deep) + 1;
          send(200, page(`Deep ${deep}`, 'page', `<a href="/deep/${next}">Deeper</a>`));
          return;
        }
        send(404, page('Not found', '404', ''));
      }
    }
  };

  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  origin = `http://${options.publicHost ?? `127.0.0.1:${port}`}`;
  return {
    origin,
    port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

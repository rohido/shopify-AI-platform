import { describe, expect, it } from 'vitest';
import {
  type AuditPage,
  type CrawlAuditInput,
  firstPartyScripts,
  inlineSourceMap,
  sourceMapFiles,
  sourceMapReference,
} from '../src/index.js';

const ORIGIN = 'https://demo-store.com';
const script = (url: string, thirdParty = false) => ({ url, type: 'SCRIPT' as const, thirdParty });

function input(resources: AuditPage['resources'][]): CrawlAuditInput {
  return {
    origin: ORIGIN,
    siteHosts: ['demo-store.com', 'www.demo-store.com'],
    platformHosted: 'SHOPIFY',
    crawlComplete: true,
    robots: null,
    sitemaps: [],
    pages: resources.map(
      (list, index) => ({ url: `${ORIGIN}/p${index}`, resources: list }) as unknown as AuditPage,
    ),
    transport: null,
    secrets: [],
    now: '2026-12-14T00:00:00.000Z',
  };
}

describe('firstPartyScripts', () => {
  it('keeps the site’s own scripts once, without the platform’s or anyone else’s', () => {
    const theme = `${ORIGIN}/cdn/shop/t/9/assets/global.js?v=12`;
    const scripts = firstPartyScripts(
      input([
        [
          script(theme),
          script(`${ORIGIN}/cdn/shopifycloud/perf-kit/kit.js`),
          script('https://apps.example.net/widget.js', true),
          { url: `${ORIGIN}/cdn/shop/files/logo.png`, type: 'IMAGE', thirdParty: false },
        ],
        [
          script(theme),
          script('https://www.demo-store.com/assets/app.js'),
          script('data:text/javascript,1'),
        ],
      ]),
      (url) => url.pathname.startsWith('/cdn/shopifycloud/'),
    );
    expect(scripts).toEqual([theme, 'https://www.demo-store.com/assets/app.js']);
  });
});

describe('source maps', () => {
  it('finds a script’s map in its header or its last comment', () => {
    expect(sourceMapReference('var a=1;', { sourcemap: 'app.js.map' })).toBe('app.js.map');
    expect(sourceMapReference('var a=1;', { 'x-sourcemap': '/maps/app.map' })).toBe(
      '/maps/app.map',
    );
    expect(sourceMapReference('var a=1;\n//# sourceMappingURL=app.js.map\n', {})).toBe(
      'app.js.map',
    );
    expect(sourceMapReference('a();/*# sourceMappingURL=app.css.map */', {})).toBe('app.css.map');
    expect(sourceMapReference('var a=1;', {})).toBeNull();
    expect(sourceMapReference('var s="sourceMappingURL=x";', {})).toBeNull();
  });

  it('reads a map inlined as a data URL', () => {
    const json = JSON.stringify({ version: 3, sources: ['a.ts'] });
    expect(
      inlineSourceMap(
        `data:application/json;charset=utf-8;base64,${Buffer.from(json).toString('base64')}`,
      ),
    ).toBe(json);
    expect(inlineSourceMap(`data:application/json,${encodeURIComponent(json)}`)).toBe(json);
    expect(inlineSourceMap('app.js.map')).toBeNull();
  });

  it('counts the original files a map lists and keeps the ones it carries in full', () => {
    expect(
      sourceMapFiles(
        JSON.stringify({
          version: 3,
          sources: ['src/a.ts', 'src/b.ts', null],
          sourcesContent: ['const a = 1;', null, 'lost'],
        }),
      ),
    ).toEqual({ files: 3, contents: [{ file: 'src/a.ts', content: 'const a = 1;' }] });
    expect(sourceMapFiles(JSON.stringify({ version: 3, sources: ['a.ts'] }))).toEqual({
      files: 1,
      contents: [],
    });
    expect(sourceMapFiles('<!doctype html><title>Not found</title>')).toBeNull();
    expect(sourceMapFiles(JSON.stringify({ hello: 'world' }))).toBeNull();
  });
});

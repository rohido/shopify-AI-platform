import { describe, expect, it } from 'vitest';
import { indexability, type PageState, seoChanges } from '../src/index.js';
import { ORIGIN } from './builders.js';

const url = (path: string) => new URL(path, ORIGIN).href;

function state(path: string, overrides: Partial<PageState> = {}): PageState {
  return {
    url: url(path),
    status: 200,
    title: `Title of ${path}`,
    description: `Description of ${path}`,
    robots: null,
    canonical: url(path),
    redirectsTo: null,
    ...overrides,
  };
}

describe('SEO changes between audits (P7-05)', () => {
  it('explain indexability in words', () => {
    expect(indexability(state('/a'))).toBe('indexable');
    expect(indexability(state('/a', { robots: 'noindex, follow' }))).toBe('noindex');
    expect(indexability(state('/a', { canonical: url('/b') }))).toBe('canonical points to /b');
    expect(indexability(state('/a', { status: 301, redirectsTo: url('/c') }))).toBe(
      'redirects to /c',
    );
    expect(indexability(state('/a', { status: 404 }))).toBe('HTTP 404');
    expect(indexability(state('/a', { status: null }))).toBeNull();
  });

  it('report errors, indexability and content changes per URL', () => {
    const before = [
      state('/broken'),
      state('/back', { status: 500 }),
      state('/hidden'),
      state('/moved'),
      state('/retitled'),
      state('/recanonical'),
      state('/unchanged'),
      state('/reopened', { robots: 'noindex' }),
      state('/gone'),
    ];
    const after = [
      state('/broken', { status: 404 }),
      state('/back'),
      state('/hidden', { robots: 'noindex' }),
      state('/moved', { status: 301, redirectsTo: url('/new-home') }),
      state('/retitled', { title: '  Brand   new title ', description: null }),
      state('/recanonical', { canonical: url('/elsewhere') }),
      state('/unchanged'),
      state('/reopened'),
      state('/fresh'),
    ];
    const changes = seoChanges(before, after, { bothCrawlsComplete: true });
    expect(changes.statusesKnown).toBe(true);
    expect(changes.newErrors).toEqual([
      { url: url('/broken'), before: 'HTTP 200', after: 'HTTP 404' },
    ]);
    expect(changes.recovered).toEqual([
      { url: url('/back'), before: 'HTTP 500', after: 'HTTP 200' },
    ]);
    expect(changes.lostIndexability).toEqual([
      { url: url('/broken'), before: 'indexable', after: 'HTTP 404' },
      { url: url('/hidden'), before: 'indexable', after: 'noindex' },
      { url: url('/moved'), before: 'indexable', after: 'redirects to /new-home' },
      { url: url('/recanonical'), before: 'indexable', after: 'canonical points to /elsewhere' },
    ]);
    expect(changes.gainedIndexability).toEqual([
      { url: url('/back'), before: 'HTTP 500', after: 'indexable' },
      { url: url('/reopened'), before: 'noindex', after: 'indexable' },
    ]);
    expect(changes.titleChanges).toEqual([
      { url: url('/retitled'), before: 'Title of /retitled', after: 'Brand new title' },
    ]);
    expect(changes.descriptionChanges).toEqual([
      { url: url('/retitled'), before: 'Description of /retitled', after: null },
    ]);
    expect(changes.canonicalChanges).toEqual([
      { url: url('/recanonical'), before: url('/recanonical'), after: url('/elsewhere') },
    ]);
    expect(changes.newPages).toEqual([url('/fresh')]);
    expect(changes.missingPages).toEqual([url('/gone')]);
    expect(changes.totals).toMatchObject({
      newErrors: 1,
      lostIndexability: 4,
      newPages: 1,
      missingPages: 1,
    });
  });

  it('only call pages missing when both crawls covered the site, and skip unknown statuses', () => {
    const capped = seoChanges([state('/gone')], [state('/other')], { bothCrawlsComplete: false });
    expect(capped).toMatchObject({
      missingPages: [],
      missingPagesJudged: false,
      newPages: [url('/other')],
    });

    // Snapshots from before statuses were recorded: no error or indexability verdicts, titles still compare.
    const old = seoChanges([state('/a', { status: null })], [state('/a', { title: 'New' })], {
      bothCrawlsComplete: true,
    });
    expect(old).toMatchObject({
      statusesKnown: false,
      newErrors: [],
      lostIndexability: [],
      titleChanges: [],
    });
  });
});

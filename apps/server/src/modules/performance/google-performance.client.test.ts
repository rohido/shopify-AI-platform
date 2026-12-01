import { describe, expect, it } from 'vitest';
import { pagespeedResponse } from '../../../test/helpers/google-performance.js';
import { parseCrux, parsePagespeed } from './google-performance.client.js';

describe('Google performance responses (P7-04)', () => {
  it('reads lab metrics and the opportunities that did not pass', () => {
    const run = parsePagespeed(pagespeedResponse());
    expect(run.lab).toEqual({
      score: 47,
      lcpMs: 5200.4,
      cls: 0.04,
      tbtMs: 690.5,
      fcpMs: 2100,
      speedIndexMs: 4300,
      ttfbMs: 420,
      lighthouseVersion: '13.6.0',
    });
    expect(run.opportunities).toEqual([
      {
        id: 'render-blocking-insight',
        title: 'Render blocking requests',
        displayValue: 'Est savings of 850 ms',
        savings: { FCP: 850 },
        bytes: null,
      },
      {
        id: 'unused-javascript',
        title: 'Reduce unused JavaScript',
        displayValue: 'Est savings of 192 KiB',
        savings: { LCP: 300 },
        bytes: 196_608,
      },
    ]);
  });

  it('turns a Lighthouse runtime error into a failure', () => {
    expect(() => parsePagespeed(pagespeedResponse({ error: 'FAILED_DOCUMENT_REQUEST' }))).toThrow(
      'Lighthouse could not load the page: FAILED_DOCUMENT_REQUEST',
    );
  });

  it('reads CrUX p75 values, including CLS sent as a string', () => {
    expect(
      parseCrux({
        record: {
          key: { url: 'https://shop.example.com/', formFactor: 'PHONE' },
          metrics: {
            largest_contentful_paint: { histogram: [], percentiles: { p75: 4600 } },
            interaction_to_next_paint: { histogram: [], percentiles: { p75: 260 } },
            cumulative_layout_shift: { histogram: [], percentiles: { p75: '0.31' } },
          },
          collectionPeriod: {
            firstDate: { year: 2026, month: 11, day: 1 },
            lastDate: { year: 2026, month: 11, day: 28 },
          },
        },
      }),
    ).toEqual({
      lcpMs: 4600,
      inpMs: 260,
      cls: 0.31,
      fcpMs: null,
      ttfbMs: null,
      period: '2026-11-01 – 2026-11-28',
    });
  });
});

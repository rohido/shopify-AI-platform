import { CATALOG_KINDS, type StorefrontFacts } from '@qa/core';
import { analyse } from './analysis.js';
import { browsable } from './rules.js';
import type { StorefrontAuditInput } from './types.js';

/** Click-depth buckets: 1, 2, 3, 4, 5 or more clicks from the home page. */
const DEPTH_BUCKETS = 5;

/** Reconciliation summary for the dashboard (P8-01), from the same pass the rules use. */
export function storefrontFacts(input: StorefrontAuditInput): StorefrontFacts {
  const analysis = analyse(input);
  const live = [...analysis.live.values()];
  const served = [...analysis.served.values()];
  const linked = [...analysis.hiddenLinks.values()];
  return {
    kind: 'STOREFRONT',
    crawlComplete: input.crawlComplete,
    records: CATALOG_KINDS.map((kind) => {
      const ofKind = input.records.filter((record) => record.kind === kind);
      const crawled = live.filter(({ record }) => record.kind === kind);
      return {
        kind,
        live: ofKind.filter((record) => record.hiddenBecause === null).length,
        hidden: ofKind.filter((record) => record.hiddenBecause !== null).length,
        liveCrawled: crawled.length,
        liveFailing: crawled.filter(({ urls }) => urls.some((url) => url.problem !== null)).length,
        hiddenOpened: served.filter(
          ({ record }) => record.kind === kind && record.hiddenBecause !== null,
        ).length,
        hiddenLinked: linked.filter(({ record }) => record.kind === kind).length,
        // Only a complete crawl can tell that no page links somewhere.
        orphans: input.crawlComplete
          ? ofKind.filter(
              (record) =>
                browsable(record) && (analysis.links.inbound.get(record.externalId) ?? 0) === 0,
            ).length
          : 0,
      };
    }),
    linking: {
      clickDepth: (['PRODUCT', 'COLLECTION'] as const).map((kind) => {
        const counts = Array.from({ length: DEPTH_BUCKETS }, () => 0);
        let unreachable = 0;
        for (const record of input.records) {
          if (record.kind !== kind || !browsable(record)) {
            continue;
          }
          const clicks = analysis.links.clicks.get(record.externalId) ?? null;
          if (clicks !== null && clicks > 0) {
            const bucket = Math.min(clicks, DEPTH_BUCKETS) - 1;
            counts[bucket] = (counts[bucket] ?? 0) + 1;
          } else if (clicks === null && (analysis.links.inbound.get(record.externalId) ?? 0) > 0) {
            unreachable += 1;
          }
        }
        return { kind, counts, unreachable };
      }),
      hubs: analysis.links.hubs,
      notInNavigation:
        input.menus.length > 0
          ? input.records.filter(
              (record) =>
                record.kind === 'COLLECTION' &&
                browsable(record) &&
                (record.liveProducts ?? 0) > 0 &&
                !analysis.links.inNavigation.has(record.externalId),
            ).length
          : null,
    },
    menus: input.menus.map((menu) => {
      const items = analysis.menu.filter((verdict) => verdict.entry.menu === menu);
      return {
        handle: menu.handle,
        title: menu.title,
        items: items.length,
        problems: items.filter(
          (verdict) => verdict.problem !== null || (verdict.status ?? 0) >= 400,
        ).length,
      };
    }),
  };
}

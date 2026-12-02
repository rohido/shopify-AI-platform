import { CATALOG_KINDS, type StorefrontFacts } from '@qa/core';
import { analyse } from './analysis.js';
import type { StorefrontAuditInput } from './types.js';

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
      };
    }),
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

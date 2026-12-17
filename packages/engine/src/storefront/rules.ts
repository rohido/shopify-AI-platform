import type { CatalogKind, EvidenceItem, FindingType, Severity } from '@qa/core';
import { evidenceList } from '@qa/core';
import { z } from 'zod';
import { pathOf } from '../rules/helpers.js';
import type { Finding, Rule } from '../types.js';
import { defineRule } from '../types.js';
import { analyse, KIND_LABEL, type MenuVerdict } from './analysis.js';
import type { CatalogRecord, StorefrontAuditInput } from './types.js';

/**
 * Storefront ↔ store admin reconciliation (P8-01): only what needs both sides — a crawl and the
 * admin records of the same audit. Admin-only checks (empty or unpublished collections, articles
 * linking to hidden products) live in the Content rules; structured-data prices and stock are
 * cross-checked by the SEO rules (P7-01).
 */

const storefront = { module: 'CONTENT', category: 'CONTENT' } as const;

function recordEvidence(input: StorefrontAuditInput, record: CatalogRecord): EvidenceItem {
  return {
    kind: 'record',
    label: `${KIND_LABEL[record.kind]} in the store admin`,
    source: input.source,
    externalId: record.externalId,
    adminUrl: record.adminUrl,
    fields: [
      { name: 'Title', value: record.title },
      { name: 'Handle', value: record.handle },
      { name: 'Online store', value: record.hiddenBecause ?? 'Live' },
    ],
  };
}

const describe = (record: CatalogRecord) => `${KIND_LABEL[record.kind]} “${record.title}”`;

export const liveUnreachable = defineRule<StorefrontAuditInput>({
  ...storefront,
  id: 'content.storefront.live_unreachable',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'PAGE',
  title: 'Live item doesn’t open on the storefront',
  description:
    'The store admin says this product, collection, page or article is live on the online store, but its storefront URL answered with an error or sent shoppers somewhere else.',
  recommendation:
    'Open the URL and the record’s admin page side by side. If you sell in several markets, check the record is included in the market this domain serves; otherwise check apps or URL redirects that intercept it.',
  evaluate(input) {
    const { live } = analyse(input);
    const findings: Finding[] = [];
    for (const { record, urls } of live.values()) {
      const failing = urls.filter((entry) => entry.problem !== null);
      const first = failing[0];
      if (!first) {
        continue;
      }
      findings.push({
        entityKey: record.externalId,
        pageUrl: first.url,
        detail: `${describe(record)}: ${first.problem}`,
        evidence: [
          {
            kind: 'table',
            label: 'Storefront',
            columns: ['URL', 'Result'],
            rows: failing.map((entry) => [pathOf(entry.url), entry.problem ?? '']),
          },
          recordEvidence(input, record),
        ],
      });
    }
    return { applicable: live.size, checked: [...live.keys()], findings };
  },
});

export const hiddenReachable = defineRule<StorefrontAuditInput>({
  ...storefront,
  id: 'content.storefront.hidden_reachable',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'PAGE',
  title: 'Hidden item still opens on the storefront',
  description:
    'The store admin says this record is a draft, archived or not published on the online store, yet the storefront served its page to a shopper. It may be cached, or the admin status isn’t what the team expects.',
  recommendation:
    'Decide whether it should be live: publish it properly, or check caching, apps and themes that render it anyway.',
  evaluate(input) {
    const { served, hiddenSeen } = analyse(input);
    const findings = [...served.values()]
      .filter(({ record }) => record.hiddenBecause !== null)
      .map(
        ({ record, urls }): Finding => ({
          entityKey: record.externalId,
          pageUrl: urls[0] ?? null,
          detail: `${describe(record)}: ${record.hiddenBecause}`,
          evidence: [evidenceList('Opened at', urls), recordEvidence(input, record)],
        }),
      );
    // Every record the storefront served was judged: one published since (or whose admin data
    // was wrong) counts as fixed.
    return {
      applicable: hiddenSeen.size,
      checked: input.crawlComplete
        ? input.records.map((record) => record.externalId)
        : [...served.keys()],
      findings,
    };
  },
});

export const linksToHidden = defineRule<StorefrontAuditInput>({
  ...storefront,
  id: 'content.storefront.links_to_hidden',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  scope: 'LINK',
  title: 'Storefront links to hidden items',
  description:
    'Pages link to products, collections, pages or articles that are drafts, archived or unpublished, so shoppers who follow them hit an error page.',
  recommendation:
    'Remove or replace the links (theme sections, rich text, product descriptions), or publish the record again if it should be live.',
  evaluate(input) {
    const { hiddenLinks } = analyse(input);
    const findings = [...hiddenLinks.values()].map(
      ({ record, sources }): Finding => ({
        entityKey: record.externalId,
        pageUrl: sources[0]?.url ?? null,
        detail: `${describe(record)} (${record.hiddenBecause}) is linked from ${sources.length} page${sources.length === 1 ? '' : 's'}`,
        evidence: [
          evidenceList(
            'Linked from',
            sources.map(({ url, text }) => (text ? `${pathOf(url)} — “${text}”` : pathOf(url))),
          ),
          recordEvidence(input, record),
        ],
      }),
    );
    const hidden = input.records.filter((record) => record.hiddenBecause !== null);
    return {
      applicable: input.pages.length > 0 ? hidden.length : 0,
      // Without a complete crawl, a link that went away may just not have been crawled.
      checked: input.crawlComplete ? hidden.map((record) => record.externalId) : [],
      findings,
    };
  },
});

export const collectionShowsNothing = defineRule<StorefrontAuditInput>({
  ...storefront,
  id: 'content.storefront.collection_shows_nothing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'COLLECTION',
  confidence: 0.7,
  title: 'Collection page lists no products',
  description:
    'The store admin has products in this collection that shoppers can buy, but its storefront page links to none of them — often a broken collection template, a filter app, or a section that no longer renders the grid.',
  recommendation:
    'Open the collection page and check the product grid section, filters and the collection template assigned to it.',
  evaluate(input) {
    const { emptyGrids, gridsChecked } = analyse(input);
    const findings = emptyGrids.map(
      ({ record, url }): Finding => ({
        entityKey: record.externalId,
        pageUrl: url,
        detail: `${describe(record)}: ${record.purchasableProducts} purchasable product${record.purchasableProducts === 1 ? '' : 's'} in the admin, none on the page`,
        evidence: [{ kind: 'url', label: 'Collection page', url }, recordEvidence(input, record)],
      }),
    );
    return { applicable: gridsChecked.size, checked: [...gridsChecked], findings };
  },
});

function menuEvidence(input: StorefrontAuditInput, verdict: MenuVerdict): EvidenceItem[] {
  const { entry, target } = verdict;
  return [
    {
      kind: 'table',
      label: 'Menu item',
      columns: ['Menu', 'Item', 'Links to'],
      rows: [[entry.menu.title, entry.path, entry.item.url ?? '—']],
    },
    ...(target ? [recordEvidence(input, target)] : []),
  ];
}

const menuKey = (verdict: MenuVerdict) => verdict.entry.item.externalId;

export const menuHiddenTarget = defineRule<StorefrontAuditInput>({
  ...storefront,
  id: 'content.navigation.hidden_target',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'LINK',
  title: 'Menu links to a hidden, deleted or empty item',
  description:
    'A navigation menu item points to a record shoppers can’t use: a draft, archived or unpublished product, collection, page or article, one that no longer exists, or a collection with no live products. Menus appear on every page, so every visitor can hit it.',
  recommendation:
    'Edit the menu (Online Store › Navigation): point the item at a live record, or remove it.',
  evaluate(input) {
    const judged = analyse(input).menu.filter((verdict) => verdict.targetJudged);
    const findings = judged.flatMap((verdict): Finding[] =>
      verdict.problem
        ? [
            {
              entityKey: menuKey(verdict),
              pageUrl: verdict.entry.storeUrl,
              severity: verdict.problem.severity,
              findingType: verdict.problem.findingType,
              detail: `${verdict.entry.menu.title} › ${verdict.entry.path}: ${verdict.problem.text}`,
              evidence: menuEvidence(input, verdict),
            },
          ]
        : [],
    );
    return { applicable: judged.length, checked: judged.map(menuKey), findings };
  },
});

export const menuBrokenLink = defineRule<StorefrontAuditInput>({
  ...storefront,
  id: 'content.navigation.broken_link',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'LINK',
  title: 'Menu link leads to an error page',
  description:
    'A navigation menu item’s store URL answered with an error in this audit’s crawl. Menus appear on every page, so every visitor can hit it.',
  recommendation:
    'Fix the item’s URL in Online Store › Navigation, create the missing page, or remove the item.',
  evaluate(input) {
    // Items whose target is hidden or gone are already reported, with the reason.
    const crawled = analyse(input).menu.filter(
      (verdict) => verdict.status !== null && verdict.problem === null,
    );
    const findings = crawled.flatMap((verdict): Finding[] =>
      verdict.status !== null && verdict.status >= 400
        ? [
            {
              entityKey: menuKey(verdict),
              pageUrl: verdict.entry.storeUrl,
              detail: `${verdict.entry.menu.title} › ${verdict.entry.path}: HTTP ${verdict.status}`,
              evidence: menuEvidence(input, verdict),
            },
          ]
        : [],
    );
    return { applicable: crawled.length, checked: crawled.map(menuKey), findings };
  },
});

// ---------- internal link graph (P8-03) ----------

const PLURAL: Record<CatalogKind, string> = {
  PRODUCT: 'products',
  COLLECTION: 'collections',
  PAGE: 'pages',
  ARTICLE: 'articles',
};

/** Unlinked products and collections cost sales; unlinked pages and articles are a nudge. */
const ORPHAN_WEIGHT: Record<CatalogKind, { severity: Severity; findingType: FindingType }> = {
  PRODUCT: { severity: 'MEDIUM', findingType: 'WARNING' },
  COLLECTION: { severity: 'MEDIUM', findingType: 'WARNING' },
  PAGE: { severity: 'LOW', findingType: 'RECOMMENDATION' },
  ARTICLE: { severity: 'LOW', findingType: 'RECOMMENDATION' },
};

/** Where a record lives on the storefront. */
export function recordPath(record: CatalogRecord): string {
  switch (record.kind) {
    case 'PRODUCT':
      return `/products/${record.handle}`;
    case 'COLLECTION':
      return `/collections/${record.handle}`;
    case 'PAGE':
      return `/pages/${record.handle}`;
    default:
      return `/blogs/${record.blogHandle ?? ''}/${record.handle}`;
  }
}

/** Live records meant to be found by browsing (some are kept out on purpose: see `listed`). */
export const browsable = (record: CatalogRecord): boolean =>
  record.hiddenBecause === null && record.listed;

const KINDS: readonly CatalogKind[] = ['PRODUCT', 'COLLECTION', 'PAGE', 'ARTICLE'];
const groupKey = (prefix: string, kind: CatalogKind) => `${prefix}:${kind.toLowerCase()}`;
const named = (record: CatalogRecord) => `${record.title} — ${recordPath(record)}`;

export const orphanRecords = defineRule<StorefrontAuditInput>({
  ...storefront,
  id: 'content.linking.orphan',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'GROUP',
  title: 'Live items no page links to',
  description:
    'No page of the storefront links to these live records, so shoppers and search engines only reach them through search or the sitemap.',
  recommendation:
    'Link them from relevant collections, menus or articles — or unpublish what nobody should find.',
  evaluate(input) {
    // Only a complete crawl can tell that no page links somewhere.
    if (!input.crawlComplete || input.pages.length === 0) {
      return { applicable: 0, findings: [] };
    }
    const { links } = analyse(input);
    const findings = KINDS.flatMap((kind): Finding[] => {
      const orphans = input.records.filter(
        (record) =>
          record.kind === kind &&
          browsable(record) &&
          (links.inbound.get(record.externalId) ?? 0) === 0,
      );
      return orphans.length > 0
        ? [
            {
              entityKey: groupKey('orphans', kind),
              ...ORPHAN_WEIGHT[kind],
              detail: `${orphans.length} live ${orphans.length === 1 ? KIND_LABEL[kind].toLowerCase() : PLURAL[kind]} with no links from other pages`,
              evidence: [evidenceList(`Live ${PLURAL[kind]} no page links to`, orphans.map(named))],
            },
          ]
        : [];
    });
    return {
      applicable: KINDS.length,
      checked: KINDS.map((kind) => groupKey('orphans', kind)),
      findings,
    };
  },
});

/** Clicks from the home page beyond which a record counts as deep; projects can tune it. */
export const deepRecordsOptions = z.object({
  maxClicks: z.number().int().min(1).max(10).default(3),
});

export const deepRecords = defineRule<StorefrontAuditInput, { maxClicks: number }>({
  ...storefront,
  id: 'content.linking.deep',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'GROUP',
  title: 'Products or collections buried deep in the site',
  description:
    'These live products and collections take more clicks from the home page than shoppers usually make, or can’t be reached by clicking at all. Search engines also visit deep pages less often.',
  recommendation:
    'Link them from the home page, a menu or a parent collection so they are only a few clicks away.',
  options: deepRecordsOptions,
  evaluate(input, { maxClicks }) {
    if (!input.crawlComplete || input.pages.length === 0) {
      return { applicable: 0, findings: [] };
    }
    const { links } = analyse(input);
    const kinds: CatalogKind[] = ['PRODUCT', 'COLLECTION'];
    const findings = kinds.flatMap((kind): Finding[] => {
      // Records nothing links to are the orphan rule's.
      const deep = input.records.flatMap((record) => {
        const clicks = links.clicks.get(record.externalId) ?? null;
        return record.kind === kind &&
          browsable(record) &&
          (links.inbound.get(record.externalId) ?? 0) > 0 &&
          (clicks === null || clicks > maxClicks)
          ? [{ record, clicks }]
          : [];
      });
      return deep.length > 0
        ? [
            {
              entityKey: groupKey('deep', kind),
              detail: `${deep.length} ${deep.length === 1 ? KIND_LABEL[kind].toLowerCase() : PLURAL[kind]} more than ${maxClicks} clicks from the home page`,
              evidence: [
                {
                  kind: 'table',
                  label: `Deep ${PLURAL[kind]}`,
                  columns: [KIND_LABEL[kind], 'Clicks from the home page'],
                  rows: deep
                    .sort((a, b) => (b.clicks ?? Infinity) - (a.clicks ?? Infinity))
                    .slice(0, 50)
                    .map(({ record, clicks }) => [
                      named(record),
                      clicks === null ? 'No path' : String(clicks),
                    ]),
                  ...(deep.length > 50 ? { total: deep.length } : {}),
                },
              ],
            },
          ]
        : [];
    });
    return {
      applicable: kinds.length,
      checked: kinds.map((kind) => groupKey('deep', kind)),
      findings,
    };
  },
});

export const collectionsOffMenu = defineRule<StorefrontAuditInput>({
  ...storefront,
  id: 'content.linking.collection_not_in_menu',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'SITE',
  title: 'Collections that are in no menu',
  description:
    'These live collections have products to sell, but no navigation menu leads to them: shoppers only find them through other pages.',
  recommendation:
    'Add the important ones to a menu (Online Store › Navigation); collections that only feed page sections can stay out.',
  evaluate(input) {
    if (input.menus.length === 0) {
      return { applicable: 0, findings: [] };
    }
    const { links } = analyse(input);
    const live = input.records.filter(
      (record) =>
        record.kind === 'COLLECTION' && browsable(record) && (record.liveProducts ?? 0) > 0,
    );
    const missing = live.filter((record) => !links.inNavigation.has(record.externalId));
    const key = 'navigation:collections';
    return {
      applicable: live.length > 0 ? 1 : 0,
      checked: live.length > 0 ? [key] : [],
      findings:
        missing.length > 0
          ? [
              {
                entityKey: key,
                detail: `${missing.length} of ${live.length} live collections are in no menu`,
                evidence: [evidenceList('Collections in no menu', missing.map(named))],
              },
            ]
          : [],
    };
  },
});

export const STOREFRONT_RULES: readonly Rule<StorefrontAuditInput>[] = [
  liveUnreachable,
  hiddenReachable,
  linksToHidden,
  collectionShowsNothing,
  menuHiddenTarget,
  menuBrokenLink,
  orphanRecords,
  deepRecords,
  collectionsOffMenu,
];

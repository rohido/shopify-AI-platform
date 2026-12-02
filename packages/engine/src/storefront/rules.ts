import type { EvidenceItem } from '@qa/core';
import { evidenceList } from '@qa/core';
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

/** Hidden records the audit may call fixed: all of them after a complete crawl, else those seen. */
function hiddenChecked(input: StorefrontAuditInput, seen: ReadonlySet<string>): string[] {
  return input.crawlComplete
    ? input.records.filter((record) => record.hiddenBecause).map((record) => record.externalId)
    : [...seen];
}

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
    return { applicable: hiddenSeen.size, checked: hiddenChecked(input, hiddenSeen), findings };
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

export const STOREFRONT_RULES: readonly Rule<StorefrontAuditInput>[] = [
  liveUnreachable,
  hiddenReachable,
  linksToHidden,
  collectionShowsNothing,
  menuHiddenTarget,
  menuBrokenLink,
];

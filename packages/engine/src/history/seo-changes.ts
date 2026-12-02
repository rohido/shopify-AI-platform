import type { SeoChange, SeoChangesDto } from '@qa/core';
import { pathOf, sameUrl } from '../rules/helpers.js';

/**
 * Page-level SEO changes between two audits (P7-05), from their page snapshots: pages that started
 * failing or recovered, gained or lost indexability, and changed title, description or canonical.
 */

/** What one audit recorded about a URL (a projection of its snapshot). */
export interface PageState {
  url: string;
  /** null on snapshots captured before statuses were recorded, or when the fetch failed. */
  status: number | null;
  title: string | null;
  description: string | null;
  /** Meta robots and X-Robots-Tag, joined. */
  robots: string | null;
  canonical: string | null;
  /** Where the URL redirected to, when it did. */
  redirectsTo: string | null;
}

/** Each list keeps the first few; `totals` has the full counts. */
const LIST_LIMIT = 50;

const tidy = (value: string | null): string | null => {
  const text = value?.replace(/\s+/g, ' ').trim() ?? '';
  return text === '' ? null : text;
};

/** Why a URL is (not) indexable as itself, in words; null when the audit doesn't say. */
export function indexability(state: PageState): string | null {
  if (state.status === null) {
    return null;
  }
  if (state.status >= 400) {
    return `HTTP ${state.status}`;
  }
  if (state.redirectsTo) {
    return `redirects to ${pathOf(state.redirectsTo)}`;
  }
  if (/noindex/i.test(state.robots ?? '')) {
    return 'noindex';
  }
  if (state.canonical && !sameUrl(state.canonical, state.url)) {
    return `canonical points to ${pathOf(state.canonical)}`;
  }
  return 'indexable';
}

const served = (state: PageState): boolean =>
  state.status !== null && state.status < 300 && state.redirectsTo === null;

export function seoChanges(
  before: readonly PageState[],
  after: readonly PageState[],
  options: { bothCrawlsComplete: boolean },
): SeoChangesDto {
  const previous = new Map(before.map((state) => [state.url, state]));
  const current = new Map(after.map((state) => [state.url, state]));
  const lists = {
    newErrors: [] as SeoChange[],
    recovered: [] as SeoChange[],
    lostIndexability: [] as SeoChange[],
    gainedIndexability: [] as SeoChange[],
    titleChanges: [] as SeoChange[],
    descriptionChanges: [] as SeoChange[],
    canonicalChanges: [] as SeoChange[],
  };
  for (const [url, now] of [...current].sort(([a], [b]) => a.localeCompare(b))) {
    const then = previous.get(url);
    if (!then) {
      continue;
    }
    if (then.status !== null && now.status !== null) {
      if (then.status < 400 && now.status >= 400) {
        lists.newErrors.push({ url, before: `HTTP ${then.status}`, after: `HTTP ${now.status}` });
      } else if (then.status >= 400 && now.status < 400) {
        lists.recovered.push({ url, before: `HTTP ${then.status}`, after: `HTTP ${now.status}` });
      }
    }
    const wasIndexable = indexability(then);
    const isIndexable = indexability(now);
    if (wasIndexable === 'indexable' && isIndexable !== null && isIndexable !== 'indexable') {
      lists.lostIndexability.push({ url, before: wasIndexable, after: isIndexable });
    } else if (
      wasIndexable !== null &&
      wasIndexable !== 'indexable' &&
      isIndexable === 'indexable'
    ) {
      lists.gainedIndexability.push({ url, before: wasIndexable, after: isIndexable });
    }
    if (served(then) && served(now)) {
      const pairs = [
        [lists.titleChanges, tidy(then.title), tidy(now.title)],
        [lists.descriptionChanges, tidy(then.description), tidy(now.description)],
        [lists.canonicalChanges, then.canonical, now.canonical],
      ] as const;
      for (const [list, was, is] of pairs) {
        if (was !== is) {
          list.push({ url, before: was, after: is });
        }
      }
    }
  }
  const newPages = [...current.keys()].filter((url) => !previous.has(url)).sort();
  // Pages only count as gone when both crawls covered the whole site.
  const missingPages = options.bothCrawlsComplete
    ? [...previous.keys()].filter((url) => !current.has(url)).sort()
    : [];
  const statusesKnown =
    before.some((state) => state.status !== null) && after.some((state) => state.status !== null);
  return {
    statusesKnown,
    pages: { before: before.length, after: after.length },
    totals: {
      newErrors: lists.newErrors.length,
      recovered: lists.recovered.length,
      lostIndexability: lists.lostIndexability.length,
      gainedIndexability: lists.gainedIndexability.length,
      titleChanges: lists.titleChanges.length,
      descriptionChanges: lists.descriptionChanges.length,
      canonicalChanges: lists.canonicalChanges.length,
      newPages: newPages.length,
      missingPages: missingPages.length,
    },
    newErrors: lists.newErrors.slice(0, LIST_LIMIT),
    recovered: lists.recovered.slice(0, LIST_LIMIT),
    lostIndexability: lists.lostIndexability.slice(0, LIST_LIMIT),
    gainedIndexability: lists.gainedIndexability.slice(0, LIST_LIMIT),
    titleChanges: lists.titleChanges.slice(0, LIST_LIMIT),
    descriptionChanges: lists.descriptionChanges.slice(0, LIST_LIMIT),
    canonicalChanges: lists.canonicalChanges.slice(0, LIST_LIMIT),
    newPages: newPages.slice(0, LIST_LIMIT),
    missingPages: missingPages.slice(0, LIST_LIMIT),
    missingPagesJudged: options.bothCrawlsComplete,
  };
}

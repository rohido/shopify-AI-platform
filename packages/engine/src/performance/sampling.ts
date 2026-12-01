import type { PageType } from '@qa/core';
import type { CrawledPage } from '../ui/sampling.js';

/** Templates measured for performance, most visited first; one page each (PSI runs are slow). */
const PERFORMANCE_TEMPLATES: readonly PageType[] = ['HOME', 'PRODUCT', 'COLLECTION', 'ARTICLE'];

/**
 * The page per template to send to PageSpeed Insights (P7-04): the shallowest crawled page of
 * each template, so the measured page is the one shoppers reach first.
 */
export function performanceSample(pages: readonly CrawledPage[]): CrawledPage[] {
  return PERFORMANCE_TEMPLATES.flatMap((pageType) => {
    const candidates = pages
      .filter((page) => page.pageType === pageType)
      .sort((a, b) => a.depth - b.depth || a.url.localeCompare(b.url));
    return candidates[0] ? [candidates[0]] : [];
  });
}

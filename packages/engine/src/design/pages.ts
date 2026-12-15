import type { PageType } from '@qa/core';

/** Pages made of what somebody wrote: a design shows one text of many. */
const WRITTEN: ReadonlySet<PageType> = new Set(['PAGE', 'BLOG', 'ARTICLE', 'POLICY']);

export const isWritten = (pageType: PageType): boolean => WRITTEN.has(pageType);

/** Whether what such pages are called and say is the store's content, not the design's. */
export const showsContent = (pageType: PageType): boolean =>
  isWritten(pageType) || pageType === 'PRODUCT' || pageType === 'COLLECTION';

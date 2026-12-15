import { DESIGNED_PAGE_TYPES, type DesignedPageType } from '@qa/core';

/** The database knows more kinds of pages than a design can show. */
export const isDesignedPageType = (type: string): type is DesignedPageType =>
  (DESIGNED_PAGE_TYPES as readonly string[]).includes(type);

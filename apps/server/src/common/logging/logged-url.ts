import { API_PREFIX } from '@qa/core';

/** The next part of these paths opens something to whoever has it. */
const TOKEN_IN_PATH = new RegExp(`^(/${API_PREFIX}/(?:share|invitations)/)[^/?]+`);
/** Shopify's approval comes back with a code in the query. */
const SHOPIFY_APPROVAL = /(\/integrations\/shopify\/callback)\?.*/;

/** A request's address as logs may show it. */
export const loggedUrl = (url: string): string =>
  url.replace(TOKEN_IN_PATH, '$1[redacted]').replace(SHOPIFY_APPROVAL, '$1?[redacted]');

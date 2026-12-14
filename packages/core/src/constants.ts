/**
 * Fixed identifiers shared by the apps and adapters, defined once (no hardcoded copies — see the
 * CLAUDE.md rule). Deployment-dependent values never live here: they come from config/env.
 */

/** Route prefix of the HTTP API; the web app proxies it and builds API links from it. */
export const API_PREFIX = 'api/v1';

/** Shopify's permanent store domain: every store answers on `<handle>.myshopify.com`. */
export const SHOPIFY_STORE_DOMAIN = 'myshopify.com';

/** Figma's web app: design file links point here (www.figma.com and the bare domain alike). */
export const FIGMA_APP_HOST = 'figma.com';

/** Scopes a Figma personal access token needs here, all read-only (D-056). */
export const FIGMA_TOKEN_SCOPES = [
  'current_user:read',
  'file_content:read',
  'file_metadata:read',
] as const;

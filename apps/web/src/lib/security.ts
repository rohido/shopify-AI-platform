import type { SecurityScanLevel, ThirdPartyCategory } from '@qa/core';

/** UI copy for the security scan levels (D-057): what each one allows, and what it needs. */
export const SCAN_LEVEL_INFO: Record<
  SecurityScanLevel,
  { label: string; description: string; needs: string | null }
> = {
  PASSIVE: {
    label: 'Passive',
    description:
      'Only what a visitor’s browser loads: HTTPS, headers, cookies, scripts and secrets in page source.',
    needs: null,
  },
  STANDARD: {
    label: 'Standard',
    description:
      'Also allows read-only requests for the site’s own script bundles, source maps, login pages and a short list of sensitive file paths.',
    needs: 'Needs a verified domain',
  },
  AUTHORIZED_ACTIVE: {
    label: 'Authorized active',
    description:
      'The Standard checks, under a workspace admin’s recorded authorization for this audit.',
    needs: 'Needs a verified domain and an admin’s consent for this audit',
  },
};

/**
 * Levels audits are started at (D-061). No check sends test inputs to a site, so the
 * AUTHORIZED_ACTIVE level adds nothing over STANDARD and only older audits show it.
 */
export const OFFERED_SCAN_LEVELS = [
  'PASSIVE',
  'STANDARD',
] as const satisfies readonly SecurityScanLevel[];

/** What a third-party domain is for, in words (D-060). */
export const CATEGORY_LABELS: Record<ThirdPartyCategory, string> = {
  PLATFORM: 'platform',
  ANALYTICS: 'analytics',
  TAG_MANAGER: 'tag manager',
  ADVERTISING: 'advertising',
  MARKETING: 'marketing',
  REVIEWS: 'reviews',
  SUPPORT: 'support',
  PAYMENTS: 'payments',
  SOCIAL: 'social',
  MEDIA: 'media',
  SECURITY: 'security',
  CDN: 'public CDN',
  FONTS: 'fonts',
  CONSENT: 'consent',
  PERSONALIZATION: 'personalization',
  UNKNOWN: 'unknown',
};

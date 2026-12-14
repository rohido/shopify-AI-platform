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
      'Also allows read-only requests for the site’s own script bundles, source maps and a short list of sensitive file paths.',
    needs: 'Needs a verified domain',
  },
  AUTHORIZED_ACTIVE: {
    label: 'Authorized active',
    description:
      'Also allows harmless test inputs to the site’s own forms and endpoints (inert markers, redirect parameters, CORS). Never destructive.',
    needs: 'Needs a verified domain and an admin’s consent for this audit',
  },
};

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

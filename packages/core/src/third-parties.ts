/** What a third-party domain on a storefront is for (P11-04, D-060). */
export const THIRD_PARTY_CATEGORIES = [
  'PLATFORM',
  'ANALYTICS',
  'TAG_MANAGER',
  'ADVERTISING',
  'MARKETING',
  'REVIEWS',
  'SUPPORT',
  'PAYMENTS',
  'SOCIAL',
  'MEDIA',
  'SECURITY',
  'CDN',
  'FONTS',
  'CONSENT',
  'PERSONALIZATION',
  'UNKNOWN',
] as const;
export type ThirdPartyCategory = (typeof THIRD_PARTY_CATEGORIES)[number];

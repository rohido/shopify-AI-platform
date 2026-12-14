import type { AuditModule } from '@qa/core';

/** UI copy for the five audit modules (PRD §2) and the plan phase that delivers each engine. */
export const MODULE_INFO: Record<
  AuditModule,
  { label: string; description: string; phase: string }
> = {
  SEO: {
    label: 'SEO',
    description: 'Titles, meta, headings, canonicals, sitemaps, redirects, broken links',
    phase: 'Phase 2',
  },
  SECURITY: {
    label: 'Security',
    description: 'HTTPS, security headers, cookies, exposed secrets, third-party scripts',
    phase: 'Phase 2',
  },
  CONTENT: {
    label: 'Content & store data',
    description: 'Products, inventory, tax, collections, blogs, media and internal links',
    phase: 'Phase 4',
  },
  UI: {
    label: 'UI',
    description: 'Responsive layout, image rendering, visual changes, Figma comparison',
    phase: 'Phase 5',
  },
  UX: {
    label: 'UX',
    description: 'Navigation, search, variants, add-to-cart and cart journeys',
    phase: 'Phase 5',
  },
};

export const MODULE_ORDER: AuditModule[] = ['SEO', 'SECURITY', 'CONTENT', 'UI', 'UX'];

const JOB_LABELS: Record<string, string> = {
  discovery: 'Crawl & classify pages',
  'shopify-sync': 'Store data sync',
  'seo-audit': 'SEO checks',
  'performance-audit': 'Performance (Core Web Vitals)',
  'security-audit': 'Security checks',
  'ui-audit': 'UI checks',
  'ux-audit': 'UX journeys',
  'product-audit': 'Product catalogue',
  'inventory-audit': 'Inventory',
  'collection-audit': 'Collections',
  'blog-audit': 'Blogs & articles',
  'media-audit': 'Images & media',
  'content-linking': 'Storefront & linking',
  'ai-content': 'AI content review',
};

export function jobLabel(jobType: string): string {
  return JOB_LABELS[jobType] ?? jobType;
}

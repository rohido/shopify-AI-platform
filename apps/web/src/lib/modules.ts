import { type AuditModule, MODULE_NAMES } from '@qa/core';

/** UI copy for the five audit modules (PRD §2). */
export const MODULE_INFO: Record<AuditModule, { label: string; description: string }> = {
  SEO: {
    label: MODULE_NAMES.SEO,
    description: 'Titles, meta, headings, canonicals, sitemaps, redirects, broken links',
  },
  SECURITY: {
    label: MODULE_NAMES.SECURITY,
    description: 'HTTPS, security headers, cookies, exposed secrets, third-party scripts',
  },
  CONTENT: {
    label: MODULE_NAMES.CONTENT,
    description: 'Products, inventory, tax, collections, blogs, media and internal links',
  },
  UI: {
    label: MODULE_NAMES.UI,
    description: 'Responsive layout, image rendering, visual changes, Figma comparison',
  },
  UX: {
    label: MODULE_NAMES.UX,
    description: 'Navigation, search, variants, add-to-cart and cart journeys',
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

import type { ContentBlock, StructuredData } from '@qa/core';
import { type CheerioAPI, load } from 'cheerio';
import { isInternalUrl, normalizeUrl } from '../url/normalize.js';
import { contentBlocks, mainContent } from './content-blocks.js';
import { extractStructuredData } from './structured-data.js';

export interface ExtractedLink {
  href: string;
  text: string;
  rel: string | null;
  nofollow: boolean;
  internal: boolean;
}

export interface ExtractedImage {
  src: string | null;
  srcset: string | null;
  /** null when the attribute is absent; "" is a valid decorative-image marker. */
  alt: string | null;
  width: string | null;
  height: string | null;
  loading: string | null;
}

export interface ExtractedScript {
  src: string | null;
  async: boolean;
  defer: boolean;
  type: string | null;
  inlineBytes: number;
}

export interface JsonLdBlock {
  raw: string;
  parsed: unknown;
  error: string | null;
}

export interface ShopifySignals {
  detected: boolean;
  pageType: string | null;
  resourceType: string | null;
  resourceId: string | null;
  shopDomain: string | null;
  themeName: string | null;
}

export interface PageExtract {
  title: string | null;
  titleCount: number;
  metaDescription: string | null;
  metaDescriptionCount: number;
  metaRobots: string | null;
  canonicals: string[];
  hreflang: { lang: string; href: string }[];
  htmlLang: string | null;
  viewport: string | null;
  headings: { level: number; text: string }[];
  links: ExtractedLink[];
  images: ExtractedImage[];
  scripts: ExtractedScript[];
  stylesheets: string[];
  iframes: string[];
  jsonLd: JsonLdBlock[];
  /** JSON-LD + microdata normalized for the structured-data checks (P7-01). */
  structuredData: StructuredData;
  /** Main-text block fingerprints for duplicate and thin-content checks (P7-03). */
  contentBlocks: ContentBlock[];
  openGraph: Record<string, string>;
  bodyClasses: string[];
  wordCount: number;
  shopify: ShopifySignals;
}

const MAX_LINKS = 2000;
const MAX_IMAGES = 1000;
const MAX_TEXT = 300;

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** Never between the two halves of an emoji. */
const clip = (text: string): string =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT).replace(/[\ud800-\udbff]$/, '')}…` : text;

function attr($: CheerioAPI, selector: string, name: string): string | null {
  const value = $(selector).first().attr(name);
  return value === undefined ? null : collapse(value);
}

/** Parses everything the audit modules need from one HTML document. */
export function extractPage(
  html: string,
  pageUrl: string,
  siteHosts: ReadonlySet<string>,
): PageExtract {
  const $ = load(html);
  const baseHref = $('base[href]').first().attr('href');
  const base = (baseHref && normalizeUrl(baseHref, pageUrl)) || pageUrl;
  const resolve = (value: string | undefined): string | null =>
    value === undefined || value.trim() === '' ? null : normalizeUrl(value, base);

  const titles = $('head title');
  const descriptions = $('meta[name="description" i]');
  const robots = $('meta[name="robots" i], meta[name="googlebot" i]')
    .map((_, el) => $(el).attr('content') ?? '')
    .get()
    .filter(Boolean);

  const links: ExtractedLink[] = [];
  $('a[href]').each((_, el) => {
    if (links.length >= MAX_LINKS) {
      return false;
    }
    const raw = $(el).attr('href')?.trim() ?? '';
    if (raw === '' || raw.startsWith('#') || /^(javascript|mailto|tel|sms|data):/i.test(raw)) {
      return undefined;
    }
    const href = resolve(raw);
    if (!href) {
      return undefined;
    }
    const rel = $(el).attr('rel') ?? null;
    const text =
      collapse($(el).text()) ||
      collapse($(el).attr('aria-label') ?? '') ||
      collapse($(el).find('img[alt]').first().attr('alt') ?? '');
    links.push({
      href,
      text: clip(text),
      rel,
      nofollow: rel ? /\bnofollow\b/i.test(rel) : false,
      internal: isInternalUrl(href, siteHosts),
    });
    return undefined;
  });

  const images: ExtractedImage[] = [];
  $('img').each((_, el) => {
    if (images.length >= MAX_IMAGES) {
      return false;
    }
    const node = $(el);
    images.push({
      src: resolve(node.attr('src') ?? node.attr('data-src')),
      srcset: node.attr('srcset') ?? node.attr('data-srcset') ?? null,
      alt: node.attr('alt') ?? null,
      width: node.attr('width') ?? null,
      height: node.attr('height') ?? null,
      loading: node.attr('loading') ?? null,
    });
    return undefined;
  });

  const scripts: ExtractedScript[] = $('script')
    .map((_, el) => {
      const node = $(el);
      const src = node.attr('src');
      return {
        src: src ? resolve(src) : null,
        async: node.attr('async') !== undefined,
        defer: node.attr('defer') !== undefined,
        type: node.attr('type') ?? null,
        inlineBytes: src ? 0 : Buffer.byteLength(node.html() ?? ''),
      };
    })
    .get();

  const jsonLd: JsonLdBlock[] = $('script[type="application/ld+json" i]')
    .map((_, el) => {
      const raw = $(el).html()?.trim() ?? '';
      try {
        return { raw, parsed: JSON.parse(raw) as unknown, error: null };
      } catch (error) {
        return {
          raw,
          parsed: null,
          error: error instanceof Error ? error.message : 'Invalid JSON',
        };
      }
    })
    .get();

  const openGraph: Record<string, string> = {};
  $('meta[property^="og:" i]').each((_, el) => {
    const property = $(el).attr('property')?.toLowerCase();
    const content = $(el).attr('content');
    if (property && content !== undefined && !(property in openGraph)) {
      openGraph[property] = collapse(content);
    }
  });

  const inlineScriptText = scripts.some((s) => s.inlineBytes > 0)
    ? $('script:not([src])')
        .map((_, el) => $(el).html() ?? '')
        .get()
        .join('\n')
    : '';

  return {
    title: titles.length > 0 ? collapse(titles.first().text()) : null,
    titleCount: titles.length,
    metaDescription:
      descriptions.length > 0 ? collapse(descriptions.first().attr('content') ?? '') : null,
    metaDescriptionCount: descriptions.length,
    metaRobots: robots.length > 0 ? robots.join(', ') : null,
    canonicals: $('link[rel="canonical" i][href]')
      .map((_, el) => resolve($(el).attr('href')))
      .get()
      .filter((href): href is string => href !== null),
    hreflang: $('link[rel="alternate" i][hreflang][href]')
      .map((_, el) => ({
        lang: $(el).attr('hreflang') ?? '',
        href: resolve($(el).attr('href')) ?? '',
      }))
      .get()
      .filter((entry) => entry.href !== ''),
    htmlLang: $('html').attr('lang') ?? null,
    viewport: attr($, 'meta[name="viewport" i]', 'content'),
    headings: $('h1, h2, h3, h4, h5, h6')
      .map((_, el) => ({
        level: Number((el as { tagName: string }).tagName.slice(1)),
        text: clip(collapse($(el).text())),
      }))
      .get(),
    links,
    images,
    scripts,
    stylesheets: $('link[rel="stylesheet" i][href]')
      .map((_, el) => resolve($(el).attr('href')))
      .get()
      .filter((href): href is string => href !== null),
    iframes: $('iframe[src]')
      .map((_, el) => resolve($(el).attr('src')))
      .get()
      .filter((src): src is string => src !== null),
    jsonLd,
    structuredData: extractStructuredData($, jsonLd, base),
    contentBlocks: contentBlocks($),
    openGraph,
    bodyClasses: ($('body').attr('class') ?? '').split(/\s+/).filter(Boolean),
    wordCount: countWords($),
    shopify: detectShopify(html, inlineScriptText, scripts),
  };
}

/** Visible words of the main content (falls back to body minus header/nav/footer). */
function countWords($: CheerioAPI): number {
  const text = collapse(mainContent($).text());
  return text === '' ? 0 : text.split(' ').length;
}

function detectShopify(
  html: string,
  inlineScripts: string,
  scripts: ExtractedScript[],
): ShopifySignals {
  const match = (pattern: RegExp): string | null => pattern.exec(inlineScripts)?.[1] ?? null;
  const detected =
    /Shopify\.shop|ShopifyAnalytics|Shopify\.theme/.test(inlineScripts) ||
    scripts.some((s) => s.src !== null && /cdn\.shopify\.com|\/cdn\/shop\//.test(s.src)) ||
    /cdn\.shopify\.com/.test(html);
  return {
    detected,
    pageType: match(/"pageType"\s*:\s*"([^"]+)"/),
    resourceType: match(/"resourceType"\s*:\s*"([^"]+)"/),
    resourceId: match(/"resourceId"\s*:\s*(\d+)/),
    shopDomain: match(/Shopify\.shop\s*=\s*"([^"]+)"/),
    themeName: match(/Shopify\.theme\s*=\s*\{[^}]{0,500}?"name"\s*:\s*"([^"]+)"/),
  };
}

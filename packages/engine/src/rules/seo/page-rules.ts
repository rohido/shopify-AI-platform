import { z } from 'zod';
import type { AuditPage, CrawlAuditInput } from '../../types.js';
import { duplicateValueRule, pageRule, templateGapRule } from '../factories.js';
import {
  canonicalOf,
  documentUrl,
  hasNoindex,
  hostOf,
  isContentPage,
  isIndexablePage,
  pathOf,
  sameUrl,
} from '../helpers.js';
import { isFilteredListing } from './shopify-rules.js';

const seo = { module: 'SEO', category: 'SEO' } as const;
const always = (): boolean => true;

const lengthRange = (min: number, max: number) =>
  z
    .object({
      min: z.number().int().min(1).max(500).default(min),
      max: z.number().int().min(1).max(1000).default(max),
    })
    .refine((range) => range.min <= range.max, 'min must not exceed max');

// ---------- titles & descriptions ----------

export const titleMissing = pageRule({
  ...seo,
  id: 'seo.title.missing',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Page has no title',
  description: 'The <title> is the headline search engines show; without it they invent one.',
  recommendation: 'Give every page a unique, descriptive title in the theme or the page settings.',
  appliesTo: always,
  check: (page) => ((page.meta?.titleCount ?? 0) === 0 ? { evidence: [] } : null),
});

export const titleEmpty = pageRule({
  ...seo,
  id: 'seo.title.empty',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Page title is empty',
  description: 'An empty <title> tag gives search engines and browser tabs nothing to show.',
  recommendation:
    'Fill the title — for products and collections, set the SEO title in Shopify admin.',
  appliesTo: (page) => (page.meta?.titleCount ?? 0) > 0,
  check: (page) => ((page.meta?.title ?? '').trim() === '' ? { evidence: [] } : null),
});

export const titleDuplicate = duplicateValueRule({
  ...seo,
  id: 'seo.title.duplicate',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  label: 'Title',
  title: 'Several pages share the same title',
  description: 'Duplicate titles make pages compete with each other and look identical in results.',
  recommendation:
    'Make each title specific to its page (product name, collection theme, article topic).',
  candidates: isIndexablePage,
  value: (page) => page.meta?.title ?? null,
});

export const titleLength = pageRule({
  ...seo,
  id: 'seo.title.length',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Title length is outside the recommended range',
  description:
    'Titles of roughly 30–60 characters display fully in most search results. This is a guideline, not a rule.',
  recommendation: 'Aim for a concise title of about 30–60 characters with the key term first.',
  options: lengthRange(30, 60),
  appliesTo: (page) => isIndexablePage(page) && (page.meta?.title ?? '').trim() !== '',
  check: (page, _input, range) => {
    const title = (page.meta?.title ?? '').trim();
    if (title.length >= range.min && title.length <= range.max) {
      return null;
    }
    return {
      detail: `${title.length} characters (${title.length < range.min ? 'short' : 'long'}; guideline ${range.min}–${range.max})`,
      evidence: [{ kind: 'text', label: 'Title', value: title }],
    };
  },
});

export const metaDescriptionMissing = pageRule({
  ...seo,
  id: 'seo.meta_description.missing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Page has no meta description',
  description: 'Search engines often use the meta description as the result snippet.',
  recommendation:
    'Write a compelling 70–160 character description (Shopify: the SEO section of each item).',
  appliesTo: isIndexablePage,
  check: (page) => ((page.meta?.metaDescription ?? '').trim() === '' ? { evidence: [] } : null),
});

export const metaDescriptionDuplicate = duplicateValueRule({
  ...seo,
  id: 'seo.meta_description.duplicate',
  severity: 'LOW',
  findingType: 'WARNING',
  label: 'Meta description',
  title: 'Several pages share the same meta description',
  description: 'Repeated descriptions make different pages look the same in search results.',
  recommendation: 'Describe what is unique about each page.',
  candidates: isIndexablePage,
  value: (page) => page.meta?.metaDescription ?? null,
});

export const metaDescriptionLength = pageRule({
  ...seo,
  id: 'seo.meta_description.length',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Meta description length is outside the recommended range',
  description:
    'Descriptions of roughly 70–160 characters are usually shown in full. Guideline only.',
  recommendation: 'Keep descriptions between about 70 and 160 characters.',
  options: lengthRange(70, 160),
  appliesTo: (page) => isIndexablePage(page) && (page.meta?.metaDescription ?? '').trim() !== '',
  check: (page, _input, range) => {
    const description = (page.meta?.metaDescription ?? '').trim();
    if (description.length >= range.min && description.length <= range.max) {
      return null;
    }
    return {
      detail: `${description.length} characters (${description.length < range.min ? 'short' : 'long'}; guideline ${range.min}–${range.max})`,
      evidence: [{ kind: 'text', label: 'Meta description', value: description }],
    };
  },
});

// ---------- headings ----------

const h1Headings = (page: AuditPage) =>
  (page.meta?.headings ?? []).filter((heading) => heading.level === 1);

export const h1Missing = pageRule({
  ...seo,
  id: 'seo.h1.missing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Page has no H1 heading',
  description: 'The H1 tells visitors and search engines what the page is about.',
  recommendation: 'Add one H1 with the page’s main topic (often the product or collection name).',
  appliesTo: isContentPage,
  check: (page) => (h1Headings(page).length === 0 ? { evidence: [] } : null),
});

export const h1Multiple = pageRule({
  ...seo,
  id: 'seo.h1.multiple',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Page has more than one H1',
  description:
    'Several H1s are valid HTML, but one clear main heading is easier to understand. Review, not a violation.',
  recommendation: 'Keep one H1 for the main topic and use H2/H3 for sections.',
  appliesTo: isContentPage,
  check: (page) => {
    const headings = h1Headings(page);
    return headings.length <= 1
      ? null
      : {
          detail: `${headings.length} H1 headings`,
          evidence: [
            { kind: 'list', label: 'H1 headings', items: headings.map((h) => h.text || '(empty)') },
          ],
        };
  },
});

export const headingEmpty = pageRule({
  ...seo,
  id: 'seo.heading.empty',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Page has empty headings',
  description: 'Empty headings break the document outline for screen readers and crawlers.',
  recommendation:
    'Remove empty heading tags or give them text (themes often leave them in sections).',
  appliesTo: isContentPage,
  check: (page) => {
    const empty = (page.meta?.headings ?? []).filter((heading) => heading.text.trim() === '');
    return empty.length === 0
      ? null
      : {
          detail: `${empty.length} empty heading(s)`,
          evidence: [
            { kind: 'list', label: 'Levels', items: empty.map((heading) => `H${heading.level}`) },
          ],
        };
  },
});

export const headingSkippedLevel = pageRule({
  ...seo,
  id: 'seo.heading.skipped_level',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Heading levels are skipped',
  description: 'Jumping from H2 to H4 makes the outline harder to follow for assistive technology.',
  recommendation: 'Use heading levels in order (H1 → H2 → H3) and style them with CSS instead.',
  appliesTo: isContentPage,
  check: (page) => {
    const headings = page.meta?.headings ?? [];
    const jumps: string[] = [];
    for (let i = 1; i < headings.length; i += 1) {
      const previous = headings[i - 1];
      const current = headings[i];
      if (previous && current && current.level > previous.level + 1) {
        jumps.push(`H${previous.level} → H${current.level} (“${current.text.slice(0, 60)}”)`);
      }
    }
    return jumps.length === 0
      ? null
      : { evidence: [{ kind: 'list', label: 'Jumps', items: jumps.slice(0, 50) }] };
  },
});

// ---------- canonical & indexability ----------

/** What the crawl saw at the canonical URL, when it was fetched in this run. */
function canonicalTarget(page: AuditPage, input: CrawlAuditInput) {
  const canonical = canonicalOf(page);
  if (!canonical) {
    return null;
  }
  const requested = input.pages.find((candidate) => sameUrl(candidate.url, canonical));
  if (requested) {
    return { url: canonical, status: requested.status, redirects: requested.meta?.redirects ?? [] };
  }
  // Reached only as a redirect destination: it was served directly, so it doesn't redirect.
  const served = input.pages.find((candidate) => sameUrl(documentUrl(candidate), canonical));
  return served ? { url: canonical, status: served.status, redirects: [] } : null;
}

export const canonicalMissing = pageRule({
  ...seo,
  id: 'seo.canonical.missing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Page has no canonical URL',
  description:
    'Without a canonical, URL variants (filters, tracking, variants) may be indexed as duplicates.',
  recommendation:
    'Output <link rel="canonical"> in the theme (Shopify themes use {{ canonical_url }}).',
  appliesTo: (page) => !hasNoindex(page),
  check: (page) => ((page.meta?.canonicals.length ?? 0) === 0 ? { evidence: [] } : null),
});

export const canonicalMultiple = pageRule({
  ...seo,
  id: 'seo.canonical.multiple',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Page declares conflicting canonical URLs',
  description: 'With several different canonicals, search engines may ignore all of them.',
  recommendation: 'Keep exactly one canonical tag (apps and themes sometimes both add one).',
  appliesTo: (page) => (page.meta?.canonicals.length ?? 0) > 0,
  check: (page) => {
    const distinct = [...new Set(page.meta?.canonicals ?? [])];
    return distinct.length > 1
      ? { evidence: [{ kind: 'list', label: 'Canonicals', items: distinct }] }
      : null;
  },
});

export const canonicalNon200 = pageRule({
  ...seo,
  id: 'seo.canonical.non_200',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Canonical URL points to an error page',
  description:
    'A canonical that returns an error asks search engines to index a broken page instead.',
  recommendation: 'Point the canonical at the live version of this page.',
  appliesTo: (page, input) => canonicalTarget(page, input) !== null,
  undecided: (page, input) => canonicalOf(page) !== null && canonicalTarget(page, input) === null,
  check: (page, input) => {
    const target = canonicalTarget(page, input);
    if (!target || (target.status !== null && target.status < 400)) {
      return null;
    }
    return {
      evidence: [
        { kind: 'url', label: 'Canonical', url: target.url },
        {
          kind: 'text',
          label: 'Canonical status',
          value: target.status === null ? 'unreachable' : String(target.status),
        },
      ],
    };
  },
});

export const canonicalToRedirect = pageRule({
  ...seo,
  id: 'seo.canonical.to_redirect',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Canonical URL redirects',
  description: 'Canonicals should name the final URL; a redirecting canonical sends mixed signals.',
  recommendation: 'Use the redirect’s destination as the canonical URL.',
  appliesTo: (page, input) => canonicalTarget(page, input) !== null,
  undecided: (page, input) => canonicalOf(page) !== null && canonicalTarget(page, input) === null,
  check: (page, input) => {
    const hops = canonicalTarget(page, input)?.redirects ?? [];
    return hops.length > 0
      ? { evidence: [{ kind: 'redirects', label: 'Canonical redirect chain', hops }] }
      : null;
  },
});

export const canonicalCrossDomain = pageRule({
  ...seo,
  id: 'seo.canonical.cross_domain',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Canonical URL points to another domain',
  description: 'A cross-domain canonical hands this page’s ranking to another site.',
  recommendation: 'Confirm this is intentional; otherwise use a canonical on your own domain.',
  appliesTo: (page) => canonicalOf(page) !== null,
  check: (page, input) => {
    const canonical = canonicalOf(page) ?? '';
    const host = hostOf(canonical);
    return host !== null && input.siteHosts.includes(host)
      ? null
      : { evidence: [{ kind: 'url', label: 'Canonical', url: canonical }] };
  },
});

const IMPORTANT_TYPES: ReadonlySet<string> = new Set([
  'HOME',
  'PRODUCT',
  'COLLECTION',
  'ARTICLE',
  'BLOG',
]);

export const noindexImportant = pageRule({
  ...seo,
  id: 'seo.indexability.noindex_important',
  severity: 'HIGH',
  findingType: 'WARNING',
  title: 'Important page is excluded from search (noindex)',
  description: 'Home, product, collection, blog and article pages normally should be indexable.',
  recommendation: 'Remove the noindex directive unless the page is intentionally hidden.',
  appliesTo: (page) => IMPORTANT_TYPES.has(page.pageType),
  check: (page) => {
    if (!hasNoindex(page)) {
      return null;
    }
    const metaRobots = page.meta?.metaRobots;
    return {
      evidence: [
        {
          kind: 'text',
          label: 'Directive',
          value: metaRobots
            ? `<meta name="robots" content="${metaRobots}">`
            : `X-Robots-Tag: ${page.meta?.headers['x-robots-tag'] ?? ''}`,
        },
      ],
    };
  },
});

export const canonicalNoindexConflict = pageRule({
  ...seo,
  id: 'seo.indexability.canonical_noindex_conflict',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Page is noindex but canonicalizes elsewhere',
  description: 'Combining noindex with a canonical to another URL sends contradictory signals.',
  recommendation: 'Use either a canonical to the preferred URL or noindex — not both.',
  // Search, cart and account pages are meant to stay out of the index whatever they canonicalize to.
  appliesTo: (page) => hasNoindex(page) && isContentPage(page),
  check: (page) => {
    const canonical = canonicalOf(page);
    return canonical && !sameUrl(canonical, documentUrl(page))
      ? { evidence: [{ kind: 'url', label: 'Canonical', url: canonical }] }
      : null;
  },
});

// ---------- images, template and URLs ----------

const isTrackingPixel = (image: AuditPage['images'][number]): boolean =>
  image.width === '1' && image.height === '1';
const imageLabel = (src: string): string =>
  src.startsWith('data:') ? `${src.slice(0, 40)}…` : pathOf(src);

export const imagesMissingAlt = pageRule({
  ...seo,
  id: 'seo.images.missing_alt',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Images without alt text',
  description:
    'Alt text describes images to screen readers and image search. alt="" (decorative) is fine.',
  recommendation: 'Add alt text in Shopify admin (product media → Add alt text) or in the theme.',
  appliesTo: (page) => page.images.some((image) => !isTrackingPixel(image)),
  check: (page) => {
    const content = page.images.filter((image) => !isTrackingPixel(image));
    const missing = content.filter((image) => image.alt === null);
    return missing.length === 0
      ? null
      : {
          detail: `${missing.length} of ${content.length} images`,
          evidence: [
            {
              kind: 'list',
              label: 'Images',
              items: missing.slice(0, 50).map((image) => imageLabel(image.src)),
            },
          ],
        };
  },
});

export const htmlLangMissing = templateGapRule({
  ...seo,
  id: 'seo.html.lang_missing',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Pages don’t declare their language',
  description: '<html lang> helps search engines and screen readers handle the content correctly.',
  recommendation: 'Set lang="{{ request.locale.iso_code }}" on the <html> tag in theme.liquid.',
  appliesTo: always,
  fails: (page) => !page.meta?.htmlLang,
  summary: (count) => `${count} page(s) without a language attribute`,
});

export const viewportMissing = templateGapRule({
  ...seo,
  id: 'seo.html.viewport_missing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Pages are missing the mobile viewport tag',
  description: 'Without <meta name="viewport">, phones render the desktop layout zoomed out.',
  recommendation:
    'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to theme.liquid.',
  appliesTo: always,
  fails: (page) => !page.meta?.viewport,
  summary: (count) => `${count} page(s) without a viewport meta tag`,
});

const OPEN_GRAPH_TAGS = ['og:title', 'og:description', 'og:image'] as const;

export const openGraphMissing = templateGapRule({
  ...seo,
  id: 'seo.social.open_graph_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Pages are missing Open Graph tags',
  description:
    'og:title, og:description and og:image control how links look when shared on social networks and chat.',
  recommendation:
    'Output og:title, og:description and og:image (most Shopify themes do in social-meta-tags).',
  appliesTo: isIndexablePage,
  fails: (page) => OPEN_GRAPH_TAGS.some((tag) => !page.meta?.openGraph[tag]),
  summary: (count) => `${count} page(s) without complete Open Graph tags`,
});

export const handleQuality = pageRule({
  ...seo,
  id: 'seo.url.handle_quality',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'URL handle could be cleaner',
  description: 'Short, lowercase, hyphenated URLs are easier to read, share and trust.',
  recommendation: 'Edit the URL handle in Shopify admin (keep "Create a URL redirect" ticked).',
  options: z.object({ maxLength: z.number().int().min(20).max(500).default(75) }),
  appliesTo: (page) => isIndexablePage(page) && !isFilteredListing(documentUrl(page)),
  check: (page, _input, { maxLength }) => {
    const path = new URL(documentUrl(page)).pathname;
    const handle = path.split('/').filter(Boolean).at(-1) ?? '';
    const problems: string[] = [];
    if (/[A-Z]/.test(path)) {
      problems.push('uppercase letters');
    }
    if (path.includes('_')) {
      problems.push('underscores');
    }
    if (path.length > maxLength) {
      problems.push(`long (${path.length} characters)`);
    }
    if (/%[89a-f][0-9a-f]/i.test(path)) {
      problems.push('non-ASCII characters');
    }
    if (/^\d{4,}$/.test(handle) || /^[0-9a-f]{16,}$/i.test(handle)) {
      problems.push('ID-like handle');
    }
    if (/-copy(?:-\d+)?$/.test(handle)) {
      problems.push('looks like a duplicated item ("-copy")');
    }
    return problems.length === 0
      ? null
      : { detail: problems.join(', '), evidence: [{ kind: 'text', label: 'Path', value: path }] };
  },
});

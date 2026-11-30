import { type EvidenceItem, evidenceList, MAX_EVIDENCE_ITEMS } from '@qa/core';
import type { AuditPage, CrawlAuditInput, Finding } from '../../types.js';
import { defineRule } from '../../types.js';
import {
  canonicalOf,
  canonicalReferrers,
  documentUrl,
  errorCode,
  hasNoindex,
  hostOf,
  isCanonicalSelf,
  isOnlyCanonicalTarget,
  linkingPages,
  wasRedirected,
} from '../helpers.js';

const seo = { module: 'SEO', category: 'SEO' } as const;

const NOT_FETCHED = 'ROBOTS_DISALLOWED';

/** Pages the crawler requested (robots-skipped URLs were never fetched). */
const requestedPages = (input: CrawlAuditInput): AuditPage[] =>
  input.pages.filter((page) => errorCode(page.error) !== NOT_FETCHED);

/** URLs the status checks judge: requested, and not merely someone's canonical target. */
const statusCandidates = (input: CrawlAuditInput): AuditPage[] =>
  requestedPages(input).filter((page) => !isOnlyCanonicalTarget(input, page));

function urlContext(input: CrawlAuditInput, page: AuditPage): EvidenceItem[] {
  const sources = linkingPages(input, page.url);
  const canonicalOfPages = canonicalReferrers(input, page.url);
  return [
    { kind: 'url', label: 'URL', url: page.url },
    ...(sources.length > 0 ? [evidenceList('Linked from', sources)] : []),
    ...(canonicalOfPages.length > 0
      ? [evidenceList('Declared canonical by', canonicalOfPages)]
      : []),
    ...(page.inSitemap
      ? [{ kind: 'text' as const, label: 'Listed in sitemap', value: 'yes' }]
      : []),
  ];
}

// ---------- HTTP status ----------

function statusRule(spec: {
  id: string;
  title: string;
  description: string;
  recommendation: string;
  matches: (status: number) => boolean;
}) {
  return defineRule<CrawlAuditInput>({
    ...seo,
    id: spec.id,
    severity: 'HIGH',
    findingType: 'DEFECT',
    scope: 'PAGE',
    title: spec.title,
    description: spec.description,
    recommendation: spec.recommendation,
    evaluate(input) {
      const pages = statusCandidates(input).filter((page) => page.status !== null);
      const findings: Finding[] = pages
        .filter((page) => page.status !== null && spec.matches(page.status))
        .map((page) => ({
          entityKey: page.url,
          pageUrl: page.url,
          title: `URL returns HTTP ${page.status}`,
          evidence: [
            ...urlContext(input, page),
            ...(wasRedirected(page)
              ? [
                  {
                    kind: 'redirects' as const,
                    label: 'Redirects before the error',
                    hops: page.meta?.redirects ?? [],
                  },
                ]
              : []),
          ],
        }));
      return {
        applicable: pages.length,
        findings,
        checked: requestedPages(input).map((page) => page.url),
      };
    },
  });
}

export const statusClientError = statusRule({
  id: 'seo.status.client_error',
  title: 'Internal URL returns a client error (4xx)',
  description:
    'Visitors and search engines following this URL hit an error page instead of content.',
  recommendation: 'Fix or remove links to it, or create a URL redirect to the closest live page.',
  // 429 means the store throttled the crawler, not that the page is broken.
  matches: (status) => status >= 400 && status < 500 && status !== 429,
});

export const statusServerError = statusRule({
  id: 'seo.status.server_error',
  title: 'Internal URL returns a server error (5xx)',
  description:
    'Server errors waste crawl budget and, if persistent, drop pages from search results.',
  recommendation:
    'Check the app or theme code serving this URL; retry to rule out a temporary outage.',
  matches: (status) => status >= 500,
});

export const statusUnreachable = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.status.unreachable',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'PAGE',
  confidence: 0.7,
  title: 'Internal URL could not be fetched',
  description:
    'The request failed without an HTTP response (timeout, DNS, TLS, or a redirect to a private address).',
  recommendation:
    'Open the URL in a browser; if it fails there too, fix the link or the redirect behind it.',
  evaluate(input) {
    const pages = statusCandidates(input);
    const findings: Finding[] = pages
      .filter((page) => page.status === null && page.error !== null)
      .map((page) => ({
        entityKey: page.url,
        pageUrl: page.url,
        detail: errorCode(page.error) ?? undefined,
        evidence: [
          ...urlContext(input, page),
          { kind: 'text', label: 'Error', value: page.error ?? '' },
        ],
      }));
    return { applicable: pages.length, findings, checked: pages.map((page) => page.url) };
  },
});

// ---------- redirects ----------

const redirectingPages = (input: CrawlAuditInput) =>
  requestedPages(input).filter((page) => wasRedirected(page) || page.meta?.redirectError);

const isInternal = (input: CrawlAuditInput, url: string | null): boolean => {
  const host = url ? hostOf(url) : null;
  return host !== null && input.siteHosts.includes(host);
};

export const redirectChain = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.redirect.chain',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'PAGE',
  title: 'Redirect chain',
  description:
    'Each extra hop slows visitors down and dilutes link signals; search engines may stop following.',
  recommendation: 'Point the first URL (and links to it) straight at the final destination.',
  evaluate(input) {
    const pages = redirectingPages(input);
    const findings: Finding[] = pages
      .filter((page) => !page.meta?.redirectError && (page.meta?.redirects.length ?? 0) > 1)
      .map((page) => ({
        entityKey: page.url,
        pageUrl: page.url,
        title: `Redirect chain with ${page.meta?.redirects.length ?? 0} hops`,
        evidence: [
          ...urlContext(input, page),
          { kind: 'redirects', label: 'Redirect chain', hops: page.meta?.redirects ?? [] },
          { kind: 'url', label: 'Final URL', url: documentUrl(page) },
        ],
      }));
    return {
      applicable: pages.length,
      findings,
      checked: requestedPages(input).map((page) => page.url),
    };
  },
});

export const redirectLoop = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.redirect.loop',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'PAGE',
  title: 'Redirect loop',
  description: 'The URL redirects in a circle (or too many times), so nobody can reach the page.',
  recommendation:
    'Review the URL redirects in Shopify admin (Online Store → Navigation → URL redirects) for cycles.',
  evaluate(input) {
    const pages = redirectingPages(input);
    const findings: Finding[] = pages
      .filter((page) => page.meta?.redirectError)
      .map((page) => ({
        entityKey: page.url,
        pageUrl: page.url,
        title: page.meta?.redirectError === 'LOOP' ? 'Redirect loop' : 'Too many redirects',
        evidence: [
          ...urlContext(input, page),
          { kind: 'redirects', label: 'Redirects', hops: page.meta?.redirects ?? [] },
        ],
      }));
    return {
      applicable: pages.length,
      findings,
      checked: requestedPages(input).map((page) => page.url),
    };
  },
});

const TEMPORARY = new Set([302, 303, 307]);

export const redirectTemporary = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.redirect.temporary',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'PAGE',
  title: 'Internal URL uses a temporary redirect',
  description:
    '302/307 tell search engines the move is temporary, so the old URL keeps being indexed. Fine for geo/locale redirects.',
  recommendation: 'Use a permanent (301/308) redirect when the move is permanent.',
  evaluate(input) {
    const pages = redirectingPages(input).filter((page) => isInternal(input, documentUrl(page)));
    const findings: Finding[] = pages
      .filter((page) => page.meta?.redirects.some((hop) => TEMPORARY.has(hop.status)))
      .map((page) => ({
        entityKey: page.url,
        pageUrl: page.url,
        evidence: [
          ...urlContext(input, page),
          { kind: 'redirects', label: 'Redirects', hops: page.meta?.redirects ?? [] },
        ],
      }));
    return {
      applicable: pages.length,
      findings,
      checked: requestedPages(input).map((page) => page.url),
    };
  },
});

// ---------- links ----------

interface LinkTarget {
  href: string;
  internal: boolean;
  status: number | null;
  checkError: string | null;
  sources: { page: string; text: string }[];
}

const linkTargetCache = new WeakMap<CrawlAuditInput, Map<string, LinkTarget>>();

/** Every distinct link target with its check result and the pages linking to it. */
function linkTargets(input: CrawlAuditInput): Map<string, LinkTarget> {
  const cached = linkTargetCache.get(input);
  if (cached) {
    return cached;
  }
  const targets = new Map<string, LinkTarget>();
  for (const page of input.pages) {
    for (const link of page.links) {
      let target = targets.get(link.href);
      if (!target) {
        target = {
          href: link.href,
          internal: link.internal,
          status: null,
          checkError: null,
          sources: [],
        };
        targets.set(link.href, target);
      }
      target.status ??= link.status;
      target.checkError ??= link.checkError;
      if (!target.sources.some((source) => source.page === documentUrl(page))) {
        target.sources.push({ page: documentUrl(page), text: link.text ?? '' });
      }
    }
  }
  linkTargetCache.set(input, targets);
  return targets;
}

const wasChecked = (target: LinkTarget): boolean =>
  target.status !== null || target.checkError !== null;

function linkEvidence(target: LinkTarget): EvidenceItem[] {
  return [
    { kind: 'url', label: 'Link target', url: target.href },
    {
      kind: 'text',
      label: 'Result',
      value:
        target.status === null
          ? `No response (${target.checkError ?? 'unknown error'})`
          : `HTTP ${target.status}`,
    },
    {
      kind: 'table',
      label: 'Linked from',
      columns: ['Page', 'Anchor text'],
      rows: target.sources
        .slice(0, MAX_EVIDENCE_ITEMS)
        .map((source) => [source.page, source.text || '(no text)']),
      ...(target.sources.length > MAX_EVIDENCE_ITEMS ? { total: target.sources.length } : {}),
    },
  ];
}

/** Statuses that usually mean "bot blocked / login required", not "broken". */
const INCONCLUSIVE = new Set([401, 403, 405, 429, 999]);

export const brokenInternalLinks = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.links.broken_internal',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'LINK',
  title: 'Broken internal link',
  description:
    'Links to internal URLs that fail. URLs the crawler fetched as pages are reported by the status checks instead.',
  recommendation: 'Update or remove the link, or add a URL redirect for the missing page.',
  evaluate(input) {
    const crawled = new Set(input.pages.map((page) => page.url));
    const internal = [...linkTargets(input).values()].filter(
      (target) => target.internal && wasChecked(target),
    );
    const candidates = internal.filter((target) => !crawled.has(target.href));
    const findings: Finding[] = candidates
      .filter((target) =>
        target.status === null
          ? target.checkError !== 'UNSUPPORTED_PROTOCOL'
          : target.status >= 400 && !INCONCLUSIVE.has(target.status),
      )
      .map((target) => ({
        entityKey: target.href,
        pageUrl: target.sources[0]?.page ?? null,
        confidence: target.status === null ? 0.7 : 1,
        evidence: linkEvidence(target),
      }));
    return {
      applicable: candidates.length,
      findings,
      checked: internal.map((target) => target.href),
    };
  },
});

export const brokenExternalLinks = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.links.broken_external',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'LINK',
  title: 'Broken external link',
  description: 'Links to other sites that return "not found", a server error, or don’t respond.',
  recommendation: 'Update the link to the new address or remove it.',
  evaluate(input) {
    const candidates = [...linkTargets(input).values()].filter(
      (target) => !target.internal && wasChecked(target),
    );
    const findings: Finding[] = [];
    for (const target of candidates) {
      const broken =
        target.status === null
          ? target.checkError !== 'UNSUPPORTED_PROTOCOL'
          : target.status === 404 || target.status === 410 || target.status >= 500;
      if (broken) {
        findings.push({
          entityKey: target.href,
          pageUrl: target.sources[0]?.page ?? null,
          confidence: target.status === 404 || target.status === 410 ? 1 : 0.7,
          evidence: linkEvidence(target),
        });
      }
    }
    return {
      applicable: candidates.length,
      findings,
      checked: candidates.map((target) => target.href),
    };
  },
});

// ---------- robots.txt ----------

export const robotsMissing = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.robots_txt.missing',
  severity: 'LOW',
  findingType: 'WARNING',
  scope: 'SITE',
  title: 'robots.txt is missing or unreachable',
  description:
    'Without robots.txt everything may be crawled (fine for most stores); a server error there can make search engines pause crawling.',
  recommendation:
    'Serve /robots.txt with HTTP 200 (Shopify generates one; customize it with robots.txt.liquid).',
  evaluate(input) {
    const robots = input.robots;
    if (!robots) {
      return { applicable: 0, findings: [] };
    }
    const finding = robots.found ? null : robotsProblem(input.origin, robots.status);
    return { applicable: 1, findings: finding ? [finding] : [], checked: ['robots.txt'] };
  },
});

function robotsProblem(origin: string, status: number | null): Finding {
  const evidence: EvidenceItem[] = [
    { kind: 'url', label: 'robots.txt', url: new URL('/robots.txt', origin).href },
    { kind: 'text', label: 'Result', value: status === null ? 'No response' : `HTTP ${status}` },
  ];
  if (status === null) {
    return {
      entityKey: 'robots.txt',
      title: 'robots.txt could not be fetched',
      severity: 'MEDIUM',
      confidence: 0.7,
      evidence,
    };
  }
  if (status >= 500 || status === 429) {
    return {
      entityKey: 'robots.txt',
      title: 'robots.txt returns a server error',
      detail: 'Search engines treat this as "crawl nothing" until it recovers.',
      severity: 'HIGH',
      findingType: 'DEFECT',
      evidence,
    };
  }
  return { entityKey: 'robots.txt', title: 'robots.txt not found', evidence };
}

export const robotsBlocksImportant = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.robots_txt.blocks_important',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'SITE',
  title: 'robots.txt blocks important store pages',
  description:
    'Disallowed pages can’t be crawled, so their content won’t appear in search results.',
  recommendation: 'Remove the Disallow rule covering this path from robots.txt.liquid.',
  evaluate(input) {
    const robots = input.robots;
    if (!robots?.found) {
      return { applicable: 0, findings: [] };
    }
    const findings: Finding[] = robots.importantPaths
      .filter((entry) => !entry.allowed)
      .map((entry) => ({
        entityKey: `robots:${entry.path}`,
        title:
          entry.path === '/'
            ? 'robots.txt blocks the whole store'
            : `robots.txt blocks ${entry.path}`,
        ...(entry.path === '/' ? { severity: 'CRITICAL' as const } : {}),
        evidence: [
          { kind: 'url', label: 'robots.txt', url: new URL('/robots.txt', input.origin).href },
          { kind: 'text', label: 'Blocked path', value: entry.path },
        ],
      }));
    return {
      applicable: robots.importantPaths.length,
      findings,
      checked: robots.importantPaths.map((entry) => `robots:${entry.path}`),
    };
  },
});

// ---------- sitemaps ----------

const isValidSitemap = (file: CrawlAuditInput['sitemaps'][number]): boolean =>
  file.kind === 'index' || file.kind === 'urlset';

export const sitemapMissing = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.sitemap.missing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'SITE',
  title: 'XML sitemap is missing or unreadable',
  description:
    'The sitemap tells search engines which pages exist; without it new pages are found more slowly.',
  recommendation:
    'Serve a valid /sitemap.xml (Shopify does automatically) and fix any sitemap file errors.',
  evaluate(input) {
    const valid = input.sitemaps.filter(isValidSitemap);
    const table: EvidenceItem = {
      kind: 'table',
      label: 'Sitemap files',
      columns: ['URL', 'Status', 'Result'],
      rows: input.sitemaps.map((file) => [
        file.url,
        file.status === null ? '—' : String(file.status),
        file.kind,
      ]),
    };
    const findings: Finding[] =
      valid.length === 0
        ? [{ entityKey: 'sitemap', title: 'No readable XML sitemap found', evidence: [table] }]
        : input.sitemaps
            .filter((file) => !isValidSitemap(file))
            .map((file) => ({
              entityKey: `sitemap-file:${file.url}`,
              title: `Sitemap file is ${file.kind}`,
              severity: 'LOW' as const,
              evidence: [
                { kind: 'url' as const, label: 'Sitemap file', url: file.url },
                {
                  kind: 'text' as const,
                  label: 'Status',
                  value: file.status === null ? 'No response' : String(file.status),
                },
              ],
            }));
    return {
      applicable: 1,
      failed: findings.length > 0 ? 1 : 0,
      findings,
      checked: ['sitemap', ...input.sitemaps.map((file) => `sitemap-file:${file.url}`)],
    };
  },
});

export const sitemapNotInRobots = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.sitemap.not_in_robots',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'SITE',
  title: 'Sitemap is not referenced in robots.txt',
  description:
    'A Sitemap: line in robots.txt helps every crawler find the sitemap, not only those you submit it to.',
  recommendation: 'Add "Sitemap: https://<your-domain>/sitemap.xml" to robots.txt.',
  evaluate(input) {
    if (!input.robots?.found || !input.sitemaps.some(isValidSitemap)) {
      return { applicable: 0, findings: [] };
    }
    const findings: Finding[] =
      input.robots.sitemaps.length > 0
        ? []
        : [
            {
              entityKey: 'robots.txt:sitemap',
              evidence: [
                {
                  kind: 'url',
                  label: 'robots.txt',
                  url: new URL('/robots.txt', input.origin).href,
                },
              ],
            },
          ];
    return { applicable: 1, findings, checked: ['robots.txt:sitemap'] };
  },
});

function sitemapEntryProblem(page: AuditPage): string | null {
  const code = errorCode(page.error);
  if (code === NOT_FETCHED) {
    return 'Blocked by robots.txt';
  }
  if (page.status === null) {
    return `Unreachable (${code ?? 'no response'})`;
  }
  if (page.meta?.redirectError || wasRedirected(page)) {
    return `Redirects to ${documentUrl(page)}`;
  }
  if (page.status >= 300) {
    return `Returns HTTP ${page.status}`;
  }
  if (!page.parsed) {
    return null;
  }
  if (hasNoindex(page)) {
    return 'Marked noindex';
  }
  if (!isCanonicalSelf(page)) {
    return `Canonical points to ${canonicalOf(page) ?? ''}`;
  }
  return null;
}

export const sitemapInvalidEntries = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.sitemap.invalid_entries',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'GROUP',
  title: 'Sitemap lists URLs that shouldn’t be indexed',
  description:
    'Sitemaps should only list live, indexable, canonical URLs; anything else wastes crawl budget.',
  recommendation:
    'Fix or unpublish the listed items (Shopify builds the sitemap from published resources).',
  evaluate(input) {
    const listed = input.pages.filter((page) => page.inSitemap);
    const problems = listed.flatMap((page) => {
      const problem = sitemapEntryProblem(page);
      return problem ? [[page.url, problem]] : [];
    });
    const findings: Finding[] =
      problems.length === 0
        ? []
        : [
            {
              entityKey: 'sitemap-entries',
              title: `${problems.length} sitemap URL(s) are not indexable`,
              evidence: [
                {
                  kind: 'table',
                  label: 'Sitemap URLs with problems',
                  columns: ['URL', 'Problem'],
                  rows: problems.slice(0, MAX_EVIDENCE_ITEMS),
                  ...(problems.length > MAX_EVIDENCE_ITEMS ? { total: problems.length } : {}),
                },
              ],
            },
          ];
    return {
      applicable: listed.length,
      failed: problems.length,
      findings,
      checked: listed.length > 0 ? ['sitemap-entries'] : [],
    };
  },
});

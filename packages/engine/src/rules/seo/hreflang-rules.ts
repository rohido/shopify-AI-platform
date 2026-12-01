import { evidenceList } from '@qa/core';
import type { AuditPage, CrawlAuditInput } from '../../types.js';
import { defineRule } from '../../types.js';
import { pageRule } from '../factories.js';
import { canonicalOf, documents, documentUrl, hasNoindex, sameUrl } from '../helpers.js';

/**
 * hreflang (P7-02): language/region alternates — Shopify Markets subfolders or domains — must use
 * valid codes, link back to each other and point at live, indexable pages.
 */

const seo = { module: 'SEO', category: 'SEO' } as const;
const X_DEFAULT = 'x-default';

type Alternate = { lang: string; href: string };
const alternatesOf = (page: AuditPage): Alternate[] => page.meta?.hreflang ?? [];
const annotated = (page: AuditPage): boolean => alternatesOf(page).length > 0;
const withoutHash = (url: string): string => url.split('#')[0] ?? url;

// ISO 639 languages and ISO 3166 regions as the runtime's ICU data knows them.
const languages = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const scripts = new Intl.DisplayNames(['en'], { type: 'script', fallback: 'none' });
/** Codes ICU names but ISO 3166-1 doesn't assign (reserved, groupings, pseudo-regions). */
const NOT_ISO_3166 = new Set(['UK', 'EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);
const ISO_REPLACEMENTS: Record<string, string> = { UK: 'GB' };

/** Why an hreflang value is invalid, or null when it is a valid language(-script)(-region) code. */
export function hreflangProblem(value: string): string | null {
  if (value.toLowerCase() === X_DEFAULT) {
    return null;
  }
  const match = /^([a-z]{2,3})(?:-([a-z]{4}))?(?:-([a-z]{2}))?$/i.exec(value);
  if (!match) {
    return 'not a language code (e.g. en, en-GB)';
  }
  const [, language = '', script, region] = match;
  if (!languages.of(language.toLowerCase())) {
    return `unknown language “${language}”`;
  }
  if (script && !scripts.of(`${script[0]?.toUpperCase()}${script.slice(1).toLowerCase()}`)) {
    return `unknown script “${script}”`;
  }
  const code = region?.toUpperCase();
  if (code && (NOT_ISO_3166.has(code) || !regions.of(code))) {
    const replacement = ISO_REPLACEMENTS[code];
    return `unknown region “${region}”${replacement ? ` (use ${replacement})` : ''}`;
  }
  return null;
}

/** Crawled documents by URL (redirect sources included) for target lookups. */
function crawledByUrl(input: CrawlAuditInput): Map<string, AuditPage> {
  const index = new Map<string, AuditPage>();
  for (const page of input.pages) {
    index.set(withoutHash(page.url), page);
    if (page.finalUrl) {
      index.set(withoutHash(page.finalUrl), page);
    }
  }
  return index;
}

export const hreflangInvalidCode = pageRule({
  ...seo,
  id: 'seo.hreflang.invalid_code',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'hreflang uses an invalid language or region code',
  description:
    'hreflang values must be an ISO 639-1 language, optionally with an ISO 3166-1 region (en, en-GB, fr-CA) or x-default. Search engines ignore alternates with other values.',
  recommendation:
    'Fix the codes in the theme’s alternate links (Shopify Markets generates valid ones; custom snippets often use en-UK instead of en-GB).',
  appliesTo: annotated,
  check: (page) => {
    const problems = alternatesOf(page).flatMap((alternate) => {
      const problem = hreflangProblem(alternate.lang);
      return problem ? [`${alternate.lang}: ${problem}`] : [];
    });
    return problems.length === 0
      ? null
      : {
          detail: problems.length === 1 ? (problems[0] ?? '') : `${problems.length} invalid codes`,
          evidence: [evidenceList('Invalid hreflang values', problems)],
        };
  },
});

export const hreflangMissingSelf = pageRule({
  ...seo,
  id: 'seo.hreflang.missing_self',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'hreflang set does not include the page itself',
  description:
    'Every page in an hreflang set should list itself among its alternates; otherwise search engines may not treat the set as complete.',
  recommendation: 'Include a self-referencing alternate for the page’s own language and region.',
  appliesTo: annotated,
  check: (page) =>
    alternatesOf(page).some((alternate) => sameUrl(alternate.href, documentUrl(page)))
      ? null
      : {
          evidence: [
            evidenceList(
              'Alternates',
              alternatesOf(page).map((alternate) => `${alternate.lang} → ${alternate.href}`),
            ),
          ],
        },
});

export const hreflangMissingReturn = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.hreflang.missing_return',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  scope: 'PAGE',
  title: 'hreflang alternate does not link back',
  description:
    'Alternates must confirm each other: when page A lists page B, B has to list A. Search engines ignore one-way annotations.',
  recommendation:
    'Make every language version print the same full set of alternates (all markets, including itself).',
  evaluate(input) {
    const crawled = crawledByUrl(input);
    const checked: string[] = [];
    const findings = documents(input)
      .filter(annotated)
      .flatMap((page) => {
        const url = documentUrl(page);
        const oneWay = alternatesOf(page).filter((alternate) => {
          const target = crawled.get(withoutHash(alternate.href));
          if (!target?.parsed || sameUrl(alternate.href, url)) {
            return false;
          }
          return !alternatesOf(target).some((back) => sameUrl(back.href, url));
        });
        // Judged only when at least one alternate was crawled and could be compared.
        const comparable = alternatesOf(page).some((alternate) => {
          const target = crawled.get(withoutHash(alternate.href));
          return target?.parsed === true && !sameUrl(alternate.href, url);
        });
        if (!comparable) {
          return [];
        }
        checked.push(url);
        return oneWay.length === 0
          ? []
          : [
              {
                entityKey: url,
                pageUrl: url,
                detail: `${oneWay.length} alternate${oneWay.length === 1 ? '' : 's'} without a return link`,
                evidence: [
                  { kind: 'url' as const, label: 'Page', url },
                  evidenceList(
                    'Alternates that do not link back',
                    oneWay.map((alternate) => `${alternate.lang} → ${alternate.href}`),
                  ),
                ],
              },
            ];
      });
    return { applicable: checked.length, checked, findings };
  },
});

export const hreflangBrokenTarget = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.hreflang.broken_target',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  scope: 'PAGE',
  title: 'hreflang points to a page that is not a valid alternate',
  description:
    'An alternate must answer 200 directly and be indexable as itself — not redirect, fail, carry noindex or canonicalize elsewhere — or the whole language version is dropped.',
  recommendation:
    'Point each alternate at the final, canonical URL of that language version and keep it indexable.',
  evaluate(input) {
    const crawled = crawledByUrl(input);
    const checked: string[] = [];
    const findings = documents(input)
      .filter(annotated)
      .flatMap((page) => {
        const url = documentUrl(page);
        let comparable = false;
        const problems = alternatesOf(page).flatMap((alternate) => {
          const target = crawled.get(withoutHash(alternate.href));
          if (!target) {
            return [];
          }
          comparable = true;
          const label = `${alternate.lang} → ${alternate.href}`;
          if (target.status === null || target.status >= 400) {
            return [
              `${label}: ${target.status === null ? 'unreachable' : `HTTP ${target.status}`}`,
            ];
          }
          if (target.finalUrl && !sameUrl(target.finalUrl, alternate.href)) {
            return [`${label}: redirects to ${target.finalUrl}`];
          }
          if (target.parsed && hasNoindex(target)) {
            return [`${label}: marked noindex`];
          }
          const canonical = target.parsed ? canonicalOf(target) : null;
          if (canonical && !sameUrl(canonical, alternate.href)) {
            return [`${label}: canonicalizes to ${canonical}`];
          }
          return [];
        });
        if (!comparable) {
          return [];
        }
        checked.push(url);
        return problems.length === 0
          ? []
          : [
              {
                entityKey: url,
                pageUrl: url,
                detail:
                  problems.length === 1
                    ? (problems[0] ?? '')
                    : `${problems.length} invalid alternates`,
                evidence: [
                  { kind: 'url' as const, label: 'Page', url },
                  evidenceList('Invalid alternates', problems),
                ],
              },
            ];
      });
    return { applicable: checked.length, checked, findings };
  },
});

export const hreflangXDefaultMissing = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.hreflang.x_default_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'SITE',
  title: 'No x-default alternate',
  description:
    'x-default tells search engines which version to show visitors whose language or region has no dedicated page. Optional, but recommended for multi-market stores.',
  recommendation: 'Add an `hreflang="x-default"` alternate pointing at the primary market.',
  evaluate(input) {
    const pages = documents(input).filter(annotated);
    if (pages.length === 0) {
      return { applicable: 0, findings: [] };
    }
    const found = pages.some((page) =>
      alternatesOf(page).some((alternate) => alternate.lang.toLowerCase() === X_DEFAULT),
    );
    return {
      applicable: 1,
      checked: ['hreflang-x-default'],
      findings: found
        ? []
        : [
            {
              entityKey: 'hreflang-x-default',
              detail: `${pages.length} pages with hreflang, none with x-default`,
              evidence: [evidenceList('Pages with hreflang', pages.map(documentUrl))],
            },
          ],
    };
  },
});

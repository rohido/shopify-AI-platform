import { type EvidenceItem, evidenceList, MAX_EVIDENCE_ITEMS } from '@qa/core';
import type { AuditResource, CrawlAuditInput, Finding } from '../../types.js';
import { defineRule } from '../../types.js';
import { pageRule } from '../factories.js';
import { documents, documentUrl, groupBy, hostOf, isHttps } from '../helpers.js';
import { PLATFORM_MANAGED_NOTE } from './transport-rules.js';

const security = { module: 'SECURITY', category: 'SECURITY' } as const;

// ---------- cookies ----------

export interface CookieFacts {
  name: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: string | null;
  attributes: string[];
  setOn: string;
}

/** Parses a redacted Set-Cookie header (`name=[redacted]; Path=/; Secure`). Values are never kept. */
export function parseSetCookie(header: string, setOn: string): CookieFacts | null {
  const [pair = '', ...rest] = header.split(';');
  const name = pair.split('=')[0]?.trim() ?? '';
  if (!name) {
    return null;
  }
  const attributes = rest.map((attribute) => attribute.trim()).filter(Boolean);
  const lower = attributes.map((attribute) => attribute.toLowerCase());
  const sameSite =
    lower.find((attribute) => attribute.startsWith('samesite='))?.split('=')[1] ?? null;
  return {
    name,
    secure: lower.includes('secure'),
    httpOnly: lower.includes('httponly'),
    sameSite,
    attributes,
    setOn,
  };
}

/** Every distinct cookie the site set (first occurrence wins), by name. */
export function collectCookies(input: CrawlAuditInput): Map<string, CookieFacts> {
  const cookies = new Map<string, CookieFacts>();
  for (const page of input.pages) {
    for (const header of page.meta?.cookies ?? []) {
      const cookie = parseSetCookie(header, documentUrl(page));
      if (cookie && !cookies.has(cookie.name)) {
        cookies.set(cookie.name, cookie);
      }
    }
  }
  return cookies;
}

/** Names that suggest a login/session cookie, which scripts should never be able to read. */
const SESSION_LIKE = /sess|sid|auth|token|login|secure_customer|jwt/i;

function cookieProblems(cookie: CookieFacts, httpsSite: boolean): string[] {
  const problems: string[] = [];
  if (httpsSite && !cookie.secure) {
    problems.push('missing Secure');
  }
  if (SESSION_LIKE.test(cookie.name) && !cookie.httpOnly) {
    problems.push('session-like cookie readable by scripts (no HttpOnly)');
  }
  if (cookie.sameSite === 'none' && !cookie.secure) {
    problems.push('SameSite=None without Secure (browsers reject it)');
  } else if (cookie.sameSite === null) {
    problems.push('no SameSite attribute (browsers fall back to Lax)');
  }
  return problems;
}

export const cookieFlags = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.cookies.flags',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'COOKIE',
  title: 'Cookie is missing security attributes',
  description:
    'Secure, HttpOnly and SameSite keep cookies off plain HTTP, away from scripts and out of cross-site requests.',
  recommendation: 'Set Secure and SameSite on every cookie, and HttpOnly on session cookies.',
  evaluate(input) {
    const cookies = collectCookies(input);
    const httpsSite = isHttps(input.origin);
    const managed = input.platformHosted === 'SHOPIFY';
    const findings: Finding[] = [];
    for (const cookie of cookies.values()) {
      const problems = cookieProblems(cookie, httpsSite);
      if (problems.length === 0) {
        continue;
      }
      const serious = problems.some(
        (problem) => problem.startsWith('missing Secure') || problem.startsWith('session-like'),
      );
      findings.push({
        entityKey: `cookie:${cookie.name}`,
        title: `Cookie “${cookie.name}”: ${problems[0]}`,
        detail: managed ? PLATFORM_MANAGED_NOTE : problems.join('; '),
        ...(managed
          ? { severity: 'INFO' as const, findingType: 'INFO' as const }
          : serious && SESSION_LIKE.test(cookie.name)
            ? { severity: 'MEDIUM' as const, findingType: 'WARNING' as const }
            : {}),
        evidence: [
          {
            kind: 'table',
            label: 'Cookie attributes (value never stored)',
            columns: ['Attribute', 'Value'],
            rows: [
              ['Name', cookie.name],
              ['Secure', cookie.secure ? 'yes' : 'no'],
              ['HttpOnly', cookie.httpOnly ? 'yes' : 'no'],
              ['SameSite', cookie.sameSite ?? '(not set)'],
              [
                'Other',
                cookie.attributes
                  .filter((a) => !/^(secure|httponly|samesite=)/i.test(a))
                  .join('; ') || '—',
              ],
            ],
          },
          { kind: 'url', label: 'Set by', url: cookie.setOn },
          { kind: 'list', label: 'Problems', items: problems },
        ],
      });
    }
    const keys = [...cookies.keys()].map((name) => `cookie:${name}`);
    return { applicable: cookies.size, findings, checked: keys };
  },
});

// ---------- mixed content ----------

const isInsecure = (resource: AuditResource): boolean => resource.url.startsWith('http://');
const ACTIVE_TYPES: ReadonlySet<AuditResource['type']> = new Set([
  'SCRIPT',
  'STYLESHEET',
  'IFRAME',
]);
/** Third-party scripts over HTTP are reported once per script by `sec.third_party.insecure_script`. */
const isActiveMixed = (resource: AuditResource): boolean =>
  ACTIVE_TYPES.has(resource.type) &&
  isInsecure(resource) &&
  !(resource.type === 'SCRIPT' && resource.thirdParty);

export const mixedActiveContent = pageRule({
  ...security,
  id: 'sec.content.mixed_active',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'HTTPS page loads scripts, styles or frames over HTTP',
  description:
    'Browsers block active mixed content, so these parts of the page break — and could be tampered with.',
  recommendation:
    'Load every script, stylesheet and iframe over https:// (or a protocol-relative theme asset URL).',
  appliesTo: (page) => isHttps(documentUrl(page)),
  check: (page) => {
    const insecure = page.resources.filter(isActiveMixed);
    return insecure.length === 0
      ? null
      : {
          detail: `${insecure.length} insecure resource(s)`,
          evidence: [
            evidenceList(
              'Insecure resources',
              insecure.map((resource) => `${resource.type}: ${resource.url}`),
            ),
          ],
        };
  },
});

export const mixedPassiveContent = pageRule({
  ...security,
  id: 'sec.content.mixed_passive',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'HTTPS page loads images over HTTP',
  description: 'Browsers upgrade or block insecure images and show a "not fully secure" padlock.',
  recommendation:
    'Serve images over https:// (re-upload to Shopify Files if the old host has no HTTPS).',
  appliesTo: (page) => isHttps(documentUrl(page)),
  check: (page) => {
    const insecure = page.resources.filter(
      (resource) => resource.type === 'IMAGE' && isInsecure(resource),
    );
    return insecure.length === 0
      ? null
      : {
          detail: `${insecure.length} insecure image(s)`,
          evidence: [
            evidenceList(
              'Insecure images',
              insecure.map((resource) => resource.url),
            ),
          ],
        };
  },
});

// ---------- third parties ----------

const PLATFORM_HOSTS =
  /(^|\.)(shopify\.com|shopifycdn\.com|shopifysvc\.com|shopifycloud\.com|shop\.app)$/i;

interface ThirdPartyUse {
  url: string;
  type: AuditResource['type'];
  page: string;
}

function thirdPartyActive(input: CrawlAuditInput): ThirdPartyUse[] {
  return documents(input).flatMap((page) =>
    page.resources
      .filter(
        (resource) =>
          resource.thirdParty && (resource.type === 'SCRIPT' || resource.type === 'IFRAME'),
      )
      .map((resource) => ({ url: resource.url, type: resource.type, page: documentUrl(page) })),
  );
}

export interface ThirdPartyDomain {
  host: string;
  owner: 'PLATFORM' | 'THIRD_PARTY';
  types: string[];
  urls: number;
  pages: number;
}

/** External script/iframe hosts with usage counts, most widely used first. */
export function thirdPartyDomains(input: CrawlAuditInput): ThirdPartyDomain[] {
  const byHost = groupBy(thirdPartyActive(input), (use) => hostOf(use.url) ?? use.url);
  return [...byHost]
    .map(([host, uses]) => ({
      host,
      owner: PLATFORM_HOSTS.test(host) ? ('PLATFORM' as const) : ('THIRD_PARTY' as const),
      types: [...new Set(uses.map((use) => use.type.toLowerCase()))],
      urls: new Set(uses.map((use) => use.url)).size,
      pages: new Set(uses.map((use) => use.page)).size,
    }))
    .sort((a, b) => b.pages - a.pages || a.host.localeCompare(b.host));
}

export const thirdPartyInventory = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.third_party.inventory',
  severity: 'INFO',
  findingType: 'INFO',
  scope: 'SITE',
  title: 'Third-party script inventory',
  description:
    'Every external script runs with full access to the page, including checkout links and forms.',
  recommendation: 'Review the list regularly and remove apps or tags you no longer use.',
  evaluate(input) {
    const docs = documents(input);
    if (docs.length === 0) {
      return { applicable: 0, findings: [] };
    }
    const rows = thirdPartyDomains(input);
    const findings: Finding[] =
      rows.length === 0
        ? []
        : [
            {
              entityKey: 'site',
              title: `${rows.length} external script/frame domain(s) in use`,
              evidence: [
                {
                  kind: 'table',
                  label: 'Domains',
                  columns: ['Domain', 'Owner', 'Types', 'Distinct URLs', 'Pages'],
                  rows: rows
                    .slice(0, MAX_EVIDENCE_ITEMS)
                    .map((row) => [
                      row.host,
                      row.owner === 'PLATFORM' ? 'Platform' : 'Third party',
                      row.types.join(', '),
                      String(row.urls),
                      String(row.pages),
                    ]),
                  ...(rows.length > MAX_EVIDENCE_ITEMS ? { total: rows.length } : {}),
                },
              ],
            },
          ];
    return { applicable: 1, findings, checked: ['site'] };
  },
});

export const insecureThirdPartyScript = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.third_party.insecure_script',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'GROUP',
  title: 'Third-party script loaded over HTTP',
  description:
    'Anyone on the network path can replace an HTTP script with malicious code (e.g. card skimmers).',
  recommendation: 'Switch the script URL to https:// or remove the app/tag that injects it.',
  evaluate(input) {
    const scripts = groupBy(
      thirdPartyActive(input).filter((use) => use.type === 'SCRIPT'),
      (use) => use.url,
    );
    const findings: Finding[] = [...scripts]
      .filter(([url]) => url.startsWith('http://'))
      .map(([url, uses]) => ({
        entityKey: `script:${url}`,
        pageUrl: uses[0]?.page ?? null,
        evidence: [
          { kind: 'url', label: 'Script', url },
          evidenceList('Loaded on', [...new Set(uses.map((use) => use.page))]),
        ],
      }));
    return {
      applicable: scripts.size,
      findings,
      checked: [...scripts.keys()].map((url) => `script:${url}`),
    };
  },
});

// ---------- exposed secrets ----------

export const secretPattern = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.exposure.secret_pattern',
  severity: 'CRITICAL',
  findingType: 'DEFECT',
  scope: 'SITE',
  title: 'Credential exposed in page source',
  description:
    'Anyone can read page source. A private credential there lets attackers use your accounts (orders, customers, payments).',
  recommendation:
    'Revoke and rotate the credential immediately, then remove it from the theme/app code. Never put private keys in Liquid or JS.',
  evaluate(input) {
    const scanned = documents(input).length;
    const byHash = groupBy(input.secrets, (secret) => secret.hash);
    const findings: Finding[] = [...byHash].map(([hash, matches]) => {
      const first = matches[0];
      const pages = [...new Set(matches.map((match) => match.pageUrl))];
      const evidence: EvidenceItem[] = [
        { kind: 'text', label: 'Type', value: first?.label ?? 'Secret' },
        { kind: 'code', label: 'Redacted value', code: first?.redacted ?? '' },
        evidenceList('Found on', pages),
      ];
      return {
        entityKey: `secret:${hash}`,
        pageUrl: pages[0] ?? null,
        title: `${first?.label ?? 'Credential'} exposed in page source`,
        severity: first?.severity,
        findingType: first?.findingType,
        evidence,
      };
    });
    return { applicable: scanned, findings, checked: findings.map((finding) => finding.entityKey) };
  },
});

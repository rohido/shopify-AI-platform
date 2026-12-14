import {
  type EvidenceItem,
  evidenceList,
  MAX_EVIDENCE_ITEMS,
  type ThirdPartyCategory,
} from '@qa/core';
import { profileOf } from '../../third-parties.js';
import type {
  AuditResource,
  CrawlAuditInput,
  Finding,
  SecretLocation,
  SecretMatch,
} from '../../types.js';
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

/** `TAG_MANAGER` → `tag manager`. */
export const categoryLabel = (category: ThirdPartyCategory) =>
  category.toLowerCase().replace('_', ' ');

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
  category: ThirdPartyCategory;
  vendor: string | null;
  types: string[];
  urls: number;
  pages: number;
  /** Its script and frame addresses, and the pages loading them. */
  resourceUrls: string[];
  scriptUrls: string[];
  pageUrls: string[];
}

/** External script/iframe hosts with what they are and where used, most widely used first. */
export function thirdPartyDomains(input: CrawlAuditInput): ThirdPartyDomain[] {
  const byHost = groupBy(thirdPartyActive(input), (use) => hostOf(use.url) ?? use.url);
  return [...byHost]
    .map(([host, uses]) => {
      const { vendor, category } = profileOf(host);
      const pageUrls = [...new Set(uses.map((use) => use.page))];
      const resourceUrls = [...new Set(uses.map((use) => use.url))];
      return {
        host,
        owner: category === 'PLATFORM' ? ('PLATFORM' as const) : ('THIRD_PARTY' as const),
        category,
        vendor,
        types: [...new Set(uses.map((use) => use.type.toLowerCase()))],
        urls: resourceUrls.length,
        pages: pageUrls.length,
        resourceUrls,
        scriptUrls: [...new Set(uses.filter((use) => use.type === 'SCRIPT').map((use) => use.url))],
        pageUrls,
      };
    })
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
                  columns: [
                    'Domain',
                    'What it is',
                    'Types',
                    'Distinct URLs',
                    'Pages',
                    'First seen',
                  ],
                  rows: rows
                    .slice(0, MAX_EVIDENCE_ITEMS)
                    .map((row) => [
                      row.host,
                      row.vendor
                        ? `${row.vendor} (${categoryLabel(row.category)})`
                        : 'Unknown vendor',
                      row.types.join(', '),
                      String(row.urls),
                      String(row.pages),
                      input.thirdParty?.known?.[row.host]?.slice(0, 10) ??
                        (input.thirdParty?.known ? 'this audit' : '—'),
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

const SEEN_IN: Record<SecretLocation['via'], string> = {
  PAGE: 'page source',
  SCRIPT: 'a script',
  SOURCE_MAP: 'a source map',
  FILE: 'an exposed file',
};

/** A sighting in words: the page or script, or the original file inside a source map. */
const placeOf = ({ via, url, file }: SecretLocation) =>
  via === 'SOURCE_MAP' && file ? `${url} (${file})` : url;

/** One finding per secret, however often it was seen; the surest sighting speaks for all. */
function secretFindings(matches: readonly SecretMatch[]): Finding[] {
  return [...groupBy(matches, (match) => match.hash)].map(([hash, sightings]) => {
    const best = sightings.reduce((surest, match) =>
      match.confidence > surest.confidence ? match : surest,
    );
    const pages = sightings.filter((match) => match.location.via === 'PAGE');
    const evidence: EvidenceItem[] = [
      { kind: 'text', label: 'Type', value: best.label },
      { kind: 'code', label: 'Redacted value', code: best.redacted },
      { kind: 'text', label: 'Why it looks real', value: best.basis },
      evidenceList('Found in', [...new Set(sightings.map((match) => placeOf(match.location)))]),
    ];
    return {
      entityKey: `secret:${hash}`,
      pageUrl: pages[0]?.location.url ?? null,
      title: `${best.label} exposed in ${SEEN_IN[best.location.via]}`,
      severity: best.severity,
      findingType: best.findingType,
      confidence: best.confidence,
      evidence,
    };
  });
}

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
    const findings = secretFindings(input.secrets.filter((match) => match.location.via === 'PAGE'));
    return {
      applicable: documents(input).length,
      findings,
      checked: findings.map((finding) => finding.entityKey),
    };
  },
});

export const secretInCode = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.exposure.secret_in_code',
  severity: 'CRITICAL',
  findingType: 'DEFECT',
  scope: 'SITE',
  title: 'Credential exposed in the site’s scripts',
  description:
    'Every visitor downloads the site’s scripts, and anyone can fetch their public source maps. A private credential in them lets attackers use your accounts.',
  recommendation:
    'Revoke and rotate the credential, then remove it from the code or build that makes the script. Keys belong on a server, never in code a browser downloads.',
  evaluate(input) {
    const scripts = input.scripts ?? null;
    const findings = secretFindings(
      input.secrets.filter(
        (match) => match.location.via === 'SCRIPT' || match.location.via === 'SOURCE_MAP',
      ),
    );
    return {
      applicable: scripts?.scanned.length ?? 0,
      findings,
      checked: findings.map((finding) => finding.entityKey),
      // Scripts this audit didn't read can't vouch that a secret in them is gone (D-057).
      partial: !scripts || scripts.skipped.length > 0,
    };
  },
});

// ---------- public source maps ----------

/** A script's identity across deploys: its address without the cache-busting query. */
const scriptKey = (url: string) => `source-map:${url.split(/[?#]/, 1)[0] ?? url}`;

export const sourceMapPublic = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.exposure.source_map',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'SITE',
  title: 'Original code published through a source map',
  description:
    'A public source map rebuilds the original code of a script, comments and file names included: it shows attackers how the site works and anything left in the code.',
  recommendation:
    'Don’t publish source maps for production scripts, or upload them only to your error-tracking service.',
  evaluate(input) {
    const scanned = input.scripts?.scanned ?? [];
    const findings: Finding[] = scanned.flatMap((script) => {
      const map = script.sourceMap;
      if (!map) {
        return [];
      }
      const name = new URL(script.url).pathname.split('/').pop() || script.url;
      return [
        {
          entityKey: scriptKey(script.url),
          pageUrl: null,
          title: `Source map published for ${name}`,
          evidence: [
            { kind: 'url', label: 'Script', url: script.url },
            map.url
              ? { kind: 'url', label: 'Source map', url: map.url }
              : { kind: 'text', label: 'Source map', value: 'Inlined in the script' },
            {
              kind: 'text',
              label: 'Original files',
              value: `${map.files} listed, ${map.withContent} with their full code`,
            },
          ],
        },
      ];
    });
    return {
      applicable: scanned.length,
      findings,
      checked: scanned.map((script) => scriptKey(script.url)),
      partial: !input.scripts || input.scripts.skipped.length > 0,
    };
  },
});

// ---------- sensitive files ----------

export const sensitiveFile = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.exposure.sensitive_file',
  severity: 'CRITICAL',
  findingType: 'DEFECT',
  scope: 'SITE',
  title: 'Sensitive file publicly readable',
  description:
    'Files like an environment file, a Git repository or a database dump hold passwords, keys and code. Anyone who knows the address can download them.',
  recommendation:
    'Remove the file from the web root (or block it in the server configuration), then rotate every credential it held.',
  evaluate(input) {
    const files = input.files ?? null;
    const findings: Finding[] = (files?.exposed ?? []).map((file) => {
      const evidence: EvidenceItem[] = [
        { kind: 'url', label: 'Address', url: new URL(file.path, input.origin).href },
        ...(file.reveals.length > 0 ? [evidenceList('What it gives away', file.reveals)] : []),
        ...(file.credentials.length > 0
          ? [evidenceList('Credentials inside (redacted)', file.credentials)]
          : []),
      ];
      return {
        entityKey: `file:${file.path}`,
        pageUrl: null,
        title: `${file.label} publicly readable at ${file.path}`,
        severity: file.severity,
        findingType: file.findingType,
        evidence,
      };
    });
    return {
      applicable: files?.probed.length ?? 0,
      findings,
      checked: (files?.probed ?? []).map((path) => `file:${path}`),
      // Not probed (lower level, platform-hosted) or not answered: nothing to vouch for.
      partial: !files || files.unreachable.length > 0,
    };
  },
});

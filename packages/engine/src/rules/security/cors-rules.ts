import { evidenceList, type FindingType, type Severity } from '@qa/core';
import { type CrawlAuditInput, defineRule, type Finding } from '../../types.js';
import { documentUrl } from '../helpers.js';
import { platformInfo } from './transport-rules.js';

/**
 * CORS headers the site's own responses carry anyway (P11-05, D-061). The audit never sends an
 * Origin of its own, so only a fixed policy shows up — and that is what these checks judge.
 */

const security = { module: 'SECURITY', category: 'SECURITY' } as const;

export type CorsKind = 'NULL_ORIGIN' | 'HTTP_ORIGIN' | 'DEV_ORIGIN' | 'INVALID';

export interface CorsProblem {
  kind: CorsKind;
  severity: Severity;
  findingType: FindingType;
  reason: string;
}

const KIND_TITLES: Record<CorsKind, string> = {
  NULL_ORIGIN: 'CORS trusts the "null" origin',
  HTTP_ORIGIN: 'CORS trusts an origin served over plain HTTP',
  DEV_ORIGIN: 'CORS trusts a development address',
  INVALID: 'CORS header that browsers refuse',
};

/** Loopback, private-network and reserved development names. */
const DEVELOPMENT_HOST =
  /^(?:localhost|.+\.localhost|.+\.local|.+\.test|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|\[::1\])$/i;

const SEVERITY_ORDER: readonly Severity[] = ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

/** What is wrong with one response's CORS headers, or null when nothing is. */
export function corsProblem(
  allowOrigin: string,
  credentials: boolean,
  siteOrigins: ReadonlySet<string>,
): CorsProblem | null {
  const value = allowOrigin.trim();
  const invalid = (reason: string): CorsProblem => ({
    kind: 'INVALID',
    severity: 'LOW',
    findingType: 'RECOMMENDATION',
    reason,
  });
  if (/[\s,]/.test(value)) {
    return invalid(`Lists several origins ("${value}"); browsers accept exactly one`);
  }
  if (value === '*') {
    // Public responses may be read by anyone; browsers refuse the wildcard with credentials.
    return credentials
      ? invalid('Allows any origin with credentials, a combination browsers refuse')
      : null;
  }
  if (value.toLowerCase() === 'null') {
    return credentials
      ? {
          kind: 'NULL_ORIGIN',
          severity: 'HIGH',
          findingType: 'DEFECT',
          reason:
            'Trusts the "null" origin with credentials: any site can read signed-in visitors’ responses from a sandboxed frame',
        }
      : {
          kind: 'NULL_ORIGIN',
          severity: 'MEDIUM',
          findingType: 'WARNING',
          reason: 'Trusts the "null" origin, which sandboxed frames of any site use',
        };
  }
  let origin: URL;
  try {
    origin = new URL(value);
  } catch {
    return invalid(`"${value}" isn’t an origin`);
  }
  if (siteOrigins.has(origin.origin)) {
    return null;
  }
  const withCredentials = credentials ? ', with credentials' : '';
  if (DEVELOPMENT_HOST.test(origin.hostname)) {
    return {
      kind: 'DEV_ORIGIN',
      severity: credentials ? 'MEDIUM' : 'LOW',
      findingType: 'WARNING',
      reason: `Trusts a development address (${origin.origin})${withCredentials}`,
    };
  }
  if (origin.protocol === 'http:') {
    return {
      kind: 'HTTP_ORIGIN',
      severity: credentials ? 'HIGH' : 'LOW',
      findingType: 'WARNING',
      reason: `Trusts ${origin.origin}, served over plain HTTP${withCredentials}: anyone on its network path can act as it`,
    };
  }
  return null;
}

interface ObservedResponse {
  url: string;
  allowOrigin: string;
  credentials: boolean;
}

/** The site's own responses this audit received that carry Access-Control-Allow-Origin. */
export function corsResponses(input: CrawlAuditInput): ObservedResponse[] {
  const byUrl = new Map<string, ObservedResponse>();
  const add = (url: string, headers: Readonly<Record<string, string>>) => {
    const allowOrigin = headers['access-control-allow-origin'];
    if (allowOrigin !== undefined && !byUrl.has(url)) {
      const credentials = headers['access-control-allow-credentials']?.trim().toLowerCase();
      byUrl.set(url, { url, allowOrigin, credentials: credentials === 'true' });
    }
  };
  for (const page of input.pages) {
    add(documentUrl(page), page.meta?.headers ?? {});
  }
  for (const page of input.login?.pages ?? []) {
    add(page.finalUrl, page.headers);
  }
  return [...byUrl.values()];
}

/** The site's own origins: trusting itself is no problem. */
function siteOriginsOf(input: CrawlAuditInput): Set<string> {
  return new Set([
    new URL(input.origin).origin,
    ...input.siteHosts.flatMap((host) => [`https://${host}`, `http://${host}`]),
  ]);
}

const worst = (problems: readonly CorsProblem[]): CorsProblem =>
  problems.reduce((a, b) =>
    SEVERITY_ORDER.indexOf(b.severity) > SEVERITY_ORDER.indexOf(a.severity) ? b : a,
  );

const CORS_KINDS = Object.keys(KIND_TITLES) as CorsKind[];
const entityKeyOf = (kind: CorsKind) => `cors:${kind.toLowerCase()}`;

export const corsMisconfiguration = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.headers.cors',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'SITE',
  title: 'CORS headers trust origins they shouldn’t',
  description:
    'Access-Control-Allow-Origin decides which other sites may read the store’s responses in a visitor’s browser — with the visitor’s session when credentials are allowed.',
  recommendation:
    'Allow only your own HTTPS origins (or none), never "null" or development addresses, and allow credentials only for origins you control.',
  evaluate(input) {
    const observed = input.pages.some((page) => page.meta) || (input.login?.pages.length ?? 0) > 0;
    if (!observed) {
      return { applicable: 0, findings: [] };
    }
    const siteOrigins = siteOriginsOf(input);
    const problems = corsResponses(input).flatMap((response) => {
      const problem = corsProblem(response.allowOrigin, response.credentials, siteOrigins);
      return problem ? [{ response, problem }] : [];
    });
    const findings: Finding[] = CORS_KINDS.flatMap((kind) => {
      const group = problems.filter(({ problem }) => problem.kind === kind);
      if (group.length === 0) {
        return [];
      }
      const top = worst(group.map(({ problem }) => problem));
      const headerLines = [
        ...new Set(
          group.map(
            ({ response }) =>
              `access-control-allow-origin: ${response.allowOrigin}\naccess-control-allow-credentials: ${response.credentials}`,
          ),
        ),
      ];
      return [
        {
          entityKey: entityKeyOf(kind),
          title: KIND_TITLES[kind],
          detail: top.reason,
          severity: top.severity,
          findingType: top.findingType,
          evidence: [
            { kind: 'code', label: 'Response headers', code: headerLines.join('\n\n') },
            evidenceList(
              'Responses',
              group.map(({ response }) => response.url),
            ),
          ],
          ...(input.platformHosted === 'SHOPIFY' ? platformInfo(KIND_TITLES[kind]) : {}),
        },
      ];
    });
    // CORS comes from the server's configuration, the same on every response that has it.
    return { applicable: 1, findings, checked: CORS_KINDS.map(entityKeyOf) };
  },
});

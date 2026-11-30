import type { EvidenceItem, FindingType, Severity } from '@qa/core';
import { z } from 'zod';
import type { CrawlAuditInput, Finding } from '../../types.js';
import { defineRule } from '../../types.js';
import { documentUrl, isHttps, primaryPage } from '../helpers.js';

const security = { module: 'SECURITY', category: 'SECURITY' } as const;
const DAY_MS = 86_400_000;

/** Hosted platforms set these themselves, so a gap is context for the merchant, not a defect. */
export const PLATFORM_MANAGED_NOTE =
  'Managed by Shopify on hosted storefronts — no action needed from the merchant.';

const platformInfo = (title: string): Partial<Finding> => ({
  severity: 'INFO',
  findingType: 'INFO',
  title: `${title} (platform-managed)`,
  detail: PLATFORM_MANAGED_NOTE,
});

// ---------- HTTPS & TLS ----------

export const httpsUnavailable = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.transport.https_unavailable',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'SITE',
  title: 'HTTPS is not available',
  description:
    'Without HTTPS, browsers mark the store "Not secure" and traffic can be read or altered.',
  recommendation: 'Enable SSL for the domain (Shopify: Settings → Domains; certificates are free).',
  evaluate(input) {
    const https = input.transport?.https;
    if (!https) {
      return { applicable: 0, findings: [] };
    }
    const findings: Finding[] = https.reachable
      ? []
      : [
          {
            entityKey: 'https',
            evidence: [
              { kind: 'text', label: 'Host', value: new URL(input.origin).hostname },
              {
                kind: 'text',
                label: 'Error',
                value: https.authorizationError ?? 'Connection to port 443 failed',
              },
            ],
          },
        ];
    return { applicable: 1, findings, checked: ['https'] };
  },
});

export const httpNotRedirected = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.transport.http_not_redirected',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'SITE',
  title: 'HTTP doesn’t redirect to HTTPS',
  description: 'Visitors who type the bare domain should land on the encrypted site automatically.',
  recommendation: 'Redirect every http:// request to https:// with a permanent (301/308) redirect.',
  evaluate(input) {
    const probe = input.transport?.httpRedirect;
    if (!probe) {
      return { applicable: 0, findings: [] };
    }
    const finding = httpRedirectProblem(probe, `http://${new URL(input.origin).host}/`);
    return { applicable: 1, findings: finding ? [finding] : [], checked: ['http-redirect'] };
  },
});

function httpRedirectProblem(
  probe: NonNullable<NonNullable<CrawlAuditInput['transport']>['httpRedirect']>,
  url: string,
): Finding | null {
  const evidence: EvidenceItem[] = [
    { kind: 'url', label: 'Requested', url },
    {
      kind: 'text',
      label: 'Response',
      value:
        probe.status === null
          ? `No response (${probe.error ?? 'unknown'})`
          : `HTTP ${probe.status}`,
    },
    ...(probe.location ? [{ kind: 'url' as const, label: 'Location', url: probe.location }] : []),
  ];
  const base = { entityKey: 'http-redirect', evidence };
  if (probe.status === null) {
    // Port 80 closed: nothing is served in clear text, but typed-in http:// URLs fail.
    return {
      ...base,
      title: 'HTTP (port 80) did not respond',
      severity: 'INFO',
      findingType: 'INFO',
    };
  }
  const redirects = probe.status >= 300 && probe.status < 400;
  if (!redirects || !probe.location?.startsWith('https://')) {
    return base;
  }
  if (probe.status === 302 || probe.status === 303 || probe.status === 307) {
    return {
      ...base,
      title: 'HTTP redirects to HTTPS temporarily',
      severity: 'LOW',
      findingType: 'RECOMMENDATION',
    };
  }
  return null;
}

export const certificateInvalid = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.tls.certificate_invalid',
  severity: 'CRITICAL',
  findingType: 'DEFECT',
  scope: 'SITE',
  title: 'TLS certificate is invalid',
  description: 'Browsers show a full-page security warning, so almost every visitor leaves.',
  recommendation: 'Renew or reissue the certificate for this exact hostname with a complete chain.',
  evaluate(input) {
    const https = input.transport?.https;
    if (!https?.reachable) {
      return { applicable: 0, findings: [] };
    }
    const findings: Finding[] = https.authorized
      ? []
      : [
          {
            entityKey: 'tls-certificate',
            detail: https.authorizationError ?? undefined,
            evidence: [
              {
                kind: 'text',
                label: 'Validation error',
                value: https.authorizationError ?? 'unknown',
              },
              { kind: 'text', label: 'Issuer', value: https.issuer ?? 'unknown' },
              { kind: 'text', label: 'Valid until', value: https.validTo ?? 'unknown' },
            ],
          },
        ];
    return { applicable: 1, findings, checked: ['tls-certificate'] };
  },
});

export const certificateExpiring = defineRule<CrawlAuditInput, { days: number }>({
  ...security,
  id: 'sec.tls.certificate_expiring',
  severity: 'HIGH',
  findingType: 'WARNING',
  scope: 'SITE',
  title: 'TLS certificate expires soon',
  description: 'When it expires, browsers block the store with a security warning.',
  recommendation:
    'Check that automatic renewal works (Shopify renews its certificates automatically).',
  options: z.object({ days: z.number().int().min(1).max(90).default(14) }),
  evaluate(input, { days }) {
    const https = input.transport?.https;
    const validTo = https?.validTo ? Date.parse(https.validTo) : Number.NaN;
    if (!https?.reachable || !https.authorized || Number.isNaN(validTo)) {
      return { applicable: 0, findings: [] };
    }
    const daysLeft = Math.floor((validTo - Date.parse(input.now)) / DAY_MS);
    const findings: Finding[] =
      daysLeft >= days
        ? []
        : [
            {
              entityKey: 'tls-certificate',
              title: `TLS certificate expires in ${Math.max(daysLeft, 0)} day(s)`,
              evidence: [
                { kind: 'text', label: 'Valid until', value: https.validTo ?? '' },
                { kind: 'text', label: 'Issuer', value: https.issuer ?? 'unknown' },
              ],
            },
          ];
    return { applicable: 1, findings, checked: ['tls-certificate'] };
  },
});

// ---------- response headers (home page) ----------

function headerRule<Options = undefined>(spec: {
  id: string;
  title: string;
  description: string;
  recommendation: string;
  severity: Severity;
  findingType: FindingType;
  httpsOnly?: boolean;
  options?: z.ZodType<Options>;
  /** Header names shown as evidence. */
  headers: string[];
  /** A short explanation of what's wrong, or null when the headers are fine. */
  problem: (headers: Readonly<Record<string, string>>, options: Options) => string | null;
}) {
  const { httpsOnly, headers: shown, problem, ...meta } = spec;
  return defineRule<CrawlAuditInput, Options>({
    ...security,
    ...meta,
    scope: 'SITE',
    evaluate(input, options) {
      const page = primaryPage(input);
      if (!page || (httpsOnly && !isHttps(documentUrl(page)))) {
        return { applicable: 0, findings: [] };
      }
      const headers = page.meta?.headers ?? {};
      const issue = problem(headers, options);
      if (!issue) {
        return { applicable: 1, findings: [], checked: ['site'] };
      }
      const finding: Finding = {
        entityKey: 'site',
        pageUrl: documentUrl(page),
        detail: issue,
        evidence: [
          { kind: 'url', label: 'Checked on', url: documentUrl(page) },
          {
            kind: 'code',
            label: 'Response headers',
            code: shown.map((name) => `${name}: ${headers[name] ?? '(not sent)'}`).join('\n'),
          },
        ],
        ...(input.platformHosted === 'SHOPIFY' ? platformInfo(spec.title) : {}),
      };
      return { applicable: 1, findings: [finding], checked: ['site'] };
    },
  });
}

const SIX_MONTHS_SECONDS = 15_552_000;

export const hstsHeader = headerRule<{ minMaxAge: number }>({
  id: 'sec.headers.hsts',
  title: 'HSTS is missing or too short',
  description:
    'Strict-Transport-Security makes browsers refuse plain-HTTP connections to the store.',
  recommendation: 'Send "Strict-Transport-Security: max-age=31536000; includeSubDomains".',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  httpsOnly: true,
  options: z.object({
    minMaxAge: z.number().int().min(0).max(63_072_000).default(SIX_MONTHS_SECONDS),
  }),
  headers: ['strict-transport-security'],
  problem: (headers, { minMaxAge }) => {
    const value = headers['strict-transport-security'];
    if (!value) {
      return 'Header not sent';
    }
    const maxAge = Number(/max-age\s*=\s*"?(\d+)/i.exec(value)?.[1] ?? Number.NaN);
    if (Number.isNaN(maxAge)) {
      return 'max-age is missing';
    }
    return maxAge < minMaxAge
      ? `max-age is ${Math.round(maxAge / 86_400)} days (recommended ≥ ${Math.round(minMaxAge / 86_400)})`
      : null;
  },
});

export const cspHeader = headerRule({
  id: 'sec.headers.csp',
  title: 'No Content-Security-Policy',
  description:
    'A CSP limits where scripts may load from, reducing the impact of injected or compromised scripts.',
  recommendation: 'Start with a report-only policy listing your app domains, then enforce it.',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  headers: ['content-security-policy'],
  problem: (headers) => (headers['content-security-policy'] ? null : 'Header not sent'),
});

export const contentTypeOptionsHeader = headerRule({
  id: 'sec.headers.x_content_type_options',
  title: 'X-Content-Type-Options is not "nosniff"',
  description:
    'Stops browsers from guessing file types, which can turn uploads into executable scripts.',
  recommendation: 'Send "X-Content-Type-Options: nosniff".',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  headers: ['x-content-type-options'],
  problem: (headers) => {
    const value = headers['x-content-type-options'];
    if (!value) {
      return 'Header not sent';
    }
    return value.trim().toLowerCase() === 'nosniff' ? null : `Unexpected value "${value}"`;
  },
});

export const referrerPolicyHeader = headerRule({
  id: 'sec.headers.referrer_policy',
  title: 'Referrer-Policy is missing or leaky',
  description:
    'Controls how much of your URLs (which may include order or search details) other sites receive.',
  recommendation: 'Send "Referrer-Policy: strict-origin-when-cross-origin".',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  headers: ['referrer-policy'],
  problem: (headers) => {
    const value = headers['referrer-policy']?.toLowerCase();
    if (!value) {
      return 'Header not sent (browsers default to strict-origin-when-cross-origin)';
    }
    return /unsafe-url|no-referrer-when-downgrade/.test(value)
      ? `"${value}" sends full URLs to other sites`
      : null;
  },
});

export const permissionsPolicyHeader = headerRule({
  id: 'sec.headers.permissions_policy',
  title: 'No Permissions-Policy',
  description:
    'Lets the store switch off browser features (camera, microphone, geolocation) that scripts could abuse.',
  recommendation:
    'Send a Permissions-Policy disabling features you don’t use, e.g. "camera=(), microphone=()".',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  headers: ['permissions-policy'],
  problem: (headers) => (headers['permissions-policy'] ? null : 'Header not sent'),
});

export const frameProtectionHeader = headerRule({
  id: 'sec.headers.frame_protection',
  title: 'Pages can be framed by other sites',
  description:
    'Without frame protection, attackers can overlay the store in an invisible frame (clickjacking).',
  recommendation:
    'Send "Content-Security-Policy: frame-ancestors \'self\'" (or X-Frame-Options: SAMEORIGIN).',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  headers: ['x-frame-options', 'content-security-policy'],
  problem: (headers) => {
    const frameOptions = headers['x-frame-options']?.trim().toUpperCase();
    const frameAncestors = /frame-ancestors/i.test(headers['content-security-policy'] ?? '');
    return frameOptions === 'DENY' || frameOptions === 'SAMEORIGIN' || frameAncestors
      ? null
      : 'Neither X-Frame-Options nor CSP frame-ancestors is set';
  },
});

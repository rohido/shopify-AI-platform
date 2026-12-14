import { type EvidenceItem, evidenceList, MAX_EVIDENCE_ITEMS } from '@qa/core';
import { z } from 'zod';
import { suspicionOf } from '../../third-parties.js';
import { type CrawlAuditInput, defineRule, type Finding } from '../../types.js';
import { categoryLabel, type ThirdPartyDomain, thirdPartyDomains } from './content-rules.js';

/**
 * Third-party risk (P11-04, D-060): domains that look like trouble, domains no earlier audit saw,
 * and how much of the storefront runs on other companies' code. The platform's own domains are
 * left out: they are the storefront.
 */

const security = { module: 'SECURITY', category: 'SECURITY' } as const;

const strangers = (input: CrawlAuditInput) =>
  thirdPartyDomains(input).filter((domain) => domain.owner === 'THIRD_PARTY');

const whereUsed = (domain: ThirdPartyDomain): EvidenceItem[] => [
  evidenceList('Scripts and frames', domain.resourceUrls),
  evidenceList('Loaded on', domain.pageUrls),
];

export const suspiciousThirdParty = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.third_party.suspicious_source',
  severity: 'HIGH',
  findingType: 'WARNING',
  scope: 'GROUP',
  title: 'Script loaded from a suspicious domain',
  description:
    'Card skimmers hide behind domains that look harmless: a hijacked library host, a name a letter away from a known vendor, a bare IP address or a throwaway tunnel.',
  recommendation:
    'Find the app, tag or theme edit that loads it; unless someone can vouch for it, remove it at once and check checkout and payment pages for injected code.',
  evaluate(input) {
    const context = input.thirdParty ?? null;
    const domains = strangers(input);
    const findings: Finding[] = domains.flatMap((domain) => {
      const suspicion = suspicionOf(domain.host, context?.blocklist ?? null);
      if (!suspicion) {
        return [];
      }
      const critical = suspicion.severity === 'CRITICAL';
      return [
        {
          entityKey: `domain:${domain.host}`,
          pageUrl: domain.pageUrls[0] ?? null,
          title: `${critical ? 'Known malicious' : 'Suspicious'} script domain: ${domain.host}`,
          severity: suspicion.severity,
          findingType: critical ? 'DEFECT' : 'WARNING',
          confidence: critical ? 0.95 : 0.6,
          evidence: [evidenceList('Why', suspicion.reasons), ...whereUsed(domain)],
        },
      ];
    });
    return {
      applicable: domains.length,
      findings,
      checked: domains.map((domain) => `domain:${domain.host}`),
      // Without the configured blocklist this run can't say a domain is off it.
      partial: context?.blocklistMissing === true,
    };
  },
});

export const newThirdParty = defineRule<CrawlAuditInput>({
  ...security,
  id: 'sec.third_party.new_domain',
  severity: 'HIGH',
  findingType: 'WARNING',
  scope: 'GROUP',
  title: 'New third-party domain since the last audit',
  description:
    'A domain no earlier audit saw now runs code on the storefront. Skimmers arrive this way: through a compromised app, a tag or a theme edit.',
  recommendation:
    'Confirm someone added it on purpose (a new app or tag). If nobody did, remove it and review recent theme and app changes.',
  evaluate(input) {
    const known = input.thirdParty?.known ?? null;
    if (!known) {
      // The first audit sets the baseline: nothing is "new" yet.
      return { applicable: 0, findings: [], partial: true };
    }
    const domains = strangers(input);
    const findings: Finding[] = domains
      .filter((domain) => known[domain.host] === undefined)
      .map((domain) => ({
        entityKey: `new-domain:${domain.host}`,
        pageUrl: domain.pageUrls[0] ?? null,
        title: `New third-party domain: ${domain.host}`,
        // A known vendor is most likely an app someone just installed.
        severity: domain.vendor ? 'LOW' : 'HIGH',
        evidence: [
          {
            kind: 'text',
            label: 'What it is',
            value: domain.vendor
              ? `${domain.vendor} (${categoryLabel(domain.category)})`
              : 'Not a vendor we know',
          },
          ...whereUsed(domain),
        ],
      }));
    return {
      applicable: domains.length,
      findings,
      checked: domains.map((domain) => `new-domain:${domain.host}`),
    };
  },
});

export const thirdPartyWeight = defineRule({
  ...security,
  id: 'sec.third_party.weight',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'SITE',
  title: 'Storefront relies on many third parties',
  description:
    'Every third-party domain is another company whose code runs on the storefront: more to trust, more to slow pages down.',
  recommendation:
    'Remove apps and tags you no longer use, and prefer apps that load their code only on the pages that need it.',
  options: z.object({
    maxDomains: z.number().int().min(1).max(500).default(20),
    maxScriptKb: z.number().int().min(10).max(100_000).default(1_000),
  }),
  evaluate(input: CrawlAuditInput, { maxDomains, maxScriptKb }) {
    const sizes = input.thirdParty?.scriptBytes ?? {};
    const domains = strangers(input).map((domain) => ({
      domain,
      bytes: domain.scriptUrls.reduce((total, url) => total + (sizes[url] ?? 0), 0),
    }));
    const totalKb = Math.round(domains.reduce((total, { bytes }) => total + bytes, 0) / 1024);
    const findings: Finding[] =
      domains.length > maxDomains || totalKb > maxScriptKb
        ? [
            {
              entityKey: 'site',
              title: `${domains.length} third-party domains, ${totalKb} KB of their scripts`,
              evidence: [
                {
                  kind: 'text',
                  label: 'Limits (rule options)',
                  value: `${maxDomains} domains, ${maxScriptKb} KB of scripts`,
                },
                {
                  kind: 'table',
                  label: 'Heaviest domains',
                  columns: ['Domain', 'What it is', 'Scripts', 'Size'],
                  rows: [...domains]
                    .sort((a, b) => b.bytes - a.bytes)
                    .slice(0, MAX_EVIDENCE_ITEMS)
                    .map(({ domain, bytes }) => [
                      domain.host,
                      domain.vendor ?? 'Unknown vendor',
                      String(domain.scriptUrls.length),
                      bytes > 0 ? `${Math.round(bytes / 1024)} KB` : '—',
                    ]),
                },
              ],
            },
          ]
        : [];
    return { applicable: domains.length > 0 ? 1 : 0, findings, checked: ['site'] };
  },
});

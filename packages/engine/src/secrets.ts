import { createHash } from 'node:crypto';
import type { FindingType, Severity } from '@qa/core';
import type { SecretMatch } from './types.js';

interface SecretPattern {
  type: string;
  label: string;
  pattern: RegExp;
  severity: Severity;
  findingType: FindingType;
}

/**
 * Known credential formats. Public-by-design identifiers (Google Maps/Firebase browser keys) are
 * reported as INFO — finding a public identifier is not a leak (PRD §7.2 D).
 */
const PATTERNS: readonly SecretPattern[] = [
  {
    type: 'shopify_admin_token',
    label: 'Shopify Admin API access token',
    pattern: /\bshpat_[a-f0-9]{32}\b/gi,
    severity: 'CRITICAL',
    findingType: 'DEFECT',
  },
  {
    type: 'shopify_custom_app_token',
    label: 'Shopify custom app token',
    pattern: /\bshpca_[a-f0-9]{32}\b/gi,
    severity: 'CRITICAL',
    findingType: 'DEFECT',
  },
  {
    type: 'shopify_private_app_token',
    label: 'Shopify private app password',
    pattern: /\bshppa_[a-f0-9]{32}\b/gi,
    severity: 'CRITICAL',
    findingType: 'DEFECT',
  },
  {
    type: 'shopify_shared_secret',
    label: 'Shopify app shared secret',
    pattern: /\bshpss_[a-f0-9]{32}\b/gi,
    severity: 'CRITICAL',
    findingType: 'DEFECT',
  },
  {
    type: 'stripe_secret_key',
    label: 'Stripe live secret key',
    pattern: /\bsk_live_[0-9a-zA-Z]{24,}\b/g,
    severity: 'CRITICAL',
    findingType: 'DEFECT',
  },
  {
    type: 'stripe_restricted_key',
    label: 'Stripe live restricted key',
    pattern: /\brk_live_[0-9a-zA-Z]{24,}\b/g,
    severity: 'HIGH',
    findingType: 'DEFECT',
  },
  {
    type: 'github_token',
    label: 'GitHub token',
    pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
    severity: 'CRITICAL',
    findingType: 'DEFECT',
  },
  {
    type: 'aws_access_key_id',
    label: 'AWS access key ID',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    severity: 'HIGH',
    findingType: 'DEFECT',
  },
  {
    type: 'slack_token',
    label: 'Slack token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    severity: 'HIGH',
    findingType: 'DEFECT',
  },
  {
    type: 'private_key',
    label: 'Private key block',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g,
    severity: 'CRITICAL',
    findingType: 'DEFECT',
  },
  {
    type: 'google_api_key',
    label: 'Google API key (public by design — restrict it)',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    severity: 'INFO',
    findingType: 'INFO',
  },
];

function redact(value: string): string {
  return value.length <= 10 ? `${value.slice(0, 2)}…` : `${value.slice(0, 6)}…${value.slice(-2)}`;
}

/** Finds credential-shaped strings in page source. The raw value never leaves this function. */
export function scanForSecrets(source: string, pageUrl: string): SecretMatch[] {
  const matches: SecretMatch[] = [];
  const seen = new Set<string>();
  for (const pattern of PATTERNS) {
    for (const match of source.matchAll(pattern.pattern)) {
      const value = match[0];
      const hash = createHash('sha256').update(value).digest('hex').slice(0, 16);
      if (seen.has(hash)) {
        continue;
      }
      seen.add(hash);
      matches.push({
        type: pattern.type,
        label: pattern.label,
        severity: pattern.severity,
        findingType: pattern.findingType,
        redacted: redact(value),
        hash,
        pageUrl,
      });
    }
  }
  return matches;
}

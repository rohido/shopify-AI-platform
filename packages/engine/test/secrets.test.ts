import { describe, expect, it } from 'vitest';
import { scanForSecrets } from '../src/index.js';

const PAGE = 'https://demo-store.com/';
const hex = (length: number) => 'a1b2c3d4e5f6'.repeat(10).slice(0, length);
/** Fixtures are assembled at runtime so repository secret scanners don't flag them. */
const fake = (...parts: string[]) => parts.join('');

describe('scanForSecrets', () => {
  it('finds a Shopify Admin token and never returns the raw value', () => {
    const token = fake('shp', 'at_', hex(32));
    const [match, ...rest] = scanForSecrets(`<script>var t = "${token}";</script>`, PAGE);
    expect(rest).toEqual([]);
    expect(match).toMatchObject({
      type: 'shopify_admin_token',
      severity: 'CRITICAL',
      findingType: 'DEFECT',
      pageUrl: PAGE,
    });
    expect(match?.redacted).toBe(`${token.slice(0, 6)}…${token.slice(-2)}`);
    expect(match?.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(match)).not.toContain(token);
  });

  it.each([
    ['AWS access key', 'AKIAIOSFODNN7EXAMPLE', 'aws_access_key_id', 'HIGH'],
    ['Stripe live key', fake('sk_', 'live_', 'x'.repeat(24)), 'stripe_secret_key', 'CRITICAL'],
    ['GitHub token', fake('gh', 'p_', 'A'.repeat(36)), 'github_token', 'CRITICAL'],
    ['Slack token', fake('xo', 'xb-', '1234567890-abcdefghij'), 'slack_token', 'HIGH'],
    ['private key', '-----BEGIN RSA PRIVATE KEY-----', 'private_key', 'CRITICAL'],
    ['Google API key', `AIza${'B'.repeat(35)}`, 'google_api_key', 'INFO'],
  ])('recognizes a %s', (_name, value, type, severity) => {
    expect(scanForSecrets(`const x = '${value}'`, PAGE)[0]).toMatchObject({ type, severity });
  });

  it('reports the same secret once per page', () => {
    const token = fake('shp', 'ss_', hex(32));
    expect(scanForSecrets(`${token} ${token} ${token}`, PAGE)).toHaveLength(1);
  });

  it('ignores near misses and ordinary text', () => {
    expect(
      scanForSecrets(
        `shpat_${hex(31)} sk_test_123 AKIA123 "storefrontAccessToken":"${hex(32)}"`,
        PAGE,
      ),
    ).toEqual([]);
  });
});

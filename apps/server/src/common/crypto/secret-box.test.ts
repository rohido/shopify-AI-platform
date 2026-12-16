import { randomBytes } from 'node:crypto';
import { DEFAULT_AUDIT_CONFIGURATION } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { crawlPolicyFor } from '../../modules/discovery/crawl-policy.js';
import { SecretBox } from './secret-box.js';

describe('SecretBox', () => {
  const box = new SecretBox(randomBytes(32));

  it('round-trips and never reuses an IV', () => {
    const a = box.encrypt('storefront-password');
    const b = box.encrypt('storefront-password');
    expect(a).not.toBe(b);
    expect(a).not.toContain('storefront-password');
    expect(box.decrypt(a)).toBe('storefront-password');
  });

  it('rejects tampered ciphertext and foreign keys', () => {
    const sealed = box.encrypt('secret');
    const [version, iv, tag, data] = sealed.split('.');
    const flipped = Buffer.from(data as string, 'base64url');
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    expect(() =>
      box.decrypt([version, iv, tag, flipped.toString('base64url')].join('.')),
    ).toThrow();
    expect(() => new SecretBox(randomBytes(32)).decrypt(sealed)).toThrow();
    expect(() => box.decrypt('garbage')).toThrow(/format/);
  });
});

describe('crawlPolicyFor', () => {
  it('caps unverified domains and trusts verified ones', () => {
    const config = { ...DEFAULT_AUDIT_CONFIGURATION, maxPages: 500 };
    const time = { baseMs: 1_000, perPageMs: 10, linksMs: 0 };
    // The time a crawl may take goes by the pages it may read.
    expect(crawlPolicyFor('UNVERIFIED', config, time)).toMatchObject({
      maxPages: 50,
      timeLimitMs: 1_500,
      concurrency: 2,
      respectRobots: true,
    });
    expect(crawlPolicyFor('VERIFIED', config, time)).toMatchObject({
      maxPages: 500,
      timeLimitMs: 6_000,
      concurrency: 3,
      respectRobots: true,
    });
  });
});

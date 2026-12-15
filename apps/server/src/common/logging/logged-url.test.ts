import { API_PREFIX } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { loggedUrl } from './logged-url.js';

const at = (path: string) => `/${API_PREFIX}${path}`;

describe('loggedUrl', () => {
  it('hides what opens something to whoever has it', () => {
    expect(loggedUrl(at('/share/s3cret?x=1'))).toBe(at('/share/[redacted]?x=1'));
    expect(loggedUrl(at('/invitations/s3cret/accept'))).toBe(at('/invitations/[redacted]/accept'));
    expect(loggedUrl(at('/integrations/shopify/callback?code=s3cret&shop=a'))).toBe(
      at('/integrations/shopify/callback?[redacted]'),
    );
  });

  it('keeps everything else, ids included', () => {
    for (const path of [
      '/issues?module=SEO&page=2',
      '/organizations/1/invitations/2',
      '/auth/me',
    ]) {
      expect(loggedUrl(at(path))).toBe(at(path));
    }
  });
});

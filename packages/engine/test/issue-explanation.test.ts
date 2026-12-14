import { describe, expect, it } from 'vitest';
import {
  ISSUE_EXPLANATION_INSTRUCTIONS,
  type IssueSubject,
  issueExplanationRequest,
} from '../src/index.js';

const subject: IssueSubject = {
  ruleId: 'sec.headers.frame_protection',
  module: 'SECURITY',
  title: 'Pages can be framed by other sites',
  description: 'Without frame protection, attackers can overlay the store in a frame.',
  recommendation: 'Send "Content-Security-Policy: frame-ancestors \'self\'".',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  shopify: false,
  page: {
    url: 'https://shop.example.com/',
    detail: 'Neither X-Frame-Options nor CSP frame-ancestors is set',
    evidence: [{ label: 'Response headers', value: 'x-frame-options: (not sent)' }],
  },
};

describe('issue explanation task (P12-03)', () => {
  it('describes the check and, for a public page, what was found there', () => {
    const request = issueExplanationRequest(subject);
    expect(request).toMatchObject({
      instructions: ISSUE_EXPLANATION_INSTRUCTIONS,
      schemaName: 'issue_explanation',
      temperature: 0,
    });
    expect(request.input).toBe(
      [
        'Store: website',
        'Check: sec.headers.frame_protection (SECURITY) — Pages can be framed by other sites',
        'Severity: LOW RECOMMENDATION',
        'What the check looks for: Without frame protection, attackers can overlay the store in a frame.',
        'Recommended fix: Send "Content-Security-Policy: frame-ancestors \'self\'".',
        'Page: https://shop.example.com/',
        'What was found: Neither X-Frame-Options nor CSP frame-ancestors is set',
        'Evidence:',
        '- Response headers: x-frame-options: (not sent)',
      ].join('\n'),
    );
  });

  it('sends only the check for issues without a public page, and clips long evidence', () => {
    const input = issueExplanationRequest({ ...subject, shopify: true, page: null }).input;
    expect(input).toContain('Store: Shopify store');
    expect(input).not.toContain('Page:');
    const long = issueExplanationRequest({
      ...subject,
      page: {
        url: 'https://shop.example.com/',
        detail: null,
        evidence: [{ label: 'Body', value: 'x'.repeat(1000) }],
      },
    }).input;
    expect(long).toContain(`- Body: ${'x'.repeat(400)}…`);
    expect(long).not.toContain('What was found');
  });
});

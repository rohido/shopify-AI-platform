import type { IssueDetailDto } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { evidenceLines, issueSubjectOf } from './issue-explanation.service.js';

const base: IssueDetailDto = {
  id: '01a00000-0000-7000-8000-000000000001',
  projectId: '01a00000-0000-7000-8000-000000000002',
  projectName: 'Shop',
  ruleId: 'content.product.description_short',
  module: 'CONTENT',
  category: 'PRODUCT_DATA',
  severity: 'LOW',
  findingType: 'WARNING',
  advisory: false,
  title: 'Product description is very short — Secret Draft Jacket',
  detail: '8 words (minimum 30)',
  description: 'Very short descriptions rarely answer shoppers’ questions.',
  recommendation: 'Expand the description.',
  entityType: 'PRODUCT',
  entityKey: 'gid://shopify/Product/9',
  pageUrl: 'https://shop.example.com/products/secret-draft-jacket',
  status: 'OPEN',
  confidence: 1,
  occurrenceCount: 1,
  firstSeenRunId: '01a00000-0000-7000-8000-000000000003',
  lastSeenRunId: '01a00000-0000-7000-8000-000000000003',
  firstDetectedAt: '2026-12-14T10:00:00.000Z',
  lastDetectedAt: '2026-12-14T10:00:00.000Z',
  resolvedAt: null,
  assignee: null,
  occurrences: [
    {
      testRunId: '01a00000-0000-7000-8000-000000000003',
      severity: 'LOW',
      detail: '8 words (minimum 30)',
      detectedAt: '2026-12-14T10:00:00.000Z',
      evidence: [{ kind: 'text', label: 'Description', value: 'Warm jacket. Buy now.' }],
    },
  ],
  comments: [],
  history: [],
};

describe('what an issue explanation may send (D-067)', () => {
  it('sends only the check for a store record: no title, detail or evidence of it', () => {
    const subject = issueSubjectOf(base, { shopify: true, pages: true });
    expect(subject).toMatchObject({
      ruleId: 'content.product.description_short',
      title: 'Product description is very short',
      shopify: true,
      page: null,
    });
    expect(JSON.stringify(subject)).not.toContain('Secret Draft Jacket');
    expect(JSON.stringify(subject)).not.toContain('Warm jacket');
  });

  const pageIssue: IssueDetailDto = {
    ...base,
    ruleId: 'sec.headers.frame_protection',
    module: 'SECURITY',
    entityType: 'SITE',
    pageUrl: 'https://shop.example.com/',
    detail: 'Neither X-Frame-Options nor CSP frame-ancestors is set',
    occurrences: [
      {
        ...(base.occurrences[0] as IssueDetailDto['occurrences'][number]),
        evidence: [
          { kind: 'code', label: 'Response headers', code: 'x-frame-options: (not sent)' },
          { kind: 'url', label: 'Checked on', url: 'https://shop.example.com/' },
          {
            kind: 'record',
            label: 'Product',
            source: 'Shopify Admin API',
            externalId: 'gid://shopify/Product/9',
            adminUrl: null,
            fields: [],
          },
        ],
      },
    ],
  };

  it('sends a public page and its readable evidence', () => {
    const subject = issueSubjectOf(pageIssue, { shopify: false, pages: true });
    expect(subject.page).toEqual({
      url: 'https://shop.example.com/',
      detail: 'Neither X-Frame-Options nor CSP frame-ancestors is set',
      evidence: [
        { label: 'Response headers', value: 'x-frame-options: (not sent)' },
        { label: 'Checked on', value: 'https://shop.example.com/' },
      ],
    });
  });

  it('sends only the check when the store’s pages aren’t open to anyone', () => {
    const subject = issueSubjectOf(pageIssue, { shopify: false, pages: false });
    expect(subject.page).toBeNull();
    expect(JSON.stringify(subject)).not.toContain('shop.example.com');
  });

  it('reads lists as their first items', () => {
    const items = Array.from({ length: 15 }, (_, index) => `item ${index}`);
    expect(evidenceLines([{ kind: 'list', label: 'Pages', items }])).toEqual([
      { label: 'Pages', value: items.slice(0, 10).join(', ') },
    ]);
  });
});

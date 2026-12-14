import { describe, expect, it } from 'vitest';
import {
  CONTENT_QUALITY_INSTRUCTIONS,
  type ContentIssue,
  type ContentSubject,
  contentQualityRequest,
  verifiedContentIssues,
} from '../src/index.js';

const product: ContentSubject = {
  kind: 'PRODUCT',
  title: 'Oak Dining Table',
  body: 'A solid oak table that seats six.\n\nIt’s finished with   hard-wax oil.\nDimensions: 180 cm long.',
  category: 'Furniture / Tables',
};
const article: ContentSubject = { ...product, kind: 'ARTICLE', category: null };

const issue = (type: ContentIssue['type'], quote: string | null): ContentIssue => ({
  type,
  quote,
  explanation: 'Why it is a problem',
  suggestion: null,
  confidence: 0.9,
});

describe('content-quality task', () => {
  it('sends the same instructions every time and the subject labelled, at temperature 0', () => {
    const request = contentQualityRequest(product);
    expect(request).toMatchObject({
      instructions: CONTENT_QUALITY_INSTRUCTIONS,
      schemaName: 'content_quality',
      temperature: 0,
    });
    expect(request.input).toBe(
      [
        'Kind: Product description',
        'Title: Oak Dining Table',
        'Category: Furniture / Tables',
        'Text:',
        product.body,
      ].join('\n'),
    );
    expect(contentQualityRequest(article).input).toContain('Kind: Blog article\n');
    expect(contentQualityRequest(article).input).toContain('Category: not given\n');
  });

  it('keeps issues the text backs up, whatever the case, spacing or quote marks', () => {
    const answer = {
      issues: [
        issue('GRAMMAR', "it's FINISHED with hard-wax oil"),
        issue('UNIT_INCONSISTENCY', '180 cm long'),
        issue('THIN', null),
        issue('INCOMPLETE', null),
      ],
    };
    expect(verifiedContentIssues(product, answer).map((kept) => kept.type)).toEqual([
      'GRAMMAR',
      'UNIT_INCONSISTENCY',
      'THIN',
      'INCOMPLETE',
    ]);
  });

  it('drops invented quotes, missing quotes, INCOMPLETE on articles and repeats', () => {
    const answer = {
      issues: [
        issue('CONTRADICTION', 'made of pine'),
        issue('PLACEHOLDER', null),
        issue('GRAMMAR', '   '),
        issue('INCOMPLETE', null),
        issue('UNIT_INCONSISTENCY', '180 cm long'),
        issue('UNIT_INCONSISTENCY', '180 CM long'),
        // Only part of a word in the text: "olid oak" is not "solid oak".
        issue('GRAMMAR', 'olid oak'),
        issue('GRAMMAR', 'solid oa'),
      ],
    };
    expect(verifiedContentIssues(article, answer).map((kept) => kept.type)).toEqual([
      'UNIT_INCONSISTENCY',
    ]);
  });
});

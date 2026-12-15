import type { EvidenceItem, FindingType, Severity } from '@qa/core';
import { z } from 'zod';
import type { ContentIssueType } from '../../ai/content-quality.js';
import { defineRule, type Finding, type Rule, type RuleOutcome } from '../../types.js';
import { articleRecord, productRecord } from '../helpers.js';
import type { ContentReview, StoreAuditInput } from '../types.js';

/**
 * Content quality from the AI review (P12-03, D-065): one rule per issue type and record kind.
 * AI findings explain and suggest: they are advice (`RuleMeta.advisory`), never defects, and
 * every one quotes the text (checked by `verifiedContentIssues`) or says what is missing (P12-04).
 */

type Kind = ContentReview['kind'];

interface AiRuleSpec {
  kind: Kind;
  type: ContentIssueType;
  id: string;
  title: string;
  description: string;
  recommendation: string;
  severity: Severity;
  findingType: FindingType;
}

const AI = {
  module: 'CONTENT',
  category: 'CONTENT_QUALITY',
  advisory: true,
  confidence: 0.8,
} as const;

/** Judges the reviews of one kind for one issue type; `admits` narrows the reviews judged. */
function judge(
  input: StoreAuditInput,
  spec: AiRuleSpec,
  admits: (review: ContentReview, words: number) => boolean,
): RuleOutcome {
  const reviewed = input.contentReviews;
  if (!reviewed) {
    // Not reviewed in this run (AI off, another job): nothing to vouch for.
    return { applicable: 0, findings: [], partial: true };
  }
  const products = new Map(input.products.map((product) => [product.externalId, product]));
  const articles = new Map(input.articles.map((article) => [article.externalId, article]));
  const judged: string[] = [];
  const findings: Finding[] = [];
  for (const review of reviewed.reviews) {
    if (review.kind !== spec.kind) {
      continue;
    }
    const product = review.kind === 'PRODUCT' ? products.get(review.externalId) : undefined;
    const article = review.kind === 'ARTICLE' ? articles.get(review.externalId) : undefined;
    const subject = product
      ? { title: product.title, words: product.description.wordCount, url: product.onlineStoreUrl }
      : article
        ? { title: article.title, words: article.body.wordCount, url: null }
        : null;
    const record = product
      ? productRecord(input, product)
      : article
        ? articleRecord(input, article)
        : null;
    if (!subject || !record || !admits(review, subject.words)) {
      continue;
    }
    judged.push(review.externalId);
    const issues = review.issues.filter((issue) => issue.type === spec.type);
    const first = issues[0];
    if (!first) {
      continue;
    }
    const evidence: EvidenceItem[] = [
      record,
      {
        kind: 'table',
        label: 'Found by the AI review',
        columns: ['Text', 'Problem', 'Suggested fix'],
        rows: issues.map((issue) => [
          issue.quote ?? '—',
          issue.explanation,
          issue.suggestion ?? '—',
        ]),
      },
      {
        kind: 'text',
        label: 'Reviewed by',
        value: `${review.model} (AI)${review.cached ? ', text unchanged since its last review' : ''}`,
      },
    ];
    findings.push({
      entityKey: review.externalId,
      pageUrl: subject.url,
      title: `${spec.title} — ${subject.title}`,
      detail: first.explanation,
      confidence: Math.max(...issues.map((issue) => issue.confidence)),
      evidence,
    });
  }
  const unreviewed = reviewed.unreviewed.reduce((total, entry) => total + entry.count, 0);
  return { applicable: judged.length, findings, checked: judged, partial: unreviewed > 0 };
}

function aiRule(spec: AiRuleSpec): Rule<StoreAuditInput> {
  const { kind, type, ...meta } = spec;
  return defineRule<StoreAuditInput>({
    ...AI,
    ...meta,
    scope: kind,
    evaluate: (input) => judge(input, spec, () => true),
  });
}

/**
 * THIN only for texts long enough to pass the word-count rules (`description_short`,
 * `body_short`): the AI adds "long but says nothing", never a second "too short".
 */
function aiThinRule(spec: AiRuleSpec & { minWords: number }): Rule<StoreAuditInput> {
  const { kind, type, minWords, ...meta } = spec;
  return defineRule<StoreAuditInput, { minWords: number }>({
    ...AI,
    ...meta,
    scope: kind,
    options: z.object({ minWords: z.number().int().min(0).max(10_000).default(minWords) }),
    evaluate: (input, options) => judge(input, spec, (_, words) => words >= options.minWords),
  });
}

const GRAMMAR = {
  type: 'GRAMMAR' as const,
  severity: 'LOW' as const,
  findingType: 'WARNING' as const,
  description: 'Spelling and grammar mistakes make a store look careless and cost trust.',
  recommendation: 'Correct the quoted words; the suggested fix shows the corrected wording.',
};
const PLACEHOLDER = {
  type: 'PLACEHOLDER' as const,
  severity: 'MEDIUM' as const,
  findingType: 'WARNING' as const,
  description:
    'Template or unfinished text (lorem ipsum, TBD, "coming soon") tells shoppers the page was never finished.',
  recommendation: 'Replace the quoted placeholder with the real content, or remove it.',
};
const UNITS = {
  type: 'UNIT_INCONSISTENCY' as const,
  severity: 'LOW' as const,
  findingType: 'WARNING' as const,
  description:
    'Measurements in two unit systems, or a conversion that doesn’t match, leave shoppers unsure which is right.',
  recommendation: 'Give every measurement in one system, or both with matching conversions.',
};
const CONTRADICTION = {
  type: 'CONTRADICTION' as const,
  severity: 'MEDIUM' as const,
  findingType: 'WARNING' as const,
  description:
    'Two statements that can’t both be true (material, size, care, features) lead to wrong purchases and returns.',
  recommendation: 'Decide which statement is right and correct the other.',
};
const THIN = {
  type: 'THIN' as const,
  severity: 'LOW' as const,
  findingType: 'RECOMMENDATION' as const,
  description: 'Text that says nothing specific doesn’t answer shoppers’ questions or help search.',
  recommendation: 'Replace general praise with specifics: materials, sizes, uses and care.',
};

// ---------- product descriptions ----------

export const productGrammar = aiRule({
  ...GRAMMAR,
  kind: 'PRODUCT',
  id: 'content.ai.product_grammar',
  title: 'Spelling or grammar mistakes in a product description',
});

export const productPlaceholder = aiRule({
  ...PLACEHOLDER,
  kind: 'PRODUCT',
  id: 'content.ai.product_placeholder',
  title: 'Placeholder text in a product description',
});

export const productUnits = aiRule({
  ...UNITS,
  kind: 'PRODUCT',
  id: 'content.ai.product_unit_inconsistency',
  title: 'Product description mixes up units',
});

export const productContradiction = aiRule({
  ...CONTRADICTION,
  kind: 'PRODUCT',
  id: 'content.ai.product_contradiction',
  title: 'Product description contradicts itself',
});

export const productIncomplete = aiRule({
  kind: 'PRODUCT',
  type: 'INCOMPLETE',
  id: 'content.ai.product_incomplete',
  title: 'Product description leaves out what shoppers need',
  description:
    'Shoppers who can’t find the size, material, dimensions or compatibility leave, or buy and return.',
  recommendation: 'Add what the review says is missing for this kind of product.',
  severity: 'MEDIUM',
  findingType: 'WARNING',
});

export const productThin = aiThinRule({
  ...THIN,
  kind: 'PRODUCT',
  id: 'content.ai.product_thin',
  title: 'Product description says little that is specific',
  minWords: 30,
});

// ---------- blog articles ----------

export const articleGrammar = aiRule({
  ...GRAMMAR,
  kind: 'ARTICLE',
  id: 'content.ai.article_grammar',
  title: 'Spelling or grammar mistakes in an article',
});

export const articlePlaceholder = aiRule({
  ...PLACEHOLDER,
  kind: 'ARTICLE',
  id: 'content.ai.article_placeholder',
  title: 'Placeholder text in an article',
});

export const articleUnits = aiRule({
  ...UNITS,
  kind: 'ARTICLE',
  id: 'content.ai.article_unit_inconsistency',
  title: 'Article mixes up units',
});

export const articleContradiction = aiRule({
  ...CONTRADICTION,
  kind: 'ARTICLE',
  id: 'content.ai.article_contradiction',
  title: 'Article contradicts itself',
});

export const articleThin = aiThinRule({
  ...THIN,
  kind: 'ARTICLE',
  id: 'content.ai.article_thin',
  title: 'Article says little that is specific',
  minWords: 300,
});

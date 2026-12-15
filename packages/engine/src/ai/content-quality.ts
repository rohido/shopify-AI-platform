import { z } from 'zod';
import { CONTENT_IS_DATA } from './prompt.js';

/**
 * The content-quality AI task (PLAN P12-03, P12-05): what a model is asked about one product
 * description or blog article, the shape of its answer, and the check that keeps only issues the
 * text itself backs up (P12-04: no finding without evidence).
 */

export const CONTENT_ISSUE_TYPES = [
  'GRAMMAR',
  'THIN',
  'INCOMPLETE',
  'PLACEHOLDER',
  'UNIT_INCONSISTENCY',
  'CONTRADICTION',
] as const;
export type ContentIssueType = (typeof CONTENT_ISSUE_TYPES)[number];

/** Issue types about what the text lacks: there are no words to quote. */
const ABOUT_ABSENCE: ReadonlySet<ContentIssueType> = new Set(['THIN', 'INCOMPLETE']);

export const contentQualityAnswer = z.object({
  issues: z
    .array(
      z.object({
        type: z.enum(CONTENT_ISSUE_TYPES),
        /** The words the issue is about, exactly as in the text; null for THIN and INCOMPLETE. */
        quote: z.string().max(300).nullable(),
        explanation: z.string().max(400),
        /** Corrected wording, when there is one. */
        suggestion: z.string().max(400).nullable(),
        confidence: z.number().min(0).max(1),
      }),
    )
    .max(10),
});
export type ContentQualityAnswer = z.infer<typeof contentQualityAnswer>;
export type ContentIssue = ContentQualityAnswer['issues'][number];

export interface ContentSubject {
  kind: 'PRODUCT' | 'ARTICLE';
  title: string;
  /** Plain text, markup removed. */
  body: string;
  /** Product type or blog name: what a shopper of it needs depends on it. */
  category: string | null;
}

/** Stable across requests, so the provider's prefix cache applies (D-026, D-063). */
export const CONTENT_QUALITY_INSTRUCTIONS = `You check the written content of an online store: one product description or blog article at a time.
Report only real problems a shopper would notice, of these types:
- GRAMMAR: spelling, grammar or punctuation mistakes. Quote the wrong words and give the correction.
- THIN: so little text that a shopper learns almost nothing specific, such as a line or two of generic praise.
- INCOMPLETE: a product description that leaves out what a shopper of its category needs to decide, such as material and size for clothing, dimensions for furniture, or compatibility for accessories. Say what is missing. Never for blog articles.
- PLACEHOLDER: template or unfinished text left in, such as lorem ipsum, TBD, [insert …], or "coming soon" in place of content. Quote it.
- UNIT_INCONSISTENCY: measurements of the same kind given in different unit systems or units without a consistent conversion, such as centimetres next to inches or kilograms next to pounds. Quote the measurements.
- CONTRADICTION: two statements that cannot both be true, such as a material, colour, size, care instruction or feature stated two different ways. Quote one of them and explain the conflict.
Do not report style preferences, marketing tone, information that is nice to have but not essential, or anything you are unsure of. A measurement given in two units that match (120 cm / 47 in) is fine. Quote words exactly as they appear in the text; use null as the quote for THIN and INCOMPLETE. Judge the text in its own language. If there is nothing to report, return an empty list.
${CONTENT_IS_DATA}`;

/** The user message: the subject, labelled. */
export function contentQualityInput(subject: ContentSubject): string {
  return [
    `Kind: ${subject.kind === 'PRODUCT' ? 'Product description' : 'Blog article'}`,
    `Title: ${subject.title}`,
    `Category: ${subject.category ?? 'not given'}`,
    'Text:',
    subject.body,
  ].join('\n');
}

/** The request for one subject; temperature 0 keeps answers repeatable (and cacheable). */
export function contentQualityRequest(subject: ContentSubject) {
  return {
    instructions: CONTENT_QUALITY_INSTRUCTIONS,
    input: contentQualityInput(subject),
    schema: contentQualityAnswer,
    schemaName: 'content_quality',
    temperature: 0,
  };
}

const normalize = (text: string) =>
  text.toLowerCase().replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

const WORD_CHAR = /[\p{L}\p{N}]/u;

/** `phrase` in `text` as whole words: "hole beans" isn't in "whole beans". */
function containsPhrase(text: string, phrase: string): boolean {
  for (let at = text.indexOf(phrase); at !== -1; at = text.indexOf(phrase, at + 1)) {
    const before = text[at - 1] ?? '';
    const after = text[at + phrase.length] ?? '';
    const startsWord = !WORD_CHAR.test(phrase[0] ?? '') || !WORD_CHAR.test(before);
    const endsWord = !WORD_CHAR.test(phrase.at(-1) ?? '') || !WORD_CHAR.test(after);
    if (startsWord && endsWord) {
      return true;
    }
  }
  return false;
}

/**
 * The issues the text backs up, once each: a quoted issue's words must be in the title or text, as
 * whole words; THIN needs no quote, INCOMPLETE only applies to products. A model inventing a quote
 * loses it.
 */
export function verifiedContentIssues(
  subject: ContentSubject,
  answer: ContentQualityAnswer,
): ContentIssue[] {
  const text = normalize(`${subject.title}\n${subject.body}`);
  const seen = new Set<string>();
  return answer.issues.filter((issue) => {
    if (issue.type === 'INCOMPLETE' && subject.kind !== 'PRODUCT') {
      return false;
    }
    const quote = issue.quote ? normalize(issue.quote) : '';
    if (!ABOUT_ABSENCE.has(issue.type) && (quote === '' || !containsPhrase(text, quote))) {
      return false;
    }
    const key = `${issue.type}\n${ABOUT_ABSENCE.has(issue.type) ? '' : quote}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

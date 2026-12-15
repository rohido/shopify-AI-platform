import { z } from 'zod';
import { CONTENT_IS_DATA } from './prompt.js';

/**
 * A better product description, on request (PLAN P12-03, D-068): written from the product's own
 * data and the problems the audit found, never from invented facts. What shoppers would need but
 * the data doesn't say comes back as a list to fill in, and every figure in the suggestion that
 * isn't in the input is flagged for the merchant to check (P12-04).
 */

export interface DescriptionSubject {
  title: string;
  productType: string | null;
  vendor: string | null;
  /** Variant options with their values (Size: S, M, L). */
  options: { name: string; values: string[] }[];
  /** The current description as plain text; empty when there is none. */
  description: string;
  /** Problems the audit found with this product's text, to fix. */
  problems: string[];
}

export const descriptionSuggestionAnswer = z.object({
  /** Plain text: short paragraphs separated by blank lines; list lines may start with "- ". */
  description: z.string().max(2500),
  /** What was improved, briefly. */
  changes: z.array(z.string().max(200)).max(6),
  /** What shoppers would need that the data doesn't say, for the merchant to add. */
  missing: z.array(z.string().max(120)).max(6),
});
export type DescriptionSuggestionAnswer = z.infer<typeof descriptionSuggestionAnswer>;

/** Stable across requests, so the provider's prefix cache applies (D-063). */
export const DESCRIPTION_SUGGESTION_INSTRUCTIONS = `You improve one product description of an online store.
Write a description of about 80 to 200 words that helps a shopper decide: what the product is, what it is for, what makes it good, and the practical details the data gives (sizes, materials, care, compatibility).
Keep every fact from the current description and the product data. Never add materials, sizes, measurements, certifications, awards, claims or numbers that aren't in them. When shoppers would need something the data doesn't say, list it under missing instead of inventing it.
Fix the listed problems. Write in the language of the current description, or English when there is none. Plain text only: short paragraphs separated by a blank line; a short list may use lines starting with "- ".
Under changes, say briefly what you improved.
${CONTENT_IS_DATA}`;

/** The user message: the product's data and problems, labelled. */
export function descriptionSuggestionInput(subject: DescriptionSubject): string {
  return [
    `Product: ${subject.title}`,
    `Type: ${subject.productType ?? 'not given'}`,
    `Brand: ${subject.vendor ?? 'not given'}`,
    `Options: ${
      subject.options.length > 0
        ? subject.options.map((option) => `${option.name}: ${option.values.join(', ')}`).join('; ')
        : 'none'
    }`,
    'Problems to fix:',
    ...(subject.problems.length > 0
      ? subject.problems.map((problem) => `- ${problem}`)
      : ['- none']),
    'Current description:',
    subject.description.trim() || '(none)',
  ].join('\n');
}

export function descriptionSuggestionRequest(subject: DescriptionSubject) {
  return {
    instructions: DESCRIPTION_SUGGESTION_INSTRUCTIONS,
    input: descriptionSuggestionInput(subject),
    schema: descriptionSuggestionAnswer,
    schemaName: 'description_suggestion',
    // A little freedom in the wording; the facts are held by the instructions and checked below.
    temperature: 0.3,
  };
}

const FIGURE = /\d+(?:[.,]\d+)?/g;

/** Figures in the suggestion the input doesn't contain: possibly invented, to check before use. */
export function unverifiedFigures(subject: DescriptionSubject, suggestion: string): string[] {
  const known = new Set(descriptionSuggestionInput(subject).match(FIGURE) ?? []);
  return [...new Set(suggestion.match(FIGURE) ?? [])].filter((figure) => !known.has(figure));
}

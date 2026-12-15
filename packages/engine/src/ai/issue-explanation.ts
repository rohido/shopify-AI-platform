import type { AuditModule, FindingType, Severity } from '@qa/core';
import { z } from 'zod';
import { CONTENT_IS_DATA } from './prompt.js';

/**
 * "Explain" on an issue (PLAN P12-03, D-067): what a finding means for the store and how to fix
 * it, in plain language. The model gets the check itself, and — only for issues about a public
 * page — that page and what the check saw there; issues about store records (a product, a
 * variant, an article) send no record data, which may not be public.
 */

export interface IssueSubject {
  ruleId: string;
  module: AuditModule;
  /** The check's own title, without the record it was found on. */
  title: string;
  description: string;
  recommendation: string;
  severity: Severity;
  findingType: FindingType;
  /** Shopify stores get steps in Shopify admin and the theme editor. */
  shopify: boolean;
  /** A public page the issue is about, and what was found there; null otherwise. */
  page: { url: string; detail: string | null; evidence: { label: string; value: string }[] } | null;
}

export const issueExplanationAnswer = z.object({
  /** What it means for shoppers and the business, without jargon. */
  explanation: z.string().max(900),
  /** How to fix it, in order. */
  steps: z.array(z.string().max(300)).min(1).max(6),
});
export type IssueExplanationAnswer = z.infer<typeof issueExplanationAnswer>;

/** Stable across requests, so the provider's prefix cache applies (D-063). */
export const ISSUE_EXPLANATION_INSTRUCTIONS = `You explain one finding of a website quality audit to an online store's owner, who is not technical.
Write:
- explanation: what the finding means for shoppers and for the business (sales, search visibility, trust), in plain language and a few sentences, without jargon.
- steps: the concrete steps to fix it, in order, each one short. For a Shopify store, say where in Shopify admin or the theme editor the change is made; mention when a developer is needed.
Use only what the finding says. Don't invent details about the store, its pages or its numbers.
${CONTENT_IS_DATA}`;

const MAX_EVIDENCE = 6;
const MAX_VALUE = 400;
const clip = (value: string) =>
  value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE)}…` : value;

export function issueExplanationInput(subject: IssueSubject): string {
  const lines = [
    `Store: ${subject.shopify ? 'Shopify store' : 'website'}`,
    `Check: ${subject.ruleId} (${subject.module}) — ${subject.title}`,
    `Severity: ${subject.severity} ${subject.findingType}`,
    `What the check looks for: ${subject.description}`,
    `Recommended fix: ${subject.recommendation}`,
  ];
  if (subject.page) {
    lines.push(`Page: ${subject.page.url}`);
    if (subject.page.detail) {
      lines.push(`What was found: ${clip(subject.page.detail)}`);
    }
    const evidence = subject.page.evidence.slice(0, MAX_EVIDENCE);
    if (evidence.length > 0) {
      lines.push('Evidence:', ...evidence.map((item) => `- ${item.label}: ${clip(item.value)}`));
    }
  }
  return lines.join('\n');
}

export function issueExplanationRequest(subject: IssueSubject) {
  return {
    instructions: ISSUE_EXPLANATION_INSTRUCTIONS,
    input: issueExplanationInput(subject),
    schema: issueExplanationAnswer,
    schemaName: 'issue_explanation',
    temperature: 0,
  };
}

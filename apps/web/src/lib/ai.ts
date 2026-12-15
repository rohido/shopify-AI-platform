import type { AiTask } from '@qa/core';

/** What each AI task does, in words (P12-03). */
export const AI_TASK_LABELS: Record<AiTask, string> = {
  ISSUE_EXPLANATION: 'Issue explanations',
  ISSUE_GROUPING: 'Issue grouping',
  EXECUTIVE_SUMMARY: 'Executive summaries',
  CONTENT_QUALITY: 'Content quality',
  LINK_SUGGESTIONS: 'Internal-link suggestions',
  DESCRIPTION_SUGGESTIONS: 'Description suggestions',
  VISUAL_DIFF: 'Visual change reviews',
  UX_REVIEW: 'UX reviews',
};

/**
 * Dollars as people read them: cents, and four decimals below a cent — a month of AI requests
 * often costs fractions of one.
 */
export function formatUsd(amount: number): string {
  if (amount > 0 && amount < 0.0001) {
    return '< $0.0001';
  }
  const decimals = amount > 0 && amount < 0.01 ? 4 : 2;
  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

const UNREVIEWED_REASONS: Record<string, string> = {
  BUDGET: 'AI budget used up',
  LIMIT: 'over the request limit',
  PRIVATE_DATA: 'not public, kept private',
  TOO_LARGE: 'too long',
  NO_SCREENSHOT: 'no screenshot',
  FAILED: 'AI provider failed',
};

/** Why an AI review left something out, in the words of the results pages. */
export const unreviewedReason = (reason: string): string =>
  UNREVIEWED_REASONS[reason] ?? reason.toLowerCase();

import { z } from 'zod';

/**
 * What the AI layer is asked to do (PLAN P12-03). Every task runs on `AI_MODEL` unless
 * `AI_TASK_MODELS` gives it its own model (D-026: one model, `qwen3.7-flash`, by default).
 */
export const AI_TASKS = [
  'ISSUE_EXPLANATION',
  'ISSUE_GROUPING',
  'EXECUTIVE_SUMMARY',
  'CONTENT_QUALITY',
  'LINK_SUGGESTIONS',
  'DESCRIPTION_SUGGESTIONS',
  'VISUAL_DIFF',
  'UX_REVIEW',
] as const;
export type AiTask = (typeof AI_TASKS)[number];

export function isAiTask(value: string): value is AiTask {
  return (AI_TASKS as readonly string[]).includes(value);
}

/**
 * One AI request's state (P12-02): RESERVED holds budget while the provider answers, CACHED was
 * answered from the result cache and sent nothing.
 */
export const AI_CALL_STATUSES = ['RESERVED', 'SUCCEEDED', 'FAILED', 'CACHED'] as const;
export type AiCallStatus = (typeof AI_CALL_STATUSES)[number];

const summaryGroup = z.object({ title: z.string(), ruleIds: z.array(z.string()) });

/**
 * The AI summary of an audit as stored on the run (P12-03, D-066): pending while it's written,
 * ready with the text, or why there is none. Audits without AI have no summary at all.
 */
export const aiRunSummarySchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('PENDING'), requestedAt: z.string() }),
  z.object({
    status: z.literal('READY'),
    headline: z.string(),
    summary: z.string(),
    priorities: z.array(summaryGroup.extend({ why: z.string() })),
    themes: z.array(summaryGroup.extend({ explanation: z.string() })),
    model: z.string(),
    generatedAt: z.string(),
  }),
  z.object({
    status: z.enum(['SKIPPED', 'FAILED']),
    reason: z.string(),
    message: z.string(),
    at: z.string(),
  }),
]);
export type AiRunSummary = z.infer<typeof aiRunSummarySchema>;

/** What the merchant decided about a linking suggestion (P12-03, D-069). */
export const LINK_SUGGESTION_STATUSES = ['OPEN', 'ACCEPTED', 'DISMISSED'] as const;
export type LinkSuggestionStatus = (typeof LINK_SUGGESTION_STATUSES)[number];

/** How the AI reads one changed region of a page (P12-03, D-070). */
export const VISUAL_VERDICTS = ['LIKELY_DEFECT', 'LIKELY_INTENDED', 'UNCLEAR'] as const;
export type VisualVerdict = (typeof VISUAL_VERDICTS)[number];

const box = { x: z.number(), y: z.number(), width: z.number(), height: z.number() };

/** A changed region of a screenshot compared with its baseline, in CSS px (P12-03). */
export const visualRegionSchema = z.object({ ...box, changedPixels: z.number() });
export type VisualRegion = z.infer<typeof visualRegionSchema>;

/**
 * The AI's reading of a page that looks different from its baseline (P12-03, D-070), stored on
 * the capture: what changed in each region it saw and whether that looks broken or intended.
 */
export const visualReviewSchema = z.object({
  summary: z.string(),
  regions: z.array(
    z.object({
      ...box,
      change: z.string(),
      verdict: z.enum(VISUAL_VERDICTS),
      reason: z.string(),
    }),
  ),
  model: z.string(),
  reviewedAt: z.string(),
});
export type VisualReview = z.infer<typeof visualReviewSchema>;

/** What the AI UX review of a page's first screen may remark on (P12-03, D-071). */
export const UX_REVIEW_TOPICS = [
  'CALL_TO_ACTION',
  'HIERARCHY',
  'READABILITY',
  'LAYOUT',
  'IMAGERY',
  'NAVIGATION',
] as const;
export type UxReviewTopic = (typeof UX_REVIEW_TOPICS)[number];

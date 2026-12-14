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

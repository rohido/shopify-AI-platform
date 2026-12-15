import type { AuditModule, FindingType, Severity } from '@qa/core';
import { z } from 'zod';
import { CONTENT_IS_DATA } from './prompt.js';

/**
 * The executive summary of one audit (PLAN P12-03, D-066): what the store owner should know and fix
 * first, and which findings share a cause. The model sees check-level counts only — rule ids,
 * titles, severities and how many items each affects, never a product, page or customer name — so
 * nothing of the store's own data leaves the platform for it.
 */

export interface RunDigest {
  overallScore: number | null;
  modules: {
    module: AuditModule;
    score: number | null;
    findings: Record<'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW', number>;
  }[];
  /** Checks with open findings in this audit: most severe and widest first, AI advice last. */
  checks: {
    ruleId: string;
    title: string;
    module: AuditModule;
    severity: Severity;
    findingType: FindingType;
    /** Suggested by an AI review rather than found by a check (`RuleMeta.advisory`). */
    advisory: boolean;
    /** Open findings of the check seen in this audit. */
    affected: number;
    /** Of them, first seen in this audit. */
    newInThisAudit: number;
  }[];
  /** Findings this audit found fixed. */
  fixedInThisAudit: number;
}

export const runSummaryAnswer = z.object({
  /** One sentence: the state of the store. */
  headline: z.string().max(200),
  /** Two or three short paragraphs, plain language, separated by blank lines. */
  summary: z.string().max(1500),
  /** What to fix first, most important first. */
  priorities: z
    .array(
      z.object({
        title: z.string().max(120),
        why: z.string().max(300),
        ruleIds: z.array(z.string().max(120)).min(1).max(10),
      }),
    )
    .max(5),
  /** Findings that share a cause and are fixed together. */
  themes: z
    .array(
      z.object({
        title: z.string().max(120),
        explanation: z.string().max(400),
        ruleIds: z.array(z.string().max(120)).min(2).max(15),
      }),
    )
    .max(6),
});
export type RunSummaryAnswer = z.infer<typeof runSummaryAnswer>;

/** Stable across audits, so the provider's prefix cache applies (D-063). */
export const RUN_SUMMARY_INSTRUCTIONS = `You write the summary of an online store's quality audit for its owner, who is not technical.
You get the overall score (0–100), each module's score and finding counts, and the checks that found problems: a rule id, what the check looks for, its severity, its type (DEFECT, WARNING, RECOMMENDATION, or AI ADVICE for what an automated review suggested) and how many items it affects, of which how many are new in this audit.
Write:
- headline: one sentence on the state of the store.
- summary: two or three short paragraphs in plain language: what is good, what hurts sales, search visibility or trust most, and what changed since the last audit.
- priorities: up to five things to fix first, most important first. Weigh severity, defects over warnings and recommendations, how many items are affected, and new problems; AI ADVICE comes after everything else. Each names the rule ids it covers.
- themes: up to six groups of checks that share one cause and are fixed together (for example several checks failing because of one theme setting). Only group checks that truly belong together; each group names two or more rule ids.
Use only the rule ids you were given. Don't invent numbers or problems that aren't in the data. Don't mention rule ids in the text itself; describe the problems in words.
${CONTENT_IS_DATA}`;

const SEVERITY_ORDER: readonly Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];

/** The user message: the digest as labelled lines. */
export function runSummaryInput(digest: RunDigest): string {
  const findings = (counts: RunDigest['modules'][number]['findings']) =>
    `${counts.CRITICAL} critical, ${counts.HIGH} high, ${counts.MEDIUM} medium, ${counts.LOW} low`;
  return [
    `Overall score: ${digest.overallScore ?? 'not scored'}`,
    'Modules:',
    ...digest.modules.map(
      (module) =>
        `- ${module.module}: score ${module.score ?? 'not scored'}; findings: ${findings(module.findings)}`,
    ),
    'Checks with problems (rule id | module | severity type | affected, new | what it checks):',
    ...digest.checks.map(
      (check) =>
        `- ${check.ruleId} | ${check.module} | ${check.severity} ${check.advisory ? 'AI ADVICE' : check.findingType} | ${check.affected} affected, ${check.newInThisAudit} new | ${check.title}`,
    ),
    `Findings fixed in this audit: ${digest.fixedInThisAudit}`,
  ].join('\n');
}

export function runSummaryRequest(digest: RunDigest) {
  return {
    instructions: RUN_SUMMARY_INSTRUCTIONS,
    input: runSummaryInput(digest),
    schema: runSummaryAnswer,
    schemaName: 'audit_summary',
    temperature: 0,
  };
}

/**
 * The answer with only rule ids the digest holds (a model may invent some), each once; a priority
 * left with none is dropped, a theme left with fewer than two too (P12-04: nothing without evidence).
 * Priorities that name nothing but AI advice go behind those a check found.
 */
export function verifiedRunSummary(digest: RunDigest, answer: RunSummaryAnswer): RunSummaryAnswer {
  const known = new Set(digest.checks.map((check) => check.ruleId));
  const keep = (ids: readonly string[]) => [...new Set(ids.filter((id) => known.has(id)))];
  const found = new Set(
    digest.checks.filter((check) => !check.advisory).map((check) => check.ruleId),
  );
  const onlyAdvice = (ids: readonly string[]) => !ids.some((id) => found.has(id));
  return {
    headline: answer.headline,
    summary: answer.summary,
    priorities: answer.priorities
      .map((priority) => ({ ...priority, ruleIds: keep(priority.ruleIds) }))
      .filter((priority) => priority.ruleIds.length > 0)
      .sort((a, b) => Number(onlyAdvice(a.ruleIds)) - Number(onlyAdvice(b.ruleIds))),
    themes: answer.themes
      .map((theme) => ({ ...theme, ruleIds: keep(theme.ruleIds) }))
      .filter((theme) => theme.ruleIds.length > 1),
  };
}

/** Checks ordered for the digest: AI advice last, then most severe first, then the widest. */
export function byImportance<T extends { severity: Severity; affected: number; advisory: boolean }>(
  checks: readonly T[],
): T[] {
  return [...checks].sort(
    (a, b) =>
      Number(a.advisory) - Number(b.advisory) ||
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      b.affected - a.affected,
  );
}

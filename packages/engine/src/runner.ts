import { createHash } from 'node:crypto';
import type { RuleExecutionStatus, RuleOverrides, Severity, SeverityCounts } from '@qa/core';
import type { z } from 'zod';
import type { Finding, Rule, RuleMeta } from './types.js';

/** Whether a rule runs under the project's overrides (opt-in rules start disabled). */
export const ruleEnabled = (
  rule: Pick<RuleMeta, 'id' | 'defaultEnabled'>,
  overrides: RuleOverrides = {},
): boolean => overrides[rule.id]?.enabled ?? rule.defaultEnabled ?? true;

/** A rule's options under the project's overrides; tuned values the rule refuses fall back to its defaults, as when it runs. */
export function ruleOptions<T>(
  rule: Pick<RuleMeta, 'id'>,
  schema: z.ZodType<T>,
  overrides: RuleOverrides = {},
): T {
  const tuned = schema.safeParse(overrides[rule.id]?.options ?? {});
  return tuned.success ? tuned.data : schema.parse({});
}

export interface RuleExecution {
  /** Effective metadata (project overrides applied). */
  rule: RuleMeta;
  status: RuleExecutionStatus;
  applicable: number;
  failed: number;
  error: string | null;
  durationMs: number;
  /** Entity keys evaluated this run (see `RuleOutcome.checked`), including flagged ones. */
  checked: ReadonlySet<string>;
  /** The run saw only part of what the rule judges (see `RuleOutcome.partial`). */
  partial: boolean;
}

export interface RuleFinding {
  rule: RuleMeta;
  finding: Finding;
  severity: Severity;
  confidence: number;
}

export interface RuleRunResult {
  executions: RuleExecution[];
  findings: RuleFinding[];
}

/** Judged on the rule's own metadata, so overrides never turn context into failures. */
const isInformational = (rule: RuleMeta, finding: Finding): boolean =>
  (finding.severity ?? rule.severity) === 'INFO' ||
  (finding.findingType ?? rule.findingType) === 'INFO';

/**
 * Runs every enabled rule in isolation: one crashing rule is recorded as ERRORED and never stops
 * the others (partial completion, PRD §2.1). Informational findings never count as failures.
 * Project overrides can enable/disable a rule (opt-in rules start disabled), change its
 * severity/weight or tune its options. Advice (`RuleMeta.advisory`) never counts as a failure.
 */
export function runRules<Input>(
  rules: readonly Rule<Input>[],
  input: Input,
  overrides: RuleOverrides = {},
): RuleRunResult {
  const executions: RuleExecution[] = [];
  const findings: RuleFinding[] = [];
  for (const definition of rules) {
    const override = overrides[definition.id];
    if (!ruleEnabled(definition, overrides)) {
      continue;
    }
    const rule = effectiveMeta(definition, override?.severity, override?.weight);
    const started = performance.now();
    try {
      const outcome = definition.evaluate(input, override?.options);
      const actionable = outcome.findings.filter(
        (finding) => !isInformational(definition, finding),
      );
      const failed =
        definition.advisory || actionable.length === 0 ? 0 : (outcome.failed ?? actionable.length);
      executions.push({
        rule,
        status: outcome.applicable > 0 ? 'EXECUTED' : 'NOT_APPLICABLE',
        applicable: outcome.applicable,
        failed: Math.min(failed, outcome.applicable),
        error: null,
        durationMs: Math.round(performance.now() - started),
        checked: new Set([
          ...(outcome.checked ?? []),
          ...outcome.findings.map((finding) => finding.entityKey),
        ]),
        partial: outcome.partial === true,
      });
      for (const finding of outcome.findings) {
        findings.push({
          rule,
          finding:
            definition.advisory && finding.findingType === 'DEFECT'
              ? { ...finding, findingType: 'WARNING' }
              : finding,
          // A severity override re-ranks every real finding of the rule; context stays INFO.
          severity: isInformational(definition, finding)
            ? 'INFO'
            : allowedSeverity(definition, override?.severity ?? finding.severity ?? rule.severity),
          confidence: finding.confidence ?? rule.confidence ?? 1,
        });
      }
    } catch (error) {
      executions.push({
        rule,
        status: 'ERRORED',
        applicable: 0,
        failed: 0,
        error: error instanceof Error ? error.message : String(error),
        durationMs: Math.round(performance.now() - started),
        checked: new Set(),
        partial: true,
      });
    }
  }
  return { executions, findings };
}

/** Advice stays below CRITICAL, the severity that caps a module's score and alerts the team. */
export const allowedSeverity = (rule: Pick<RuleMeta, 'advisory'>, severity: Severity): Severity =>
  rule.advisory && severity === 'CRITICAL' ? 'HIGH' : severity;

function effectiveMeta(rule: Rule<unknown>, severity?: Severity, weight?: number): RuleMeta {
  const { evaluate: _evaluate, optionsSchema: _schema, ...meta } = rule;
  return {
    ...meta,
    severity: meta.severity === 'INFO' ? 'INFO' : allowedSeverity(rule, severity ?? meta.severity),
    ...(weight === undefined || rule.advisory ? {} : { weight }),
  };
}

/**
 * Stable issue identity (PRD §12.5): project + rule (which implies module and category) + entity
 * + discriminator. Titles are deliberately excluded so rewording a rule never duplicates issues.
 */
export function issueFingerprint(
  projectId: string,
  ruleId: string,
  entityKey: string,
  discriminator = '',
): string {
  return createHash('sha256')
    .update([projectId, ruleId, entityKey, discriminator].join('\u001f'))
    .digest('hex');
}

export const SEVERITY_WEIGHT: Readonly<Record<Severity, number>> = {
  CRITICAL: 10,
  HIGH: 6,
  MEDIUM: 3,
  LOW: 1,
  INFO: 0,
};

/** A critical finding caps the module score so it can never hide behind many passing checks. */
export const CRITICAL_SCORE_CAP = 50;

export interface ModuleScore {
  score: number | null;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  findingsBySeverity: SeverityCounts;
}

export function emptySeverityCounts(): SeverityCounts {
  return { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
}

/** A rule execution as the score sees it (also rebuilt from stored executions, see below). */
export interface ScoredExecution {
  status: RuleExecutionStatus;
  applicable: number;
  failed: number;
  /** `severityWeight × ruleWeight × confidence` of the rule (see `executionWeight`). */
  weight: number;
  /** Advice isn't part of the result: left out of the checks altogether (P12-04). */
  advisory: boolean;
}

/** A score as it is told: “100” only where nothing counts against the store, however little it weighs. */
const told = (score: number, perfect: boolean): number =>
  perfect ? 100 : Math.min(99, Math.round(score));

/** Score weight of a rule: severity × rule weight × confidence (0 for informational rules). */
export function executionWeight(rule: RuleMeta): number {
  const { severity, weight = 1, confidence = 1 } = rule;
  return SEVERITY_WEIGHT[severity] * weight * confidence;
}

/**
 * Module health 0–100 (PRD §12.6): `100 × Σ(w·passRatio) / Σw` over executed rules, with
 * `w = severityWeight × ruleWeight × confidence`. The pass ratio is proportional, so a large
 * catalogue doesn't dominate a small site, and non-applicable checks never penalize. Works on
 * executions from several jobs of one module (CONTENT sub-modules) as well as on one job.
 */
export function scoreExecutions(
  executions: readonly ScoredExecution[],
  findingsBySeverity: SeverityCounts,
): ModuleScore {
  let weighted = 0;
  let totalWeight = 0;
  let passedChecks = 0;
  let failedChecks = 0;
  let totalChecks = 0;
  let failures = 0;
  for (const execution of executions) {
    if (execution.status !== 'EXECUTED' || execution.advisory) {
      continue;
    }
    totalChecks += 1;
    if (execution.failed > 0) {
      failedChecks += 1;
    } else {
      passedChecks += 1;
    }
    if (execution.weight === 0 || execution.applicable === 0) {
      continue;
    }
    failures += execution.failed;
    totalWeight += execution.weight;
    weighted += execution.weight * (1 - execution.failed / execution.applicable);
  }
  if (totalWeight === 0) {
    return { score: null, totalChecks, passedChecks, failedChecks, findingsBySeverity };
  }
  let score = told((weighted / totalWeight) * 100, failures === 0);
  if (findingsBySeverity.CRITICAL > 0) {
    score = Math.min(score, CRITICAL_SCORE_CAP);
  }
  return { score, totalChecks, passedChecks, failedChecks, findingsBySeverity };
}

/** Score of one rule run (one job), from its deterministic rules only. */
export function scoreModule(result: RuleRunResult): ModuleScore {
  const findingsBySeverity = emptySeverityCounts();
  for (const { rule, severity } of result.findings) {
    if (!rule.advisory) {
      findingsBySeverity[severity] += 1;
    }
  }
  return scoreExecutions(
    result.executions.map((execution) => ({
      status: execution.status,
      applicable: execution.applicable,
      failed: execution.failed,
      weight: executionWeight(execution.rule),
      advisory: execution.rule.advisory === true,
    })),
    findingsBySeverity,
  );
}

/** Overall store health: mean of the module scores that exist (modules not run are ignored). */
export function overallScore(moduleScores: readonly (number | null)[]): number | null {
  const scores = moduleScores.filter((score): score is number => score !== null);
  if (scores.length === 0) {
    return null;
  }
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  return told(
    mean,
    scores.every((score) => score === 100),
  );
}

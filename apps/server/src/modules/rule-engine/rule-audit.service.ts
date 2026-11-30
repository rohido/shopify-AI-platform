import { Injectable } from '@nestjs/common';
import type { AuditConfiguration, AuditModule, ModuleFacts } from '@qa/core';
import { type Rule, type RuleRunResult, runRules, scoreModule } from '@qa/engine';
import type { ModuleJobOutcome } from '../orchestrator/module-job.runner.js';
import { IssueRecorder } from './issue-recorder.service.js';

/** The run a module job belongs to. */
export interface RuleAuditContext {
  testRunId: string;
  organizationId: string;
  projectId: string;
  configuration: AuditConfiguration;
}

export interface RuleAuditRequest<Input> {
  context: RuleAuditContext;
  module: AuditModule;
  /** This job's rule pack (a module may split its rules across several jobs). */
  rules: readonly Rule<Input>[];
  input: Input;
  /** The input covers everything (complete crawl / full store snapshot), see IssueRecorder. */
  complete: boolean;
  facts: (result: RuleRunResult) => ModuleFacts;
}

/** Shared tail of every rule-based job: evaluate → score → persist issues → job result. */
@Injectable()
export class RuleAuditService {
  constructor(private readonly recorder: IssueRecorder) {}

  async execute<Input>({
    context,
    module,
    rules,
    input,
    complete,
    facts,
  }: RuleAuditRequest<Input>): Promise<ModuleJobOutcome> {
    const result = runRules(rules, input, context.configuration.rules);
    // The job's own score (a sub-module for CONTENT); the module summary aggregates its jobs.
    const score = scoreModule(result);
    const issues = await this.recorder.record(
      {
        organizationId: context.organizationId,
        projectId: context.projectId,
        testRunId: context.testRunId,
        module,
        ruleIds: rules.map((rule) => rule.id),
        complete,
      },
      result,
    );
    return {
      status: 'COMPLETED',
      result: {
        score: score.score,
        checks: {
          total: score.totalChecks,
          passed: score.passedChecks,
          failed: score.failedChecks,
        },
        findingsBySeverity: score.findingsBySeverity,
        issues,
        erroredRules: result.executions
          .filter((execution) => execution.status === 'ERRORED')
          .map((execution) => ({ ruleId: execution.rule.id, error: execution.error })),
        facts: facts(result),
      },
    };
  }
}

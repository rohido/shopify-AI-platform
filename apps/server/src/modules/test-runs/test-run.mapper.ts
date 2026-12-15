import {
  type AiRunSummary,
  type AuditConfiguration,
  aiRunSummarySchema,
  auditConfigurationSchema,
  overallScoreOf,
  resolveAuditConfiguration,
  type TestJobDto,
  type TestRunDetailDto,
  type TestRunDto,
} from '@qa/core';
import type { Prisma } from '../../generated/prisma/client.js';

export const testRunSelect = {
  id: true,
  organizationId: true,
  projectId: true,
  status: true,
  modules: true,
  configuration: true,
  errorMessage: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
  cancelledAt: true,
  evidenceRemovedAt: true,
  summary: true,
  aiSummary: true,
  trigger: true,
  project: { select: { name: true } },
  triggeredBy: { select: { id: true, name: true, email: true } },
} as const satisfies Prisma.TestRunSelect;

export const testJobSelect = {
  id: true,
  jobType: true,
  queueName: true,
  module: true,
  status: true,
  attempts: true,
  startedAt: true,
  completedAt: true,
  errorMessage: true,
  result: true,
} as const satisfies Prisma.TestJobSelect;

type TestRunRow = Prisma.TestRunGetPayload<{ select: typeof testRunSelect }>;
type TestJobRow = Prisma.TestJobGetPayload<{ select: typeof testJobSelect }>;

function parseRunConfiguration(value: unknown): AuditConfiguration {
  const parsed = auditConfigurationSchema.safeParse(value);
  return parsed.success ? parsed.data : resolveAuditConfiguration();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

export function toTestRunDto(row: TestRunRow): TestRunDto {
  return {
    id: row.id,
    organizationId: row.organizationId,
    projectId: row.projectId,
    projectName: row.project.name,
    status: row.status,
    modules: row.modules,
    configuration: parseRunConfiguration(row.configuration),
    trigger: row.trigger,
    triggeredBy: row.triggeredBy,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    completedAt: iso(row.completedAt),
    cancelledAt: iso(row.cancelledAt),
    overallScore: overallScoreOf(row.summary),
  };
}

export function toTestJobDto(row: TestJobRow): TestJobDto {
  return {
    id: row.id,
    jobType: row.jobType,
    queueName: row.queueName,
    module: row.module,
    status: row.status,
    attempts: row.attempts,
    startedAt: iso(row.startedAt),
    completedAt: iso(row.completedAt),
    errorMessage: row.errorMessage,
    result: asRecord(row.result),
  };
}

/** The stored AI summary, or null when there is none or it can't be read. */
function aiSummaryOf(value: unknown): AiRunSummary | null {
  const parsed = aiRunSummarySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function toTestRunDetailDto(row: TestRunRow, jobs: TestJobRow[]): TestRunDetailDto {
  return {
    ...toTestRunDto(row),
    jobs: jobs.map(toTestJobDto),
    evidenceRemovedAt: iso(row.evidenceRemovedAt),
    aiSummary: aiSummaryOf(row.aiSummary),
  };
}

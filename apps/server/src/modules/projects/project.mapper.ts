import {
  type AuditConfiguration,
  overallScoreOf,
  type PartialAuditConfiguration,
  type ProjectDto,
  partialAuditConfigurationSchema,
  type RunSummaryDto,
  resolveAuditConfiguration,
} from '@qa/core';
import type { Prisma } from '../../generated/prisma/client.js';

export const runSummarySelect = {
  id: true,
  status: true,
  createdAt: true,
  completedAt: true,
  summary: true,
} as const;

export const projectSelect = {
  id: true,
  organizationId: true,
  name: true,
  websiteUrl: true,
  normalizedDomain: true,
  platform: true,
  environment: true,
  status: true,
  configuration: true,
  storefrontPasswordEncrypted: true,
  crawlerSignatureEncrypted: true,
  crawlerSignatureExpiresAt: true,
  verificationStatus: true,
  createdAt: true,
  updatedAt: true,
  testRuns: { select: runSummarySelect, orderBy: { createdAt: 'desc' }, take: 1 },
  integration: { select: { shopDomain: true, mode: true, status: true } },
} as const satisfies Prisma.ProjectSelect;

export type ProjectRow = Prisma.ProjectGetPayload<{ select: typeof projectSelect }>;
type RunSummaryRow = Prisma.TestRunGetPayload<{ select: typeof runSummarySelect }>;

/** Stored overrides are validated on read; anything unexpected falls back to defaults. */
export function parseStoredConfiguration(value: unknown): PartialAuditConfiguration {
  const parsed = partialAuditConfigurationSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

export function resolveProjectConfiguration(value: unknown): AuditConfiguration {
  return resolveAuditConfiguration(parseStoredConfiguration(value));
}

export function toRunSummaryDto(run: RunSummaryRow): RunSummaryDto {
  return {
    id: run.id,
    status: run.status,
    createdAt: run.createdAt.toISOString(),
    completedAt: run.completedAt?.toISOString() ?? null,
    overallScore: overallScoreOf(run.summary),
  };
}

export function toProjectDto(row: ProjectRow): ProjectDto {
  const lastRun = row.testRuns[0];
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    websiteUrl: row.websiteUrl,
    normalizedDomain: row.normalizedDomain,
    platform: row.platform,
    environment: row.environment,
    status: row.status,
    configuration: resolveProjectConfiguration(row.configuration),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastRun: lastRun ? toRunSummaryDto(lastRun) : null,
    hasStorefrontPassword: row.storefrontPasswordEncrypted !== null,
    crawlerAccess:
      row.crawlerSignatureEncrypted === null
        ? null
        : { expiresAt: row.crawlerSignatureExpiresAt?.toISOString() ?? null },
    verificationStatus: row.verificationStatus,
    store: row.integration,
  };
}

import { Injectable } from '@nestjs/common';
import {
  type CreateProjectInput,
  normalizeWebsiteUrl,
  type PartialAuditConfiguration,
  type ProjectDto,
  type ProjectOverviewDto,
  TERMINAL_RUN_STATUSES,
  type UpdateProjectInput,
} from '@qa/core';
import { sealCrawlerSignature } from '../../common/crawler/crawler-access.js';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { AppError } from '../../common/errors/app-error.js';
import type { OrgContext, RequestMeta } from '../../common/http/request-context.js';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { PlansService } from '../plans/plans.service.js';
import { ResultsService } from '../results/results.service.js';
import {
  parseStoredConfiguration,
  projectSelect,
  runSummarySelect,
  toProjectDto,
  toRunSummaryDto,
} from './project.mapper.js';

const NO_CRAWLER_ACCESS = { crawlerSignatureEncrypted: null, crawlerSignatureExpiresAt: null };

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly secrets: SecretBoxService,
    private readonly results: ResultsService,
    private readonly plans: PlansService,
  ) {}

  async list(organizationId: string): Promise<ProjectDto[]> {
    const rows = await this.prisma.project.findMany({
      where: { organizationId, deletedAt: null },
      select: projectSelect,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toProjectDto);
  }

  async get(organizationId: string, projectId: string): Promise<ProjectDto> {
    const row = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: projectSelect,
    });
    if (!row) {
      throw AppError.notFound('Project');
    }
    return toProjectDto(row);
  }

  async create(
    org: OrgContext,
    actorUserId: string,
    input: CreateProjectInput,
    meta: RequestMeta,
  ): Promise<ProjectDto> {
    refuseActiveScanDefault(input.configuration);
    const { domain } = normalizeWebsiteUrl(input.websiteUrl);
    await this.assertUnique(org.organizationId, domain, input.environment);
    const row = await this.prisma.$transaction(async (tx) => {
      await this.plans.assertRoomForStore(tx, org.organizationId);
      return tx.project.create({
        data: {
          organizationId: org.organizationId,
          name: input.name,
          websiteUrl: input.websiteUrl,
          normalizedDomain: domain,
          platform: input.platform,
          environment: input.environment,
          configuration: toJsonObject(input.configuration),
        },
        select: projectSelect,
      });
    });
    await this.auditLog.record({
      action: 'project.created',
      organizationId: org.organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: row.id,
      metadata: { name: row.name },
      ipAddress: meta.ipAddress,
    });
    return toProjectDto(row);
  }

  async update(
    org: OrgContext,
    actorUserId: string,
    projectId: string,
    input: UpdateProjectInput,
  ): Promise<ProjectDto> {
    refuseActiveScanDefault(input.configuration);
    const current = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId: org.organizationId, deletedAt: null },
      select: { normalizedDomain: true, environment: true, configuration: true, status: true },
    });
    if (!current) {
      throw AppError.notFound('Project');
    }
    const domain = input.websiteUrl
      ? normalizeWebsiteUrl(input.websiteUrl).domain
      : current.normalizedDomain;
    const environment = input.environment ?? current.environment;
    const domainChanged = domain !== current.normalizedDomain;
    if (domainChanged || environment !== current.environment) {
      await this.assertUnique(org.organizationId, domain, environment, projectId);
    }
    const crawlerAccess = this.crawlerAccessOf(input.crawlerSignature);
    const data: Prisma.ProjectUpdateInput = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.websiteUrl !== undefined
        ? { websiteUrl: input.websiteUrl, normalizedDomain: domain }
        : {}),
      // Ownership proof and crawler access are per domain: a new domain needs its own.
      ...(domainChanged
        ? {
            verificationStatus: 'UNVERIFIED',
            verificationMethod: null,
            verifiedAt: null,
            ...NO_CRAWLER_ACCESS,
          }
        : {}),
      ...crawlerAccess,
      ...(input.storefrontPassword !== undefined
        ? {
            storefrontPasswordEncrypted:
              input.storefrontPassword === null
                ? null
                : this.secrets.encrypt(input.storefrontPassword),
          }
        : {}),
      ...(input.environment !== undefined ? { environment: input.environment } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.configuration !== undefined
        ? {
            configuration: toJsonObject({
              ...parseStoredConfiguration(current.configuration),
              ...input.configuration,
            }),
          }
        : {}),
    };
    const row = await this.prisma.$transaction(async (tx) => {
      if (input.status === 'ACTIVE' && current.status === 'ARCHIVED') {
        // Back from the archive: it takes up a store of the plan again.
        await this.plans.assertRoomForStore(tx, org.organizationId);
      }
      return tx.project.update({ where: { id: projectId }, data, select: projectSelect });
    });
    await this.auditLog.record({
      action: 'project.updated',
      organizationId: org.organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: projectId,
      // Field names only: the password value never reaches the audit log.
      metadata: {
        fields: Object.keys(input),
        ...(input.status ? { status: input.status } : {}),
      },
    });
    return toProjectDto(row);
  }

  /** Soft delete: audit history stays intact (PRD §11.11). */
  async remove(org: OrgContext, actorUserId: string, projectId: string): Promise<void> {
    const [removed] = await this.prisma.project.updateManyAndReturn({
      where: { id: projectId, organizationId: org.organizationId, deletedAt: null },
      data: { deletedAt: new Date(), status: 'ARCHIVED' },
      select: { name: true },
    });
    if (!removed) {
      throw AppError.notFound('Project');
    }
    await this.auditLog.record({
      action: 'project.deleted',
      organizationId: org.organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: projectId,
      metadata: { name: removed.name },
    });
  }

  async overview(organizationId: string, projectId: string): Promise<ProjectOverviewDto> {
    const project = await this.get(organizationId, projectId);
    const [total, active, lastCompleted, recent, scores] = await Promise.all([
      this.prisma.testRun.count({ where: { projectId } }),
      this.prisma.testRun.count({
        where: { projectId, status: { notIn: [...TERMINAL_RUN_STATUSES] } },
      }),
      this.prisma.testRun.findFirst({
        where: { projectId, status: { in: ['COMPLETED', 'PARTIAL'] } },
        orderBy: { completedAt: 'desc' },
        select: { completedAt: true },
      }),
      this.prisma.testRun.findMany({
        where: { projectId },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: runSummarySelect,
      }),
      this.results.latestScores(projectId),
    ]);
    return {
      project,
      runs: { total, active, lastCompletedAt: lastCompleted?.completedAt?.toISOString() ?? null },
      recentRuns: recent.map(toRunSummaryDto),
      scores,
    };
  }

  /** The crawler access columns an update sets: nothing, cleared, or the checked signature. */
  private crawlerAccessOf(input: UpdateProjectInput['crawlerSignature']) {
    if (input === undefined) {
      return {};
    }
    if (input === null) {
      return NO_CRAWLER_ACCESS;
    }
    const sealed = sealCrawlerSignature(input, this.secrets);
    if (!sealed.ok) {
      const message =
        sealed.reason === 'EXPIRED'
          ? 'This signature has expired. Create a new one in the Shopify admin.'
          : 'These aren’t the values of one crawler access signature. Copy Signature-Input and Signature from the Shopify admin again.';
      throw AppError.validation([{ path: 'crawlerSignature', message }], message);
    }
    const { crawlerSignatureEncrypted, crawlerSignatureExpiresAt } = sealed;
    return { crawlerSignatureEncrypted, crawlerSignatureExpiresAt };
  }

  private async assertUnique(
    organizationId: string,
    normalizedDomain: string,
    environment: CreateProjectInput['environment'],
    excludeProjectId?: string,
  ): Promise<void> {
    const duplicate = await this.prisma.project.findFirst({
      where: {
        organizationId,
        normalizedDomain,
        environment,
        deletedAt: null,
        ...(excludeProjectId ? { id: { not: excludeProjectId } } : {}),
      },
      select: { id: true },
    });
    if (duplicate) {
      throw AppError.conflict(
        'PROJECT_EXISTS',
        'A project for this store and environment already exists',
      );
    }
  }
}

/** Consent to active security tests belongs to one audit (D-057), never to a project's defaults. */
function refuseActiveScanDefault(configuration: PartialAuditConfiguration | undefined): void {
  if (configuration?.securityScanLevel === 'AUTHORIZED_ACTIVE') {
    const message =
      'Active security tests are authorized for one audit at a time, not as a default';
    throw AppError.validation([{ path: 'configuration.securityScanLevel', message }], message);
  }
}

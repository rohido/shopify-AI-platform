import { Injectable } from '@nestjs/common';
import {
  type CreateProjectInput,
  normalizeWebsiteUrl,
  type ProjectDto,
  type ProjectOverviewDto,
  TERMINAL_RUN_STATUSES,
  type UpdateProjectInput,
} from '@qa/core';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { AppError } from '../../common/errors/app-error.js';
import type { OrgContext, RequestMeta } from '../../common/http/request-context.js';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { ResultsService } from '../results/results.service.js';
import {
  parseStoredConfiguration,
  projectSelect,
  runSummarySelect,
  toProjectDto,
  toRunSummaryDto,
} from './project.mapper.js';

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly secrets: SecretBoxService,
    private readonly results: ResultsService,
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
    const { domain } = normalizeWebsiteUrl(input.websiteUrl);
    await this.assertUnique(org.organizationId, domain, input.environment);
    const row = await this.prisma.project.create({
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
    await this.auditLog.record({
      action: 'project.created',
      organizationId: org.organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: row.id,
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
    const current = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId: org.organizationId, deletedAt: null },
      select: { normalizedDomain: true, environment: true, configuration: true },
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
    const row = await this.prisma.project.update({
      where: { id: projectId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.websiteUrl !== undefined
          ? { websiteUrl: input.websiteUrl, normalizedDomain: domain }
          : {}),
        // Ownership proof is per domain: a new domain must be verified again.
        ...(domainChanged
          ? { verificationStatus: 'UNVERIFIED', verificationMethod: null, verifiedAt: null }
          : {}),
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
      },
      select: projectSelect,
    });
    await this.auditLog.record({
      action: 'project.updated',
      organizationId: org.organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: projectId,
      // Field names only: the password value never reaches the audit log.
      metadata: { fields: Object.keys(input) },
    });
    return toProjectDto(row);
  }

  /** Soft delete: audit history stays intact (PRD §11.11). */
  async remove(org: OrgContext, actorUserId: string, projectId: string): Promise<void> {
    const { count } = await this.prisma.project.updateMany({
      where: { id: projectId, organizationId: org.organizationId, deletedAt: null },
      data: { deletedAt: new Date(), status: 'ARCHIVED' },
    });
    if (count === 0) {
      throw AppError.notFound('Project');
    }
    await this.auditLog.record({
      action: 'project.deleted',
      organizationId: org.organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: projectId,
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

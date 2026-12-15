import { createHash, randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  API_PREFIX,
  type CreatedShareLinkDto,
  type CreateShareLinkInput,
  QUEUES,
  type ReportDto,
  type ReportScope,
  type ShareLinkDto,
} from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { QueueService } from '../../common/queue/queue.service.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { renderReportHtml } from './report-html.js';
import { ReportModelService } from './report-model.service.js';

export const REPORT_JOB = 'report.generate';
export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

const reportSelect = {
  id: true,
  testRunId: true,
  scope: true,
  status: true,
  sizeBytes: true,
  error: true,
  createdAt: true,
  completedAt: true,
} as const;

const toReportDto = (row: {
  id: string;
  testRunId: string;
  scope: ReportScope;
  status: ReportDto['status'];
  sizeBytes: number | null;
  error: string | null;
  createdAt: Date;
  completedAt: Date | null;
}): ReportDto => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  completedAt: row.completedAt?.toISOString() ?? null,
});

const toShareDto = (row: {
  id: string;
  testRunId: string;
  scope: ReportScope;
  expiresAt: Date;
  revokedAt: Date | null;
  viewCount: number;
  lastViewedAt: Date | null;
  createdAt: Date;
}): ShareLinkDto => ({
  id: row.id,
  testRunId: row.testRunId,
  scope: row.scope,
  expiresAt: row.expiresAt.toISOString(),
  revokedAt: row.revokedAt?.toISOString() ?? null,
  viewCount: row.viewCount,
  lastViewedAt: row.lastViewedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  active: row.revokedAt === null && row.expiresAt > new Date(),
});

/** Reports (P6-02/P6-03) and read-only share links (P6-06) of an audit. */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly models: ReportModelService,
    private readonly auditLog: AuditLogService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async create(
    organizationId: string,
    actorUserId: string,
    testRunId: string,
    scope: ReportScope,
  ): Promise<ReportDto> {
    const run = await this.run(organizationId, testRunId);
    const pending = await this.prisma.report.findFirst({
      where: { testRunId, scope, status: { in: ['PENDING', 'RUNNING'] } },
      select: reportSelect,
    });
    if (pending) {
      return toReportDto(pending);
    }
    const report = await this.prisma.report.create({
      data: {
        organizationId,
        projectId: run.projectId,
        testRunId,
        scope,
        createdById: actorUserId,
      },
      select: reportSelect,
    });
    await this.queues
      .get(QUEUES.reportGeneration)
      .add(REPORT_JOB, { reportId: report.id }, { jobId: `report__${report.id}`, attempts: 2 });
    return toReportDto(report);
  }

  async list(organizationId: string, testRunId: string): Promise<ReportDto[]> {
    await this.run(organizationId, testRunId);
    const rows = await this.prisma.report.findMany({
      where: { testRunId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: reportSelect,
    });
    return rows.map(toReportDto);
  }

  async download(
    organizationId: string,
    reportId: string,
  ): Promise<{ body: Buffer; filename: string }> {
    const report = await this.prisma.report.findFirst({
      where: { id: reportId, organizationId, status: 'COMPLETED' },
      select: {
        storageKey: true,
        scope: true,
        testRun: { select: { createdAt: true, project: { select: { name: true } } } },
      },
    });
    const body = report?.storageKey ? await this.storage.get(report.storageKey) : null;
    if (!report || !body) {
      throw AppError.notFound('Report');
    }
    const slug =
      report.testRun.project.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'store';
    const day = report.testRun.createdAt.toISOString().slice(0, 10);
    return { body, filename: `${slug}-${report.scope.toLowerCase()}-report-${day}.pdf` };
  }

  async previewHtml(
    organizationId: string,
    testRunId: string,
    scope: ReportScope,
  ): Promise<string> {
    return renderReportHtml(await this.models.build(organizationId, testRunId, scope));
  }

  async createShareLink(
    organizationId: string,
    actorUserId: string,
    testRunId: string,
    input: CreateShareLinkInput,
  ): Promise<CreatedShareLinkDto> {
    const run = await this.run(organizationId, testRunId);
    const token = randomBytes(32).toString('base64url');
    const link = await this.prisma.shareLink.create({
      data: {
        organizationId,
        projectId: run.projectId,
        testRunId,
        scope: input.scope,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000),
        createdById: actorUserId,
      },
    });
    await this.auditLog.record({
      action: 'share_link.created',
      organizationId,
      actorUserId,
      resourceType: 'test_run',
      resourceId: testRunId,
      metadata: { shareLinkId: link.id, scope: input.scope, expiresInDays: input.expiresInDays },
    });
    // The token is shown once; only its hash is stored.
    return { ...toShareDto(link), url: `${this.config.publicUrl}/${API_PREFIX}/share/${token}` };
  }

  async listShareLinks(organizationId: string, testRunId: string): Promise<ShareLinkDto[]> {
    await this.run(organizationId, testRunId);
    const rows = await this.prisma.shareLink.findMany({
      where: { testRunId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toShareDto);
  }

  async revokeShareLink(
    organizationId: string,
    actorUserId: string,
    shareLinkId: string,
  ): Promise<void> {
    const link = await this.prisma.shareLink.findFirst({
      where: { id: shareLinkId, organizationId },
      select: { id: true, testRunId: true, revokedAt: true },
    });
    if (!link) {
      throw AppError.notFound('Share link');
    }
    if (!link.revokedAt) {
      await this.prisma.shareLink.update({
        where: { id: link.id },
        data: { revokedAt: new Date() },
      });
      await this.auditLog.record({
        action: 'share_link.revoked',
        organizationId,
        actorUserId,
        resourceType: 'test_run',
        resourceId: link.testRunId,
        metadata: { shareLinkId: link.id },
      });
    }
  }

  /** The shared report, or null for any unknown, expired or revoked token (no hint which). */
  async sharedHtml(token: string): Promise<string | null> {
    const link = await this.prisma.shareLink.findUnique({
      where: { tokenHash: hashToken(token) },
      select: {
        id: true,
        organizationId: true,
        testRunId: true,
        scope: true,
        expiresAt: true,
        revokedAt: true,
        testRun: { select: { organization: { select: { status: true } } } },
      },
    });
    if (
      !link ||
      link.revokedAt ||
      link.expiresAt <= new Date() ||
      link.testRun.organization.status !== 'ACTIVE'
    ) {
      return null;
    }
    const html = await this.previewHtml(link.organizationId, link.testRunId, link.scope).catch(
      () => null,
    );
    if (html) {
      await this.prisma.shareLink.update({
        where: { id: link.id },
        data: { viewCount: { increment: 1 }, lastViewedAt: new Date() },
      });
    }
    return html;
  }

  private async run(organizationId: string, testRunId: string) {
    const run = await this.prisma.testRun.findFirst({
      where: { id: testRunId, organizationId, project: { deletedAt: null } },
      select: { projectId: true },
    });
    if (!run) {
      throw new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Audit not found');
    }
    return run;
  }
}

import { Inject, Injectable, Logger } from '@nestjs/common';
import { QUEUES, STORE_RECORD_SCOPES } from '@qa/core';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { QueueService } from '../../common/queue/queue.service.js';
import { ARTIFACT_KINDS, projectPrefix } from '../../common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import { Prisma } from '../../generated/prisma/client.js';
import { schedulerId } from '../automation/automation.service.js';
import { BillingService } from '../billing/billing.service.js';
import { purgeStoreData } from '../store/store-data.writer.js';

/**
 * Erasing for good (P13-10, D-076): a project, a whole workspace, or what a store's app gave us.
 * Files go first and the row that leads to them last, so whatever fails is found again the next
 * night; every step can run twice.
 */
@Injectable()
export class ErasureService {
  private readonly logger = new Logger(ErasureService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly billing: BillingService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  /** The project, its audits, issues and files. What its AI requests and audits cost stays counted. */
  async eraseProject(projectId: string): Promise<void> {
    await this.queues.get(QUEUES.schedules).removeJobScheduler(schedulerId(projectId));
    for (const kind of ARTIFACT_KINDS) {
      await this.storage.deletePrefix(projectPrefix(kind, projectId));
    }
    await purgeStoreData(this.prisma, projectId);
    await this.prisma.project.deleteMany({ where: { id: projectId } });
    this.logger.log({ projectId }, 'Project erased');
  }

  /** A workspace with every project, its people's access, its audit log and its emails. */
  async eraseWorkspace(organizationId: string): Promise<void> {
    // First, and it may throw: nobody may go on paying for a workspace that is gone.
    await this.billing.workspaceErased(organizationId);
    const projects = await this.prisma.project.findMany({
      where: { organizationId },
      select: { id: true },
    });
    for (const { id } of projects) {
      await this.eraseProject(id);
    }
    const where = { organizationId };
    await this.prisma.$transaction([
      this.prisma.auditLog.deleteMany({ where }),
      this.prisma.emailMessage.deleteMany({ where }),
      this.prisma.organization.deleteMany({ where: { id: organizationId } }),
    ]);
    this.logger.log({ organizationId, projects: projects.length }, 'Workspace erased');
  }

  /**
   * Everything that came through the store's app: synced records, findings and figures made from
   * them, reports that quote them, and cached AI answers about them. What the audits saw on the
   * public storefront stays.
   */
  async eraseStoreRecords(projectId: string): Promise<void> {
    await this.storage.deletePrefix(projectPrefix('reports', projectId));
    await purgeStoreData(this.prisma, projectId);
    const { organizationId } = await this.prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { organizationId: true },
    });
    await this.prisma.$transaction([
      this.prisma.report.deleteMany({ where: { projectId } }),
      this.prisma.linkSuggestion.deleteMany({ where: { projectId } }),
      // Findings about records, of any module, and of other checks that quote one as evidence.
      this.prisma.$executeRaw`
        DELETE FROM issues i
        WHERE i.project_id = ${projectId}::uuid
          AND (
            i.module = 'CONTENT'
            OR i.entity_type::text = ANY(${[...STORE_RECORD_SCOPES]})
            OR EXISTS (
              SELECT 1 FROM issue_occurrences o
              WHERE o.issue_id = i.id AND o.evidence @> '[{"kind":"record"}]'::jsonb
            )
          )`,
      this.prisma.testJob.updateMany({
        where: { module: 'CONTENT', testRun: { projectId } },
        data: { result: Prisma.DbNull },
      }),
      this.prisma.uxTestResult.updateMany({
        where: { projectId, matrix: { not: Prisma.DbNull } },
        data: { matrix: Prisma.DbNull },
      }),
      // Cached by workspace, not by project: the next audit asks again, for cents.
      this.prisma.aiResult.deleteMany({
        where: {
          organizationId,
          task: { in: ['CONTENT_QUALITY', 'DESCRIPTION_SUGGESTIONS', 'LINK_SUGGESTIONS'] },
        },
      }),
      this.prisma.project.update({
        where: { id: projectId },
        data: { storeErasureDueAt: null },
      }),
    ]);
    this.logger.log({ projectId }, 'Store records erased');
  }
}

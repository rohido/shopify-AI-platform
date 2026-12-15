import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  type AddFigmaFileInput,
  type FigmaFileDto,
  type FigmaSyncJobPayload,
  type ProjectDesignDto,
  QUEUES,
  type SelectFigmaFramesInput,
} from '@qa/core';
import { FigmaApiError, type FigmaFileMeta, parseFigmaFileLink } from '@qa/figma';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { QueueService } from '../../common/queue/queue.service.js';
import { designFilePrefix } from '../../common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { PlansService } from '../plans/plans.service.js';
import { fileSelect, toFileDto } from './figma.mapper.js';
import { FigmaApiService, figmaProblem, figmaRequestError } from './figma-api.service.js';
import { FigmaConnectionService } from './figma-connection.service.js';

export const FIGMA_SYNC_JOB = 'figma-sync';
export type FrameImageVariant = 'full' | 'thumb';

/**
 * A project's design files (P10-01, D-056): added by link, read in the worker (`FigmaSyncHandler`)
 * and kept with their frames, whose renders are stored for the frames chosen for comparison.
 */
@Injectable()
export class DesignFilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly connections: FigmaConnectionService,
    private readonly api: FigmaApiService,
    private readonly queues: QueueService,
    private readonly auditLog: AuditLogService,
    private readonly plans: PlansService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async overview(organizationId: string, projectId: string): Promise<ProjectDesignDto> {
    await this.findProject(organizationId, projectId);
    const [connection, files] = await Promise.all([
      this.connections.get(organizationId),
      this.prisma.figmaFile.findMany({
        where: { organizationId, projectId },
        orderBy: { createdAt: 'asc' },
        select: fileSelect,
      }),
    ]);
    return {
      connection,
      files: files.map(toFileDto),
      maxSelectedFrames: this.config.figma.maxSelectedFrames,
    };
  }

  /** Checks the link with Figma (metadata only), keeps the file and reads it in the worker. */
  async addFile(
    organizationId: string,
    userId: string,
    projectId: string,
    input: AddFigmaFileInput,
  ): Promise<FigmaFileDto> {
    await this.findProject(organizationId, projectId);
    await this.plans.assertFigma(organizationId);
    const link = parseFigmaFileLink(input.link);
    if (!link) {
      const message = 'Paste the link of a Figma design file (figma.com/design/…)';
      throw AppError.validation([{ path: 'link', message }], message);
    }
    const token = await this.connections.activeToken(organizationId);
    let meta: FigmaFileMeta;
    try {
      meta = await this.api.with(token, (figma) => figma.fileMeta(link.fileKey));
    } catch (error) {
      await this.noteRefusal(organizationId, error);
      throw figmaRequestError(error, 'link');
    }
    const existing = await this.prisma.figmaFile.findUnique({
      where: { projectId_fileKey: { projectId, fileKey: link.fileKey } },
      select: { id: true },
    });
    if (existing) {
      throw AppError.conflict('CONFLICT', 'This Figma file is already part of the project');
    }
    const file = await this.prisma.figmaFile.create({
      data: { organizationId, projectId, fileKey: link.fileKey, link: input.link, name: meta.name },
      select: fileSelect,
    });
    await this.enqueue(file.id);
    await this.auditLog.record({
      action: 'design.file_added',
      organizationId,
      actorUserId: userId,
      resourceType: 'project',
      resourceId: projectId,
      metadata: { fileKey: link.fileKey, name: meta.name },
    });
    return toFileDto(file);
  }

  /** Reads the file again; Figma is only asked for the document when its version changed. */
  async sync(organizationId: string, projectId: string, fileId: string): Promise<FigmaFileDto> {
    const file = await this.findFile(organizationId, projectId, fileId);
    this.refuseWhileLimited(file.retryAt);
    await this.connections.activeToken(organizationId);
    await this.prisma.figmaFile.update({
      where: { id: file.id },
      data: { status: 'PENDING', error: null },
    });
    await this.enqueue(file.id);
    return this.fileDto(file.id);
  }

  /** The frames to compare with; their renders are fetched for those that lack a current one. */
  async selectFrames(
    organizationId: string,
    projectId: string,
    fileId: string,
    input: SelectFigmaFramesInput,
  ): Promise<FigmaFileDto> {
    const file = await this.findFile(organizationId, projectId, fileId);
    const ids = [...new Set(input.frameIds)];
    const max = this.config.figma.maxSelectedFrames;
    if (ids.length > max) {
      const message = `Choose at most ${max} frames`;
      throw AppError.validation([{ path: 'frameIds', message }], message);
    }
    const owned = await this.prisma.figmaFrame.count({
      where: { figmaFileId: file.id, id: { in: ids } },
    });
    if (owned !== ids.length) {
      const message = 'Some of these frames are not in this file';
      throw AppError.validation([{ path: 'frameIds', message }], message);
    }
    await this.prisma.$transaction([
      this.prisma.figmaFrame.updateMany({
        where: { figmaFileId: file.id, id: { notIn: ids } },
        data: { selected: false },
      }),
      this.prisma.figmaFrame.updateMany({
        where: { figmaFileId: file.id, id: { in: ids } },
        data: { selected: true },
      }),
    ]);
    const missing = await this.prisma.figmaFrame.count({
      where: {
        figmaFileId: file.id,
        selected: true,
        OR: [
          { imageVersion: null },
          ...(file.version ? [{ NOT: { imageVersion: file.version } }] : []),
        ],
      },
    });
    const limited = file.retryAt !== null && file.retryAt > new Date();
    if (missing > 0 && !limited) {
      await this.prisma.figmaFile.update({
        where: { id: file.id },
        data: { status: 'PENDING', error: null },
      });
      await this.enqueue(file.id);
    }
    return this.fileDto(file.id);
  }

  async removeFile(
    organizationId: string,
    userId: string,
    projectId: string,
    fileId: string,
  ): Promise<void> {
    const file = await this.findFile(organizationId, projectId, fileId);
    await this.storage.deletePrefix(designFilePrefix(projectId, file.id));
    await this.prisma.figmaFile.delete({ where: { id: file.id } });
    await this.auditLog.record({
      action: 'design.file_removed',
      organizationId,
      actorUserId: userId,
      resourceType: 'project',
      resourceId: projectId,
      metadata: { fileKey: file.fileKey, name: file.name },
    });
  }

  async frameImage(
    organizationId: string,
    projectId: string,
    frameId: string,
    variant: FrameImageVariant,
  ): Promise<Buffer> {
    const frame = await this.prisma.figmaFrame.findFirst({
      where: { id: frameId, projectId, organizationId, file: { project: { deletedAt: null } } },
      select: { imageKey: true, thumbKey: true },
    });
    const key = variant === 'thumb' ? frame?.thumbKey : frame?.imageKey;
    const body = key ? await this.storage.get(key) : null;
    if (!body) {
      throw AppError.notFound('Frame image');
    }
    return body;
  }

  private async enqueue(figmaFileId: string): Promise<void> {
    const payload: FigmaSyncJobPayload = { figmaFileId };
    // One read per file at a time; the handler records failures itself, so nothing is retried
    // (each try would count against Figma's limit).
    await this.queues.get(QUEUES.figmaSync).add(FIGMA_SYNC_JOB, payload, {
      attempts: 1,
      deduplication: { id: `figma-sync__${figmaFileId}` },
    });
  }

  /** A token Figma refuses is marked, so the page asks for a new one. */
  private async noteRefusal(organizationId: string, error: unknown): Promise<void> {
    if (error instanceof FigmaApiError && error.kind === 'AUTH') {
      await this.connections.markInvalid(organizationId, figmaProblem(error));
    }
  }

  private refuseWhileLimited(retryAt: Date | null): void {
    if (retryAt && retryAt > new Date()) {
      throw new AppError(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        `Figma asked to wait until ${retryAt.toISOString()} before the next read`,
      );
    }
  }

  private async fileDto(id: string): Promise<FigmaFileDto> {
    return toFileDto(
      await this.prisma.figmaFile.findUniqueOrThrow({ where: { id }, select: fileSelect }),
    );
  }

  private async findFile(organizationId: string, projectId: string, fileId: string) {
    const file = await this.prisma.figmaFile.findFirst({
      where: { id: fileId, projectId, organizationId, project: { deletedAt: null } },
      select: { id: true, fileKey: true, name: true, version: true, retryAt: true },
    });
    if (!file) {
      throw AppError.notFound('Design file');
    }
    return file;
  }

  private async findProject(organizationId: string, projectId: string): Promise<void> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!project) {
      throw AppError.notFound('Project');
    }
  }
}

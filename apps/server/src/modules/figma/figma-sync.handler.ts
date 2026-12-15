import { Inject, Injectable, Logger } from '@nestjs/common';
import { thumbnail, toWebp } from '@qa/browser';
import { type DesignFrame, figmaSyncJobPayloadSchema, QUEUES } from '@qa/core';
import { designFramesOf, FigmaApiError, type FigmaClient } from '@qa/figma';
import type { Job } from 'bullmq';
import { AppError } from '../../common/errors/app-error.js';
import { toJsonValue } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { designKey } from '../../common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { FigmaApiService, figmaProblem, retryAtOf } from './figma-api.service.js';
import { FigmaConnectionService } from './figma-connection.service.js';

interface SyncedFile {
  id: string;
  organizationId: string;
  projectId: string;
  fileKey: string;
  version: string | null;
}

/**
 * Reads a design file from Figma with as few tier-1 requests as it can (D-056): the version from
 * the metadata, the document only when that version is new, and one render request for the
 * chosen frames that lack a current render. Failures are recorded on the file, never retried:
 * every try would count against the account's limit.
 */
@Injectable()
export class FigmaSyncHandler implements QueueHandler {
  readonly queue = QUEUES.figmaSync;
  private readonly logger = new Logger(FigmaSyncHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly connections: FigmaConnectionService,
    private readonly api: FigmaApiService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  async handle(job: Job): Promise<void> {
    const { figmaFileId } = figmaSyncJobPayloadSchema.parse(job.data);
    const file = await this.prisma.figmaFile.findUnique({
      where: { id: figmaFileId },
      select: { id: true, organizationId: true, projectId: true, fileKey: true, version: true },
    });
    if (!file) {
      return;
    }
    await this.setStatus(file.id, { status: 'SYNCING', error: null });
    try {
      const token = await this.connections.activeToken(file.organizationId);
      const unrendered = await this.api.with(token, (figma) => this.read(figma, file));
      await this.setStatus(file.id, {
        status: 'READY',
        error:
          unrendered.length > 0
            ? `Figma couldn’t render ${unrendered.join(', ')} (hidden or empty frames can’t be rendered)`
            : null,
        retryAt: null,
        syncedAt: new Date(),
      });
    } catch (error) {
      await this.fail(file, error);
    }
  }

  /** Returns the names of chosen frames Figma couldn't render. */
  private async read(figma: FigmaClient, file: SyncedFile): Promise<string[]> {
    const meta = await figma.fileMeta(file.fileKey);
    let version = file.version;
    if (meta.version !== file.version) {
      const document = await figma.file(file.fileKey);
      await this.saveFrames(file, designFramesOf(document));
      version = document.version;
    }
    await this.prisma.figmaFile.updateMany({
      where: { id: file.id },
      data: { name: meta.name, version },
    });
    return version ? this.storeRenders(figma, file, version) : [];
  }

  /** Frames as the new version has them: chosen ones stay chosen, vanished ones go. */
  private async saveFrames(file: SyncedFile, frames: DesignFrame[]): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.figmaFrame.deleteMany({
        where: { figmaFileId: file.id, nodeId: { notIn: frames.map((frame) => frame.id) } },
      }),
      ...frames.map((frame) => {
        const values = {
          name: frame.name,
          page: frame.page,
          section: frame.section,
          width: frame.width,
          height: frame.height,
          background: frame.background,
          layers: toJsonValue(frame.nodes),
          layerCount: frame.nodes.length,
        };
        return this.prisma.figmaFrame.upsert({
          where: { figmaFileId_nodeId: { figmaFileId: file.id, nodeId: frame.id } },
          create: {
            organizationId: file.organizationId,
            projectId: file.projectId,
            figmaFileId: file.id,
            nodeId: frame.id,
            ...values,
          },
          update: values,
        });
      }),
    ]);
  }

  /** One render request for the chosen frames without a render of this version. */
  private async storeRenders(
    figma: FigmaClient,
    file: SyncedFile,
    version: string,
  ): Promise<string[]> {
    const frames = await this.prisma.figmaFrame.findMany({
      where: {
        figmaFileId: file.id,
        selected: true,
        OR: [{ imageVersion: null }, { NOT: { imageVersion: version } }],
      },
      select: { id: true, nodeId: true, name: true },
    });
    if (frames.length === 0) {
      return [];
    }
    const links = await figma.exportImages(
      file.fileKey,
      frames.map((frame) => frame.nodeId),
    );
    const unrendered: string[] = [];
    // One at a time: a render can be tens of MB.
    for (const frame of frames) {
      const link = links.get(frame.nodeId);
      if (!link) {
        unrendered.push(frame.name);
        continue;
      }
      const png = await figma.download(link);
      const [full, thumb] = await Promise.all([toWebp(png), thumbnail(png)]);
      const imageKey = designKey(file.projectId, file.id, frame.id, 'full');
      const thumbKey = designKey(file.projectId, file.id, frame.id, 'thumb');
      await this.storage.put(imageKey, full.image, 'image/webp');
      await this.storage.put(thumbKey, thumb, 'image/webp');
      await this.prisma.figmaFrame.updateMany({
        where: { id: frame.id },
        data: {
          imageKey,
          thumbKey,
          imageWidth: full.width,
          imageHeight: full.height,
          imageVersion: version,
        },
      });
    }
    return unrendered;
  }

  private async fail(file: SyncedFile, error: unknown): Promise<void> {
    if (error instanceof FigmaApiError) {
      const message = figmaProblem(error);
      if (error.kind === 'AUTH') {
        await this.connections.markInvalid(file.organizationId, message);
      }
      this.logger.warn({ figmaFileId: file.id, kind: error.kind }, 'Figma refused a design sync');
      await this.setStatus(file.id, {
        status: 'FAILED',
        error: message,
        retryAt: error.kind === 'RATE_LIMITED' ? retryAtOf(error) : null,
      });
      return;
    }
    if (error instanceof AppError) {
      await this.setStatus(file.id, { status: 'FAILED', error: error.message });
      return;
    }
    this.logger.error({ err: error, figmaFileId: file.id }, 'Design sync failed');
    await this.setStatus(file.id, {
      status: 'FAILED',
      error: 'The design couldn’t be read. Try again.',
    });
  }

  /** The file may have been removed meanwhile: then there is nothing to update. */
  private async setStatus(
    id: string,
    data: {
      status: 'SYNCING' | 'READY' | 'FAILED';
      error: string | null;
      retryAt?: Date | null;
      syncedAt?: Date;
    },
  ): Promise<void> {
    await this.prisma.figmaFile.updateMany({ where: { id }, data });
  }
}

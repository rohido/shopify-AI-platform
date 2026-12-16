import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { pixelCount, thumbnail, toWebp } from '@qa/browser';
import {
  type DesignedPageType,
  type DesignReferenceDto,
  type DesignSuggestionDto,
  type NamedViewport,
  namedViewports,
  type ProjectDesignDto,
  resolveAuditConfiguration,
} from '@qa/core';
import { siteHostsFor } from '@qa/crawler';
import { suggestDesignReferences } from '@qa/engine';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { designUploadKey } from '../../common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { PlansService } from '../plans/plans.service.js';
import { parseStoredConfiguration } from '../projects/project.mapper.js';
import { DesignFilesService, type FrameImageVariant } from './design-files.service.js';
import { isDesignedPageType } from './designed-page-type.js';

/** Narrower than this, nobody can tell a page from its screenshot. */
const MIN_SCREENSHOT_WIDTH = 300;
/** More than a full page at twice its size; unpacked, this many take 200 MB. */
const MAX_SCREENSHOT_PIXELS = 50_000_000;

const referenceSelect = {
  id: true,
  pageType: true,
  viewport: true,
  pageUrl: true,
  fileName: true,
  imageKey: true,
  imageWidth: true,
  imageHeight: true,
  frame: { select: { id: true, name: true, width: true, height: true, imageKey: true } },
} satisfies Prisma.DesignReferenceSelect;
type ReferenceRow = Prisma.DesignReferenceGetPayload<{ select: typeof referenceSelect }>;

/** One cell of the matrix: what a kind of page looks like at a screen size. */
export interface DesignPlace {
  projectId: string;
  pageType: DesignedPageType;
  viewport: string;
}

interface DesignedProject {
  id: string;
  websiteUrl: string;
  viewports: NamedViewport[];
}

function toDto(row: ReferenceRow): DesignReferenceDto | null {
  const { frame, pageType } = row;
  if (!isDesignedPageType(pageType)) {
    return null;
  }
  return {
    id: row.id,
    pageType,
    viewport: row.viewport,
    source: frame ? { kind: 'FRAME', frameId: frame.id } : { kind: 'SCREENSHOT' },
    name: frame?.name ?? row.fileName ?? 'Screenshot',
    width: frame?.width ?? row.imageWidth ?? 0,
    height: frame?.height ?? row.imageHeight ?? 0,
    hasImage: (frame ? frame.imageKey : row.imageKey) !== null,
    pageUrl: row.pageUrl,
  };
}

/**
 * Which design each kind of page is compared with, per screen size (P10-02, D-084): a frame of a
 * design file, suggested from its name and width, or an uploaded screenshot. Audits read it when
 * they compare the store with its design.
 */
@Injectable()
export class DesignReferencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: DesignFilesService,
    private readonly plans: PlansService,
    private readonly auditLog: AuditLogService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  async overview(organizationId: string, projectId: string): Promise<ProjectDesignDto> {
    const project = await this.findProject(organizationId, projectId);
    const [design, rows] = await Promise.all([
      this.files.overview(organizationId, projectId),
      this.prisma.designReference.findMany({ where: { projectId }, select: referenceSelect }),
    ]);
    const known = new Set(project.viewports.map(({ name }) => name));
    const references = rows
      .flatMap((row) => toDto(row) ?? [])
      // A screen size taken out of the settings keeps its references in case it comes back.
      .filter(({ viewport }) => known.has(viewport));
    return {
      ...design,
      references,
      viewports: project.viewports,
      suggestions: this.suggestions(design.files, project.viewports, references),
    };
  }

  private suggestions(
    files: ProjectDesignDto['files'],
    viewports: NamedViewport[],
    references: readonly DesignReferenceDto[],
  ): DesignSuggestionDto[] {
    const placed = new Set(references.map(({ pageType, viewport }) => `${pageType} ${viewport}`));
    const used = new Set(
      references.flatMap(({ source }) => (source.kind === 'FRAME' ? [source.frameId] : [])),
    );
    const frames = files.flatMap((file) => file.frames).filter(({ id }) => !used.has(id));
    return suggestDesignReferences(frames, viewports).filter(
      ({ pageType, viewport }) => !placed.has(`${pageType} ${viewport}`),
    );
  }

  async setFrame(
    organizationId: string,
    userId: string,
    place: DesignPlace,
    frameId: string,
  ): Promise<ProjectDesignDto> {
    await this.assertPlace(organizationId, place);
    const frame = await this.prisma.figmaFrame.findFirst({
      where: { id: frameId, projectId: place.projectId, organizationId },
      select: { name: true },
    });
    if (!frame) {
      const message = 'This frame isn’t in one of the project’s design files';
      throw AppError.validation([{ path: 'frameId', message }], message);
    }
    await this.files.chooseFrames(place.projectId, [frameId]);
    await this.putFrame(organizationId, place, frameId);
    await this.recordSet(organizationId, userId, place, frame.name);
    return this.overview(organizationId, place.projectId);
  }

  /** Takes every suggestion at once, so that Figma is asked for one set of renders. */
  async applySuggestions(
    organizationId: string,
    userId: string,
    projectId: string,
  ): Promise<ProjectDesignDto> {
    await this.plans.assertFigma(organizationId);
    const { suggestions } = await this.overview(organizationId, projectId);
    if (suggestions.length > 0) {
      await this.files.chooseFrames(
        projectId,
        suggestions.map(({ frameId }) => frameId),
      );
    }
    for (const { pageType, viewport, frameId } of suggestions) {
      const place = { projectId, pageType, viewport };
      await this.putFrame(organizationId, place, frameId);
      await this.recordSet(organizationId, userId, place);
    }
    return this.overview(organizationId, projectId);
  }

  async setScreenshot(
    organizationId: string,
    userId: string,
    place: DesignPlace,
    name: string,
    file: Buffer | null,
  ): Promise<ProjectDesignDto> {
    await this.assertPlace(organizationId, place);
    const { full, thumb } = await this.readScreenshot(file);
    const { id } = await this.put(organizationId, place, { figmaFrameId: null, fileName: name });
    const imageKey = designUploadKey(place.projectId, id, 'full');
    const thumbKey = designUploadKey(place.projectId, id, 'thumb');
    await this.storage.put(imageKey, full.image, 'image/webp');
    await this.storage.put(thumbKey, thumb, 'image/webp');
    await this.prisma.designReference.update({
      where: { id },
      data: { imageKey, thumbKey, imageWidth: full.width, imageHeight: full.height },
    });
    await this.recordSet(organizationId, userId, place, name);
    return this.overview(organizationId, place.projectId);
  }

  /** Read and written anew: what is stored is a plain picture, whatever was sent. */
  private async readScreenshot(file: Buffer | null) {
    const refuse = (message: string) => AppError.validation([{ path: 'file', message }], message);
    if (!file) {
      throw refuse('Upload a PNG, JPEG or WebP picture');
    }
    const pixels = await pixelCount(file);
    if (pixels !== null && pixels > MAX_SCREENSHOT_PIXELS) {
      throw refuse(
        `The picture has ${Math.round(pixels / 1_000_000)} million pixels. ${MAX_SCREENSHOT_PIXELS / 1_000_000} million are the most.`,
      );
    }
    const pictures =
      pixels && (await Promise.all([toWebp(file), thumbnail(file)]).catch(() => null));
    if (!pictures) {
      throw refuse('This file can’t be read as a picture');
    }
    const [full, thumb] = pictures;
    if (full.width < MIN_SCREENSHOT_WIDTH) {
      throw refuse(`The picture is only ${full.width} pixels wide. Upload the whole screen.`);
    }
    return { full, thumb };
  }

  /** Which page of a kind is compared; null: the first one an audit visits. */
  async setPage(
    organizationId: string,
    { projectId, pageType }: Omit<DesignPlace, 'viewport'>,
    pageUrl: string | null,
  ): Promise<ProjectDesignDto> {
    const project = await this.findProject(organizationId, projectId);
    const refuse = (message: string) =>
      AppError.validation([{ path: 'pageUrl', message }], message);
    if (
      pageUrl &&
      !siteHostsFor(new URL(project.websiteUrl).origin).has(new URL(pageUrl).hostname)
    ) {
      throw refuse(`This page isn’t on ${new URL(project.websiteUrl).hostname}`);
    }
    const { count } = await this.prisma.designReference.updateMany({
      where: { projectId, pageType },
      data: { pageUrl },
    });
    if (count === 0) {
      throw refuse('Choose a design for this kind of page first');
    }
    return this.overview(organizationId, projectId);
  }

  async remove(
    organizationId: string,
    userId: string,
    place: DesignPlace,
  ): Promise<ProjectDesignDto> {
    await this.findProject(organizationId, place.projectId);
    const row = await this.prisma.designReference.findUnique({
      where: { projectId_pageType_viewport: place },
      select: { id: true, imageKey: true, thumbKey: true },
    });
    if (!row) {
      throw AppError.notFound('Reference design');
    }
    await this.prisma.designReference.delete({ where: { id: row.id } });
    await this.deleteImages(row);
    await this.auditLog.record({
      action: 'design.reference_removed',
      organizationId,
      actorUserId: userId,
      resourceType: 'project',
      resourceId: place.projectId,
      metadata: { page: place.pageType.toLowerCase(), viewport: place.viewport },
    });
    return this.overview(organizationId, place.projectId);
  }

  async image(
    organizationId: string,
    projectId: string,
    referenceId: string,
    variant: FrameImageVariant,
  ): Promise<Buffer> {
    const row = await this.prisma.designReference.findFirst({
      where: { id: referenceId, projectId, organizationId, project: { deletedAt: null } },
      select: {
        imageKey: true,
        thumbKey: true,
        frame: { select: { imageKey: true, thumbKey: true } },
      },
    });
    const keys = row?.frame ?? row;
    const key = variant === 'thumb' ? keys?.thumbKey : keys?.imageKey;
    const body = key ? await this.storage.get(key) : null;
    if (!body) {
      throw AppError.notFound('Picture');
    }
    return body;
  }

  private async putFrame(organizationId: string, place: DesignPlace, frameId: string) {
    const before = await this.prisma.designReference.findUnique({
      where: { projectId_pageType_viewport: place },
      select: { imageKey: true, thumbKey: true },
    });
    await this.put(organizationId, place, {
      figmaFrameId: frameId,
      fileName: null,
      imageKey: null,
      thumbKey: null,
      imageWidth: null,
      imageHeight: null,
    });
    if (before) {
      await this.deleteImages(before);
    }
  }

  private async put(
    organizationId: string,
    place: DesignPlace,
    data: Prisma.DesignReferenceUncheckedUpdateInput & { figmaFrameId: string | null },
  ): Promise<{ id: string }> {
    // The page chosen for this kind of page holds for every screen size.
    const sibling = await this.prisma.designReference.findFirst({
      where: { projectId: place.projectId, pageType: place.pageType },
      select: { pageUrl: true },
    });
    const { figmaFrameId } = data;
    return this.prisma.designReference.upsert({
      where: { projectId_pageType_viewport: place },
      create: {
        organizationId,
        ...place,
        figmaFrameId,
        fileName: typeof data.fileName === 'string' ? data.fileName : null,
        pageUrl: sibling?.pageUrl ?? null,
      },
      update: data,
      select: { id: true },
    });
  }

  private async deleteImages(row: { imageKey: string | null; thumbKey: string | null }) {
    const keys = [row.imageKey, row.thumbKey].filter((key) => key !== null);
    if (keys.length > 0) {
      await this.storage.delete(keys);
    }
  }

  private recordSet(
    organizationId: string,
    userId: string,
    { projectId, pageType, viewport }: DesignPlace,
    name?: string,
  ): Promise<void> {
    return this.auditLog.record({
      action: 'design.reference_set',
      organizationId,
      actorUserId: userId,
      resourceType: 'project',
      resourceId: projectId,
      metadata: { page: pageType.toLowerCase(), viewport, ...(name ? { name } : {}) },
    });
  }

  private async assertPlace(organizationId: string, place: DesignPlace): Promise<void> {
    const { viewports } = await this.findProject(organizationId, place.projectId);
    await this.plans.assertFigma(organizationId);
    if (!viewports.some(({ name }) => name === place.viewport)) {
      throw new AppError(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        `The project has no screen size called ${place.viewport}`,
      );
    }
  }

  private async findProject(organizationId: string, projectId: string): Promise<DesignedProject> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: { id: true, websiteUrl: true, configuration: true },
    });
    if (!project) {
      throw AppError.notFound('Project');
    }
    const configuration = resolveAuditConfiguration(
      parseStoredConfiguration(project.configuration),
    );
    return {
      id: project.id,
      websiteUrl: project.websiteUrl,
      viewports: namedViewports(configuration),
    };
  }
}

import {
  Controller,
  Get,
  HttpStatus,
  Inject,
  Injectable,
  Param,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  type EvidenceItem,
  idParamSchema,
  type UiCaptureDetailDto,
  type UiCaptureDto,
} from '@qa/core';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { CurrentOrg, type OrgContext } from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import { OrgGuard } from '../organizations/org.guard.js';

const variantSchema = z.enum(['full', 'thumb']);
const countOf = (value: unknown, key: string): number => {
  const list = (value as Record<string, unknown> | null)?.[key];
  return Array.isArray(list) ? list.length : 0;
};

/** Screenshots and layout captures of an audit's sampled pages (P5-03). */
@Injectable()
export class UiCapturesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  async list(organizationId: string, testRunId: string): Promise<UiCaptureDto[]> {
    const run = await this.run(organizationId, testRunId);
    const [captures, issues] = await Promise.all([
      this.prisma.uiCapture.findMany({
        where: { testRunId },
        orderBy: [{ pageUrl: 'asc' }, { width: 'desc' }],
      }),
      this.prisma.issue.groupBy({
        by: ['entityKey'],
        where: { projectId: run.projectId, module: 'UI', occurrences: { some: { testRunId } } },
        _count: { _all: true },
      }),
    ]);
    const findings = new Map(issues.map((row) => [row.entityKey, row._count._all]));
    return captures.map((capture) => ({
      id: capture.id,
      pageUrl: capture.pageUrl,
      pageType: capture.pageType,
      viewport: capture.viewport,
      width: capture.width,
      height: capture.height,
      httpStatus: capture.httpStatus,
      error: capture.error,
      hasScreenshot: capture.screenshotKey !== null,
      imageWidth: capture.imageWidth,
      imageHeight: capture.imageHeight,
      fullHeight: capture.fullHeight,
      durationMs: capture.durationMs,
      findings: findings.get(`${capture.pageUrl} @${capture.viewport}`) ?? 0,
      consoleErrors: countOf(capture.log, 'consoleErrors') + countOf(capture.log, 'pageErrors'),
      failedRequests: countOf(capture.log, 'failedRequests'),
    }));
  }

  async detail(
    organizationId: string,
    testRunId: string,
    captureId: string,
  ): Promise<UiCaptureDetailDto> {
    const run = await this.run(organizationId, testRunId);
    const capture = (await this.list(organizationId, testRunId)).find(
      (item) => item.id === captureId,
    );
    if (!capture) {
      throw AppError.notFound('Capture');
    }
    const issues = await this.prisma.issue.findMany({
      where: {
        projectId: run.projectId,
        module: 'UI',
        entityKey: `${capture.pageUrl} @${capture.viewport}`,
        occurrences: { some: { testRunId } },
      },
      select: {
        id: true,
        ruleId: true,
        title: true,
        detail: true,
        severity: true,
        findingType: true,
        occurrences: { where: { testRunId }, select: { evidence: true }, take: 1 },
      },
      orderBy: { severity: 'asc' },
    });
    return {
      capture,
      findings: issues.map((issue) => {
        const evidence = (issue.occurrences[0]?.evidence ?? []) as EvidenceItem[];
        const shot = evidence.find((item) => item.kind === 'screenshot');
        return {
          issueId: issue.id,
          ruleId: issue.ruleId,
          title: issue.title,
          detail: issue.detail,
          severity: issue.severity,
          findingType: issue.findingType,
          boxes: shot?.kind === 'screenshot' ? shot.boxes : [],
        };
      }),
    };
  }

  async image(
    organizationId: string,
    testRunId: string,
    captureId: string,
    variant: 'full' | 'thumb',
  ): Promise<Buffer> {
    await this.run(organizationId, testRunId);
    const capture = await this.prisma.uiCapture.findFirst({
      where: { id: captureId, testRunId },
      select: { screenshotKey: true, thumbnailKey: true },
    });
    const key = variant === 'full' ? capture?.screenshotKey : capture?.thumbnailKey;
    const body = key ? await this.storage.get(key) : null;
    if (!body) {
      throw AppError.notFound('Screenshot');
    }
    return body;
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

@Controller('test-runs/:testRunId/ui-captures')
@UseGuards(OrgGuard)
export class UiCapturesController {
  constructor(private readonly captures: UiCapturesService) {}

  @Get()
  list(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
  ): Promise<UiCaptureDto[]> {
    return this.captures.list(org.organizationId, testRunId);
  }

  @Get(':captureId')
  detail(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
    @Param('captureId', { schema: idParamSchema }) captureId: string,
  ): Promise<UiCaptureDetailDto> {
    return this.captures.detail(org.organizationId, testRunId, captureId);
  }

  /** WebP screenshot; `<img>` can't send headers, so the org may come as `?organizationId=`. */
  @Get(':captureId/image/:variant')
  async image(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
    @Param('captureId', { schema: idParamSchema }) captureId: string,
    @Param('variant', { schema: variantSchema }) variant: 'full' | 'thumb',
  ): Promise<StreamableFile> {
    const body = await this.captures.image(org.organizationId, testRunId, captureId, variant);
    return new StreamableFile(body, {
      type: 'image/webp',
      // Captures never change once stored; the URL is private to the signed-in member.
      disposition: 'inline',
      length: body.length,
    });
  }
}

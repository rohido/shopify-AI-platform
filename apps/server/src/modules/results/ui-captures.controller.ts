import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Injectable,
  Param,
  Post,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  type DesignComparison,
  designComparisonSchema,
  type EvidenceItem,
  idParamSchema,
  type UiCaptureDetailDto,
  type UiCaptureDto,
  type VisualRegion,
  type VisualReview,
  visualRegionSchema,
  visualReviewSchema,
} from '@qa/core';
import { ADVISORY_RULE_IDS, isAdvisoryRule } from '@qa/engine';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error.js';
import { csvFile } from '../../common/http/csv.js';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
} from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { pageKeyOf } from '../browser-audit/page-key.js';
import { OrgGuard } from '../organizations/org.guard.js';

const variantSchema = z.enum(['full', 'thumb', 'diff', 'baseline', 'design', 'design-diff']);
type ImageVariant = z.infer<typeof variantSchema>;
/** Stored JSON read back through its schema; rows written before a field existed read as empty. */
const regionsOf = (value: unknown): VisualRegion[] => {
  const parsed = z.array(visualRegionSchema).safeParse(value ?? []);
  return parsed.success ? parsed.data : [];
};
const reviewOf = (value: unknown): VisualReview | null => {
  const parsed = visualReviewSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};
const designOf = (value: unknown): DesignComparison | null => {
  const parsed = designComparisonSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};
const countOf = (value: unknown, key: string): number => {
  const list = (value as Record<string, unknown> | null)?.[key];
  return Array.isArray(list) ? list.length : 0;
};

/** Screenshots and layout captures of an audit's sampled pages (P5-03). */
@Injectable()
export class UiCapturesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  async list(organizationId: string, testRunId: string): Promise<UiCaptureDto[]> {
    const run = await this.run(organizationId, testRunId);
    const [captures, issues, baselines] = await Promise.all([
      this.prisma.uiCapture.findMany({
        where: { testRunId },
        omit: { layout: true },
        orderBy: [{ pageUrl: 'asc' }, { width: 'desc' }],
      }),
      this.prisma.issue.groupBy({
        by: ['entityKey'],
        where: {
          projectId: run.projectId,
          module: 'UI',
          ruleId: { notIn: [...ADVISORY_RULE_IDS] },
          occurrences: { some: { testRunId } },
        },
        _count: { _all: true },
      }),
      this.prisma.visualBaseline.findMany({
        where: { projectId: run.projectId },
        select: { captureId: true },
      }),
    ]);
    const findings = new Map(issues.map((row) => [row.entityKey, row._count._all]));
    const baselineIds = new Set(baselines.map((row) => row.captureId));
    const referenceIds = [
      ...new Set(captures.flatMap((c) => (c.baselineCaptureId ? [c.baselineCaptureId] : []))),
    ];
    const references = new Map(
      (
        await this.prisma.uiCapture.findMany({
          where: { id: { in: referenceIds }, projectId: run.projectId },
          select: { id: true, testRunId: true, imageWidth: true, imageHeight: true },
        })
      ).map((row) => [row.id, row]),
    );
    const sizeOf = (id: string) => {
      const reference = references.get(id);
      return reference?.imageWidth && reference.imageHeight
        ? { width: reference.imageWidth, height: reference.imageHeight }
        : null;
    };
    const designSummary = (value: unknown, designKey: string | null): UiCaptureDto['design'] => {
      const design = designOf(value);
      return design
        ? {
            name: design.reference.name,
            differences: design.differences.length,
            problem: design.problem,
            alike: design.alike,
            hasPicture: designKey !== null,
          }
        : null;
    };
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
      isBaseline: baselineIds.has(capture.id),
      visual:
        capture.baselineCaptureId && capture.visualChangedRatio !== null
          ? {
              baselineCaptureId: capture.baselineCaptureId,
              baselineTestRunId: references.get(capture.baselineCaptureId)?.testRunId ?? testRunId,
              changedRatio: capture.visualChangedRatio,
              hasDiff: capture.diffKey !== null,
              baselineSize: sizeOf(capture.baselineCaptureId),
              regions: regionsOf(capture.visualRegions),
              review: reviewOf(capture.visualReview),
            }
          : null,
      design: designSummary(capture.design, capture.designKey),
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
    const [row, issues] = await Promise.all([
      this.prisma.uiCapture.findFirst({
        where: { id: captureId, testRunId },
        select: { design: true },
      }),
      this.prisma.issue.findMany({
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
      }),
    ]);
    return {
      capture,
      design: designOf(row?.design),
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
          advisory: isAdvisoryRule(issue.ruleId),
          boxes: shot?.kind === 'screenshot' ? shot.boxes : [],
        };
      }),
    };
  }

  async image(
    organizationId: string,
    testRunId: string,
    captureId: string,
    variant: ImageVariant,
  ): Promise<Buffer> {
    const run = await this.run(organizationId, testRunId);
    const capture = await this.prisma.uiCapture.findFirst({
      where: { id: captureId, testRunId },
      select: {
        screenshotKey: true,
        thumbnailKey: true,
        diffKey: true,
        baselineCaptureId: true,
        designKey: true,
        designDiffKey: true,
      },
    });
    let key: string | null | undefined;
    if (variant === 'baseline') {
      const reference = capture?.baselineCaptureId
        ? await this.prisma.uiCapture.findFirst({
            where: { id: capture.baselineCaptureId, projectId: run.projectId },
            select: { screenshotKey: true },
          })
        : null;
      key = reference?.screenshotKey;
    } else {
      key = {
        full: capture?.screenshotKey,
        thumb: capture?.thumbnailKey,
        diff: capture?.diffKey,
        design: capture?.designKey,
        'design-diff': capture?.designDiffKey,
      }[variant];
    }
    const body = key ? await this.storage.get(key) : null;
    if (!body) {
      throw AppError.notFound('Screenshot');
    }
    return body;
  }

  /** Makes this capture the accepted look of its page × viewport (P5-05). */
  async acceptBaseline(
    organizationId: string,
    actorUserId: string,
    testRunId: string,
    captureId: string,
  ): Promise<void> {
    const run = await this.run(organizationId, testRunId);
    const capture = await this.prisma.uiCapture.findFirst({
      where: { id: captureId, testRunId, screenshotKey: { not: null } },
      select: { pageUrl: true, viewport: true },
    });
    if (!capture) {
      throw AppError.notFound('Capture');
    }
    const key = {
      projectId: run.projectId,
      pageKey: pageKeyOf(capture.pageUrl),
      viewport: capture.viewport,
    };
    await this.prisma.visualBaseline.upsert({
      where: { projectId_pageKey_viewport: key },
      create: { ...key, captureId, acceptedById: actorUserId },
      update: { captureId, acceptedById: actorUserId, acceptedAt: new Date() },
    });
    await this.auditLog.record({
      action: 'visual.baseline_accepted',
      organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: run.projectId,
      metadata: { captureId, page: key.pageKey, viewport: key.viewport },
    });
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

  @Get('export')
  async export(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
  ): Promise<StreamableFile> {
    const captures = await this.captures.list(org.organizationId, testRunId);
    async function* rows() {
      for (const capture of captures) {
        yield [
          capture.pageUrl,
          capture.pageType,
          capture.viewport,
          `${capture.width}x${capture.height}`,
          capture.httpStatus,
          capture.findings,
          capture.consoleErrors,
          capture.failedRequests,
          capture.visual ? Math.round(capture.visual.changedRatio * 10_000) / 100 : null,
          capture.isBaseline,
          capture.design?.name ?? null,
          capture.design && !capture.design.problem ? capture.design.differences : null,
          capture.error,
          capture.durationMs,
        ];
      }
    }
    return csvFile(
      'ui-captures.csv',
      [
        'page_url',
        'page_type',
        'viewport',
        'size',
        'http_status',
        'ui_issues',
        'console_errors',
        'failed_requests',
        'visual_change_percent',
        'is_baseline',
        'design',
        'design_differences',
        'error',
        'duration_ms',
      ],
      rows(),
    );
  }

  @Post(':captureId/accept-baseline')
  @HttpCode(204)
  @MinRole('MEMBER')
  async acceptBaseline(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
    @Param('captureId', { schema: idParamSchema }) captureId: string,
  ): Promise<void> {
    await this.captures.acceptBaseline(org.organizationId, auth.userId, testRunId, captureId);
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
    @Param('variant', { schema: variantSchema }) variant: ImageVariant,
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

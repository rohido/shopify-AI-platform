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
import { idParamSchema, type UxResultDto, variantMatrixSchema } from '@qa/core';
import { AppError } from '../../common/errors/app-error.js';
import { csvFile } from '../../common/http/csv.js';
import { CurrentOrg, type OrgContext } from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import { OrgGuard } from '../organizations/org.guard.js';

/** UX test results of an audit (P5-06, PRD §4.7 result model). */
@Injectable()
export class UxResultsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  async list(organizationId: string, testRunId: string): Promise<UxResultDto[]> {
    await this.run(organizationId, testRunId);
    const rows = await this.prisma.uxTestResult.findMany({
      where: { testRunId },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      testId: row.testId,
      name: row.name,
      viewport: row.viewport,
      status: row.status,
      preconditions: row.preconditions,
      pageUrl: row.pageUrl,
      target: row.target,
      action: row.action,
      expected: row.expected,
      actual: row.actual,
      failureReason: row.failureReason,
      durationMs: row.durationMs,
      hasScreenshot: row.screenshotKey !== null,
      hasVideo: row.videoKey !== null,
      details: row.details,
      variantMatrix:
        row.matrix === null ? null : (variantMatrixSchema.safeParse(row.matrix).data ?? null),
    }));
  }

  async image(organizationId: string, testRunId: string, resultId: string): Promise<Buffer> {
    await this.run(organizationId, testRunId);
    const row = await this.prisma.uxTestResult.findFirst({
      where: { id: resultId, testRunId },
      select: { screenshotKey: true },
    });
    const body = row?.screenshotKey ? await this.storage.get(row.screenshotKey) : null;
    if (!body) {
      throw AppError.notFound('Screenshot');
    }
    return body;
  }

  /** The failed journey's recording (P9-07). */
  async video(organizationId: string, testRunId: string, resultId: string): Promise<Buffer> {
    await this.run(organizationId, testRunId);
    const row = await this.prisma.uxTestResult.findFirst({
      where: { id: resultId, testRunId },
      select: { videoKey: true },
    });
    const body = row?.videoKey ? await this.storage.get(row.videoKey) : null;
    if (!body) {
      throw AppError.notFound('Video');
    }
    return body;
  }

  private async run(organizationId: string, testRunId: string): Promise<void> {
    const run = await this.prisma.testRun.findFirst({
      where: { id: testRunId, organizationId, project: { deletedAt: null } },
      select: { id: true },
    });
    if (!run) {
      throw new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Audit not found');
    }
  }
}

@Controller('test-runs/:testRunId/ux-results')
@UseGuards(OrgGuard)
export class UxResultsController {
  constructor(private readonly results: UxResultsService) {}

  @Get()
  list(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
  ): Promise<UxResultDto[]> {
    return this.results.list(org.organizationId, testRunId);
  }

  @Get('export')
  async export(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
  ): Promise<StreamableFile> {
    const results = await this.results.list(org.organizationId, testRunId);
    async function* rows() {
      for (const result of results) {
        yield [
          result.testId,
          result.name,
          result.viewport,
          result.status,
          result.preconditions,
          result.pageUrl,
          result.target,
          result.action,
          result.expected,
          result.actual,
          result.failureReason,
          result.durationMs,
        ];
      }
    }
    return csvFile(
      'ux-tests.csv',
      [
        'test_id',
        'test',
        'viewport',
        'status',
        'preconditions',
        'page_url',
        'target',
        'action',
        'expected',
        'actual',
        'failure_reason',
        'duration_ms',
      ],
      rows(),
    );
  }

  /** End-of-test screenshot; `<img>` can't send headers, so the org may come as `?organizationId=`. */
  @Get(':resultId/image')
  async image(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
    @Param('resultId', { schema: idParamSchema }) resultId: string,
  ): Promise<StreamableFile> {
    const body = await this.results.image(org.organizationId, testRunId, resultId);
    return new StreamableFile(body, {
      type: 'image/webp',
      disposition: 'inline',
      length: body.length,
    });
  }

  /** A failed journey's recording (P9-07); `<video>` can't send headers either. */
  @Get(':resultId/video')
  async video(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
    @Param('resultId', { schema: idParamSchema }) resultId: string,
  ): Promise<StreamableFile> {
    const body = await this.results.video(org.organizationId, testRunId, resultId);
    return new StreamableFile(body, {
      type: 'video/webm',
      disposition: 'inline',
      length: body.length,
    });
  }
}

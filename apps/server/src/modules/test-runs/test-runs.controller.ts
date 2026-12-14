import {
  Body,
  Controller,
  Get,
  HttpCode,
  type MessageEvent,
  Param,
  Post,
  Query,
  Sse,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  type CreatedResponse,
  type CreateTestRunInput,
  createTestRunSchema,
  idParamSchema,
  isTerminalRunStatus,
  type ListTestRunsQuery,
  listTestRunsQuerySchema,
  type Paginated,
  type PaginationQuery,
  paginationQuerySchema,
  type TestRunDetailDto,
  type TestRunDto,
} from '@qa/core';
import {
  concat,
  distinctUntilChanged,
  endWith,
  ignoreElements,
  interval,
  map,
  merge,
  type Observable,
  of,
  share,
  takeUntil,
  takeWhile,
} from 'rxjs';
import { AppError } from '../../common/errors/app-error.js';
import { csvFile } from '../../common/http/csv.js';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
  ReqMeta,
  type RequestMeta,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { RunProgressService } from '../run-progress/run-progress.service.js';
import { TestRunsService } from './test-runs.service.js';

const HEARTBEAT_MS = 20_000;

@Controller()
@UseGuards(OrgGuard)
export class TestRunsController {
  constructor(
    private readonly testRuns: TestRunsService,
    private readonly progress: RunProgressService,
  ) {}

  @Post('projects/:projectId/test-runs')
  @MinRole('MEMBER')
  @HttpCode(202)
  create(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Body({ schema: createTestRunSchema }) body: CreateTestRunInput,
    @ReqMeta() meta: RequestMeta,
  ): Promise<CreatedResponse> {
    return this.testRuns.create(org, auth.userId, projectId, body, { meta });
  }

  @Get('projects/:projectId/test-runs')
  listForProject(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Query({ schema: paginationQuerySchema }) query: PaginationQuery,
  ): Promise<Paginated<TestRunDto>> {
    return this.testRuns.list(org.organizationId, { ...query, projectId });
  }

  @Get('projects/:projectId/test-runs/export')
  async export(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<StreamableFile> {
    return csvFile(
      'audits.csv',
      [
        'audit_id',
        'created_at',
        'status',
        'modules',
        'overall_score',
        'seo_score',
        'security_score',
        'content_score',
        'ui_score',
        'ux_score',
        'started_at',
        'completed_at',
        'triggered_by',
      ],
      await this.testRuns.exportRows(org.organizationId, projectId),
    );
  }

  @Get('test-runs')
  list(
    @CurrentOrg() org: OrgContext,
    @Query({ schema: listTestRunsQuerySchema }) query: ListTestRunsQuery,
  ): Promise<Paginated<TestRunDto>> {
    return this.testRuns.list(org.organizationId, query);
  }

  @Get('test-runs/:testRunId')
  get(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
  ): Promise<TestRunDetailDto> {
    return this.testRuns.get(org.organizationId, testRunId);
  }

  /**
   * Server-Sent Events: current snapshot first, then live updates until the run reaches a
   * terminal status. Heartbeats keep proxies from closing idle connections.
   */
  @Sse('test-runs/:testRunId/progress')
  async streamProgress(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
  ): Promise<Observable<MessageEvent>> {
    await this.testRuns.assertAccess(org.organizationId, testRunId);
    const initial = await this.progress.snapshot(testRunId);
    if (!initial) {
      throw AppError.notFound('Audit');
    }
    const updates = concat(of(initial), this.progress.stream(testRunId)).pipe(
      distinctUntilChanged(
        (previous, next) =>
          previous.status === next.status &&
          JSON.stringify(previous.jobs) === JSON.stringify(next.jobs) &&
          JSON.stringify(previous.crawl) === JSON.stringify(next.crawl),
      ),
      takeWhile((event) => !isTerminalRunStatus(event.status), true),
      share(),
    );
    const updatesDone = updates.pipe(ignoreElements(), endWith(true));
    const heartbeat = interval(HEARTBEAT_MS).pipe(
      map((): MessageEvent => ({ type: 'heartbeat', data: '' })),
      takeUntil(updatesDone),
    );
    return merge(
      updates.pipe(map((event): MessageEvent => ({ type: 'progress', data: event }))),
      heartbeat,
    );
  }

  @Post('test-runs/:testRunId/cancel')
  @MinRole('MEMBER')
  @HttpCode(200)
  cancel(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
  ): Promise<TestRunDetailDto> {
    return this.testRuns.cancel(org, auth.userId, testRunId);
  }

  @Post('test-runs/:testRunId/retry')
  @MinRole('MEMBER')
  @HttpCode(202)
  retry(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
  ): Promise<CreatedResponse> {
    return this.testRuns.retry(org, auth.userId, testRunId);
  }
}

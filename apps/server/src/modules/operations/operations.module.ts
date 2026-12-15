import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Module,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  type ClientErrorInput,
  clientErrorSchema,
  type FailedJobDto,
  type FailedJobsQuery,
  failedJobsQuerySchema,
  jobIdParamSchema,
  type Paginated,
  type QueueName,
  type QueueStatusDto,
  queueParamSchema,
} from '@qa/core';
import { type AuthContext, CurrentAuth } from '../../common/http/request-context.js';
import { ErrorReporter } from '../../common/observability/error-reporter.js';
import { redactPrivate } from '../../common/privacy/redaction.js';
import { AuthModule } from '../auth/auth.module.js';
import { RateLimitService } from '../auth/rate-limit.service.js';
import { JobFailuresService } from './job-failures.service.js';
import { OperationsService } from './operations.service.js';
import { OperatorGuard } from './operator.guard.js';
import { OperatorMailService } from './operator-mail.service.js';
import { PlatformStatusService } from './platform-status.service.js';
import { PlatformWatchService } from './platform-watch.service.js';

/** The platform's queues, for its operators only. */
@Controller('operations/queues')
@UseGuards(OperatorGuard)
export class OperationsController {
  constructor(private readonly operations: OperationsService) {}

  @Get()
  queues(): Promise<QueueStatusDto[]> {
    return this.operations.queuesNow();
  }

  @Get(':queue/failed')
  failed(
    @Param('queue', { schema: queueParamSchema }) queue: QueueName,
    @Query({ schema: failedJobsQuerySchema }) query: FailedJobsQuery,
  ): Promise<Paginated<FailedJobDto>> {
    return this.operations.failed(queue, query);
  }

  @Post(':queue/failed/:jobId/retry')
  @HttpCode(204)
  retry(
    @CurrentAuth() auth: AuthContext,
    @Param('queue', { schema: queueParamSchema }) queue: QueueName,
    @Param('jobId', { schema: jobIdParamSchema }) jobId: string,
  ): Promise<void> {
    return this.operations.retry(auth.userId, queue, jobId);
  }

  @Delete(':queue/failed/:jobId')
  @HttpCode(204)
  discard(
    @CurrentAuth() auth: AuthContext,
    @Param('queue', { schema: queueParamSchema }) queue: QueueName,
    @Param('jobId', { schema: jobIdParamSchema }) jobId: string,
  ): Promise<void> {
    return this.operations.discard(auth.userId, queue, jobId);
  }
}

@Controller('operations/problems')
@UseGuards(OperatorGuard)
export class ProblemsController {
  constructor(private readonly status: PlatformStatusService) {}

  @Get()
  problems(): Promise<string[]> {
    return this.status.problems();
  }
}

const CLIENT_ERROR_LIMIT = { hits: 30, windowSeconds: 60 * 60 };

/** Unexpected errors of the web app, passed on to the error service like the server's own. */
@Controller('client-errors')
export class ClientErrorsController {
  private readonly logger = new Logger(ClientErrorsController.name);

  constructor(
    private readonly errors: ErrorReporter,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Post()
  @HttpCode(204)
  async report(
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: clientErrorSchema }) body: ClientErrorInput,
  ): Promise<void> {
    await this.rateLimit.consume(
      `client-errors:${auth.userId}`,
      CLIENT_ERROR_LIMIT.hits,
      CLIENT_ERROR_LIMIT.windowSeconds,
    );
    const error = new Error(body.message);
    error.name = body.name;
    error.stack = body.stack ?? '';
    // Ids in the path name a store's records: only the route's shape goes along.
    const page = body.path.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, ':id');
    this.logger.warn(
      { page, error: `${body.name}: ${redactPrivate(body.message).text}` },
      'The web app ran into an error',
    );
    this.errors.capture(error, { service: 'qa-web', tags: { page } });
  }
}

@Module({ providers: [PlatformStatusService], exports: [PlatformStatusService] })
export class PlatformStatusModule {}

@Module({
  imports: [AuthModule, PlatformStatusModule],
  controllers: [OperationsController, ProblemsController, ClientErrorsController],
  providers: [OperationsService, OperatorGuard],
})
export class OperationsModule {}

/** Worker side: what happens when a job fails, and the watch over the platform. */
@Module({
  imports: [PlatformStatusModule],
  providers: [JobFailuresService, OperatorMailService, PlatformWatchService],
  exports: [JobFailuresService],
})
export class OperationsWorkerModule {}

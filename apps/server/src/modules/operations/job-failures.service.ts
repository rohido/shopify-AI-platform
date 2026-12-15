import { Inject, Injectable, Logger } from '@nestjs/common';
import { ALL_QUEUES, QUEUES, type QueueName } from '@qa/core';
import { type Job, UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { MailService } from '../../common/mail/mail.module.js';
import { ErrorReporter } from '../../common/observability/error-reporter.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { redactPrivate } from '../../common/privacy/redaction.js';
import { QueueService } from '../../common/queue/queue.service.js';
import { jobsFailedEmail } from '../notifications/email-templates.js';
import { LOG_JOB_FAILED } from './log-messages.js';

export const FAILURE_DIGEST_JOB = 'failures.digest';
export const failureDigestSchema = z.object({ since: z.number().int() });
/** Failed jobs listed per queue in one email; the page shows the rest. */
const LISTED = 5;

/** What the store or its owner has to fix (a wrong password, a private address) is no failure of ours. */
const isExpected = (error: Error): boolean => error instanceof UnrecoverableError;
const wasExpected = (job: Pick<Job, 'stacktrace'>): boolean =>
  job.stacktrace?.at(-1)?.startsWith('UnrecoverableError') ?? false;

/**
 * Jobs that failed for good, for a reason only the platform's operators can fix (P13-05): each goes
 * to the error service, and one email per `ALERT_INTERVAL_MINUTES` tells the operators what failed.
 */
@Injectable()
export class JobFailuresService {
  private readonly logger = new Logger(JobFailuresService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly errors: ErrorReporter,
    private readonly mail: MailService,
  ) {}

  /** Called for every failed attempt; only the last one of an unexpected failure counts. */
  async noted(queue: QueueName, job: Job | undefined, error: Error): Promise<void> {
    try {
      await this.judge(queue, job, error);
    } catch (failure) {
      // Valkey may be what failed; the next failure asks for the digest again.
      this.logger.error({ err: failure }, 'A failed job could not be noted');
    }
  }

  private async judge(queue: QueueName, job: Job | undefined, error: Error): Promise<void> {
    const last = !job || isExpected(error) || job.attemptsMade >= (job.opts.attempts ?? 1);
    const details = { queue, job: job?.name, jobId: job?.id, err: error };
    if (!last) {
      this.logger.warn(details, 'Job failed and will be tried again');
      return;
    }
    if (isExpected(error)) {
      this.logger.warn(details, 'Job ended without a result');
      return;
    }
    this.logger.error(details, LOG_JOB_FAILED);
    this.errors.capture(error, {
      service: 'qa-worker',
      tags: { queue, ...(job ? { job: job.name } : {}) },
    });
    // The digest itself failing must not ask for the next one.
    if (job?.name !== FAILURE_DIGEST_JOB) {
      await this.planDigest();
    }
  }

  /** One digest per interval: failures within it share a job id, and wait for its end. */
  private async planDigest(now = Date.now()): Promise<void> {
    const { alertIntervalMs } = this.config;
    const slot = Math.floor(now / alertIntervalMs);
    const since = slot * alertIntervalMs;
    await this.queues.get(QUEUES.maintenance).add(
      FAILURE_DIGEST_JOB,
      { since },
      {
        jobId: `failures-digest__${slot}`,
        delay: since + alertIntervalMs - now,
        removeOnComplete: true,
      },
    );
  }

  async sendDigest(since: number): Promise<void> {
    const operators = await this.prisma.user.findMany({
      where: { isOperator: true },
      select: { email: true },
    });
    const until = since + this.config.alertIntervalMs;
    const failures = (
      await Promise.all(ALL_QUEUES.map((queue) => this.failuresOf(queue, since, until)))
    ).filter(({ count }) => count > 0);
    if (failures.length === 0) {
      return;
    }
    if (operators.length === 0) {
      this.logger.warn({ failures }, 'Jobs failed, and there is no operator to tell');
      return;
    }
    const email = jobsFailedEmail({ failures, url: `${this.config.webOrigin}/operations` });
    for (const { email: address } of operators) {
      await this.mail.send('JOBS_FAILED', null, { to: [address], ...email });
    }
  }

  private async failuresOf(queue: QueueName, since: number, until: number) {
    const jobs = (await this.queues.get(queue).getFailed(0, 199)).filter(
      (job) =>
        (job.finishedOn ?? 0) >= since &&
        (job.finishedOn ?? 0) < until &&
        !wasExpected(job) &&
        job.name !== FAILURE_DIGEST_JOB,
    );
    return {
      queue,
      count: jobs.length,
      reasons: [
        ...new Set(jobs.map((job) => redactPrivate(job.failedReason ?? '').text.slice(0, 200))),
      ].slice(0, LISTED),
    };
  }
}

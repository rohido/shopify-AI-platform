import { mkdir, readdir, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ALL_QUEUES, QUEUES } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { QueueService } from '../../common/queue/queue.service.js';
import { RedisService } from '../../common/redis/redis.module.js';
import { platformProblemEmail } from '../notifications/email-templates.js';
import { OperatorMailService } from './operator-mail.service.js';
import { PlatformStatusService } from './platform-status.service.js';

const EVERY_MS = 60_000;
/** One made every night is never older than this, however long it took. */
const BACKUP_LATE_AFTER_MS = 26 * 60 * 60_000;
/** Operators hear about the same problem once a day. */
const REMIND_AFTER_SECONDS = 24 * 60 * 60;

type ProblemId = 'queue' | 'disk' | 'backup';
type Problem = { id: ProblemId; text: string };

/**
 * Looks every minute at what goes wrong quietly on a server of one's own (P13-04, D-083): jobs that
 * wait too long, a disk filling up, a backup that didn't happen. The worker that does the platform's
 * housekeeping keeps watch; operators get an email, and its silence shows in the health check.
 */
@Injectable()
export class PlatformWatchService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(PlatformWatchService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly queues: QueueService,
    private readonly redis: RedisService,
    private readonly status: PlatformStatusService,
    private readonly operators: OperatorMailService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.workerQueues.includes(QUEUES.maintenance)) {
      const look = () =>
        this.look().catch((error: unknown) =>
          this.logger.warn({ err: error }, 'The platform’s state could not be checked'),
        );
      this.timer = setInterval(() => void look(), EVERY_MS);
      void look();
    }
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  async look(now = Date.now()): Promise<void> {
    const found = await Promise.all([
      this.checked('queue', 'The queues', () => this.queueProblem(now)),
      this.checked('disk', 'The disk', () => this.diskProblem()),
      this.checked('backup', 'The backups', () => this.backupProblem(now)),
    ]);
    const problems = found.filter((problem) => problem !== null);
    await this.status.report(problems.map(({ text }) => text));
    for (const problem of problems) {
      await this.tell(problem);
    }
  }

  /** What can't be looked at is a problem, too: silence would read as "no worker is running". */
  private async checked(
    id: ProblemId,
    what: string,
    check: () => Promise<string | null>,
  ): Promise<Problem | null> {
    try {
      const text = await check();
      return text === null ? null : { id, text };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { id, text: `${what} couldn’t be checked: ${reason}` };
    }
  }

  private async tell({ id, text }: Problem): Promise<void> {
    const isNew = await this.redis.client.set(
      `qa:told:${id}`,
      '1',
      'EX',
      REMIND_AFTER_SECONDS,
      'NX',
    );
    if (isNew === null) {
      return;
    }
    this.logger.error({ problem: id }, text);
    const url = `${this.config.webOrigin}/operations`;
    await this.operators.tell('PLATFORM_PROBLEM', platformProblemEmail({ text, url }));
  }

  private async queueProblem(now: number): Promise<string | null> {
    const { queueWaitMs } = this.config.alerts;
    const waits = await Promise.all(
      ALL_QUEUES.map(async (name) => {
        const [oldest] = await this.queues.get(name).getWaiting(0, 0);
        return oldest ? now - oldest.timestamp : 0;
      }),
    );
    return Math.max(...waits) > queueWaitMs
      ? `Jobs have waited for more than ${Math.round(queueWaitMs / 60_000)} minutes: the workers can’t keep up.`
      : null;
  }

  private async diskProblem(): Promise<string | null> {
    const { artifacts, alerts } = this.config;
    const folder = artifacts.driver === 'file' ? artifacts.dir : '.';
    // The first audit makes it; on a new installation there is none yet.
    await mkdir(folder, { recursive: true });
    const { bavail, blocks } = await statfs(folder);
    const free = Math.floor((bavail / blocks) * 100);
    return free < alerts.diskFreePercent ? `The disk is almost full: ${free} % is left.` : null;
  }

  private async backupProblem(now: number): Promise<string | null> {
    const { backupDir } = this.config;
    if (backupDir === null) {
      return null;
    }
    const dumps = (await readdir(backupDir)).filter((name) => name.endsWith('.dump'));
    const times = await Promise.all(
      dumps.map(async (name) => (await stat(join(backupDir, name))).mtimeMs),
    );
    return now - Math.max(0, ...times) > BACKUP_LATE_AFTER_MS
      ? 'There is no database backup from the last day.'
      : null;
  }
}

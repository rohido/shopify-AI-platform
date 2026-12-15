import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { RedisService } from '../../common/redis/redis.module.js';

const STATUS_KEY = 'qa:platform-status';
/** The worker that keeps watch reports every minute: silent for this long, it isn't there. */
const SILENT_AFTER_SECONDS = 5 * 60;
const reportSchema = z.array(z.string());

/**
 * What keeps the platform from doing its work, in words (P13-04, D-083): written by the worker that
 * keeps watch, read by the health check for uptime monitors and the Operations page.
 */
@Injectable()
export class PlatformStatusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async report(problems: readonly string[]): Promise<void> {
    await this.redis.client.set(STATUS_KEY, JSON.stringify(problems), 'EX', SILENT_AFTER_SECONDS);
  }

  /** Empty when all is well. */
  async problems(): Promise<string[]> {
    const [database, report] = await Promise.all([
      this.prisma.$queryRaw`SELECT 1`.then(
        () => [],
        () => ['The database can’t be reached.'],
      ),
      this.redis.client.get(STATUS_KEY).then(
        (stored) =>
          stored === null
            ? ['No worker is running: audits, emails and the nightly clean-up stand still.']
            : reportSchema.parse(JSON.parse(stored)),
        () => ['Valkey can’t be reached.'],
      ),
    ]);
    return [...database, ...report];
  }
}

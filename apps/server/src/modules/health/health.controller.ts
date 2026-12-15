import { Controller, Get, HttpStatus, Module, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { RedisService } from '../../common/redis/redis.module.js';
import { PlatformStatusModule } from '../operations/operations.module.js';
import { PlatformStatusService } from '../operations/platform-status.service.js';

interface HealthBody {
  status: 'ok' | 'degraded';
  checks: Record<'database' | 'redis', 'up' | 'down'>;
}

@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly platform: PlatformStatusService,
  ) {}

  /** Liveness: the process is serving requests. */
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness: dependencies reachable. Returns 503 when degraded so load balancers back off. */
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response): Promise<HealthBody> {
    const [database, redis] = await Promise.all([
      this.prisma.$queryRaw`SELECT 1`.then(
        () => 'up' as const,
        () => 'down' as const,
      ),
      this.redis.client.ping().then(
        () => 'up' as const,
        () => 'down' as const,
      ),
    ]);
    const healthy = database === 'up' && redis === 'up';
    res.status(healthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return { status: healthy ? 'ok' : 'degraded', checks: { database, redis } };
  }

  /** The platform as a whole, for an uptime monitor: 503 with the reasons while something is wrong. */
  @Get('platform')
  async all(
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ status: 'ok' | 'degraded'; problems: string[] }> {
    const problems = await this.platform.problems();
    res.status(problems.length === 0 ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return { status: problems.length === 0 ? 'ok' : 'degraded', problems };
  }
}

@Module({ imports: [PlatformStatusModule], controllers: [HealthController] })
export class HealthModule {}

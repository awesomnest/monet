import { Controller, Get, HttpException, HttpStatus } from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { QueueService } from '../queues/queue.service.js';
import { RedisService } from '../redis/redis.module.js';

function checkDependency(check: Promise<unknown>): Promise<boolean> {
  let timeout: NodeJS.Timeout;
  return Promise.race([
    check.then(() => true, () => false),
    new Promise<boolean>((resolve) => { timeout = setTimeout(() => resolve(false), 3_000); }),
  ]).finally(() => clearTimeout(timeout));
}

@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly queues: QueueService,
  ) {}

  /** Liveness: the process is up. No dependencies are touched. */
  @Public()
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  /** Readiness: PostgreSQL, Redis and the background workers can accept work. */
  @Public()
  @Get('ready')
  async ready() {
    const [database, redis, queues] = await Promise.all([
      checkDependency(this.prisma.$queryRaw`SELECT 1`),
      checkDependency(this.redis.client.ping()),
      this.queues.isReady(),
    ]);
    if (!database || !redis || !queues) throw new HttpException({
      error: 'SERVICE_UNAVAILABLE', message: 'Dependencies unavailable', status: 'unavailable',
      checks: { database, redis, queues },
    }, HttpStatus.SERVICE_UNAVAILABLE);
    return { status: 'ok', checks: { database, redis, queues } };
  }
}

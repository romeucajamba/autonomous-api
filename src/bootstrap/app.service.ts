import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../infra/prisma/prisma.service.js';
import { RedisService } from '../infra/redis/redis.service.js';
import { QueuesService } from '../infra/queues/queues.service.js';
import { env } from '../config/env.config.js';

@Injectable()
export class AppService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly queuesService?: QueuesService,
  ) {}

  getInfo() {
    return {
      name: env.APP_NAME,
      version: '0.0.1',
      environment: env.NODE_ENV,
      status: 'online',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Liveness probe: verifica apenas se o processo Node.js e o event loop respondem (sem I/O externo)
   */
  checkLiveness() {
    const memory = process.memoryUsage();
    return {
      status: 'alive',
      service: env.APP_NAME,
      environment: env.NODE_ENV,
      uptimeSeconds: Math.round(process.uptime()),
      memoryMb: {
        rss: Math.round(memory.rss / 1024 / 1024),
        heapUsed: Math.round(memory.heapUsed / 1024 / 1024),
        heapTotal: Math.round(memory.heapTotal / 1024 / 1024),
      },
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Readiness probe: verifica se o serviço e a base de dados principal (PostgreSQL)
   * estão prontos para receber tráfego HTTP (Redis/BullMQ degradam graciosamente sem derrubar a API).
   */
  async checkReadiness() {
    const [dbCheck, redisCheck, queuesCheck] = await Promise.all([
      this.prisma.pingWithLatency(),
      this.redis.pingWithLatency(),
      this.queuesService
        ? this.queuesService.getQueuesStatus()
        : Promise.resolve({ status: 'up' as const, queues: {} }),
    ]);

    const ready = dbCheck.healthy;
    const fullyHealthy =
      dbCheck.healthy && redisCheck.healthy && queuesCheck.status === 'up';

    return {
      status: !ready ? 'not_ready' : fullyHealthy ? 'ready' : 'ready_degraded',
      ready,
      fullyHealthy,
      checks: {
        database: {
          status: dbCheck.healthy ? 'up' : 'down',
          latencyMs: dbCheck.latencyMs,
        },
        redis: {
          status: redisCheck.healthy ? 'up' : 'down',
          latencyMs: redisCheck.latencyMs,
        },
        queues: queuesCheck,
      },
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Health check completo com métricas do sistema e dependências
   */
  async checkHealth() {
    const readiness = await this.checkReadiness();
    const isHealthy = readiness.fullyHealthy;

    return {
      status: isHealthy ? 'healthy' : 'degraded',
      service: env.APP_NAME,
      environment: env.NODE_ENV,
      services: {
        database: readiness.checks.database.status,
        redis: readiness.checks.redis.status,
        queues: readiness.checks.queues.status,
      },
      checks: readiness.checks,
      uptime: process.uptime(),
      memoryUsage: process.memoryUsage(),
      timestamp: new Date().toISOString(),
    };
  }
}

import { Injectable, Optional } from '@nestjs/common';
import {
  HealthIndicatorService,
  type HealthIndicatorResult,
} from '@nestjs/terminus';
import axios from 'axios';
import { env } from '../../config/env.config.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';
import { QueuesService } from '../queues/queues.service.js';

@Injectable()
export class DependencyHealthIndicators {
  constructor(
    private readonly healthIndicatorService: HealthIndicatorService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly queuesService?: QueuesService,
  ) {}

  async checkDatabase(key = 'database'): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key);
    if (!this.prisma) {
      return indicator.down({ reason: 'PrismaService não disponível' });
    }

    const ping = await this.prisma.pingWithLatency();
    if (!ping.healthy) {
      return indicator.down({ latencyMs: ping.latencyMs, engine: 'PostgreSQL 18 / Prisma 7' });
    }

    return indicator.up({ latencyMs: ping.latencyMs, engine: 'PostgreSQL 18 / Prisma 7' });
  }

  async checkRedis(key = 'redis'): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key);
    if (!this.redis) {
      return indicator.down({ reason: 'RedisService não disponível' });
    }

    const ping = await this.redis.pingWithLatency();
    if (!ping.healthy) {
      return indicator.down({ latencyMs: ping.latencyMs, engine: 'Redis 7 / ioredis' });
    }

    return indicator.up({ latencyMs: ping.latencyMs, engine: 'Redis 7 / ioredis' });
  }

  async checkQueues(key = 'queues'): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key);
    if (!this.queuesService) {
      return indicator.down({ reason: 'QueuesService não disponível' });
    }

    const health = await this.queuesService.getDetailedQueuesHealth();
    if (health.status === 'down') {
      return indicator.down({
        engine: 'BullMQ',
        reason: 'Filas BullMQ inacessíveis',
      });
    }

    return indicator.up({
      engine: 'BullMQ',
      totals: health.totals,
      hasDelayedQueues: health.hasDelayedQueues,
      queues: health.queues.map((q) => ({
        name: q.name,
        waiting: q.waiting,
        active: q.active,
        delayed: q.delayed,
        failed: q.failed,
        oldestWaitingAgeMs: q.oldestWaitingAgeMs,
        delayedAlert: q.delayedAlert,
      })),
    });
  }

  async checkExternalGateways(
    key = 'external_gateways',
    probeNetwork = false,
  ): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key);

    const gpayUrl = (process.env.GPAY_API_URL || env.GPAY_API_URL || '').trim();
    const gpayConfigured = Boolean(
      gpayUrl && (process.env.GPAY_API_KEY || env.GPAY_API_KEY || '').trim(),
    );

    const brevoUrl = (process.env.BREVO_API_URL || env.BREVO_API_URL || '').trim();
    const brevoConfigured = Boolean(
      brevoUrl && (process.env.BREVO_API_KEY || env.BREVO_API_KEY || '').trim(),
    );

    const cloudinaryConfigured = Boolean(
      (process.env.CLOUDINARY_CLOUD_NAME || env.CLOUDINARY_CLOUD_NAME || '').trim() &&
        (process.env.CLOUDINARY_API_KEY || env.CLOUDINARY_API_KEY || '').trim() &&
        (process.env.CLOUDINARY_API_SECRET || env.CLOUDINARY_API_SECRET || '').trim(),
    );

    const ombalaUrl = (process.env.OMBALA_BASE_URL || env.OMBALA_BASE_URL || '').trim();
    const ombalaConfigured = Boolean(
      ombalaUrl && (process.env.OMBALA_API_TOKEN || env.OMBALA_API_TOKEN || '').trim(),
    );

    const probeUrl = async (url: string) => {
      if (!probeNetwork || !url) return { reachable: null as boolean | null, latencyMs: null as number | null };
      const start = Date.now();
      try {
        await axios.head(url, { timeout: 2000, validateStatus: () => true });
        return { reachable: true, latencyMs: Date.now() - start };
      } catch {
        return { reachable: false, latencyMs: Date.now() - start };
      }
    };

    const [gpayProbe, brevoProbe, ombalaProbe] = await Promise.all([
      probeUrl(gpayUrl),
      probeUrl(brevoUrl),
      probeUrl(ombalaUrl),
    ]);

    const gateways = {
      gpaygo: {
        configured: gpayConfigured,
        endpoint: gpayUrl || null,
        ...gpayProbe,
      },
      brevo: {
        configured: brevoConfigured,
        endpoint: brevoUrl || null,
        ...brevoProbe,
      },
      cloudinary: {
        configured: cloudinaryConfigured,
      },
      ombala_sms: {
        configured: ombalaConfigured,
        endpoint: ombalaUrl || null,
        ...ombalaProbe,
      },
    };

    const anyNetworkFailure =
      probeNetwork &&
      [gpayProbe.reachable, brevoProbe.reachable, ombalaProbe.reachable].some(
        (r) => r === false,
      );

    if (anyNetworkFailure) {
      return indicator.down({ gateways });
    }

    return indicator.up({ gateways });
  }
}

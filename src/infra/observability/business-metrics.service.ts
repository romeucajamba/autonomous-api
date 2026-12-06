import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';

export interface HourlyRequestsBucket {
  hour: string;
  count: number;
}

export interface BusinessMetricsSnapshot {
  generatedAt: string;
  cached: boolean;
  requestsPerHour: {
    last1h: number;
    avgPerHour24h: number;
    totalLast24h: number;
    hourlySeries24h: HourlyRequestsBucket[];
  };
  completionRate: {
    last24hPct: number;
    last7dPct: number;
    last30dPct: number;
    cancellationRate24hPct: number;
    cancellationRate30dPct: number;
  };
  activePipeline: {
    pending: number;
    quoted: number;
    accepted: number;
    completed24h: number;
    cancelled24h: number;
    avgAcceptanceMinutes24h: number;
  };
  payments: {
    succeeded24h: number;
    failed24h: number;
    pendingNow: number;
    successRate24hPct: number;
    gmv24hAoa: number;
    volumePerHourAoa: number;
  };
  supplyAndHealth: {
    availableProvidersNow: number;
    openDisputesCount: number;
  };
}

const CACHE_KEY = 'observability:business-metrics:v1';
const CACHE_TTL_SECONDS = 15;

@Injectable()
export class BusinessMetricsService {
  private readonly logger = new Logger(BusinessMetricsService.name);

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  private computeCompletionRate(completed: number, terminalTotal: number): number {
    if (terminalTotal <= 0) return 100;
    return Number(((completed / terminalTotal) * 100).toFixed(2));
  }

  /**
   * Calcula métricas de negócio em tempo real (pedidos/hora, série horária 24h,
   * taxa de conclusão, cancelamento, tempo médio de aceitação, pagamentos GpayGo e prestadores online).
   */
  async getRealtimeMetrics(options?: { fresh?: boolean }): Promise<BusinessMetricsSnapshot> {
    if (!options?.fresh && this.redis) {
      try {
        const cached = await this.redis.get<BusinessMetricsSnapshot>(CACHE_KEY);
        if (cached && cached.generatedAt) {
          return { ...cached, cached: true };
        }
      } catch {
        // segue para consulta direta ao PostgreSQL
      }
    }

    const now = new Date();
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    const twentyFourHoursAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    if (!this.prisma) {
      return this.buildEmptySnapshot(now);
    }

    try {
      const [
        requests24h,
        requests7dByStatus,
        requests30dByStatus,
        activePipelineCounts,
        payments24h,
        pendingPaymentsNow,
        availableProvidersNow,
        openDisputesCount,
      ] = await Promise.all([
        this.prisma.request.findMany({
          where: { createdAt: { gte: twentyFourHoursAgo } },
          select: { status: true, createdAt: true, acceptedAt: true },
        }),
        this.prisma.request.groupBy({
          by: ['status'],
          where: { createdAt: { gte: sevenDaysAgo } },
          _count: { _all: true },
        }),
        this.prisma.request.groupBy({
          by: ['status'],
          where: { createdAt: { gte: thirtyDaysAgo } },
          _count: { _all: true },
        }),
        this.prisma.request.groupBy({
          by: ['status'],
          where: { status: { in: ['pending', 'quoted', 'accepted'] } },
          _count: { _all: true },
        }),
        this.prisma.payment.findMany({
          where: { createdAt: { gte: twentyFourHoursAgo } },
          select: { status: true, amount: true },
        }),
        this.prisma.payment.count({ where: { status: 'pending' } }),
        this.prisma.profile.count({
          where: {
            isAvailableNow: true,
            approvalStatus: 'approved',
            user: { role: 'PROVIDER', status: 'ACTIVE' },
          },
        }),
        this.prisma.dispute.count({
          where: { status: { in: ['open', 'in_review', 'escalated'] } },
        }),
      ]);

      // 1. Série horária (últimas 24h) + pedidos na última 1h
      const hourBuckets = new Map<string, number>();
      for (let i = 23; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 60 * 60 * 1000);
        d.setUTCMinutes(0, 0, 0);
        hourBuckets.set(d.toISOString(), 0);
      }

      let last1h = 0;
      let completed24h = 0;
      let cancelled24h = 0;
      let rejected24h = 0;
      let acceptanceMinutesSum = 0;
      let acceptanceCount = 0;

      for (const req of requests24h) {
        if (req.createdAt >= oneHourAgo) last1h++;

        const bucketDate = new Date(req.createdAt);
        bucketDate.setUTCMinutes(0, 0, 0);
        const key = bucketDate.toISOString();
        if (hourBuckets.has(key)) {
          hourBuckets.set(key, (hourBuckets.get(key) || 0) + 1);
        }

        if (req.status === 'completed') completed24h++;
        else if (req.status === 'cancelled') cancelled24h++;
        else if (req.status === 'rejected') rejected24h++;

        if (req.acceptedAt && req.acceptedAt >= req.createdAt) {
          acceptanceMinutesSum +=
            (req.acceptedAt.getTime() - req.createdAt.getTime()) / (60 * 1000);
          acceptanceCount++;
        }
      }

      const hourlySeries24h: HourlyRequestsBucket[] = [...hourBuckets.entries()].map(
        ([hour, count]) => ({ hour, count }),
      );

      // 2. Taxas de conclusão (24h, 7d, 30d)
      const countByStatus = (rows: Array<{ status: string; _count: { _all: number } }>) => {
        const map: Record<string, number> = {};
        for (const r of rows) map[r.status] = r._count._all;
        return map;
      };

      const s7 = countByStatus(requests7dByStatus);
      const s30 = countByStatus(requests30dByStatus);
      const activeMap = countByStatus(activePipelineCounts);

      const terminal24h = completed24h + cancelled24h + rejected24h;
      const terminal7d = (s7.completed || 0) + (s7.cancelled || 0) + (s7.rejected || 0);
      const terminal30d = (s30.completed || 0) + (s30.cancelled || 0) + (s30.rejected || 0);

      // 3. Pagamentos GpayGo (24h)
      let succeeded24h = 0;
      let failed24h = 0;
      let gmv24hAoa = 0;
      for (const p of payments24h) {
        if (p.status === 'succeeded') {
          succeeded24h++;
          gmv24hAoa += Number(p.amount || 0);
        } else if (p.status === 'failed' || p.status === 'canceled') {
          failed24h++;
        }
      }
      const paymentAttempts24h = succeeded24h + failed24h;
      const successRate24hPct =
        paymentAttempts24h > 0
          ? Number(((succeeded24h / paymentAttempts24h) * 100).toFixed(2))
          : 100;

      const snapshot: BusinessMetricsSnapshot = {
        generatedAt: now.toISOString(),
        cached: false,
        requestsPerHour: {
          last1h,
          avgPerHour24h: Number((requests24h.length / 24).toFixed(2)),
          totalLast24h: requests24h.length,
          hourlySeries24h,
        },
        completionRate: {
          last24hPct: this.computeCompletionRate(completed24h, terminal24h),
          last7dPct: this.computeCompletionRate(s7.completed || 0, terminal7d),
          last30dPct: this.computeCompletionRate(s30.completed || 0, terminal30d),
          cancellationRate24hPct:
            terminal24h > 0
              ? Number(((cancelled24h / terminal24h) * 100).toFixed(2))
              : 0,
          cancellationRate30dPct:
            terminal30d > 0
              ? Number((((s30.cancelled || 0) / terminal30d) * 100).toFixed(2))
              : 0,
        },
        activePipeline: {
          pending: activeMap.pending || 0,
          quoted: activeMap.quoted || 0,
          accepted: activeMap.accepted || 0,
          completed24h,
          cancelled24h,
          avgAcceptanceMinutes24h:
            acceptanceCount > 0
              ? Number((acceptanceMinutesSum / acceptanceCount).toFixed(2))
              : 0,
        },
        payments: {
          succeeded24h,
          failed24h,
          pendingNow: pendingPaymentsNow,
          successRate24hPct,
          gmv24hAoa,
          volumePerHourAoa: Number((gmv24hAoa / 24).toFixed(2)),
        },
        supplyAndHealth: {
          availableProvidersNow,
          openDisputesCount,
        },
      };

      if (this.redis) {
        await this.redis.set(CACHE_KEY, snapshot, CACHE_TTL_SECONDS).catch(() => {});
      }

      return snapshot;
    } catch (error) {
      this.logger.warn(
        `[BUSINESS_METRICS_WARN] Falha ao calcular métricas de negócio: ${error instanceof Error ? error.message : String(error)}`,
      );
      return this.buildEmptySnapshot(now);
    }
  }

  private buildEmptySnapshot(now: Date): BusinessMetricsSnapshot {
    return {
      generatedAt: now.toISOString(),
      cached: false,
      requestsPerHour: {
        last1h: 0,
        avgPerHour24h: 0,
        totalLast24h: 0,
        hourlySeries24h: [],
      },
      completionRate: {
        last24hPct: 100,
        last7dPct: 100,
        last30dPct: 100,
        cancellationRate24hPct: 0,
        cancellationRate30dPct: 0,
      },
      activePipeline: {
        pending: 0,
        quoted: 0,
        accepted: 0,
        completed24h: 0,
        cancelled24h: 0,
        avgAcceptanceMinutes24h: 0,
      },
      payments: {
        succeeded24h: 0,
        failed24h: 0,
        pendingNow: 0,
        successRate24hPct: 100,
        gmv24hAoa: 0,
        volumePerHourAoa: 0,
      },
      supplyAndHealth: {
        availableProvidersNow: 0,
        openDisputesCount: 0,
      },
    };
  }
}

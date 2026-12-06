import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { env } from '../../config/env.config.js';
import type { QueueHealthSnapshot } from '../queues/queues.constants.js';
import { getRequestContext } from './request-context.storage.js';

export type CriticalEndpointGroup = 'payments' | 'matching' | 'payouts';

export interface RouteMetricSummary {
  route: string;
  requests: number;
  errors5xx: number;
  errors4xx: number;
  errorRatePct: number;
  avgLatencyMs: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  p99LatencyMs: number;
  maxLatencyMs: number;
}

export interface SlowQueryRecord {
  target: string;
  durationMs: number;
  requestId: string | null;
  tenantId: string | null;
  traceId: string | null;
  recordedAt: string;
}

export interface CriticalEndpointProfileSample {
  group: CriticalEndpointGroup;
  route: string;
  statusCode: number;
  totalMs: number;
  dbMs: number;
  dbQueries: number;
  appAndExternalMs: number;
  dbSharePct: number;
  heapDeltaKb: number;
  bottleneck: 'database' | 'external_io_or_cpu' | 'balanced';
  requestId: string;
  tenantId: string;
  traceId: string | null;
  recordedAt: string;
}

export interface RuntimeMetricsSnapshot {
  startedAt: string;
  uptimeSeconds: number;
  http: {
    totalRequests: number;
    status2xx: number;
    status3xx: number;
    status4xx: number;
    status5xx: number;
    errorRatePct: number;
    throughput: {
      rpsLast60s: number;
      requestsLast60s: number;
      avgRpsSinceStart: number;
    };
    latencyMs: {
      avg: number;
      p50: number;
      p95: number;
      p99: number;
      max: number;
    };
    slowestRoutes: RouteMetricSummary[];
    topErrorRoutes: RouteMetricSummary[];
    allRoutes: RouteMetricSummary[];
  };
  prisma: {
    totalQueries: number;
    slowQueries: number;
    slowQueryThresholdMs: number;
    latencyMs: {
      avg: number;
      p50: number;
      p95: number;
      p99: number;
      max: number;
    };
    slowestTargets: Array<{
      target: string;
      count: number;
      avgMs: number;
      p95Ms: number;
      maxMs: number;
    }>;
    recentSlowQueries: SlowQueryRecord[];
  };
  process: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    eventLoopLagP95Ms: number;
    eventLoopLagMaxMs: number;
  };
}

export interface ProfilingReport {
  generatedAt: string;
  groups: Record<
    CriticalEndpointGroup,
    {
      samples: number;
      avgTotalMs: number;
      p50TotalMs: number;
      p95TotalMs: number;
      p99TotalMs: number;
      avgDbMs: number;
      avgDbQueries: number;
      avgDbSharePct: number;
      dominantBottleneck: 'database' | 'external_io_or_cpu' | 'balanced' | 'no_data';
      slowestSamples: CriticalEndpointProfileSample[];
    }
  >;
  recentSlowestTraces: CriticalEndpointProfileSample[];
}

interface RouteCounter {
  requests: number;
  errors5xx: number;
  errors4xx: number;
  totalDurationMs: number;
  maxDurationMs: number;
  samples: number[];
}

interface QueryTargetCounter {
  count: number;
  totalMs: number;
  maxMs: number;
  samples: number[];
}

const MAX_GLOBAL_SAMPLES = 1000;
const MAX_ROUTE_SAMPLES = 200;
const MAX_TRACKED_ROUTES = 150;
const MAX_QUERY_SAMPLES = 1000;
const MAX_TRACKED_QUERY_TARGETS = 100;
const MAX_SLOW_QUERY_HISTORY = 50;
const MAX_PROFILE_SAMPLES_PER_GROUP = 200;
const THROUGHPUT_WINDOW_MS = 60_000;

@Injectable()
export class MetricsRegistryService implements OnModuleInit, OnModuleDestroy {
  private readonly startedAt = new Date();
  private totalRequests = 0;
  private status2xx = 0;
  private status3xx = 0;
  private status4xx = 0;
  private status5xx = 0;
  private readonly latencySamples: number[] = [];
  private readonly recentRequestTimestamps: number[] = [];
  private readonly routes = new Map<string, RouteCounter>();

  // Instrumentação Prisma
  private totalPrismaQueries = 0;
  private slowPrismaQueries = 0;
  private readonly prismaLatencySamples: number[] = [];
  private readonly queryTargets = new Map<string, QueryTargetCounter>();
  private readonly recentSlowQueries: SlowQueryRecord[] = [];

  // Profiling de endpoints críticos
  private readonly profileBuckets: Record<CriticalEndpointGroup, CriticalEndpointProfileSample[]> =
    {
      payments: [],
      matching: [],
      payouts: [],
    };

  private eventLoopMonitor?: ReturnType<typeof monitorEventLoopDelay>;

  onModuleInit(): void {
    try {
      this.eventLoopMonitor = monitorEventLoopDelay({ resolution: 20 });
      this.eventLoopMonitor.enable();
    } catch {
      this.eventLoopMonitor = undefined;
    }
  }

  onModuleDestroy(): void {
    try {
      this.eventLoopMonitor?.disable();
    } catch {
      // ignore
    }
  }

  /**
   * Normaliza segmentos dinâmicos (UUIDs, números) para evitar explosão de cardinalidade
   */
  normalizeRoute(method: string, rawPath: string): string {
    const withoutQuery = (rawPath || '/').split('?')[0] || '/';
    const normalized = withoutQuery
      .replace(
        /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
        '/:uuid',
      )
      .replace(/\/\d+(?=\/|$)/g, '/:id');
    return `${method.toUpperCase()} ${normalized}`;
  }

  /**
   * Classifica se uma rota pertence a um grupo crítico sujeito a profiling contínuo
   */
  classifyCriticalEndpoint(rawPath: string): CriticalEndpointGroup | null {
    const cleanPath = (rawPath || '').split('?')[0].toLowerCase();
    if (cleanPath.startsWith('/payments')) return 'payments';
    if (
      cleanPath.startsWith('/requests/auto-match') ||
      cleanPath.startsWith('/requests') ||
      cleanPath.startsWith('/providers')
    ) {
      return 'matching';
    }
    if (cleanPath.startsWith('/withdrawals') || cleanPath.startsWith('/refunds')) {
      return 'payouts';
    }
    return null;
  }

  /**
   * Regista uma requisição HTTP concluída (chamado pelo HttpLoggingInterceptor)
   */
  recordHttpRequest(
    method: string,
    path: string,
    statusCode: number,
    durationMs: number,
  ): void {
    const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
    const now = Date.now();
    this.totalRequests++;

    this.recentRequestTimestamps.push(now);
    const cutoff = now - THROUGHPUT_WINDOW_MS;
    while (
      this.recentRequestTimestamps.length > 0 &&
      this.recentRequestTimestamps[0] < cutoff
    ) {
      this.recentRequestTimestamps.shift();
    }

    if (statusCode >= 500) this.status5xx++;
    else if (statusCode >= 400) this.status4xx++;
    else if (statusCode >= 300) this.status3xx++;
    else this.status2xx++;

    this.latencySamples.push(safeDuration);
    if (this.latencySamples.length > MAX_GLOBAL_SAMPLES) {
      this.latencySamples.shift();
    }

    const key = this.normalizeRoute(method, path);
    let counter = this.routes.get(key);
    if (!counter) {
      if (this.routes.size >= MAX_TRACKED_ROUTES) {
        const oldestKey = this.routes.keys().next().value;
        if (oldestKey) this.routes.delete(oldestKey);
      }
      counter = {
        requests: 0,
        errors5xx: 0,
        errors4xx: 0,
        totalDurationMs: 0,
        maxDurationMs: 0,
        samples: [],
      };
      this.routes.set(key, counter);
    }

    counter.requests++;
    if (statusCode >= 500) counter.errors5xx++;
    else if (statusCode >= 400) counter.errors4xx++;
    counter.totalDurationMs += safeDuration;
    if (safeDuration > counter.maxDurationMs) counter.maxDurationMs = safeDuration;
    counter.samples.push(safeDuration);
    if (counter.samples.length > MAX_ROUTE_SAMPLES) {
      counter.samples.shift();
    }
  }

  /**
   * Regista uma query executada pelo Prisma ORM 7 (latência, slow-query e correlação)
   */
  recordPrismaQuery(target: string, durationMs: number): { isSlow: boolean; thresholdMs: number } {
    const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
    const thresholdMs = Number(process.env.PRISMA_SLOW_QUERY_MS || env.PRISMA_SLOW_QUERY_MS || 200);
    const cleanTarget = (target || 'SQL unknown').slice(0, 80);

    this.totalPrismaQueries++;
    this.prismaLatencySamples.push(safeDuration);
    if (this.prismaLatencySamples.length > MAX_QUERY_SAMPLES) {
      this.prismaLatencySamples.shift();
    }

    let counter = this.queryTargets.get(cleanTarget);
    if (!counter) {
      if (this.queryTargets.size >= MAX_TRACKED_QUERY_TARGETS) {
        const oldestKey = this.queryTargets.keys().next().value;
        if (oldestKey) this.queryTargets.delete(oldestKey);
      }
      counter = { count: 0, totalMs: 0, maxMs: 0, samples: [] };
      this.queryTargets.set(cleanTarget, counter);
    }

    counter.count++;
    counter.totalMs += safeDuration;
    if (safeDuration > counter.maxMs) counter.maxMs = safeDuration;
    counter.samples.push(safeDuration);
    if (counter.samples.length > MAX_ROUTE_SAMPLES) {
      counter.samples.shift();
    }

    const isSlow = safeDuration >= thresholdMs;
    if (isSlow) {
      this.slowPrismaQueries++;
      const reqCtx = getRequestContext();
      this.recentSlowQueries.unshift({
        target: cleanTarget,
        durationMs: Number(safeDuration.toFixed(2)),
        requestId: reqCtx?.requestId || null,
        tenantId: reqCtx?.tenantId || null,
        traceId: reqCtx?.traceId || null,
        recordedAt: new Date().toISOString(),
      });
      if (this.recentSlowQueries.length > MAX_SLOW_QUERY_HISTORY) {
        this.recentSlowQueries.pop();
      }
    }

    return { isSlow, thresholdMs };
  }

  /**
   * Regista amostra de profiling para endpoints críticos (pagamentos, matching, saques/reembolsos)
   */
  recordCriticalEndpointProfile(input: {
    group: CriticalEndpointGroup;
    route: string;
    statusCode: number;
    totalMs: number;
    dbMs: number;
    dbQueries: number;
    heapDeltaKb: number;
    requestId: string;
    tenantId: string;
    traceId?: string | null;
  }): CriticalEndpointProfileSample {
    const safeTotal = Math.max(0.01, Number(input.totalMs.toFixed(2)));
    const safeDb = Math.min(safeTotal, Math.max(0, Number(input.dbMs.toFixed(2))));
    const appAndExternalMs = Number(Math.max(0, safeTotal - safeDb).toFixed(2));
    const dbSharePct = Number(((safeDb / safeTotal) * 100).toFixed(2));

    const bottleneck: 'database' | 'external_io_or_cpu' | 'balanced' =
      dbSharePct >= 60
        ? 'database'
        : dbSharePct <= 25 && safeTotal >= 50
          ? 'external_io_or_cpu'
          : 'balanced';

    const sample: CriticalEndpointProfileSample = {
      group: input.group,
      route: input.route,
      statusCode: input.statusCode,
      totalMs: safeTotal,
      dbMs: safeDb,
      dbQueries: input.dbQueries,
      appAndExternalMs,
      dbSharePct,
      heapDeltaKb: Number(input.heapDeltaKb.toFixed(2)),
      bottleneck,
      requestId: input.requestId,
      tenantId: input.tenantId,
      traceId: input.traceId || null,
      recordedAt: new Date().toISOString(),
    };

    const bucket = this.profileBuckets[input.group];
    bucket.push(sample);
    if (bucket.length > MAX_PROFILE_SAMPLES_PER_GROUP) {
      bucket.shift();
    }

    return sample;
  }

  /**
   * Limpa contadores em memória (útil para testes unitários)
   */
  reset(): void {
    this.totalRequests = 0;
    this.status2xx = 0;
    this.status3xx = 0;
    this.status4xx = 0;
    this.status5xx = 0;
    this.latencySamples.length = 0;
    this.recentRequestTimestamps.length = 0;
    this.routes.clear();
    this.totalPrismaQueries = 0;
    this.slowPrismaQueries = 0;
    this.prismaLatencySamples.length = 0;
    this.queryTargets.clear();
    this.recentSlowQueries.length = 0;
    this.profileBuckets.payments.length = 0;
    this.profileBuckets.matching.length = 0;
    this.profileBuckets.payouts.length = 0;
  }

  private percentile(values: number[], p: number): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
    );
    return Number(sorted[idx].toFixed(2));
  }

  private average(values: number[]): number {
    if (values.length === 0) return 0;
    return Number((values.reduce((sum, v) => sum + v, 0) / values.length).toFixed(2));
  }

  getSnapshot(): RuntimeMetricsSnapshot {
    const now = Date.now();
    const cutoff = now - THROUGHPUT_WINDOW_MS;
    while (
      this.recentRequestTimestamps.length > 0 &&
      this.recentRequestTimestamps[0] < cutoff
    ) {
      this.recentRequestTimestamps.shift();
    }

    const requestsLast60s = this.recentRequestTimestamps.length;
    const rpsLast60s = Number((requestsLast60s / 60).toFixed(2));
    const uptimeSeconds = Math.max(1, Math.floor(process.uptime()));
    const avgRpsSinceStart = Number((this.totalRequests / uptimeSeconds).toFixed(2));

    const avg = this.average(this.latencySamples);
    const max =
      this.latencySamples.length > 0
        ? Number(Math.max(...this.latencySamples).toFixed(2))
        : 0;
    const errorRatePct =
      this.totalRequests > 0
        ? Number(((this.status5xx / this.totalRequests) * 100).toFixed(2))
        : 0;

    const routeSummaries: RouteMetricSummary[] = [...this.routes.entries()].map(
      ([route, c]) => ({
        route,
        requests: c.requests,
        errors5xx: c.errors5xx,
        errors4xx: c.errors4xx,
        errorRatePct: Number(((c.errors5xx / Math.max(1, c.requests)) * 100).toFixed(2)),
        avgLatencyMs: Number((c.totalDurationMs / Math.max(1, c.requests)).toFixed(2)),
        p50LatencyMs: this.percentile(c.samples, 50),
        p95LatencyMs: this.percentile(c.samples, 95),
        p99LatencyMs: this.percentile(c.samples, 99),
        maxLatencyMs: Number(c.maxDurationMs.toFixed(2)),
      }),
    );

    const slowestRoutes = [...routeSummaries]
      .sort((a, b) => b.p95LatencyMs - a.p95LatencyMs)
      .slice(0, 10);

    const topErrorRoutes = routeSummaries
      .filter((r) => r.errors5xx > 0 || r.errors4xx > 0)
      .sort((a, b) => b.errors5xx - a.errors5xx || b.errors4xx - a.errors4xx)
      .slice(0, 10);

    const slowestTargets = [...this.queryTargets.entries()]
      .map(([target, c]) => ({
        target,
        count: c.count,
        avgMs: Number((c.totalMs / Math.max(1, c.count)).toFixed(2)),
        p95Ms: this.percentile(c.samples, 95),
        maxMs: Number(c.maxMs.toFixed(2)),
      }))
      .sort((a, b) => b.p95Ms - a.p95Ms)
      .slice(0, 10);

    const mem = process.memoryUsage();
    const elP95 = this.eventLoopMonitor
      ? Number((this.eventLoopMonitor.percentile(95) / 1e6).toFixed(2))
      : 0;
    const elMax = this.eventLoopMonitor
      ? Number((this.eventLoopMonitor.max / 1e6).toFixed(2))
      : 0;

    return {
      startedAt: this.startedAt.toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      http: {
        totalRequests: this.totalRequests,
        status2xx: this.status2xx,
        status3xx: this.status3xx,
        status4xx: this.status4xx,
        status5xx: this.status5xx,
        errorRatePct,
        throughput: {
          rpsLast60s,
          requestsLast60s,
          avgRpsSinceStart,
        },
        latencyMs: {
          avg,
          p50: this.percentile(this.latencySamples, 50),
          p95: this.percentile(this.latencySamples, 95),
          p99: this.percentile(this.latencySamples, 99),
          max,
        },
        slowestRoutes,
        topErrorRoutes,
        allRoutes: routeSummaries.sort((a, b) => b.requests - a.requests).slice(0, 50),
      },
      prisma: {
        totalQueries: this.totalPrismaQueries,
        slowQueries: this.slowPrismaQueries,
        slowQueryThresholdMs: Number(
          process.env.PRISMA_SLOW_QUERY_MS || env.PRISMA_SLOW_QUERY_MS || 200,
        ),
        latencyMs: {
          avg: this.average(this.prismaLatencySamples),
          p50: this.percentile(this.prismaLatencySamples, 50),
          p95: this.percentile(this.prismaLatencySamples, 95),
          p99: this.percentile(this.prismaLatencySamples, 99),
          max:
            this.prismaLatencySamples.length > 0
              ? Number(Math.max(...this.prismaLatencySamples).toFixed(2))
              : 0,
        },
        slowestTargets,
        recentSlowQueries: this.recentSlowQueries.slice(0, 20),
      },
      process: {
        rssMb: Number((mem.rss / (1024 * 1024)).toFixed(2)),
        heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(2)),
        heapTotalMb: Number((mem.heapTotal / (1024 * 1024)).toFixed(2)),
        eventLoopLagP95Ms: Number.isFinite(elP95) ? elP95 : 0,
        eventLoopLagMaxMs: Number.isFinite(elMax) ? elMax : 0,
      },
    };
  }

  /**
   * Relatório de profiling de endpoints críticos (pagamentos, matching e saques/reembolsos)
   */
  getProfilingReport(): ProfilingReport {
    const summarize = (samples: CriticalEndpointProfileSample[]) => {
      if (samples.length === 0) {
        return {
          samples: 0,
          avgTotalMs: 0,
          p50TotalMs: 0,
          p95TotalMs: 0,
          p99TotalMs: 0,
          avgDbMs: 0,
          avgDbQueries: 0,
          avgDbSharePct: 0,
          dominantBottleneck: 'no_data' as const,
          slowestSamples: [],
        };
      }

      const totals = samples.map((s) => s.totalMs);
      const dbTimes = samples.map((s) => s.dbMs);
      const dbCounts = samples.map((s) => s.dbQueries);
      const dbShares = samples.map((s) => s.dbSharePct);

      const bottleneckVotes = { database: 0, external_io_or_cpu: 0, balanced: 0 };
      for (const s of samples) bottleneckVotes[s.bottleneck]++;
      const dominantBottleneck: 'database' | 'external_io_or_cpu' | 'balanced' =
        bottleneckVotes.database >= bottleneckVotes.external_io_or_cpu &&
        bottleneckVotes.database >= bottleneckVotes.balanced
          ? 'database'
          : bottleneckVotes.external_io_or_cpu >= bottleneckVotes.balanced
            ? 'external_io_or_cpu'
            : 'balanced';

      return {
        samples: samples.length,
        avgTotalMs: this.average(totals),
        p50TotalMs: this.percentile(totals, 50),
        p95TotalMs: this.percentile(totals, 95),
        p99TotalMs: this.percentile(totals, 99),
        avgDbMs: this.average(dbTimes),
        avgDbQueries: this.average(dbCounts),
        avgDbSharePct: this.average(dbShares),
        dominantBottleneck,
        slowestSamples: [...samples].sort((a, b) => b.totalMs - a.totalMs).slice(0, 10),
      };
    };

    const allProfileSamples = [
      ...this.profileBuckets.payments,
      ...this.profileBuckets.matching,
      ...this.profileBuckets.payouts,
    ];

    return {
      generatedAt: new Date().toISOString(),
      groups: {
        payments: summarize(this.profileBuckets.payments),
        matching: summarize(this.profileBuckets.matching),
        payouts: summarize(this.profileBuckets.payouts),
      },
      recentSlowestTraces: [...allProfileSamples]
        .sort((a, b) => b.totalMs - a.totalMs)
        .slice(0, 15),
    };
  }

  /**
   * Serializa métricas HTTP (por rota + throughput), Prisma, profiling, processo, filas e negócio em formato Prometheus 0.0.4
   */
  toPrometheusFormat(options?: {
    queues?: QueueHealthSnapshot[];
    requestsLastHour?: number;
    completionRate24hPct?: number;
    availableProviders?: number;
  }): string {
    const snap = this.getSnapshot();
    const profiling = this.getProfilingReport();

    const escapeLabel = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

    const lines: string[] = [
      '# HELP autonomous_http_requests_total Total de requisições HTTP processadas',
      '# TYPE autonomous_http_requests_total counter',
      `autonomous_http_requests_total{status_class="2xx"} ${snap.http.status2xx}`,
      `autonomous_http_requests_total{status_class="3xx"} ${snap.http.status3xx}`,
      `autonomous_http_requests_total{status_class="4xx"} ${snap.http.status4xx}`,
      `autonomous_http_requests_total{status_class="5xx"} ${snap.http.status5xx}`,
      '',
      '# HELP autonomous_http_throughput_rps Throughput HTTP nos últimos 60 segundos (req/s)',
      '# TYPE autonomous_http_throughput_rps gauge',
      `autonomous_http_throughput_rps ${snap.http.throughput.rpsLast60s}`,
      '',
      '# HELP autonomous_http_error_rate_pct Percentagem de respostas 5xx',
      '# TYPE autonomous_http_error_rate_pct gauge',
      `autonomous_http_error_rate_pct ${snap.http.errorRatePct}`,
      '',
      '# HELP autonomous_http_latency_ms Latência HTTP global em milissegundos',
      '# TYPE autonomous_http_latency_ms gauge',
      `autonomous_http_latency_ms{quantile="0.5"} ${snap.http.latencyMs.p50}`,
      `autonomous_http_latency_ms{quantile="0.95"} ${snap.http.latencyMs.p95}`,
      `autonomous_http_latency_ms{quantile="0.99"} ${snap.http.latencyMs.p99}`,
      `autonomous_http_latency_ms{quantile="max"} ${snap.http.latencyMs.max}`,
    ];

    if (snap.http.allRoutes.length > 0) {
      lines.push(
        '',
        '# HELP autonomous_http_route_latency_p95_ms Latência p95 por rota HTTP (ms)',
        '# TYPE autonomous_http_route_latency_p95_ms gauge',
      );
      for (const r of snap.http.allRoutes.slice(0, 25)) {
        const label = escapeLabel(r.route);
        lines.push(`autonomous_http_route_latency_p95_ms{route="${label}"} ${r.p95LatencyMs}`);
        lines.push(`autonomous_http_route_requests_total{route="${label}"} ${r.requests}`);
        lines.push(`autonomous_http_route_errors_5xx_total{route="${label}"} ${r.errors5xx}`);
      }
    }

    lines.push(
      '',
      '# HELP autonomous_prisma_queries_total Total de queries Prisma instrumentadas',
      '# TYPE autonomous_prisma_queries_total counter',
      `autonomous_prisma_queries_total ${snap.prisma.totalQueries}`,
      `autonomous_prisma_slow_queries_total ${snap.prisma.slowQueries}`,
      `autonomous_prisma_query_latency_ms{quantile="0.5"} ${snap.prisma.latencyMs.p50}`,
      `autonomous_prisma_query_latency_ms{quantile="0.95"} ${snap.prisma.latencyMs.p95}`,
      `autonomous_prisma_query_latency_ms{quantile="0.99"} ${snap.prisma.latencyMs.p99}`,
      '',
      '# HELP autonomous_profiling_critical_p95_ms Latência p95 de endpoints críticos (pagamentos, matching, payouts)',
      '# TYPE autonomous_profiling_critical_p95_ms gauge',
      `autonomous_profiling_critical_p95_ms{group="payments"} ${profiling.groups.payments.p95TotalMs}`,
      `autonomous_profiling_critical_p95_ms{group="matching"} ${profiling.groups.matching.p95TotalMs}`,
      `autonomous_profiling_critical_p95_ms{group="payouts"} ${profiling.groups.payouts.p95TotalMs}`,
      `autonomous_profiling_db_share_pct{group="payments"} ${profiling.groups.payments.avgDbSharePct}`,
      `autonomous_profiling_db_share_pct{group="matching"} ${profiling.groups.matching.avgDbSharePct}`,
      `autonomous_profiling_db_share_pct{group="payouts"} ${profiling.groups.payouts.avgDbSharePct}`,
      '',
      '# HELP autonomous_process_memory_rss_mb Memória RSS do processo Node.js em MB',
      '# TYPE autonomous_process_memory_rss_mb gauge',
      `autonomous_process_memory_rss_mb ${snap.process.rssMb}`,
      `autonomous_process_heap_used_mb ${snap.process.heapUsedMb}`,
      `autonomous_process_event_loop_lag_p95_ms ${snap.process.eventLoopLagP95Ms}`,
      `autonomous_process_uptime_seconds ${snap.uptimeSeconds}`,
    );

    if (options?.queues?.length) {
      lines.push(
        '',
        '# HELP autonomous_queue_jobs Contagem atual de jobs nas filas BullMQ',
        '# TYPE autonomous_queue_jobs gauge',
      );
      for (const q of options.queues) {
        lines.push(`autonomous_queue_jobs{queue="${q.name}",state="waiting"} ${q.waiting}`);
        lines.push(`autonomous_queue_jobs{queue="${q.name}",state="active"} ${q.active}`);
        lines.push(`autonomous_queue_jobs{queue="${q.name}",state="delayed"} ${q.delayed}`);
        lines.push(`autonomous_queue_jobs{queue="${q.name}",state="failed"} ${q.failed}`);
        lines.push(`autonomous_queue_oldest_waiting_ms{queue="${q.name}"} ${q.oldestWaitingAgeMs}`);
      }
    }

    if (options?.requestsLastHour !== undefined) {
      lines.push(
        '',
        '# HELP autonomous_business_requests_last_hour Pedidos criados na última hora',
        '# TYPE autonomous_business_requests_last_hour gauge',
        `autonomous_business_requests_last_hour ${options.requestsLastHour}`,
      );
    }

    if (options?.completionRate24hPct !== undefined) {
      lines.push(
        '',
        '# HELP autonomous_business_completion_rate_24h_pct Taxa de conclusão de pedidos nas últimas 24h (%)',
        '# TYPE autonomous_business_completion_rate_24h_pct gauge',
        `autonomous_business_completion_rate_24h_pct ${options.completionRate24hPct}`,
      );
    }

    if (options?.availableProviders !== undefined) {
      lines.push(
        '',
        '# HELP autonomous_business_available_providers Prestadores disponíveis agora',
        '# TYPE autonomous_business_available_providers gauge',
        `autonomous_business_available_providers ${options.availableProviders}`,
      );
    }

    return `${lines.join('\n')}\n`;
  }
}

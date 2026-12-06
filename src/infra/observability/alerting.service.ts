import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import axios from 'axios';
import { env } from '../../config/env.config.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';
import { QueuesService } from '../queues/queues.service.js';
import { EmailService } from '../email/email.service.js';
import { MetricsRegistryService } from './metrics-registry.service.js';

export type AlertSeverity = 'warning' | 'critical';

export interface SystemAlert {
  code:
    | 'HIGH_ERROR_RATE'
    | 'HIGH_LATENCY_P95'
    | 'CRITICAL_ENDPOINT_DEGRADED'
    | 'PRISMA_SLOW_QUERIES_HIGH'
    | 'DATABASE_UNAVAILABLE'
    | 'REDIS_UNAVAILABLE'
    | 'QUEUE_DELAYED_BACKLOG'
    | 'QUEUE_HIGH_FAILURES'
    | 'QUEUES_UNAVAILABLE'
    | 'HIGH_MEMORY_USAGE';
  severity: AlertSeverity;
  title: string;
  message: string;
  metricValue: number;
  threshold: number;
  queueName?: string;
  triggeredAt: string;
}

export interface AlertsEvaluationReport {
  evaluatedAt: string;
  status: 'ok' | 'warning' | 'critical';
  activeAlerts: SystemAlert[];
  recentHistory: SystemAlert[];
  thresholds: {
    errorRatePct: number;
    latencyP95Ms: number;
    queueBacklog: number;
    queueMaxWaitMs: number;
    queueFailed: number;
    memoryRssMb: number;
    prismaSlowQueryMs: number;
  };
}

const MAX_HISTORY = 100;
const COOLDOWN_MS = 5 * 60 * 1000;

@Injectable()
export class AlertingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AlertingService.name);
  private readonly history: SystemAlert[] = [];
  private readonly lastNotifiedAt = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly metricsRegistry: MetricsRegistryService,
    @Optional() private readonly queuesService?: QueuesService,
    @Optional() private readonly emailService?: EmailService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  onModuleInit(): void {
    const nodeEnv = process.env.NODE_ENV || env.NODE_ENV;
    if (nodeEnv === 'test') return;

    const intervalMs = Math.max(
      15_000,
      Number(
        process.env.ALERT_EVALUATION_INTERVAL_MS ||
          env.ALERT_EVALUATION_INTERVAL_MS ||
          60000,
      ),
    );
    this.timer = setInterval(() => {
      this.evaluateAndNotify().catch((err) => {
        this.logger.warn(
          `[ALERT_EVAL_WARN] Erro na avaliação periódica de alertas: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private getThresholds() {
    return {
      errorRatePct: Number(
        process.env.ALERT_ERROR_RATE_THRESHOLD_PCT || env.ALERT_ERROR_RATE_THRESHOLD_PCT || 5,
      ),
      latencyP95Ms: Number(
        process.env.ALERT_LATENCY_P95_THRESHOLD_MS || env.ALERT_LATENCY_P95_THRESHOLD_MS || 1000,
      ),
      queueBacklog: Number(
        process.env.ALERT_QUEUE_BACKLOG_THRESHOLD || env.ALERT_QUEUE_BACKLOG_THRESHOLD || 50,
      ),
      queueMaxWaitMs: Number(
        process.env.ALERT_QUEUE_MAX_WAIT_MS || env.ALERT_QUEUE_MAX_WAIT_MS || 60000,
      ),
      queueFailed: Number(
        process.env.ALERT_QUEUE_FAILED_THRESHOLD || env.ALERT_QUEUE_FAILED_THRESHOLD || 10,
      ),
      memoryRssMb: Number(
        process.env.ALERT_MEMORY_RSS_MB || env.ALERT_MEMORY_RSS_MB || 1024,
      ),
      prismaSlowQueryMs: Number(
        process.env.PRISMA_SLOW_QUERY_MS || env.PRISMA_SLOW_QUERY_MS || 200,
      ),
    };
  }

  /**
   * Avalia degradação de performance (erros, latência, endpoints críticos, Prisma slow queries)
   * e falha de dependências (PostgreSQL, Redis, filas BullMQ, memória RSS)
   */
  async evaluate(dispatchNotifications = false): Promise<AlertsEvaluationReport> {
    const nowIso = new Date().toISOString();
    const thresholds = this.getThresholds();
    const metrics = this.metricsRegistry.getSnapshot();
    const profiling = this.metricsRegistry.getProfilingReport();
    const activeAlerts: SystemAlert[] = [];

    // 1. Taxa de erros HTTP 5xx (mínimo 10 requests para evitar falso positivo)
    if (
      metrics.http.totalRequests >= 10 &&
      metrics.http.errorRatePct >= thresholds.errorRatePct
    ) {
      activeAlerts.push({
        code: 'HIGH_ERROR_RATE',
        severity: metrics.http.errorRatePct >= thresholds.errorRatePct * 2 ? 'critical' : 'warning',
        title: 'Taxa elevada de erros HTTP 5xx',
        message: `Taxa de erro atual de ${metrics.http.errorRatePct}% (${metrics.http.status5xx}/${metrics.http.totalRequests} requests) acima do limite de ${thresholds.errorRatePct}%.`,
        metricValue: metrics.http.errorRatePct,
        threshold: thresholds.errorRatePct,
        triggeredAt: nowIso,
      });
    }

    // 2. Latência HTTP p95 global elevada
    if (
      metrics.http.totalRequests >= 5 &&
      metrics.http.latencyMs.p95 >= thresholds.latencyP95Ms
    ) {
      activeAlerts.push({
        code: 'HIGH_LATENCY_P95',
        severity:
          metrics.http.latencyMs.p95 >= thresholds.latencyP95Ms * 2 ? 'critical' : 'warning',
        title: 'Latência HTTP p95 elevada',
        message: `Latência p95 atual de ${metrics.http.latencyMs.p95}ms (p99: ${metrics.http.latencyMs.p99}ms) acima do limite de ${thresholds.latencyP95Ms}ms.`,
        metricValue: metrics.http.latencyMs.p95,
        threshold: thresholds.latencyP95Ms,
        triggeredAt: nowIso,
      });
    }

    // 3. Degradação em endpoints críticos (pagamentos / matching)
    for (const group of ['payments', 'matching'] as const) {
      const g = profiling.groups[group];
      if (g.samples >= 3 && g.p95TotalMs >= thresholds.latencyP95Ms) {
        activeAlerts.push({
          code: 'CRITICAL_ENDPOINT_DEGRADED',
          severity: g.p95TotalMs >= thresholds.latencyP95Ms * 2 ? 'critical' : 'warning',
          title: `Degradação no endpoint crítico "${group}"`,
          message: `Grupo "${group}" com p95=${g.p95TotalMs}ms (gargalo dominante: ${g.dominantBottleneck}, DB share: ${g.avgDbSharePct}%).`,
          metricValue: g.p95TotalMs,
          threshold: thresholds.latencyP95Ms,
          queueName: group,
          triggeredAt: nowIso,
        });
      }
    }

    // 4. Queries Prisma lentas
    if (metrics.prisma.slowQueries >= 5 && metrics.prisma.latencyMs.p95 >= thresholds.prismaSlowQueryMs) {
      activeAlerts.push({
        code: 'PRISMA_SLOW_QUERIES_HIGH',
        severity: 'warning',
        title: 'Volume elevado de queries Prisma lentas',
        message: `${metrics.prisma.slowQueries} query(s) Prisma excederam ${thresholds.prismaSlowQueryMs}ms (p95 DB: ${metrics.prisma.latencyMs.p95}ms).`,
        metricValue: metrics.prisma.latencyMs.p95,
        threshold: thresholds.prismaSlowQueryMs,
        triggeredAt: nowIso,
      });
    }

    // 5. Memória RSS elevada
    if (metrics.process.rssMb >= thresholds.memoryRssMb) {
      activeAlerts.push({
        code: 'HIGH_MEMORY_USAGE',
        severity: metrics.process.rssMb >= thresholds.memoryRssMb * 1.25 ? 'critical' : 'warning',
        title: 'Consumo elevado de memória RSS',
        message: `Memória RSS atual de ${metrics.process.rssMb} MB excede o limite configurado de ${thresholds.memoryRssMb} MB.`,
        metricValue: metrics.process.rssMb,
        threshold: thresholds.memoryRssMb,
        triggeredAt: nowIso,
      });
    }

    // 6. Falha de dependências: PostgreSQL & Redis
    if (this.prisma && typeof this.prisma.isHealthy === 'function') {
      const dbOk = await this.prisma.isHealthy().catch(() => false);
      if (!dbOk) {
        activeAlerts.push({
          code: 'DATABASE_UNAVAILABLE',
          severity: 'critical',
          title: 'Base de dados PostgreSQL inacessível',
          message: 'A sonda SELECT 1 ao PostgreSQL falhou.',
          metricValue: 0,
          threshold: 1,
          triggeredAt: nowIso,
        });
      }
    }

    if (this.redis && typeof this.redis.isHealthy === 'function') {
      const redisOk = await this.redis.isHealthy().catch(() => false);
      if (!redisOk) {
        activeAlerts.push({
          code: 'REDIS_UNAVAILABLE',
          severity: 'critical',
          title: 'Servidor Redis inacessível',
          message: 'A sonda PING ao Redis falhou (cache, rate-limit distribuído e filas afetados).',
          metricValue: 0,
          threshold: 1,
          triggeredAt: nowIso,
        });
      }
    }

    // 7. Saúde das filas BullMQ (filas atrasadas, backlog alto ou excesso de jobs falhados)
    if (this.queuesService) {
      const queuesHealth = await this.queuesService.getDetailedQueuesHealth();
      if (queuesHealth.status === 'down') {
        activeAlerts.push({
          code: 'QUEUES_UNAVAILABLE',
          severity: 'critical',
          title: 'Sistema de filas BullMQ/Redis indisponível',
          message: 'Não foi possível obter métricas das filas assíncronas BullMQ.',
          metricValue: 0,
          threshold: 1,
          triggeredAt: nowIso,
        });
      } else {
        for (const q of queuesHealth.queues) {
          if (
            q.backlog >= thresholds.queueBacklog ||
            q.oldestWaitingAgeMs >= thresholds.queueMaxWaitMs
          ) {
            activeAlerts.push({
              code: 'QUEUE_DELAYED_BACKLOG',
              severity:
                q.backlog >= thresholds.queueBacklog * 2 ||
                q.oldestWaitingAgeMs >= thresholds.queueMaxWaitMs * 2
                  ? 'critical'
                  : 'warning',
              title: `Fila "${q.name}" atrasada / backlog elevado`,
              message: `Fila "${q.name}" com ${q.backlog} job(s) pendentes/atrasados e espera máxima de ${q.oldestWaitingAgeMs}ms.`,
              metricValue: Math.max(q.backlog, q.oldestWaitingAgeMs),
              threshold:
                q.backlog >= thresholds.queueBacklog
                  ? thresholds.queueBacklog
                  : thresholds.queueMaxWaitMs,
              queueName: q.name,
              triggeredAt: nowIso,
            });
          }

          if (q.failed >= thresholds.queueFailed) {
            activeAlerts.push({
              code: 'QUEUE_HIGH_FAILURES',
              severity: 'warning',
              title: `Fila "${q.name}" com jobs falhados`,
              message: `Fila "${q.name}" acumula ${q.failed} job(s) falhados (limite: ${thresholds.queueFailed}).`,
              metricValue: q.failed,
              threshold: thresholds.queueFailed,
              queueName: q.name,
              triggeredAt: nowIso,
            });
          }
        }
      }
    }

    for (const alert of activeAlerts) {
      this.history.unshift(alert);
      if (this.history.length > MAX_HISTORY) this.history.pop();
    }

    if (dispatchNotifications && activeAlerts.length > 0) {
      await this.dispatchAlertChannels(activeAlerts);
    }

    const status: 'ok' | 'warning' | 'critical' = activeAlerts.some(
      (a) => a.severity === 'critical',
    )
      ? 'critical'
      : activeAlerts.length > 0
        ? 'warning'
        : 'ok';

    return {
      evaluatedAt: nowIso,
      status,
      activeAlerts,
      recentHistory: this.history.slice(0, 30),
      thresholds,
    };
  }

  async evaluateAndNotify(): Promise<AlertsEvaluationReport> {
    return this.evaluate(true);
  }

  private async dispatchAlertChannels(alerts: SystemAlert[]): Promise<void> {
    const now = Date.now();
    const toSend = alerts.filter((alert) => {
      const dedupKey = `${alert.code}:${alert.queueName || 'global'}`;
      const lastSent = this.lastNotifiedAt.get(dedupKey) || 0;
      if (now - lastSent < COOLDOWN_MS) return false;
      this.lastNotifiedAt.set(dedupKey, now);
      return true;
    });

    if (toSend.length === 0) return;

    for (const alert of toSend) {
      const logLine = `[OPS_ALERT][${alert.severity.toUpperCase()}][${alert.code}] ${alert.title} — ${alert.message}`;
      if (alert.severity === 'critical') this.logger.error(logLine);
      else this.logger.warn(logLine);
    }

    const webhookUrl = (process.env.ALERT_WEBHOOK_URL || env.ALERT_WEBHOOK_URL || '').trim();
    if (webhookUrl) {
      await axios
        .post(
          webhookUrl,
          {
            service: env.APP_NAME,
            environment: env.NODE_ENV,
            timestamp: new Date().toISOString(),
            alerts: toSend,
            text: toSend
              .map((a) => `[${a.severity.toUpperCase()}] ${a.title}: ${a.message}`)
              .join('\n'),
          },
          { timeout: 5000 },
        )
        .catch((err) => {
          this.logger.warn(
            `[OPS_ALERT_WEBHOOK_ERROR] Falha ao enviar alerta para webhook: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    }

    const alertEmailTo = (process.env.ALERT_EMAIL_TO || env.ALERT_EMAIL_TO || '').trim();
    if (alertEmailTo && this.emailService) {
      const summaryLines = toSend
        .map((a) => `• [${a.severity.toUpperCase()}] ${a.title}: ${a.message}`)
        .join('\n');

      await this.emailService
        .sendNotificationEmail(
          alertEmailTo,
          `[ALERTA OPS] ${toSend.length} alerta(s) operacional(is) na Autonomous API`,
          summaryLines,
          'Equipa de Operações',
        )
        .catch(() => {});
    }
  }
}

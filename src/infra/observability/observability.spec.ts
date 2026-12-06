import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { HealthIndicatorService } from '@nestjs/terminus';
import { MetricsRegistryService } from './metrics-registry.service.js';
import { BusinessMetricsService } from './business-metrics.service.js';
import { AlertingService } from './alerting.service.js';
import { TracingService } from './tracing.service.js';
import { DependencyHealthIndicators } from './terminus-health.indicators.js';
import {
  recordQueryInCurrentRequest,
  runWithRequestContext,
} from './request-context.storage.js';
import { StructuredJsonLogger } from '../../common/logger/json.logger.js';
import { PaymentsWorker } from '../../modules/worker/payments.worker.js';
import { MatchingWorker } from '../../modules/worker/matching.worker.js';

describe('Infra-estrutura Avançada & Observabilidade (Secção 21)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('MetricsRegistryService (Latência, Erros & Prometheus)', () => {
    it('deve normalizar rotas com UUID/IDs, calcular percentis p50/p95/p99 e exportar formato Prometheus', () => {
      const registry = new MetricsRegistryService();

      expect(
        registry.normalizeRoute(
          'get',
          '/payments/550e8400-e29b-41d4-a716-446655440000?page=1',
        ),
      ).toBe('GET /payments/:uuid');

      for (let i = 1; i <= 20; i++) {
        registry.recordHttpRequest(
          'GET',
          `/providers/${i}`,
          i <= 18 ? 200 : 500,
          i * 25,
        );
      }

      const snap = registry.getSnapshot();
      expect(snap.http.totalRequests).toBe(20);
      expect(snap.http.status2xx).toBe(18);
      expect(snap.http.status5xx).toBe(2);
      expect(snap.http.errorRatePct).toBe(10);
      expect(snap.http.latencyMs.p50).toBe(250);
      expect(snap.http.latencyMs.p95).toBe(475);
      expect(snap.http.latencyMs.max).toBe(500);
      expect(snap.http.slowestRoutes[0].route).toBe('GET /providers/:id');

      const prom = registry.toPrometheusFormat({
        requestsLastHour: 42,
        completionRate24hPct: 91.5,
        availableProviders: 27,
        queues: [
          {
            name: 'payments',
            waiting: 2,
            active: 1,
            completed: 50,
            failed: 0,
            delayed: 1,
            paused: 0,
            backlog: 3,
            oldestWaitingAgeMs: 400,
            delayedAlert: false,
          },
        ],
      });

      expect(prom).toContain('autonomous_http_requests_total{status_class="2xx"} 18');
      expect(prom).toContain('autonomous_http_error_rate_pct 10');
      expect(prom).toContain('autonomous_queue_jobs{queue="payments",state="waiting"} 2');
      expect(prom).toContain('autonomous_business_requests_last_hour 42');
      expect(prom).toContain('autonomous_business_completion_rate_24h_pct 91.5');
    });
  });

  describe('BusinessMetricsService (Pedidos/hora & Taxa de Conclusão)', () => {
    it('deve calcular pedidos/hora, série horária 24h, taxa de conclusão e volume GpayGo em tempo real', async () => {
      const now = Date.now();
      const mockPrisma = {
        request: {
          findMany: vi.fn().mockResolvedValue([
            {
              status: 'completed',
              createdAt: new Date(now - 10 * 60 * 1000),
              acceptedAt: new Date(now - 5 * 60 * 1000),
            },
            {
              status: 'completed',
              createdAt: new Date(now - 30 * 60 * 1000),
              acceptedAt: new Date(now - 20 * 60 * 1000),
            },
            {
              status: 'cancelled',
              createdAt: new Date(now - 3 * 60 * 60 * 1000),
              acceptedAt: null,
            },
            {
              status: 'completed',
              createdAt: new Date(now - 5 * 60 * 60 * 1000),
              acceptedAt: new Date(now - 4.9 * 60 * 60 * 1000),
            },
          ]),
          groupBy: vi
            .fn()
            .mockResolvedValueOnce([
              { status: 'completed', _count: { _all: 9 } },
              { status: 'cancelled', _count: { _all: 1 } },
            ])
            .mockResolvedValueOnce([
              { status: 'completed', _count: { _all: 80 } },
              { status: 'cancelled', _count: { _all: 20 } },
            ])
            .mockResolvedValueOnce([
              { status: 'pending', _count: { _all: 4 } },
              { status: 'accepted', _count: { _all: 7 } },
            ]),
        },
        payment: {
          findMany: vi.fn().mockResolvedValue([
            { status: 'succeeded', amount: 19000 },
            { status: 'succeeded', amount: 11000 },
            { status: 'failed', amount: 5000 },
          ]),
          count: vi.fn().mockResolvedValue(2),
        },
        profile: { count: vi.fn().mockResolvedValue(18) },
        dispute: { count: vi.fn().mockResolvedValue(1) },
      };

      const mockRedis = {
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockResolvedValue('OK'),
      };

      const service = new BusinessMetricsService(mockPrisma as any, mockRedis as any);
      const metrics = await service.getRealtimeMetrics();

      expect(metrics.requestsPerHour.last1h).toBe(2);
      expect(metrics.requestsPerHour.totalLast24h).toBe(4);
      expect(metrics.requestsPerHour.hourlySeries24h).toHaveLength(24);
      expect(metrics.completionRate.last24hPct).toBe(75);
      expect(metrics.completionRate.last7dPct).toBe(90);
      expect(metrics.completionRate.last30dPct).toBe(80);
      expect(metrics.completionRate.cancellationRate24hPct).toBe(25);
      expect(metrics.activePipeline.pending).toBe(4);
      expect(metrics.activePipeline.accepted).toBe(7);
      expect(metrics.payments.gmv24hAoa).toBe(30000);
      expect(metrics.payments.successRate24hPct).toBe(66.67);
      expect(metrics.supplyAndHealth.availableProvidersNow).toBe(18);
      expect(metrics.supplyAndHealth.openDisputesCount).toBe(1);
    });
  });

  describe('AlertingService (Erros, Latência & Filas Atrasadas)', () => {
    it('deve detetar alertas de erro 5xx, latência p95 e filas atrasadas e disparar webhook/email', async () => {
      process.env.ALERT_ERROR_RATE_THRESHOLD_PCT = '5';
      process.env.ALERT_LATENCY_P95_THRESHOLD_MS = '500';
      process.env.ALERT_QUEUE_BACKLOG_THRESHOLD = '20';
      process.env.ALERT_QUEUE_FAILED_THRESHOLD = '5';
      process.env.ALERT_WEBHOOK_URL = 'https://hooks.exemplo.ao/alerts';
      process.env.ALERT_EMAIL_TO = 'ops@autonomous.ao';

      const registry = new MetricsRegistryService();
      for (let i = 0; i < 10; i++) {
        registry.recordHttpRequest('POST', '/payments', i < 2 ? 500 : 200, 900);
      }

      const mockQueuesService = {
        getDetailedQueuesHealth: vi.fn().mockResolvedValue({
          status: 'up',
          hasDelayedQueues: true,
          totals: { waiting: 30, active: 2, failed: 7, delayed: 5, backlog: 35 },
          queues: [
            {
              name: 'matching',
              waiting: 30,
              active: 2,
              completed: 100,
              failed: 7,
              delayed: 5,
              paused: 0,
              backlog: 35,
              oldestWaitingAgeMs: 90000,
              delayedAlert: true,
            },
          ],
        }),
      };

      const mockEmailService = {
        sendNotificationEmail: vi.fn().mockResolvedValue(true),
      };

      const axiosPostSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: { ok: true } });

      const alerting = new AlertingService(
        registry,
        mockQueuesService as any,
        mockEmailService as any,
      );

      const report = await alerting.evaluateAndNotify();

      expect(report.status).toBe('critical');
      const codes = report.activeAlerts.map((a) => a.code);
      expect(codes).toContain('HIGH_ERROR_RATE');
      expect(codes).toContain('HIGH_LATENCY_P95');
      expect(codes).toContain('QUEUE_DELAYED_BACKLOG');
      expect(codes).toContain('QUEUE_HIGH_FAILURES');
      expect(axiosPostSpy).toHaveBeenCalledWith(
        'https://hooks.exemplo.ao/alerts',
        expect.objectContaining({ alerts: expect.any(Array) }),
        expect.any(Object),
      );
      expect(mockEmailService.sendNotificationEmail).toHaveBeenCalledWith(
        'ops@autonomous.ao',
        expect.stringContaining('[ALERTA OPS]'),
        expect.any(String),
        'Equipa de Operações',
      );
    });
  });

  describe('Workers Assíncronos (PaymentsWorker & MatchingWorker)', () => {
    it('PaymentsWorker deve enviar recibos Brevo de cliente e prestador pós-liquidação', async () => {
      const mockEmailService = {
        sendPaymentConfirmedEmail: vi.fn().mockResolvedValue(true),
      };
      const mockAudit = { log: vi.fn().mockResolvedValue(undefined) };

      const worker = new PaymentsWorker(undefined, mockEmailService as any, mockAudit as any);
      const res = await worker.process({
        id: 'job-pay-1',
        data: {
          type: 'payment_post_settlement',
          paymentId: 'pay-1',
          transactionId: 'AUT0N0M0S6772XYZ',
          amount: 19000,
          creditedAmount: 19000,
          clientEmail: 'cli@exemplo.ao',
          clientName: 'Romeu',
          providerEmail: 'prov@exemplo.ao',
          providerName: 'Carlos',
          serviceTitle: 'Canalização',
        },
      } as any);

      expect(res.processed).toBe(true);
      expect(mockEmailService.sendPaymentConfirmedEmail).toHaveBeenCalledTimes(2);
      expect(mockAudit.log).toHaveBeenCalled();
    });

    it('MatchingWorker deve ranquear prestadores mais próximos via Haversine e notificar candidatos', async () => {
      const mockPrisma = {
        request: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'req-1',
            status: 'pending',
            serviceName: 'Eletricista',
            providerId: 'prov-0',
            categoryId: 'cat-1',
          }),
        },
        profile: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: 'prov-far',
              name: 'Distante',
              baseLatitude: -8.95,
              baseLongitude: 13.45,
              reviewsReceived: [{ rating: 5 }],
              user: { id: 'u-far', email: 'far@ao.com', name: 'Distante' },
            },
            {
              id: 'prov-near',
              name: 'Próximo',
              baseLatitude: -8.838,
              baseLongitude: 13.235,
              reviewsReceived: [{ rating: 5 }],
              user: { id: 'u-near', email: 'near@ao.com', name: 'Próximo' },
            },
          ]),
        },
        notification: { create: vi.fn().mockResolvedValue({ id: 'notif-1' }) },
      };

      const mockQueues = { enqueueNotification: vi.fn().mockResolvedValue({ id: 'q-1' }) };
      const mockAudit = { log: vi.fn().mockResolvedValue(undefined) };

      const worker = new MatchingWorker(
        mockPrisma as any,
        mockQueues as any,
        mockAudit as any,
      );

      const res = await worker.process({
        id: 'job-match-1',
        data: {
          type: 'urgent_broadcast',
          requestId: 'req-1',
          latitude: -8.839,
          longitude: 13.234,
          maxDistanceKm: 10,
          attempt: 1,
        },
      } as any);

      expect(res.matched).toBe(true);
      expect(res.candidatesNotified).toBe(1);
      expect(mockPrisma.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ userId: 'u-near' }),
        }),
      );
    });
  });

  describe('Observabilidade NestJS (Secção 23: OTel, Correlação, Prisma, Profiling & Terminus)', () => {
    it('deve correlacionar automaticamente request_id, tenant_id e trace_id nos logs estruturados', () => {
      const stdoutSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);

      const logger = new StructuredJsonLogger('json', 'info');

      runWithRequestContext(
        {
          requestId: 'req-corr-999',
          tenantId: 'tenant-luanda-1',
          traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
          spanId: '00f067aa0ba902b7',
          userId: 'usr-123',
          dbQueryCount: 0,
          dbDurationMs: 0,
          slowQueries: [],
        },
        () => {
          recordQueryInCurrentRequest('SELECT payments', 42);
          logger.log('Pagamento processado no domínio', 'PaymentsService');
        },
      );

      expect(stdoutSpy).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(String(stdoutSpy.mock.calls[0][0]));
      expect(parsed.request_id).toBe('req-corr-999');
      expect(parsed.tenant_id).toBe('tenant-luanda-1');
      expect(parsed.trace_id).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
      expect(parsed.user_id).toBe('usr-123');
      expect(parsed.context).toBe('PaymentsService');
    });

    it('deve executar TracingService.withSpan e instrumentar queries Prisma + profiling de pagamentos/matching', async () => {
      const tracing = new TracingService();
      const result = await tracing.withSpan(
        'payments.generateReference',
        { 'payment.method': 'reference' },
        async () => 'ok-traced',
      );
      expect(result).toBe('ok-traced');

      const registry = new MetricsRegistryService();
      registry.recordPrismaQuery('SELECT payments', 35);
      const slow = registry.recordPrismaQuery('SELECT profiles', 280);
      expect(slow.isSlow).toBe(true);

      expect(registry.classifyCriticalEndpoint('/payments/requests/123/gpay-reference')).toBe(
        'payments',
      );
      expect(registry.classifyCriticalEndpoint('/requests/auto-match')).toBe('matching');

      registry.recordCriticalEndpointProfile({
        group: 'payments',
        route: 'POST /payments',
        statusCode: 201,
        totalMs: 420,
        dbMs: 40,
        dbQueries: 3,
        heapDeltaKb: 120,
        requestId: 'req-pay-1',
        tenantId: 'tenant-1',
        traceId: 'trace-pay-1',
      });

      registry.recordCriticalEndpointProfile({
        group: 'matching',
        route: 'POST /requests/auto-match',
        statusCode: 201,
        totalMs: 300,
        dbMs: 240,
        dbQueries: 8,
        heapDeltaKb: 95,
        requestId: 'req-match-1',
        tenantId: 'tenant-1',
        traceId: 'trace-match-1',
      });

      const profiling = registry.getProfilingReport();
      expect(profiling.groups.payments.dominantBottleneck).toBe('external_io_or_cpu');
      expect(profiling.groups.matching.dominantBottleneck).toBe('database');

      const prom = registry.toPrometheusFormat();
      expect(prom).toContain('autonomous_http_throughput_rps');
      expect(prom).toContain('autonomous_prisma_queries_total 2');
      expect(prom).toContain('autonomous_prisma_slow_queries_total 1');
      expect(prom).toContain('autonomous_profiling_critical_p95_ms{group="payments"} 420');
      expect(prom).toContain('autonomous_profiling_critical_p95_ms{group="matching"} 300');
    });

    it('deve validar health checks detalhados por dependência via @nestjs/terminus e alertas de DB/Redis down', async () => {
      const indicators = new DependencyHealthIndicators(
        new HealthIndicatorService(),
        { pingWithLatency: vi.fn().mockResolvedValue({ healthy: true, latencyMs: 4 }) } as any,
        { pingWithLatency: vi.fn().mockResolvedValue({ healthy: true, latencyMs: 2 }) } as any,
        {
          getDetailedQueuesHealth: vi.fn().mockResolvedValue({
            status: 'up',
            hasDelayedQueues: false,
            totals: { waiting: 0, active: 0, failed: 0, delayed: 0, backlog: 0 },
            queues: [],
          }),
        } as any,
      );

      const dbRes = await indicators.checkDatabase();
      const redisRes = await indicators.checkRedis();
      const queuesRes = await indicators.checkQueues();
      const gwRes = await indicators.checkExternalGateways('external_gateways', false);

      expect(dbRes.database.status).toBe('up');
      expect(redisRes.redis.status).toBe('up');
      expect(queuesRes.queues.status).toBe('up');
      expect(gwRes.external_gateways.status).toBe('up');
      expect((gwRes.external_gateways as any).gateways).toHaveProperty('gpaygo');
      expect((gwRes.external_gateways as any).gateways).toHaveProperty('brevo');
      expect((gwRes.external_gateways as any).gateways).toHaveProperty('cloudinary');
      expect((gwRes.external_gateways as any).gateways).toHaveProperty('ombala_sms');

      // Verifica disparo de alertas de falha de dependência (DB + Redis down)
      const registry = new MetricsRegistryService();
      const alerting = new AlertingService(
        registry,
        undefined,
        undefined,
        { isHealthy: vi.fn().mockResolvedValue(false) } as any,
        { isHealthy: vi.fn().mockResolvedValue(false) } as any,
      );

      const report = await alerting.evaluate(false);
      expect(report.status).toBe('critical');
      expect(report.activeAlerts.map((a) => a.code)).toContain('DATABASE_UNAVAILABLE');
      expect(report.activeAlerts.map((a) => a.code)).toContain('REDIS_UNAVAILABLE');
    });
  });
});

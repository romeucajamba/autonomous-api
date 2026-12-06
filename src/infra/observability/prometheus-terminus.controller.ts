import { Controller, Get, Header, Query } from '@nestjs/common';
import {
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  HealthCheck,
  HealthCheckService,
  MemoryHealthIndicator,
} from '@nestjs/terminus';
import { QueuesService } from '../queues/queues.service.js';
import { MetricsRegistryService } from './metrics-registry.service.js';
import { BusinessMetricsService } from './business-metrics.service.js';
import { DependencyHealthIndicators } from './terminus-health.indicators.js';

@ApiTags('Observabilidade & Infra-estrutura')
@SkipThrottle()
@Controller()
export class PrometheusAndTerminusController {
  constructor(
    private readonly metricsRegistry: MetricsRegistryService,
    private readonly businessMetrics: BusinessMetricsService,
    private readonly queuesService: QueuesService,
    private readonly health: HealthCheckService,
    private readonly memory: MemoryHealthIndicator,
    private readonly dependencyIndicators: DependencyHealthIndicators,
  ) {}

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @ApiOperation({
    summary: 'Endpoint padrão Prometheus (/metrics)',
    description:
      'Exporta métricas de aplicação (latência por rota, taxa de erro, throughput RPS), queries Prisma, profiling de pagamentos/matching, filas BullMQ, runtime Node.js e métricas de negócio no formato Prometheus 0.0.4.',
  })
  @ApiResponse({
    status: 200,
    description: 'Métricas em formato textual Prometheus 0.0.4.',
  })
  async getPrometheusMetrics(): Promise<string> {
    const [queues, business] = await Promise.all([
      this.queuesService.getDetailedQueuesHealth(),
      this.businessMetrics.getRealtimeMetrics(),
    ]);

    return this.metricsRegistry.toPrometheusFormat({
      queues: queues.queues,
      requestsLastHour: business.requestsPerHour.last1h,
      completionRate24hPct: business.completionRate.last24hPct,
      availableProviders: business.supplyAndHealth.availableProvidersNow,
    });
  }

  @Get('health/dependencies')
  @HealthCheck()
  @ApiOperation({
    summary: 'Health check detalhado por dependência (@nestjs/terminus)',
    description:
      'Verifica detalhadamente PostgreSQL, Redis, filas BullMQ, gateways externos (GpayGo, Brevo, Cloudinary, Ombala) e limites de memória Heap/RSS via @nestjs/terminus.',
  })
  @ApiQuery({
    name: 'probeExternal',
    required: false,
    type: Boolean,
    description: 'Quando true, executa sonda HTTP HEAD (timeout 2s) aos gateways externos',
  })
  @ApiResponse({
    status: 200,
    description: 'Todas as dependências estão operacionais (status: ok).',
  })
  @ApiResponse({
    status: 503,
    description: 'Uma ou mais dependências falharam no health check (status: error).',
  })
  checkDependencies(@Query('probeExternal') probeExternal?: string) {
    const shouldProbe = probeExternal === 'true' || probeExternal === '1';

    return this.health.check([
      () => this.dependencyIndicators.checkDatabase('database'),
      () => this.dependencyIndicators.checkRedis('redis'),
      () => this.dependencyIndicators.checkQueues('queues'),
      () => this.dependencyIndicators.checkExternalGateways('external_gateways', shouldProbe),
      () => this.memory.checkHeap('memory_heap', 512 * 1024 * 1024),
      () => this.memory.checkRSS('memory_rss', 1024 * 1024 * 1024),
    ]);
  }
}

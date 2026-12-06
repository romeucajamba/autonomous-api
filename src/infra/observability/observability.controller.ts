import {
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { Role } from '../../generated/prisma/client.js';
import { QueuesService } from '../queues/queues.service.js';
import { MetricsRegistryService } from './metrics-registry.service.js';
import { BusinessMetricsService } from './business-metrics.service.js';
import { AlertingService } from './alerting.service.js';

@ApiTags('Observabilidade & Infra-estrutura')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.SUPER_ADMIN)
@SkipThrottle()
@Controller('observability')
export class ObservabilityController {
  constructor(
    private readonly metricsRegistry: MetricsRegistryService,
    private readonly businessMetrics: BusinessMetricsService,
    private readonly alertingService: AlertingService,
    private readonly queuesService: QueuesService,
  ) {}

  @Get('metrics')
  @ApiOperation({
    summary: 'Métricas técnicas em tempo real (latência, erros HTTP, runtime e filas)',
    description:
      'Retorna snapshot JSON completo de latência HTTP (avg, p50, p95, p99, max), taxa de erros 5xx, rotas mais lentas, memória/event-loop e saúde detalhada das filas BullMQ.',
  })
  @ApiResponse({ status: 200, description: 'Snapshot de métricas técnicas obtido com sucesso.' })
  async getMetrics() {
    const [runtime, queues] = await Promise.all([
      Promise.resolve(this.metricsRegistry.getSnapshot()),
      this.queuesService.getDetailedQueuesHealth(),
    ]);

    return {
      runtime,
      queues,
    };
  }

  @Get('dashboard')
  @ApiOperation({
    summary: 'Dashboard de métricas de aplicação (latência por rota, taxa de erro, throughput e Prisma)',
    description:
      'Consolida throughput (req/s), latência p50/p95/p99 por rota, taxa de erro por rota, queries Prisma lentas, profiling de endpoints críticos e alertas ativos.',
  })
  @ApiResponse({ status: 200, description: 'Dashboard completo de observabilidade devolvido com sucesso.' })
  async getApplicationDashboard() {
    const [runtime, queues, alerts, business] = await Promise.all([
      Promise.resolve(this.metricsRegistry.getSnapshot()),
      this.queuesService.getDetailedQueuesHealth(),
      this.alertingService.evaluate(false),
      this.businessMetrics.getRealtimeMetrics(),
    ]);

    return {
      generatedAt: new Date().toISOString(),
      throughput: runtime.http.throughput,
      errorRatePct: runtime.http.errorRatePct,
      latencyMs: runtime.http.latencyMs,
      routes: runtime.http.allRoutes,
      slowestRoutes: runtime.http.slowestRoutes,
      topErrorRoutes: runtime.http.topErrorRoutes,
      prisma: runtime.prisma,
      process: runtime.process,
      queues,
      alerts: {
        status: alerts.status,
        activeCount: alerts.activeAlerts.length,
        activeAlerts: alerts.activeAlerts,
      },
      businessSummary: {
        requestsLastHour: business.requestsPerHour.last1h,
        completionRate24hPct: business.completionRate.last24hPct,
        gmv24hAoa: business.payments.gmv24hAoa,
        availableProvidersNow: business.supplyAndHealth.availableProvidersNow,
      },
    };
  }

  @Get('profiling')
  @ApiOperation({
    summary: 'Profiling de endpoints críticos (pagamentos, matching e saques/reembolsos)',
    description:
      'Identifica gargalos de latência separando tempo de base de dados (queries Prisma) vs tempo de CPU/gateways externos (GpayGo, Brevo, Cloudinary) com correlação por request_id, tenant_id e trace_id.',
  })
  @ApiResponse({ status: 200, description: 'Relatório de profiling de endpoints críticos devolvido com sucesso.' })
  getCriticalEndpointsProfiling() {
    return this.metricsRegistry.getProfilingReport();
  }

  @Get('metrics/prometheus')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @ApiOperation({
    summary: 'Exportação de métricas em formato Prometheus (OpenMetrics)',
    description:
      'Endpoint compatível com Prometheus / Grafana / Coolify contendo métricas HTTP, processo Node.js, filas BullMQ e indicadores de negócio em tempo real.',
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

  @Get('business-metrics')
  @ApiOperation({
    summary: 'Métricas de negócio em tempo real (pedidos/hora e taxa de conclusão)',
    description:
      'Retorna pedidos na última hora, média e série horária das últimas 24h, taxa de conclusão (24h/7d/30d), taxa de cancelamento, tempo médio de aceitação, volume financeiro GpayGo e prestadores disponíveis agora.',
  })
  @ApiQuery({
    name: 'fresh',
    required: false,
    type: Boolean,
    description: 'Se true, ignora a cache Redis de 15s e consulta diretamente o PostgreSQL',
  })
  @ApiResponse({ status: 200, description: 'Métricas de negócio em tempo real devolvidas com sucesso.' })
  async getBusinessMetrics(@Query('fresh') fresh?: string) {
    return this.businessMetrics.getRealtimeMetrics({
      fresh: fresh === 'true' || fresh === '1',
    });
  }

  @Get('queues')
  @ApiOperation({
    summary: 'Estado detalhado das filas assíncronas (notificações, pagamentos, matching e reconciliação)',
    description:
      'Inspeciona todas as filas BullMQ com contagens por estado, backlog acumulado, idade do job mais antigo em espera e deteção automática de atraso.',
  })
  @ApiResponse({ status: 200, description: 'Estado das filas assíncronas devolvido com sucesso.' })
  async getQueuesHealth() {
    return this.queuesService.getDetailedQueuesHealth();
  }

  @Post('queues/:queueName/retry-failed')
  @ApiOperation({
    summary: 'Reenfileirar jobs falhados numa fila BullMQ',
    description:
      'Reenfileira até 200 jobs em estado failed de uma fila específica (notifications, payments, matching ou payment-reconciliation).',
  })
  @ApiParam({
    name: 'queueName',
    enum: ['notifications', 'payments', 'matching', 'payment-reconciliation'],
    description: 'Nome da fila BullMQ',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Número máximo de jobs a reenfileirar (padrão: 50, máx: 200)',
  })
  @ApiResponse({ status: 201, description: 'Jobs falhados reenfileirados com sucesso.' })
  @ApiResponse({ status: 400, description: 'Nome de fila inválido.' })
  async retryFailedJobs(
    @Param('queueName') queueName: string,
    @Query('limit') limit?: string,
  ) {
    const result = await this.queuesService.retryFailedJobs(
      queueName,
      limit ? Number(limit) : 50,
    );
    return {
      message: `${result.retried} job(s) falhado(s) reenfileirado(s) na fila "${result.queue}".`,
      ...result,
    };
  }

  @Get('alerts')
  @ApiOperation({
    summary: 'Consultar alertas operacionais ativos e histórico recente',
    description:
      'Avalia limiares de taxa de erro 5xx, latência p95, filas atrasadas/falhadas e consumo de memória RSS.',
  })
  @ApiResponse({ status: 200, description: 'Relatório atual de alertas operacionais.' })
  async getAlerts() {
    return this.alertingService.evaluate(false);
  }

  @Post('alerts/evaluate')
  @ApiOperation({
    summary: 'Forçar avaliação imediata e disparo de alertas configurados (Webhook / Brevo)',
    description:
      'Executa imediatamente a verificação de limiares e envia notificações para ALERT_WEBHOOK_URL e ALERT_EMAIL_TO se houver alertas ativos.',
  })
  @ApiResponse({ status: 201, description: 'Avaliação e disparo de alertas concluídos.' })
  async evaluateAndNotifyAlerts() {
    return this.alertingService.evaluateAndNotify();
  }
}

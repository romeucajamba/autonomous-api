import { Global, Module, OnModuleInit, Optional } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { PrismaService } from '../prisma/prisma.service.js';
import { MetricsRegistryService } from './metrics-registry.service.js';
import { BusinessMetricsService } from './business-metrics.service.js';
import { AlertingService } from './alerting.service.js';
import { TracingService } from './tracing.service.js';
import { DependencyHealthIndicators } from './terminus-health.indicators.js';
import { ObservabilityController } from './observability.controller.js';
import { PrometheusAndTerminusController } from './prometheus-terminus.controller.js';

@Global()
@Module({
  imports: [TerminusModule],
  controllers: [ObservabilityController, PrometheusAndTerminusController],
  providers: [
    MetricsRegistryService,
    BusinessMetricsService,
    AlertingService,
    TracingService,
    DependencyHealthIndicators,
  ],
  exports: [
    MetricsRegistryService,
    BusinessMetricsService,
    AlertingService,
    TracingService,
    DependencyHealthIndicators,
  ],
})
export class ObservabilityModule implements OnModuleInit {
  constructor(
    private readonly metricsRegistry: MetricsRegistryService,
    @Optional() private readonly prismaService?: PrismaService,
  ) {}

  onModuleInit(): void {
    // Liga automaticamente a instrumentação de queries Prisma ao MetricsRegistryService
    this.prismaService?.setQueryObserver(({ target, durationMs }) => {
      this.metricsRegistry.recordPrismaQuery(target, durationMs);
    });
  }
}

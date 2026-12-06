import crypto from 'node:crypto';
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  Optional,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { SpanStatusCode } from '@opentelemetry/api';
import type { Request, Response } from 'express';
import type { JwtPayload } from '../types/jwt-payload.type.js';
import { MetricsRegistryService } from '../../infra/observability/metrics-registry.service.js';
import { TracingService } from '../../infra/observability/tracing.service.js';
import {
  resolveTenantIdFromRequest,
  runWithRequestContext,
  updateRequestContext,
  type RequestCorrelationContext,
} from '../../infra/observability/request-context.storage.js';

export type RequestWithContext = Request & {
  requestId?: string;
  tenantId?: string;
  traceId?: string;
  user?: JwtPayload & { tenantId?: string };
};

@Injectable()
export class HttpLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  constructor(
    @Optional() private readonly metricsRegistry?: MetricsRegistryService,
    @Optional() private readonly tracingService?: TracingService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const ctx = context.switchToHttp();
    const req = ctx.getRequest<RequestWithContext>();
    const res = ctx.getResponse<Response>();

    const incomingId = req.headers['x-request-id'];
    const requestId =
      typeof incomingId === 'string' && incomingId.trim().length > 0
        ? incomingId.trim()
        : crypto.randomUUID();
    const tenantId = resolveTenantIdFromRequest(req);

    const { method, originalUrl } = req;
    const normalizedRoute = this.metricsRegistry
      ? this.metricsRegistry.normalizeRoute(method, originalUrl)
      : `${method.toUpperCase()} ${(originalUrl || '/').split('?')[0]}`;

    const startedSpan = this.tracingService?.startHttpSpan(`HTTP ${normalizedRoute}`, {
      'http.method': method,
      'http.target': originalUrl,
      'http.route': normalizedRoute,
      'autonomous.request_id': requestId,
      'autonomous.tenant_id': tenantId,
    });

    const traceId = startedSpan?.traceId || crypto.randomBytes(16).toString('hex');
    const spanId = startedSpan?.spanId || crypto.randomBytes(8).toString('hex');

    req.requestId = requestId;
    req.tenantId = tenantId;
    req.traceId = traceId;

    res.setHeader('X-Request-Id', requestId);
    res.setHeader('X-Tenant-Id', tenantId);
    res.setHeader('X-Trace-Id', traceId);

    const ip =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
        : undefined) ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown';
    const userAgent = req.headers['user-agent'] || 'unknown';
    const startTime = performance.now();
    const heapBefore = process.memoryUsage().heapUsed;

    const correlationContext: RequestCorrelationContext = {
      requestId,
      tenantId,
      userId: req.user?.sub || null,
      userRole: req.user?.role || null,
      traceId,
      spanId,
      method,
      route: normalizedRoute,
      dbQueryCount: 0,
      dbDurationMs: 0,
      slowQueries: [],
    };

    const finalizeObservation = (statusCode: number, err?: { name?: string; message?: string }) => {
      const durationMs = Number((performance.now() - startTime).toFixed(2));
      const heapDeltaKb = (process.memoryUsage().heapUsed - heapBefore) / 1024;
      const finalTenantId = resolveTenantIdFromRequest(req);

      updateRequestContext({
        tenantId: finalTenantId,
        userId: req.user?.sub || null,
        userRole: req.user?.role || null,
      });

      if (!res.headersSent) {
        res.setHeader(
          'Server-Timing',
          `total;dur=${durationMs}, db;dur=${Number(correlationContext.dbDurationMs.toFixed(2))};desc="queries=${correlationContext.dbQueryCount}"`,
        );
      }

      this.metricsRegistry?.recordHttpRequest(method, originalUrl, statusCode, durationMs);

      const criticalGroup = this.metricsRegistry?.classifyCriticalEndpoint(originalUrl);
      if (criticalGroup && this.metricsRegistry) {
        this.metricsRegistry.recordCriticalEndpointProfile({
          group: criticalGroup,
          route: normalizedRoute,
          statusCode,
          totalMs: durationMs,
          dbMs: correlationContext.dbDurationMs,
          dbQueries: correlationContext.dbQueryCount,
          heapDeltaKb,
          requestId,
          tenantId: finalTenantId,
          traceId,
        });
      }

      if (startedSpan?.span) {
        startedSpan.span.setAttributes({
          'http.status_code': statusCode,
          'autonomous.tenant_id': finalTenantId,
          'enduser.id': req.user?.sub || 'anonymous',
          'db.query_count': correlationContext.dbQueryCount,
          'db.duration_ms': Number(correlationContext.dbDurationMs.toFixed(2)),
        });
        if (err || statusCode >= 500) {
          startedSpan.span.setStatus({
            code: SpanStatusCode.ERROR,
            message: err?.message || `HTTP ${statusCode}`,
          });
        } else {
          startedSpan.span.setStatus({ code: SpanStatusCode.OK });
        }
        startedSpan.span.end();
      }

      return { durationMs, finalTenantId };
    };

    return new Observable((subscriber) => {
      return runWithRequestContext(correlationContext, () =>
        next
          .handle()
          .pipe(
            tap({
              next: () => {
                const statusCode = res.statusCode;
                const { durationMs, finalTenantId } = finalizeObservation(statusCode);
                this.logger.log({
                  message: `${method} ${originalUrl} ${statusCode}`,
                  request_id: requestId,
                  tenant_id: finalTenantId,
                  trace_id: traceId,
                  method,
                  path: originalUrl,
                  route: normalizedRoute,
                  statusCode,
                  durationMs,
                  dbQueries: correlationContext.dbQueryCount,
                  dbDurationMs: Number(correlationContext.dbDurationMs.toFixed(2)),
                  ip,
                  userId: req.user?.sub || null,
                  userRole: req.user?.role || null,
                  userAgent,
                });
              },
              error: (err: { status?: number; name?: string; message?: string }) => {
                const statusCode = err?.status || res.statusCode || 500;
                const { durationMs, finalTenantId } = finalizeObservation(statusCode, err);
                this.logger.warn({
                  message: `${method} ${originalUrl} ${statusCode} (${err?.name || 'Error'})`,
                  request_id: requestId,
                  tenant_id: finalTenantId,
                  trace_id: traceId,
                  method,
                  path: originalUrl,
                  route: normalizedRoute,
                  statusCode,
                  durationMs,
                  dbQueries: correlationContext.dbQueryCount,
                  dbDurationMs: Number(correlationContext.dbDurationMs.toFixed(2)),
                  ip,
                  userId: req.user?.sub || null,
                  userRole: req.user?.role || null,
                  errorName: err?.name || 'Error',
                });
              },
            }),
          )
          .subscribe(subscriber),
      );
    });
  }
}

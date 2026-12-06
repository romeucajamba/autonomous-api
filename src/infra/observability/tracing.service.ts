import { Injectable } from '@nestjs/common';
import {
  context as otelContext,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
  type Tracer,
} from '@opentelemetry/api';
import { env } from '../../config/env.config.js';
import {
  getRequestContext,
  updateRequestContext,
} from './request-context.storage.js';

export interface ActiveTraceIds {
  traceId: string | null;
  spanId: string | null;
}

@Injectable()
export class TracingService {
  private readonly tracer: Tracer;

  constructor() {
    this.tracer = trace.getTracer(
      env.OTEL_SERVICE_NAME || env.APP_NAME || 'autonomous-api',
      '1.0.0',
    );
  }

  /**
   * Obtém traceId e spanId ativos no contexto OpenTelemetry (ou no AsyncLocalStorage da requisição)
   */
  getActiveTraceIds(): ActiveTraceIds {
    const activeSpan = trace.getSpan(otelContext.active());
    const spanCtx = activeSpan?.spanContext();
    if (spanCtx?.traceId && spanCtx.traceId !== '00000000000000000000000000000000') {
      return {
        traceId: spanCtx.traceId,
        spanId: spanCtx.spanId,
      };
    }

    const reqCtx = getRequestContext();
    return {
      traceId: reqCtx?.traceId || null,
      spanId: reqCtx?.spanId || null,
    };
  }

  /**
   * Executa uma função síncrona ou assíncrona dentro de um span OpenTelemetry filho,
   * herdando automaticamente request_id e tenant_id do contexto da requisição.
   */
  async withSpan<T>(
    spanName: string,
    attributes: Attributes,
    fn: (span: Span) => Promise<T> | T,
    kind: SpanKind = SpanKind.INTERNAL,
  ): Promise<T> {
    const reqCtx = getRequestContext();
    const mergedAttributes: Attributes = {
      ...(reqCtx?.requestId ? { 'autonomous.request_id': reqCtx.requestId } : {}),
      ...(reqCtx?.tenantId ? { 'autonomous.tenant_id': reqCtx.tenantId } : {}),
      ...(reqCtx?.userId ? { 'enduser.id': reqCtx.userId } : {}),
      ...attributes,
    };

    return this.tracer.startActiveSpan(
      spanName,
      { kind, attributes: mergedAttributes },
      async (span) => {
        const spanCtx = span.spanContext();
        const prevSpanId = reqCtx?.spanId;
        if (reqCtx && spanCtx.traceId && spanCtx.traceId !== '00000000000000000000000000000000') {
          updateRequestContext({
            traceId: spanCtx.traceId,
            spanId: spanCtx.spanId,
          });
        }

        try {
          const result = await fn(span);
          span.setStatus({ code: SpanStatusCode.OK });
          return result;
        } catch (err) {
          if (err instanceof Error) {
            span.recordException(err);
            span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
          } else {
            span.setStatus({ code: SpanStatusCode.ERROR, message: String(err) });
          }
          throw err;
        } finally {
          if (reqCtx && prevSpanId !== undefined) {
            updateRequestContext({ spanId: prevSpanId });
          }
          span.end();
        }
      },
    );
  }

  /**
   * Inicia um span HTTP raiz para instrumentação automática de rotas no HttpLoggingInterceptor
   */
  startHttpSpan(
    spanName: string,
    attributes: Attributes,
  ): { span: Span; traceId: string | null; spanId: string | null } {
    const span = this.tracer.startSpan(spanName, {
      kind: SpanKind.SERVER,
      attributes,
    });
    const spanCtx = span.spanContext();
    const hasValidTrace =
      Boolean(spanCtx.traceId) &&
      spanCtx.traceId !== '00000000000000000000000000000000';

    return {
      span,
      traceId: hasValidTrace ? spanCtx.traceId : null,
      spanId: hasValidTrace ? spanCtx.spanId : null,
    };
  }
}

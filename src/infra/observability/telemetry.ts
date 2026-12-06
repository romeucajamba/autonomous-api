import { NodeSDK } from '@opentelemetry/sdk-node';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { env } from '../../config/env.config.js';

let otelSdk: NodeSDK | null = null;

function resolveValidOtlpUrl(raw?: string): string {
  const cleaned = (raw || '')
    .trim()
    .replace(/^['"]+/, '')
    .replace(/['"]+$/, '')
    .trim();

  if (!cleaned) return '';

  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Inicializa o SDK OpenTelemetry para tracing distribuído (OTLP HTTP quando OTEL_EXPORTER_OTLP_ENDPOINT
 * estiver configurado com URL http(s) válida, ou provider in-process para gerar trace_id/span_id nos logs).
 */
export function initOpenTelemetry(): NodeSDK | null {
  if (otelSdk) return otelSdk;

  const nodeEnv = process.env.NODE_ENV || env.NODE_ENV;
  const enabled =
    process.env.OTEL_ENABLED !== undefined
      ? !['false', '0', 'off'].includes(
          process.env.OTEL_ENABLED.trim().replace(/^['"]+|['"]+$/g, '').toLowerCase(),
        )
      : env.OTEL_ENABLED;

  if (!enabled || nodeEnv === 'test') {
    return null;
  }

  const serviceName = (
    process.env.OTEL_SERVICE_NAME ||
    env.OTEL_SERVICE_NAME ||
    env.APP_NAME ||
    'autonomous-api'
  )
    .trim()
    .replace(/^['"]+|['"]+$/g, '');

  const rawOtlpEndpoint =
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT ||
    env.OTEL_EXPORTER_OTLP_ENDPOINT ||
    '';
  const otlpEndpoint = resolveValidOtlpUrl(rawOtlpEndpoint);

  // Evita que o SDK interno do OpenTelemetry leia `""` ou URL inválida directamente de process.env
  if (!otlpEndpoint && process.env.OTEL_EXPORTER_OTLP_ENDPOINT !== undefined) {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  }

  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: serviceName || 'autonomous-api',
    [ATTR_SERVICE_VERSION]: '1.0.0',
    'deployment.environment': nodeEnv,
  });

  let traceExporter: OTLPTraceExporter | undefined;
  if (otlpEndpoint) {
    try {
      traceExporter = new OTLPTraceExporter({
        url: otlpEndpoint,
      });
    } catch {
      traceExporter = undefined;
    }
  }

  otelSdk = new NodeSDK({
    resource,
    ...(traceExporter ? { traceExporter } : {}),
  });

  otelSdk.start();
  return otelSdk;
}

/**
 * Encerra o SDK OpenTelemetry drenando spans pendentes durante shutdown gracioso
 */
export async function shutdownOpenTelemetry(): Promise<void> {
  if (!otelSdk) return;
  const instance = otelSdk;
  otelSdk = null;
  await instance.shutdown().catch(() => {});
}

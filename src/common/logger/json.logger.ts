import { LoggerService, LogLevel } from '@nestjs/common';
import { env } from '../../config/env.config.js';
import { getRequestContext } from '../../infra/observability/request-context.storage.js';

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'newpassword',
  'currentpassword',
  'authorization',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
  'apikey',
  'ombala_api_token',
  'jwt_secret',
]);

const LEVEL_PRIORITY: Record<string, number> = {
  debug: 10,
  verbose: 10,
  info: 20,
  log: 20,
  warn: 30,
  error: 40,
  fatal: 50,
};

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sanitized: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        sanitized[k] = '[REDACTED]';
      } else {
        sanitized[k] = sanitizeValue(v, depth + 1);
      }
    }
    return sanitized;
  }
  return value;
}

/**
 * Logger estruturado em formato JSON (para staging/produção) ou formatado legível (dev),
 * com suporte a metadados, requestId, níveis configuráveis e redação de dados sensíveis.
 */
export class StructuredJsonLogger implements LoggerService {
  private readonly minPriority: number;
  private readonly jsonMode: boolean;

  constructor(
    logFormat: 'json' | 'pretty' = env.LOG_FORMAT,
    logLevel: string = env.LOG_LEVEL,
  ) {
    this.jsonMode = logFormat === 'json';
    this.minPriority = LEVEL_PRIORITY[logLevel] ?? LEVEL_PRIORITY.info;
  }

  log(message: unknown, ...optionalParams: unknown[]) {
    this.write('info', message, optionalParams);
  }

  error(message: unknown, ...optionalParams: unknown[]) {
    this.write('error', message, optionalParams);
  }

  warn(message: unknown, ...optionalParams: unknown[]) {
    this.write('warn', message, optionalParams);
  }

  debug(message: unknown, ...optionalParams: unknown[]) {
    this.write('debug', message, optionalParams);
  }

  verbose(message: unknown, ...optionalParams: unknown[]) {
    this.write('debug', message, optionalParams);
  }

  fatal(message: unknown, ...optionalParams: unknown[]) {
    this.write('fatal', message, optionalParams);
  }

  setLogLevels(_levels: LogLevel[]) {
    // Controlado via LOG_LEVEL no env.config.ts
  }

  private write(level: string, message: unknown, optionalParams: unknown[]) {
    const priority = LEVEL_PRIORITY[level] ?? 20;
    if (priority < this.minPriority) return;

    let context: string | undefined;
    let trace: string | undefined;
    const extraMeta: Record<string, unknown> = {};

    if (optionalParams.length > 0) {
      const last = optionalParams[optionalParams.length - 1];
      if (typeof last === 'string' && !last.includes('\n')) {
        context = last;
      }

      for (const param of optionalParams) {
        if (param === context) continue;
        if (typeof param === 'string' && param.includes('\n')) {
          trace = param;
        } else if (param instanceof Error) {
          trace = param.stack;
          extraMeta.errorName = param.name;
          extraMeta.errorMessage = param.message;
        } else if (typeof param === 'object' && param !== null) {
          Object.assign(extraMeta, sanitizeValue(param) as Record<string, unknown>);
        }
      }
    }

    let normalizedMessage: unknown;
    if (message instanceof Error) {
      normalizedMessage = message.message;
      if (!trace && message.stack) {
        trace = message.stack;
      }
      extraMeta.errorName = extraMeta.errorName || message.name;
    } else if (typeof message === 'object' && message !== null) {
      normalizedMessage = sanitizeValue(message);
    } else {
      normalizedMessage = String(message);
    }

    const reqCtx = getRequestContext();
    const correlationFields: Record<string, unknown> = reqCtx
      ? {
          request_id: reqCtx.requestId,
          tenant_id: reqCtx.tenantId,
          ...(reqCtx.traceId ? { trace_id: reqCtx.traceId } : {}),
          ...(reqCtx.spanId ? { span_id: reqCtx.spanId } : {}),
          ...(reqCtx.userId ? { user_id: reqCtx.userId } : {}),
        }
      : {};

    const entry: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      service: env.APP_NAME,
      environment: env.NODE_ENV,
      ...correlationFields,
      ...(typeof normalizedMessage === 'object' && normalizedMessage !== null
        ? (normalizedMessage as Record<string, unknown>)
        : { message: normalizedMessage }),
      ...extraMeta,
      ...(context ? { context } : {}),
      ...(trace ? { stack: trace } : {}),
    };

    const output = this.jsonMode
      ? JSON.stringify(entry)
      : this.formatPretty(entry);

    if (level === 'error' || level === 'fatal') {
      process.stderr.write(`${output}\n`);
    } else {
      process.stdout.write(`${output}\n`);
    }
  }

  private formatPretty(entry: Record<string, unknown>): string {
    const { timestamp, level, context, message, stack, ...rest } = entry;
    const ctxText =
      typeof context === 'string'
        ? context
        : context !== undefined
          ? JSON.stringify(context)
          : '';
    const ctxLabel = ctxText ? `[${ctxText}] ` : '';
    const msgText =
      message !== undefined
        ? typeof message === 'string'
          ? message
          : JSON.stringify(message)
        : JSON.stringify(rest);
    const metaKeys = Object.keys(rest).filter(
      (k) => k !== 'service' && k !== 'environment',
    );
    const metaSuffix =
      message !== undefined && metaKeys.length > 0
        ? ` ${JSON.stringify(
            Object.fromEntries(metaKeys.map((k) => [k, rest[k]])),
          )}`
        : '';
    const stackSuffix =
      typeof stack === 'string' && stack ? `\n${stack}` : '';
    return `${String(timestamp)} ${String(level).toUpperCase().padEnd(5)} ${ctxLabel}${msgText}${metaSuffix}${stackSuffix}`;
  }
}

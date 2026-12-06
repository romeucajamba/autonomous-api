import { Logger, type ValidationPipeOptions } from '@nestjs/common';
import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface.js';
import type { HelmetOptions } from 'helmet';
import { env } from './env.config.js';

const securityLogger = new Logger('ApiSecurityConfig');

/**
 * Configuração oficial de Helmet (CSP, HSTS, X-Frame-Options, Referrer-Policy, CORP, NoSniff)
 */
export function buildHelmetOptions(options?: {
  isProduction?: boolean;
  swaggerEnabled?: boolean;
}): HelmetOptions {
  const isProduction = options?.isProduction ?? env.IS_PRODUCTION;
  const swaggerEnabled = options?.swaggerEnabled ?? env.SWAGGER_ENABLED;

  return {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        fontSrc: ["'self'", 'https:', 'data:'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", 'data:', 'https://res.cloudinary.com'],
        objectSrc: ["'none'"],
        scriptSrc: swaggerEnabled ? ["'self'", "'unsafe-inline'"] : ["'self'"],
        styleSrc: swaggerEnabled ? ["'self'", "'unsafe-inline'"] : ["'self'"],
        ...(isProduction ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    hsts: isProduction
      ? {
          maxAge: 31_536_000,
          includeSubDomains: true,
          preload: true,
        }
      : false,
    frameguard: { action: 'deny' },
    noSniff: true,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    xssFilter: false,
    hidePoweredBy: true,
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-site' },
  };
}

/**
 * Avalia se uma origem HTTP está autorizada pela allowlist de CORS
 */
export function isOriginAllowed(
  requestOrigin: string | undefined,
  configuredOrigins: string[],
  allowAllOrigins: boolean,
): boolean {
  // Pedidos server-to-server / curl / mobile nativos sem header Origin
  if (!requestOrigin) return true;
  if (allowAllOrigins) return true;

  // Aplicações móveis híbridas (Capacitor / Ionic / Android Emulator)
  if (
    requestOrigin.startsWith('capacitor://') ||
    requestOrigin.startsWith('ionic://') ||
    requestOrigin === 'http://localhost' ||
    requestOrigin.includes('10.0.2.2')
  ) {
    return true;
  }

  return configuredOrigins.some((allowed) => {
    if (allowed === requestOrigin) return true;
    if (allowed.startsWith('*.')) {
      const domain = allowed.slice(2).toLowerCase();
      try {
        const host = new URL(requestOrigin).hostname.toLowerCase();
        return host === domain || host.endsWith(`.${domain}`);
      } catch {
        return false;
      }
    }
    return false;
  });
}

/**
 * Configuração de CORS restrito a domínios/origens autorizadas
 */
export function buildCorsOptions(options?: {
  corsOrigin?: string;
  corsAllowAll?: boolean;
  nodeEnv?: string;
}): CorsOptions {
  const rawOrigins = options?.corsOrigin ?? env.CORS_ORIGIN ?? '';
  const nodeEnv = options?.nodeEnv ?? env.NODE_ENV;
  const configuredOrigins = rawOrigins
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  const allowAllOrigins =
    options?.corsAllowAll !== undefined
      ? options.corsAllowAll
      : env.CORS_ALLOW_ALL || (nodeEnv === 'development' && configuredOrigins.includes('*'));

  return {
    origin: (
      requestOrigin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (isOriginAllowed(requestOrigin, configuredOrigins, allowAllOrigins)) {
        return callback(null, true);
      }

      securityLogger.warn(
        `[CORS_BLOCKED] Pedido rejeitado para origem não autorizada: ${requestOrigin}`,
      );
      return callback(
        new Error(`Origem não permitida pela política de CORS: ${requestOrigin}`),
        false,
      );
    },
    credentials: true,
    preflightContinue: false,
    optionsSuccessStatus: 204,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'Origin',
      'X-Requested-With',
      'X-Request-Id',
      'Idempotency-Key',
      'idempotency-key',
      'X-Tenant-Id',
      'X-Trace-Id',
      'traceparent',
      'X-API-Access-Token',
      'x-api-access-token',
      'X-Client-Type',
      'x-client-type',
      'X-Partner-Key',
      'x-partner-key',
      'X-Api-Key',
      'x-api-key',
      'X-Device-Fingerprint',
      'x-device-fingerprint',
      'X-Refresh-Token',
      'x-refresh-token',
      'X-Gpay-Signature',
      'X-Webhook-Signature',
      'X-Webhook-Timestamp',
      'webhook-secret-key',
      'Webhook-Secret-Key',
      'gpay-x-api',
    ],
    exposedHeaders: [
      'Authorization',
      'X-Request-Id',
      'Idempotency-Key',
      'idempotency-key',
      'X-Tenant-Id',
      'X-Trace-Id',
      'Server-Timing',
      'Retry-After',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
      'X-RateLimit-Tier',
      'X-RateLimit-Scope',
      'X-Device-Fingerprint',
      'x-device-fingerprint',
      'X-Refresh-Token',
      'x-refresh-token',
    ],
  };
}

/**
 * Configuração estrita do ValidationPipe contra Mass Assignment e tipos inesperados
 */
export function buildValidationPipeOptions(): ValidationPipeOptions {
  return {
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    transform: true,
    validationError: {
      target: false,
      value: false,
    },
  };
}

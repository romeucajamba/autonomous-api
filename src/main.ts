import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import {
  Logger,
  ValidationPipe,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import compression from 'compression';
import helmet from 'helmet';
import type { Request, Response, NextFunction } from 'express';
import { AppModule, ObserveInstrument } from './bootstrap/app.module.js';
import { GlobalExceptionFilter } from './common/filters/global-exception.js';
import { InputSanitizationPipe } from './common/pipes/input-sanitization.pipe.js';
import { StructuredJsonLogger } from './common/logger/json.logger.js';
import { setupSwagger } from './config/swagger.config.js';
import {
  buildCorsOptions,
  buildHelmetOptions,
  buildValidationPipeOptions,
} from './config/security.config.js';
import { env } from './config/env.config.js';
import {
  initOpenTelemetry,
  shutdownOpenTelemetry,
} from './infra/observability/telemetry.js';

async function bootstrap() {
  initOpenTelemetry();
  const structuredLogger = new StructuredJsonLogger(env.LOG_FORMAT, env.LOG_LEVEL);
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    instrument: ObserveInstrument,
    logger: structuredLogger,
    // Preserva rawBody para verificação criptográfica HMAC-SHA256 de webhooks
    rawBody: true,
  });

  // Confiança em Reverse Proxy (Nginx / Coolify) para leitura correta de req.ip no Rate Limiting e Auditoria
  if (env.TRUST_PROXY) {
    app.set('trust proxy', 1);
  }

  // Limite estrito de tamanho máximo de payloads JSON/URL-encoded (previne payloads excessivos / DoS -> HTTP 413)
  app.useBodyParser('json', { limit: env.JSON_BODY_LIMIT });
  app.useBodyParser('urlencoded', {
    limit: env.URLENCODED_BODY_LIMIT,
    extended: true,
    parameterLimit: 100,
  });

  // Cabeçalhos de Segurança HTTP via Helmet (CSP, HSTS, X-Frame-Options, NoSniff, CORP, Referrer-Policy)
  app.disable('x-powered-by');
  app.use(helmet(buildHelmetOptions()));
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  // Compressão HTTP Gzip para respostas JSON
  app.use(compression());

  // Servir ficheiros estáticos enviados (fallback local)
  app.useStaticAssets(path.resolve(process.cwd(), env.UPLOADS_DIR || 'uploads'), {
    prefix: '/uploads/',
  });

  // Versionamento URI da API (/v1, /v2) mantendo retrocompatibilidade (VERSION_NEUTRAL)
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: ['1', VERSION_NEUTRAL],
  });

  // Enable graceful shutdown hooks (SIGTERM/SIGINT) for clean Prisma, Redis, BullMQ & OTel teardown
  app.enableShutdownHooks();

  // Global Exception Filter (oculta stack traces e detalhes internos em produção)
  app.useGlobalFilters(new GlobalExceptionFilter());

  // Sanitização global de inputs (XSS / null-bytes / prototype pollution) + Validação estrita anti-Mass Assignment
  app.useGlobalPipes(
    new InputSanitizationPipe(),
    new ValidationPipe(buildValidationPipeOptions()),
  );

  // CORS restrito a domínios/origens autorizadas
  app.enableCors(buildCorsOptions());

  // Swagger Documentation Setup
  if (env.SWAGGER_ENABLED) {
    setupSwagger(app);
  }

  const port = env.PORT;
  const host = '0.0.0.0';

  await app.listen(port, host);
  logger.log(
    `Autonomous API is running on http://${host}:${port} (Ambiente: ${env.NODE_ENV}, Versioning: /v1 & /v2, Helmet: ENABLED, CORS: ${env.CORS_ALLOW_ALL ? 'OPEN (*)' : env.CORS_ORIGIN}, ApiAccessGuard: ${env.API_ACCESS_GUARD_ENABLED && env.API_ACCESS_TOKEN ? 'ENABLED' : 'DISABLED'})`,
  );
  if (env.SWAGGER_ENABLED) {
    logger.log(
      `Swagger documentation available on http://${host}:${port}/${env.SWAGGER_PATH}`,
    );
  } else {
    logger.log(
      'Swagger documentation is disabled in this environment for security.',
    );
  }

  process.once('SIGTERM', () => {
    void shutdownOpenTelemetry();
  });
  process.once('SIGINT', () => {
    void shutdownOpenTelemetry();
  });
}

await bootstrap();

import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import compression from 'compression';
import type { Request, Response, NextFunction } from 'express';
import { AppModule, ObserveInstrument } from './bootstrap/app.module.js';
import { GlobalExceptionFilter } from './common/filters/global-exception.js';
import { HttpLoggingInterceptor } from './common/interceptors/logging.interceptor.js';
import { StructuredJsonLogger } from './common/logger/json.logger.js';
import { setupSwagger } from './config/swagger.config.js';
import { env } from './config/env.config.js';

async function bootstrap() {
  const structuredLogger = new StructuredJsonLogger(env.LOG_FORMAT, env.LOG_LEVEL);
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    instrument: ObserveInstrument,
    logger: structuredLogger,
  });

  // Confiança em Reverse Proxy (Nginx / Coolify) para leitura correta de req.ip no Rate Limiting e Auditoria
  if (env.TRUST_PROXY) {
    app.set('trust proxy', 1);
  }

  // Ocultar assinatura Express e aplicar cabeçalhos HTTP de segurança (equivalente Helmet)
  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection', '0');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (env.IS_PRODUCTION) {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains',
      );
    }
    next();
  });

  // Compressão HTTP Gzip para respostas JSON
  app.use(compression());

  // Servir ficheiros estáticos enviados (avatares, portfólio, catálogo)
  app.useStaticAssets(path.resolve(process.cwd(), env.UPLOADS_DIR || 'uploads'), {
    prefix: '/uploads/',
  });

  // Enable graceful shutdown hooks (SIGTERM/SIGINT) for clean Prisma, Redis & BullMQ teardown
  app.enableShutdownHooks();

  // Global HTTP Request Structured Logging & Request-ID Interceptor
  app.useGlobalInterceptors(new HttpLoggingInterceptor());

  // Global Exception Filter (DomainException, HttpException, Prisma & 5xx)
  app.useGlobalFilters(new GlobalExceptionFilter());

  // Global Validation Pipe for class-validator DTOs
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Configuração de CORS: aberto nesta fase de integração (CORS_ALLOW_ALL=true ou CORS_ORIGIN=*).
  // Mais tarde, para restringir a domínios específicos, defina CORS_ALLOW_ALL=false e liste os domínios em CORS_ORIGIN.
  const configuredOrigins = (env.CORS_ORIGIN || '*')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  const allowAllOrigins =
    env.CORS_ALLOW_ALL ||
    configuredOrigins.includes('*') ||
    env.NODE_ENV === 'development';

  app.enableCors({
    origin: (
      requestOrigin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (!requestOrigin || allowAllOrigins) {
        return callback(null, true);
      }

      if (
        requestOrigin.startsWith('capacitor://') ||
        requestOrigin.startsWith('ionic://') ||
        requestOrigin === 'http://localhost' ||
        requestOrigin.includes('10.0.2.2')
      ) {
        return callback(null, true);
      }

      const isAllowed = configuredOrigins.some((allowed) => {
        if (allowed === requestOrigin) return true;
        if (allowed.startsWith('*.')) {
          const domain = allowed.slice(2);
          return requestOrigin.endsWith(domain);
        }
        return false;
      });

      if (isAllowed) {
        return callback(null, true);
      }

      logger.warn(
        `[CORS_BLOCKED] Pedido rejeitado para a origem não permitida: ${requestOrigin}`,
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
      'X-API-Access-Token',
      'x-api-access-token',
      'X-Api-Key',
      'x-api-key',
      'X-Device-Fingerprint',
      'x-device-fingerprint',
      'X-Refresh-Token',
      'x-refresh-token',
      'X-Gpay-Signature',
      'X-Webhook-Signature',
      'webhook-secret-key',
      'Webhook-Secret-Key',
      'gpay-x-api',
    ],
    exposedHeaders: [
      'Authorization',
      'X-Request-Id',
      'X-Device-Fingerprint',
      'x-device-fingerprint',
      'X-Refresh-Token',
      'x-refresh-token',
    ],
  });

  // Swagger Documentation Setup (Ativo em Dev/Staging/Integração ou quando SWAGGER_ENABLED=true)
  if (env.SWAGGER_ENABLED) {
    setupSwagger(app);
  }

  const port = env.PORT;
  const host = '0.0.0.0';

  await app.listen(port, host);
  logger.log(
    `Autonomous API is running on http://${host}:${port} (Ambiente: ${env.NODE_ENV}, LogFormat: ${env.LOG_FORMAT}, CORS: ${allowAllOrigins ? 'OPEN (*)' : configuredOrigins.join(', ')}, ApiAccessGuard: ${env.API_ACCESS_GUARD_ENABLED && env.API_ACCESS_TOKEN ? 'ENABLED' : 'DISABLED'})`,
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
}

await bootstrap();

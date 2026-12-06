import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

/**
 * Estratégia Multi-Ambiente (dev, test, staging, production):
 * Carrega os ficheiros .env por ordem de precedência sem sobrescrever variáveis
 * já injectadas pelo sistema operativo / Docker / Coolify.
 */
export function getEnvFilePaths(nodeEnv = process.env.NODE_ENV || 'development'): string[] {
  return [
    `.env.${nodeEnv}.local`,
    `.env.${nodeEnv}`,
    '.env.local',
    '.env',
  ];
}

function loadSecretFiles(): void {
  const secretKeys = [
    'JWT_SECRET',
    'JWT_SECRET_PREVIOUS',
    'API_ACCESS_TOKEN',
    'API_ACCESS_TOKEN_PREVIOUS',
    'DATA_ENCRYPTION_KEY',
    'GPAY_API_KEY',
    'GPAY_WEBHOOK_SECRET_KEY',
    'GPAY_WEBHOOK_SECRET_KEY_PREVIOUS',
    'BREVO_API_KEY',
    'CLOUDINARY_API_SECRET',
    'DATABASE_URL',
    'REDIS_URL',
    'CSRF_SECRET',
    'AUTH_CHALLENGE_SECRET',
    'BREVO_SMTP_PASS',
  ];

  for (const key of secretKeys) {
    const filePath = process.env[`${key}_FILE`];
    if (filePath && !process.env[key] && fs.existsSync(filePath)) {
      process.env[key] = fs.readFileSync(filePath, 'utf8').trim();
    }
  }
}

function normalizeProcessEnvQuotes(): void {
  for (const [key, raw] of Object.entries(process.env)) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (
      trimmed.length >= 2 &&
      ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'")))
    ) {
      process.env[key] = trimmed.slice(1, -1).trim();
    }
  }
}

function loadEnvironmentFiles(): void {
  normalizeProcessEnvQuotes();
  const cwd = process.cwd();
  for (const relativeFile of getEnvFilePaths()) {
    const fullPath = path.resolve(cwd, relativeFile);
    if (fs.existsSync(fullPath)) {
      dotenv.config({ path: fullPath, override: false });
    }
  }
  loadSecretFiles();
  normalizeProcessEnvQuotes();
}

loadEnvironmentFiles();

/**
 * Utilitário de parsing booleano resiliente para variáveis de ambiente textuais
 */
const booleanSchema = (defaultValue = true) =>
  z.preprocess((val) => {
    if (val === undefined || val === null || val === '') {
      return defaultValue;
    }
    if (typeof val === 'string') {
      const lower = val.trim().toLowerCase();
      if (['true', '1', 'yes', 'on'].includes(lower)) return true;
      if (['false', '0', 'no', 'off'].includes(lower)) return false;
    }
    return Boolean(val);
  }, z.boolean());

/**
 * Schema Zod completo para validação, coerção e tipagem das variáveis de ambiente do Autonomous API
 */
export const envSchema = z
  .object({
    // 1. Aplicação & Servidor
    NODE_ENV: z
      .enum(['development', 'test', 'staging', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    APP_NAME: z.string().min(1).default('autonomous-api'),
    APP_URL: z.string().default('http://localhost:3000'),
    API_PREFIX: z.string().default('api'),
    TRUST_PROXY: booleanSchema(true),

    // 2. Base de Dados (PostgreSQL 18 & Prisma 7)
    DATABASE_URL: z
      .string()
      .min(1, 'A variável DATABASE_URL é obrigatória para conexão à base de dados PostgreSQL.'),

    // 3. Cache & Filas (Redis 7 & BullMQ)
    REDIS_URL: z
      .string()
      .min(1, 'A variável REDIS_URL é obrigatória para conexão ao Redis.'),
    REDIS_KEY_PREFIX: z.string().default('autonomous:'),
    CACHE_DEFAULT_TTL: z.coerce.number().int().positive().default(300),

    // 4. Autenticação & Segurança (JWT + Rotação Dual-Key + Token/Hash de Acesso Global da API)
    JWT_SECRET: z
      .string()
      .min(
        32,
        'A variável JWT_SECRET deve possuir no mínimo 32 caracteres para garantir segurança criptográfica.',
      ),
    JWT_SECRET_PREVIOUS: z.string().optional().default(''),
    JWT_SECRET_ROTATED_AT: z.string().optional().default(''),
    JWT_ACCESS_EXPIRATION: z.string().default('15m'),
    JWT_REFRESH_EXPIRATION: z.string().default('7d'),
    API_ACCESS_TOKEN: z.string().optional().default(''),
    API_ACCESS_TOKEN_PREVIOUS: z.string().optional().default(''),
    API_ACCESS_TOKEN_ROTATED_AT: z.string().optional().default(''),
    API_ACCESS_GUARD_ENABLED: booleanSchema(true),
    KEY_ROTATION_MAX_AGE_DAYS: z.coerce.number().int().positive().default(90),
    WEBHOOK_REPLAY_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(300),

    // 5. CORS & Rate Limiting Distribuído (Multi-Instância & Por Tipo de Cliente)
    CORS_ORIGIN: z.string().default('*'),
    CORS_ALLOW_ALL: booleanSchema(true),
    THROTTLE_TTL: z.coerce.number().int().positive().default(60),
    THROTTLE_LIMIT: z.coerce.number().int().positive().default(100),
    THROTTLE_MULTIPLIER_MOBILE: z.coerce.number().positive().default(1.5),
    THROTTLE_MULTIPLIER_PARTNER: z.coerce.number().positive().default(3),
    THROTTLE_MULTIPLIER_PUBLIC: z.coerce.number().positive().default(0.6),
    THROTTLE_IP_CEILING_MULTIPLIER: z.coerce.number().positive().default(2),
    PARTNER_API_KEYS: z.string().optional().default(''),

    // 6. Logging Estruturado
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    LOG_FORMAT: z.enum(['json', 'pretty']).optional(),

    // 7. Proxy, Limites de Payload, Uploads & Migrações
    HTTP_PORT: z.coerce.number().int().positive().default(80),
    CLIENT_MAX_BODY_SIZE: z.string().default('50M'),
    JSON_BODY_LIMIT: z.string().default('1mb'),
    URLENCODED_BODY_LIMIT: z.string().default('1mb'),
    RUN_MIGRATIONS: booleanSchema(true),

    // 8. Documentação OpenAPI (Swagger)
    SWAGGER_ENABLED: booleanSchema(true),
    SWAGGER_PATH: z.string().default('api/docs'),

    // 9. Paginação
    PAGINATION_DEFAULT_LIMIT: z.coerce.number().int().positive().default(20),
    PAGINATION_MAX_LIMIT: z.coerce.number().int().positive().default(100),

    // 10. Observabilidade, OpenTelemetry, Métricas & Alertas Operacionais
    OBSERVE_APP_KEY: z.string().optional().default(''),
    OBSERVE_APP_SECRET: z.string().optional().default(''),
    OTEL_ENABLED: booleanSchema(true),
    OTEL_SERVICE_NAME: z.string().default('autonomous-api'),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional().default(''),
    PRISMA_SLOW_QUERY_MS: z.coerce.number().int().positive().default(200),
    ALERT_ERROR_RATE_THRESHOLD_PCT: z.coerce.number().positive().default(5),
    ALERT_LATENCY_P95_THRESHOLD_MS: z.coerce.number().positive().default(1000),
    ALERT_QUEUE_BACKLOG_THRESHOLD: z.coerce.number().int().positive().default(50),
    ALERT_QUEUE_MAX_WAIT_MS: z.coerce.number().int().positive().default(60000),
    ALERT_QUEUE_FAILED_THRESHOLD: z.coerce.number().int().positive().default(10),
    ALERT_MEMORY_RSS_MB: z.coerce.number().int().positive().default(1024),
    ALERT_WEBHOOK_URL: z.string().optional().default(''),
    ALERT_EMAIL_TO: z.string().optional().default(''),
    ALERT_EVALUATION_INTERVAL_MS: z.coerce.number().int().positive().default(60000),

    // 11. Gateway de SMS Ombala (Angola)
    OMBALA_BASE_URL: z.string().url(),
    OMBALA_API_TOKEN: z.string().min(1, 'A variável OMBALA_API_TOKEN é obrigatória.'),
    OMBALA_FROM: z.string().min(1, 'A variável OMBALA_FROM é obrigatória.'),

    // 12. Email Transacional (Brevo), Login Social (Google), Uploads (Cloudinary) & Verificação Externa
    BREVO_API_URL: z.string().optional().default('https://api.brevo.com/v3/smtp/email'),
    BREVO_API_KEY: z.string().optional().default(''),
    BREVO_SENDER_EMAIL: z.string().optional().default('noreply@autonomous.ao'),
    BREVO_SENDER_NAME: z.string().optional().default('Autonomous'),
    BREVO_REPLY_TO_EMAIL: z.string().optional().default(''),
    GOOGLE_CLIENT_ID: z.string().optional().default(''),
    UPLOADS_DIR: z.string().optional().default('uploads'),
    CLOUDINARY_CLOUD_NAME: z.string().optional().default(''),
    CLOUDINARY_API_KEY: z.string().optional().default(''),
    CLOUDINARY_API_SECRET: z.string().optional().default(''),
    CLOUDINARY_BASE_FOLDER: z.string().optional().default('autonomous'),
    VERIFICATION_PROVIDER_URL: z.string().optional().default(''),
    VERIFICATION_PROVIDER_API_KEY: z.string().optional().default(''),
    VERIFICATION_PROVIDER_NAME: z.string().optional().default('manual_review'),

    // 13. Gateway de Pagamento GpayGo (Único gateway oficial de pagamentos), Push & Limites
    GPAY_API_URL: z.string().optional().default('https://paypay-gateway.gpaygo.com/'),
    GPAY_API_KEY: z.string().optional().default(''),
    GPAY_REDIRECT_URL: z.string().optional().default(''),
    GPAY_WEBHOOK_SECRET_KEY: z.string().optional().default(''),
    GPAY_WEBHOOK_SECRET_KEY_PREVIOUS: z.string().optional().default(''),
    PUSH_PROVIDER_URL: z.string().optional().default(''),
    PUSH_PROVIDER_API_KEY: z.string().optional().default(''),
    WITHDRAWAL_AUTO_APPROVE_MAX: z.coerce.number().int().nonnegative().default(50000),
    WITHDRAWAL_DAILY_LIMIT: z.coerce.number().int().positive().default(500000),
    WITHDRAWAL_MONTHLY_LIMIT: z.coerce.number().int().positive().default(3000000),
    TOPUP_SINGLE_MAX: z.coerce.number().int().positive().default(500000),
    TOPUP_DAILY_LIMIT: z.coerce.number().int().positive().default(1000000),
    TOPUP_MONTHLY_LIMIT: z.coerce.number().int().positive().default(5000000),
    RECONCILIATION_CRON_PATTERN: z.string().default('0 * * * *'),
    RECONCILIATION_LOOKBACK_HOURS: z.coerce.number().int().positive().default(24),
    RECONCILIATION_STALE_PAYMENT_HOURS: z.coerce.number().int().positive().default(24),
    IDEMPOTENCY_TTL_HOURS: z.coerce.number().int().positive().default(24),

    // 14. Segurança, Antifraude, Criptografia & Retenção Legal de Dados
    DATA_ENCRYPTION_KEY: z.string().optional().default(''),
    REQUIRE_IDENTITY_DOC_ON_REGISTER: booleanSchema(false),
    MAX_REQUESTS_PER_HOUR: z.coerce.number().int().positive().default(5),
    MAX_REQUESTS_PER_DAY: z.coerce.number().int().positive().default(15),
    MAX_CANCELLATIONS_24H: z.coerce.number().int().positive().default(3),
    MAX_CANCELLATIONS_7D: z.coerce.number().int().positive().default(5),
    DATA_RETENTION_CHAT_DAYS: z.coerce.number().int().positive().default(90),
    DATA_RETENTION_NOTIFICATIONS_DAYS: z.coerce.number().int().positive().default(180),
    DATA_RETENTION_SIGNALS_DAYS: z.coerce.number().int().positive().default(365),
    DATA_RETENTION_FINANCIAL_YEARS: z.coerce.number().int().positive().default(5),

    // 15. Protecção contra Brute Force, DDoS, WAF In-App, CSRF & Desafio Anti-Bot (Secção 28)
    CSRF_SECRET: z.string().optional().default(''),
    AUTH_CHALLENGE_SECRET: z.string().optional().default(''),
    AUTH_MAX_LOGIN_ATTEMPTS: z.coerce.number().int().positive().default(5),
    AUTH_CHALLENGE_AFTER_ATTEMPTS: z.coerce.number().int().positive().default(3),
    AUTH_CHALLENGE_TTL_SECONDS: z.coerce.number().int().positive().default(180),
    AUTH_LOCKOUT_SCHEDULE_SECONDS: z.string().default('900,1800,7200,86400'),
    AUTH_OTP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
    AUTH_OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
    WAF_BURST_THRESHOLD_10S: z.coerce.number().int().positive().default(180),
    WAF_AUTH_ERRORS_THRESHOLD_60S: z.coerce.number().int().positive().default(25),
    WAF_NOT_FOUND_THRESHOLD_60S: z.coerce.number().int().positive().default(20),
    WAF_BAN_DURATIONS_SECONDS: z.string().default('600,1800,7200'),

    // 16. Credenciais SMTP Brevo (Relay SMTP alternativo/complementar à API HTTP v3)
    BREVO_SMTP_HOST: z.string().optional().default('smtp-relay.brevo.com'),
    BREVO_SMTP_PORT: z.coerce.number().int().positive().default(587),
    BREVO_SMTP_USER: z.string().optional().default(''),
    BREVO_SMTP_PASS: z.string().optional().default(''),
  })
  .superRefine((data, ctx) => {
    if (data.API_ACCESS_TOKEN && data.API_ACCESS_TOKEN.trim().length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['API_ACCESS_TOKEN'],
        message:
          'A variável API_ACCESS_TOKEN deve possuir no mínimo 32 caracteres (recomendado >= 64 caracteres aleatórios) para garantir segurança forte.',
      });
    }

    if (data.CSRF_SECRET && data.CSRF_SECRET.trim().length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CSRF_SECRET'],
        message:
          'A variável CSRF_SECRET deve possuir no mínimo 32 caracteres para assinatura criptográfica HMAC-SHA256.',
      });
    }

    if (data.AUTH_CHALLENGE_SECRET && data.AUTH_CHALLENGE_SECRET.trim().length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['AUTH_CHALLENGE_SECRET'],
        message:
          'A variável AUTH_CHALLENGE_SECRET deve possuir no mínimo 32 caracteres para assinatura criptográfica HMAC-SHA256.',
      });
    }

    if (data.NODE_ENV === 'production' && !data.CORS_ALLOW_ALL) {
      const origins = data.CORS_ORIGIN.split(',').map((o) => o.trim());
      if (origins.includes('*')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CORS_ORIGIN'],
          message:
            'CORS_ORIGIN não pode conter wildcard (*) em ambiente de produção quando CORS_ALLOW_ALL=false. Liste explicitamente os domínios permitidos.',
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema> & {
  LOG_FORMAT: 'json' | 'pretty';
};

/**
 * Remove aspas envolventes literais que painéis como Coolify/Docker podem preservar
 * quando o utilizador cola linhas do ficheiro .env (ex.: `""` -> `''`, `"production"` -> `production`).
 */
function stripWrappingQuotes(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function sanitizeEnvRecord(config: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    sanitized[key] = stripWrappingQuotes(value);
  }
  return sanitized;
}

/**
 * Função de validação estrita com relatório claro de erros de inicialização
 */
export function validateEnv(config: Record<string, unknown> = process.env): Env {
  const cleanConfig = sanitizeEnvRecord(config);
  const result = envSchema.safeParse(cleanConfig);

  if (!result.success) {
    const errorMessages = result.error.issues
      .map((issue) => `  ❌ [${issue.path.join('.') || 'root'}]: ${issue.message}`)
      .join('\n');

    const formattedError = [
      '==============================================================================',
      '🚨 [CONFIG_VALIDATION_ERROR] Falha na validação das variáveis de ambiente (.env):',
      '==============================================================================',
      errorMessages,
      '==============================================================================',
    ].join('\n');

    throw new Error(formattedError);
  }

  const resolvedLogFormat: 'json' | 'pretty' =
    result.data.LOG_FORMAT ||
    (result.data.NODE_ENV === 'production' || result.data.NODE_ENV === 'staging'
      ? 'json'
      : 'pretty');

  return {
    ...result.data,
    LOG_FORMAT: resolvedLogFormat,
  };
}

/**
 * Objeto 'env' fortemente tipado, validado pelo Zod e pronto para consumo em toda a aplicação
 */
export const env: Env & {
  ENVIRONMENT: Env['NODE_ENV'];
  CORS_ORIGINS: Env['CORS_ORIGIN'];
  IS_PRODUCTION: boolean;
  IS_STAGING: boolean;
  IS_DEVELOPMENT: boolean;
} = (() => {
  const parsed = validateEnv(process.env);
  return {
    ...parsed,
    get ENVIRONMENT() {
      return parsed.NODE_ENV;
    },
    get CORS_ORIGINS() {
      return parsed.CORS_ORIGIN;
    },
    get IS_PRODUCTION() {
      return parsed.NODE_ENV === 'production';
    },
    get IS_STAGING() {
      return parsed.NODE_ENV === 'staging';
    },
    get IS_DEVELOPMENT() {
      return parsed.NODE_ENV === 'development';
    },
  };
})();

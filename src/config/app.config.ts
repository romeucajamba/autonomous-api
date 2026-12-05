import { registerAs } from '@nestjs/config';
import { env } from './env.config.js';

export default registerAs('app', () => ({
  nodeEnv: env.NODE_ENV,
  isProduction: env.IS_PRODUCTION,
  isStaging: env.IS_STAGING,
  isDevelopment: env.IS_DEVELOPMENT,
  name: env.APP_NAME,
  url: env.APP_URL,
  port: env.PORT,
  apiPrefix: env.API_PREFIX,
  trustProxy: env.TRUST_PROXY,
  corsOrigin: env.CORS_ORIGIN,
  swaggerEnabled: env.SWAGGER_ENABLED,
  swaggerPath: env.SWAGGER_PATH,
  logLevel: env.LOG_LEVEL,
  logFormat: env.LOG_FORMAT,
  throttleTtl: env.THROTTLE_TTL,
  throttleLimit: env.THROTTLE_LIMIT,
  paginationDefaultLimit: env.PAGINATION_DEFAULT_LIMIT,
  paginationMaxLimit: env.PAGINATION_MAX_LIMIT,
}));

import { applyDecorators } from '@nestjs/common';
import { Throttle, SkipThrottle } from '@nestjs/throttler';

/**
 * Preset para endpoints críticos de autenticação (login, OTP, reset de senha): máx 5 req / min
 */
export function AuthRateLimit() {
  return applyDecorators(Throttle({ default: { limit: 5, ttl: 60000 } }));
}

/**
 * Preset para operações financeiras sensíveis (pagamentos, saques, reembolsos): máx 10 req / min
 */
export function FinancialRateLimit() {
  return applyDecorators(Throttle({ default: { limit: 10, ttl: 60000 } }));
}

/**
 * Preset estrito para ações muito sensíveis (registo, reenvio de SMS): máx 3 req / 5 min
 */
export function StrictRateLimit() {
  return applyDecorators(Throttle({ default: { limit: 3, ttl: 300000 } }));
}

/**
 * Isenta um endpoint do rate limiting (ex.: probes de saúde /api/health/live e /api/health/ready)
 */
export function BypassRateLimit() {
  return applyDecorators(SkipThrottle());
}

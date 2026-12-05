import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { RequestWithContext } from '../interceptors/logging.interceptor.js';

/**
 * Guard global de Rate Limiting consciente de Reverse Proxy (Nginx / Coolify) e utilizador autenticado.
 * - Identifica utilizadores autenticados por `user:<id>` para evitar bloqueios indevidos em redes NAT partilhadas.
 * - Extrai o IP real via X-Forwarded-For / X-Real-IP em pedidos públicos/anónimos.
 */
@Injectable()
export class ApiThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    const request = req as unknown as RequestWithContext;

    if (request.user?.sub) {
      return `user:${request.user.sub}`;
    }

    const forwarded = request.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
      const firstIp = forwarded.split(',')[0]?.trim();
      if (firstIp) return `ip:${firstIp}`;
    }

    const realIp = request.headers?.['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim().length > 0) {
      return `ip:${realIp.trim()}`;
    }

    const fallbackIp =
      request.ip || request.socket?.remoteAddress || 'unknown';
    return `ip:${fallbackIp}`;
  }
}

import {
  CallHandler,
  ExecutionContext,
  GatewayTimeoutException,
  Injectable,
  Logger,
  NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { Observable, TimeoutError, catchError, finalize, throwError, timeout } from 'rxjs';
import {
  HEAVY_OPERATION_META_KEY,
  type HeavyOperationOptions,
} from '../decorators/heavy-operation.decorator.js';

/**
 * Interceptor global de Bulkhead (limite de concorrência) e Timeout para operações pesadas.
 *
 * Actua automaticamente em qualquer endpoint anotado com `@HeavyOperation(...)`:
 * - Limita o número de execuções simultâneas globais por operação (evita exaustão de CPU/DB).
 * - Limita execuções simultâneas por actor (utilizador ou IP).
 * - Rejeita excessos de imediato com HTTP 503 + `Retry-After` (fail-fast).
 * - Impõe timeout estrito devolvendo HTTP 504 se a operação exceder o tempo máximo.
 */
@Injectable()
export class HeavyOperationInterceptor implements NestInterceptor {
  private readonly logger = new Logger(HeavyOperationInterceptor.name);
  private readonly globalInFlight = new Map<string, number>();
  private readonly actorInFlight = new Map<string, number>();

  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const options = this.reflector.getAllAndOverride<HeavyOperationOptions | undefined>(
      HEAVY_OPERATION_META_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!options) {
      return next.handle();
    }

    const http = context.switchToHttp();
    const req = http.getRequest<Request & { user?: { sub?: string } }>();
    const res = http.getResponse<Response>();

    const actorId = req.user?.sub
      ? `user:${req.user.sub}`
      : `ip:${(req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '')}`;

    const opKey = options.key;
    const actorOpKey = `${opKey}:${actorId}`;
    const maxPerActor = options.maxPerActor ?? Math.max(1, Math.min(2, options.maxConcurrent));

    const currentGlobal = this.globalInFlight.get(opKey) || 0;
    const currentActor = this.actorInFlight.get(actorOpKey) || 0;

    if (currentGlobal >= options.maxConcurrent || currentActor >= maxPerActor) {
      const retryAfterSeconds = Math.max(5, Math.ceil(options.timeoutMs / 2000));
      if (res && typeof res.setHeader === 'function') {
        res.setHeader('Retry-After', String(retryAfterSeconds));
      }
      this.logger.warn(
        `[HEAVY_OP_CONCURRENCY_LIMIT] Operação=${opKey} | actor=${actorId} | global=${currentGlobal}/${options.maxConcurrent} | actorInFlight=${currentActor}/${maxPerActor}`,
      );
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'CONCURRENCY_LIMIT_EXCEEDED',
        message:
          'Esta operação pesada atingiu temporariamente o limite máximo de execuções simultâneas. Tente novamente dentro de alguns segundos.',
        operation: opKey,
        retryAfterSeconds,
      });
    }

    this.globalInFlight.set(opKey, currentGlobal + 1);
    this.actorInFlight.set(actorOpKey, currentActor + 1);

    let released = false;
    const release = () => {
      if (released) return;
      released = true;

      const g = (this.globalInFlight.get(opKey) || 1) - 1;
      if (g <= 0) this.globalInFlight.delete(opKey);
      else this.globalInFlight.set(opKey, g);

      const a = (this.actorInFlight.get(actorOpKey) || 1) - 1;
      if (a <= 0) this.actorInFlight.delete(actorOpKey);
      else this.actorInFlight.set(actorOpKey, a);
    };

    return next.handle().pipe(
      timeout(options.timeoutMs),
      catchError((err: unknown) => {
        if (err instanceof TimeoutError) {
          this.logger.error(
            `[HEAVY_OP_TIMEOUT] Operação=${opKey} excedeu o limite de ${options.timeoutMs}ms | actor=${actorId}`,
          );
          return throwError(
            () =>
              new GatewayTimeoutException({
                statusCode: 504,
                code: 'OPERATION_TIMEOUT',
                message: `A operação excedeu o tempo máximo permitido (${Math.ceil(options.timeoutMs / 1000)}s) e foi interrompida por segurança.`,
                operation: opKey,
                timeoutMs: options.timeoutMs,
              }),
          );
        }
        return throwError(() => err);
      }),
      finalize(() => release()),
    );
  }

  getActiveOperationsSnapshot(): Record<string, number> {
    return Object.fromEntries(this.globalInFlight.entries());
  }
}

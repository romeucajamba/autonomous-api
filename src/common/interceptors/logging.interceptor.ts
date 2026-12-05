import crypto from 'node:crypto';
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import type { Request, Response } from 'express';
import type { JwtPayload } from '../types/jwt-payload.type.js';

export type RequestWithContext = Request & {
  requestId?: string;
  user?: JwtPayload;
};

@Injectable()
export class HttpLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const ctx = context.switchToHttp();
    const req = ctx.getRequest<RequestWithContext>();
    const res = ctx.getResponse<Response>();

    const incomingId = req.headers['x-request-id'];
    const requestId =
      typeof incomingId === 'string' && incomingId.trim().length > 0
        ? incomingId.trim()
        : crypto.randomUUID();

    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const { method, originalUrl } = req;
    const ip =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
        : undefined) ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown';
    const userAgent = req.headers['user-agent'] || 'unknown';
    const startTime = Date.now();

    return next.handle().pipe(
      tap({
        next: () => {
          const durationMs = Date.now() - startTime;
          const statusCode = res.statusCode;
          this.logger.log({
            message: `${method} ${originalUrl} ${statusCode}`,
            requestId,
            method,
            path: originalUrl,
            statusCode,
            durationMs,
            ip,
            userId: req.user?.sub || null,
            userRole: req.user?.role || null,
            userAgent,
          });
        },
        error: (err: { status?: number; name?: string; message?: string }) => {
          const durationMs = Date.now() - startTime;
          const statusCode = err?.status || res.statusCode || 500;
          this.logger.warn({
            message: `${method} ${originalUrl} ${statusCode} (${err?.name || 'Error'})`,
            requestId,
            method,
            path: originalUrl,
            statusCode,
            durationMs,
            ip,
            userId: req.user?.sub || null,
            userRole: req.user?.role || null,
            errorName: err?.name || 'Error',
          });
        },
      }),
    );
  }
}

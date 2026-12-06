import crypto from 'node:crypto';
import {
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerModuleOptions,
  type ThrottlerRequest,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import { env } from '../../config/env.config.js';
import type { JwtPayload } from '../types/jwt-payload.type.js';
import type { RequestWithContext } from '../interceptors/logging.interceptor.js';

export type RateLimitClientTier = 'partner' | 'mobile' | 'web' | 'public';
export type RateLimitScope = 'ip' | 'user' | 'ip+user';

/**
 * Guard global de Rate Limiting distribuído (Redis) com:
 * 1. Limite global por IP (consciente de Reverse Proxy Nginx/Coolify)
 * 2. Limite por utilizador autenticado (`user:<id>` resolvido via req.user ou JWT Bearer)
 * 3. Limites diferenciados por tipo de cliente (`partner`, `mobile`, `web`, `public`)
 * 4. Proteção estrita em endpoints sensíveis (impede bypass por spoofing de headers)
 * 5. Resposta padronizada 429 Too Many Requests com cabeçalho `Retry-After` e `X-RateLimit-*`
 */
@Injectable()
export class ApiThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    @Optional() private readonly jwtService?: JwtService,
  ) {
    super(options, storageService, reflector);
  }

  /**
   * Extrai IP real do cliente respeitando proxies reversos (X-Forwarded-For / X-Real-IP)
   */
  extractClientIp(req: Record<string, any>): string {
    const forwarded = req.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
      const firstIp = forwarded.split(',')[0]?.trim();
      if (firstIp) return firstIp;
    }

    const realIp = req.headers?.['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim().length > 0) {
      return realIp.trim();
    }

    return req.ip || req.socket?.remoteAddress || 'unknown';
  }

  /**
   * Resolve utilizador autenticado mesmo quando ApiThrottlerGuard corre antes do JwtAuthGuard
   */
  async resolveAuthenticatedUser(
    req: Record<string, any>,
  ): Promise<{ sub: string; role?: string } | null> {
    const typedReq = req as unknown as RequestWithContext;
    if (typedReq.user?.sub) {
      return { sub: typedReq.user.sub, role: typedReq.user.role };
    }

    const authHeader = req.headers?.authorization;
    if (typeof authHeader !== 'string' || !this.jwtService) {
      return null;
    }

    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const token = match?.[1]?.trim();
    if (!token) return null;

    const primarySecret = process.env.JWT_SECRET || env.JWT_SECRET;
    const previousSecret = (
      process.env.JWT_SECRET_PREVIOUS ||
      env.JWT_SECRET_PREVIOUS ||
      ''
    ).trim();

    for (const secret of [primarySecret, previousSecret].filter(Boolean)) {
      try {
        const payload = await this.jwtService.verifyAsync<JwtPayload>(token, { secret });
        if (payload?.sub && payload.tokenType !== 'refresh') {
          return { sub: payload.sub, role: payload.role };
        }
      } catch {
        // segue para chave anterior ou trata como anónimo
      }
    }

    return null;
  }

  private hasValidPartnerKey(req: Record<string, any>): boolean {
    const rawKey = req.headers?.['x-partner-key'];
    if (typeof rawKey !== 'string' || !rawKey.trim()) return false;

    const configuredKeys = (process.env.PARTNER_API_KEYS || env.PARTNER_API_KEYS || '')
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    if (configuredKeys.length === 0) return false;

    const providedDigest = crypto.createHash('sha256').update(rawKey.trim()).digest();
    return configuredKeys.some((expected) => {
      const expectedDigest = crypto.createHash('sha256').update(expected).digest();
      return crypto.timingSafeEqual(providedDigest, expectedDigest);
    });
  }

  /**
   * Classifica o tipo de cliente para aplicar limites diferenciados
   */
  resolveClientTier(
    req: Record<string, any>,
    authUser: { sub: string; role?: string } | null,
  ): RateLimitClientTier {
    const clientTypeHeader = String(req.headers?.['x-client-type'] || '')
      .trim()
      .toLowerCase();

    // 1. Integração parceira autenticada (chave parceira válida ou admin explícito)
    if (
      this.hasValidPartnerKey(req) ||
      (clientTypeHeader === 'partner' &&
        (authUser?.role === 'ADMIN' || authUser?.role === 'SUPER_ADMIN'))
    ) {
      return 'partner';
    }

    // 2. Aplicação móvel (header X-Client-Type: mobile, origem Capacitor/Ionic ou User-Agent mobile SDK)
    const origin = String(req.headers?.origin || '').toLowerCase();
    const userAgent = String(req.headers?.['user-agent'] || '').toLowerCase();
    if (
      clientTypeHeader === 'mobile' ||
      origin.startsWith('capacitor://') ||
      origin.startsWith('ionic://') ||
      userAgent.includes('autonomousmobile') ||
      userAgent.includes('dart/') ||
      userAgent.includes('reactnative') ||
      userAgent.includes('expo/')
    ) {
      return 'mobile';
    }

    // 3. Aplicação web ou cliente autenticado padrão
    if (authUser || clientTypeHeader === 'web') {
      return 'web';
    }

    // 4. Tráfego público anónimo
    return 'public';
  }

  /**
   * Calcula limite efetivo conforme tipo de cliente, preservando proteção estrita em endpoints sensíveis
   */
  computeEffectiveLimit(
    baseLimit: number,
    tier: RateLimitClientTier,
    isSensitiveEndpoint: boolean,
  ): number {
    if (isSensitiveEndpoint) {
      // Endpoints sensíveis (login, registo, recuperação, pedidos, pagamentos) nunca relaxam por spoof de header;
      // apenas integrações parceiras verificadas recebem margem controlada.
      if (tier === 'partner') {
        return Math.max(baseLimit, Math.round(baseLimit * 2));
      }
      return baseLimit;
    }

    const multipliers: Record<RateLimitClientTier, number> = {
      partner: Number(process.env.THROTTLE_MULTIPLIER_PARTNER || env.THROTTLE_MULTIPLIER_PARTNER || 3),
      mobile: Number(process.env.THROTTLE_MULTIPLIER_MOBILE || env.THROTTLE_MULTIPLIER_MOBILE || 1.5),
      web: 1,
      public: Number(process.env.THROTTLE_MULTIPLIER_PUBLIC || env.THROTTLE_MULTIPLIER_PUBLIC || 0.6),
    };

    const multiplier = multipliers[tier] ?? 1;
    return Math.max(1, Math.round(baseLimit * multiplier));
  }

  protected override async getTracker(req: Record<string, any>): Promise<string> {
    const authUser = await this.resolveAuthenticatedUser(req);
    if (authUser?.sub) {
      return `user:${authUser.sub}`;
    }
    return `ip:${this.extractClientIp(req)}`;
  }

  protected override async handleRequest(
    requestProps: ThrottlerRequest,
  ): Promise<boolean> {
    const {
      context,
      limit: baseLimit,
      ttl,
      throttler,
      blockDuration,
      generateKey,
    } = requestProps;

    const { req, res } = this.getRequestResponse(context);
    const ignoreUserAgents =
      throttler.ignoreUserAgents ?? this.commonOptions?.ignoreUserAgents;
    if (Array.isArray(ignoreUserAgents)) {
      const ua = String(req.headers?.['user-agent'] || '');
      for (const pattern of ignoreUserAgents) {
        if (pattern.test(ua)) return true;
      }
    }

    const throttlerName = throttler.name || 'default';
    const ip = this.extractClientIp(req);
    const authUser = await this.resolveAuthenticatedUser(req);
    const clientTier = this.resolveClientTier(req, authUser);

    // Detecta endpoints sensíveis com @Throttle restrito (ex.: login 5/min, registo 5/5m, pedidos 10/min)
    const isSensitiveEndpoint = throttlerName === 'default' && baseLimit <= 20;
    const effectiveLimit = this.computeEffectiveLimit(
      baseLimit,
      clientTier,
      isSensitiveEndpoint,
    );

    const ipCeilingMultiplier = Number(
      process.env.THROTTLE_IP_CEILING_MULTIPLIER || env.THROTTLE_IP_CEILING_MULTIPLIER || 2,
    );

    const scope: RateLimitScope = authUser ? 'ip+user' : 'ip';

    // 1. Camada Principal: por utilizador autenticado (se logado) ou por IP (se anónimo)
    const primaryTracker = authUser ? `user:${authUser.sub}` : `ip:${ip}`;
    const primaryKey = generateKey(context, `${primaryTracker}:${clientTier}`, throttlerName);
    const primaryRecord = await this.storageService.increment(
      primaryKey,
      ttl,
      effectiveLimit,
      blockDuration,
      throttlerName,
    );

    const primaryRetryAfter = Math.max(
      1,
      primaryRecord.isBlocked && primaryRecord.timeToBlockExpire > 0
        ? primaryRecord.timeToBlockExpire
        : primaryRecord.timeToExpire,
    );

    if (primaryRecord.totalHits > effectiveLimit || primaryRecord.isBlocked) {
      this.applyRateLimitHeaders(res, {
        limit: effectiveLimit,
        remaining: 0,
        retryAfterSeconds: primaryRetryAfter,
        clientTier,
        scope: authUser ? 'user' : 'ip',
        blocked: true,
      });

      await this.throwStandardized429(context, {
        limit: effectiveLimit,
        ttl,
        key: primaryKey,
        tracker: primaryTracker,
        totalHits: primaryRecord.totalHits,
        timeToExpire: primaryRecord.timeToExpire,
        isBlocked: primaryRecord.isBlocked,
        timeToBlockExpire: primaryRecord.timeToBlockExpire,
        retryAfterSeconds: primaryRetryAfter,
        clientTier,
        scope: authUser ? 'user' : 'ip',
      });
    }

    // 2. Camada Secundária (para utilizadores autenticados): teto global por IP (evita abuso multi-conta)
    if (authUser) {
      const ipCeilingLimit = Math.max(
        effectiveLimit,
        Math.ceil(effectiveLimit * ipCeilingMultiplier),
      );
      const ipKey = generateKey(context, `ip-ceiling:${ip}`, throttlerName);
      const ipRecord = await this.storageService.increment(
        ipKey,
        ttl,
        ipCeilingLimit,
        blockDuration,
        throttlerName,
      );

      if (ipRecord.totalHits > ipCeilingLimit || ipRecord.isBlocked) {
        const ipRetryAfter = Math.max(
          1,
          ipRecord.isBlocked && ipRecord.timeToBlockExpire > 0
            ? ipRecord.timeToBlockExpire
            : ipRecord.timeToExpire,
        );

        this.applyRateLimitHeaders(res, {
          limit: ipCeilingLimit,
          remaining: 0,
          retryAfterSeconds: ipRetryAfter,
          clientTier,
          scope: 'ip',
          blocked: true,
        });

        await this.throwStandardized429(context, {
          limit: ipCeilingLimit,
          ttl,
          key: ipKey,
          tracker: `ip:${ip}`,
          totalHits: ipRecord.totalHits,
          timeToExpire: ipRecord.timeToExpire,
          isBlocked: ipRecord.isBlocked,
          timeToBlockExpire: ipRecord.timeToBlockExpire,
          retryAfterSeconds: ipRetryAfter,
          clientTier,
          scope: 'ip',
        });
      }
    }

    // Cabeçalhos informativos de Rate Limit em requisições aceites (apenas para o throttler principal)
    if (throttlerName === 'default') {
      this.applyRateLimitHeaders(res, {
        limit: effectiveLimit,
        remaining: Math.max(0, effectiveLimit - primaryRecord.totalHits),
        retryAfterSeconds: primaryRetryAfter,
        clientTier,
        scope,
        blocked: false,
      });
    }

    return true;
  }

  private applyRateLimitHeaders(
    res: Record<string, any>,
    info: {
      limit: number;
      remaining: number;
      retryAfterSeconds: number;
      clientTier: RateLimitClientTier;
      scope: RateLimitScope;
      blocked: boolean;
    },
  ): void {
    const resetUnix = Math.floor(Date.now() / 1000) + info.retryAfterSeconds;
    this.setResponseHeader(res, 'X-RateLimit-Limit', info.limit);
    this.setResponseHeader(res, 'X-RateLimit-Remaining', info.remaining);
    this.setResponseHeader(res, 'X-RateLimit-Reset', resetUnix);
    this.setResponseHeader(res, 'X-RateLimit-Tier', info.clientTier);
    this.setResponseHeader(res, 'X-RateLimit-Scope', info.scope);
    if (info.blocked) {
      this.setResponseHeader(res, 'Retry-After', info.retryAfterSeconds);
    }
  }

  private async throwStandardized429(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail & {
      retryAfterSeconds: number;
      clientTier: RateLimitClientTier;
      scope: RateLimitScope;
    },
  ): Promise<never> {
    const resetAt = new Date(Date.now() + detail.retryAfterSeconds * 1000).toISOString();
    const message = `Demasiadas requisições (${detail.limit} permitidas por janela para perfil "${detail.clientTier}"). Tente novamente em ${detail.retryAfterSeconds} segundos.`;

    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: 'RATE_LIMIT_EXCEEDED',
        error: 'TooManyRequests',
        message,
        retryAfterSeconds: detail.retryAfterSeconds,
        limit: detail.limit,
        resetAt,
        clientTier: detail.clientTier,
        scope: detail.scope,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

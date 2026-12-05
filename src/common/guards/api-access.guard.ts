import crypto from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { env } from '../../config/env.config.js';
import type { JwtPayload } from '../types/jwt-payload.type.js';

/**
 * Guard global de protecção de acesso à API por Bearer Token / Hash forte (`API_ACCESS_TOKEN`).
 *
 * - Bloqueia qualquer exploração não autorizada em todos os endpoints da API
 *   quando `API_ACCESS_GUARD_ENABLED=true` e `API_ACCESS_TOKEN` está configurado no `.env`.
 * - Aceita:
 *   1. `Authorization: Bearer <API_ACCESS_TOKEN>` (em qualquer endpoint público ou de autenticação)
 *   2. `X-API-Access-Token: Bearer <API_ACCESS_TOKEN>` (ou valor direto, combinável com `Authorization: Bearer <USER_JWT>`)
 *   3. `Authorization: Bearer <USER_JWT>` válido e assinado por este servidor (para utilizadores já autenticados)
 * - Permite preflight CORS (`OPTIONS`) e webhooks externos com cabeçalho de assinatura HMAC.
 */
@Injectable()
export class ApiAccessGuard implements CanActivate {
  constructor(
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly jwtService?: JwtService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    if (!request || request.method === 'OPTIONS') {
      return true;
    }

    const enabled = this.isEnabled();
    const expectedToken = this.getExpectedToken();

    if (!enabled || !expectedToken) {
      return true;
    }

    // Permite sondas mínimas de infraestrutura (Docker / Coolify / Kubernetes) sem expor rotas da API
    if (this.isInfrastructureProbe(request)) {
      return true;
    }

    // Permite webhooks externos apenas quando trazem assinatura criptográfica própria (validada no service)
    if (this.isSignedExternalWebhook(request)) {
      return true;
    }

    // 1. Verifica cabeçalho dedicado X-API-Access-Token (aceita "Bearer <hash>" ou "<hash>")
    const rawAccessHeader = this.getHeader(request, 'x-api-access-token');
    if (rawAccessHeader) {
      const candidate = this.stripBearerPrefix(rawAccessHeader);
      if (candidate && this.constantTimeEquals(candidate, expectedToken)) {
        return true;
      }

      throw new UnauthorizedException(
        'Token/hash de acesso da API inválido no cabeçalho X-API-Access-Token. Verifique as credenciais de acesso.',
      );
    }

    // 2. Verifica cabeçalho padrão Authorization: Bearer <token>
    const authorization = this.getHeader(request, 'authorization');
    if (!authorization) {
      throw new UnauthorizedException(
        'Acesso negado: esta API exige um token/hash de acesso do tipo Bearer. Envie "Authorization: Bearer <API_ACCESS_TOKEN>" ou "X-API-Access-Token: Bearer <API_ACCESS_TOKEN>".',
      );
    }

    const bearerMatch = authorization.match(/^Bearer\s+(.+)$/i);
    if (!bearerMatch || !bearerMatch[1]?.trim()) {
      throw new UnauthorizedException(
        'Formato de autenticação inválido. Utilize o esquema Bearer: "Authorization: Bearer <API_ACCESS_TOKEN>".',
      );
    }

    const bearerToken = bearerMatch[1].trim();

    // 2a. Comparação em tempo constante com API_ACCESS_TOKEN
    if (this.constantTimeEquals(bearerToken, expectedToken)) {
      return true;
    }

    // 2b. Permite Access Token JWT válido emitido por este servidor (obtido após login com API_ACCESS_TOKEN)
    if (this.jwtService) {
      try {
        const jwtSecret =
          this.configService?.get<string>('JWT_SECRET') || env.JWT_SECRET;
        const payload = await this.jwtService.verifyAsync<JwtPayload>(
          bearerToken,
          { secret: jwtSecret },
        );
        if (payload && payload.tokenType !== 'refresh') {
          return true;
        }
      } catch {
        // Não é um JWT válido deste servidor; seguirá para rejeição 401 abaixo
      }
    }

    throw new UnauthorizedException(
      'Token/hash de acesso da API inválido ou expirado. Forneça um Bearer token válido no cabeçalho Authorization ou X-API-Access-Token.',
    );
  }

  private isEnabled(): boolean {
    const fromConfig = this.configService?.get<boolean | string>(
      'API_ACCESS_GUARD_ENABLED',
    );
    if (fromConfig !== undefined && fromConfig !== null && fromConfig !== '') {
      if (typeof fromConfig === 'boolean') return fromConfig;
      return !['false', '0', 'no', 'off'].includes(fromConfig.trim().toLowerCase());
    }
    return env.API_ACCESS_GUARD_ENABLED;
  }

  private getExpectedToken(): string {
    const fromConfig = this.configService?.get<string>('API_ACCESS_TOKEN');
    const resolved = fromConfig !== undefined ? fromConfig : env.API_ACCESS_TOKEN;
    return (resolved || '').trim();
  }

  private isInfrastructureProbe(request: Request): boolean {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return false;
    }
    const urlPath = (request.originalUrl || request.url || '').split('?')[0];
    return urlPath === '/api/health/live' || urlPath === '/api/health/ready';
  }

  private isSignedExternalWebhook(request: Request): boolean {
    const urlPath = (request.originalUrl || request.url || '').split('?')[0];
    if (
      urlPath.endsWith('/payments/webhooks/gpay') &&
      (Boolean(this.getHeader(request, 'webhook-secret-key')) ||
        Boolean(this.getHeader(request, 'x-gpay-signature')))
    ) {
      return true;
    }
    if (
      urlPath.endsWith('/virtual-cards/topups/webhook') &&
      (Boolean(this.getHeader(request, 'webhook-secret-key')) ||
        Boolean(this.getHeader(request, 'x-topup-signature')) ||
        Boolean(this.getHeader(request, 'x-webhook-signature')))
    ) {
      return true;
    }
    return false;
  }

  private getHeader(request: Request, name: string): string | undefined {
    const val = request.headers?.[name.toLowerCase()];
    if (Array.isArray(val)) return val[0]?.trim();
    return typeof val === 'string' ? val.trim() : undefined;
  }

  private stripBearerPrefix(value: string): string {
    const trimmed = value.trim();
    const match = trimmed.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : trimmed;
  }

  private constantTimeEquals(a: string, b: string): boolean {
    const digestA = crypto.createHash('sha256').update(a).digest();
    const digestB = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(digestA, digestB);
  }
}

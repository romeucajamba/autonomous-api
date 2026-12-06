import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { JwtPayload } from '../types/jwt-payload.type.js';
import { RedisService } from '../../infra/redis/redis.service.js';
import { env } from '../../config/env.config.js';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
    private readonly configService: ConfigService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const token = this.extractTokenFromHeader(request);

    if (!token) {
      throw new UnauthorizedException('Token de autenticação não fornecido.');
    }

    let payload: JwtPayload | undefined;
    const primarySecret = this.configService.get<string>('JWT_SECRET') || env.JWT_SECRET;
    const previousSecret = (
      this.configService.get<string>('JWT_SECRET_PREVIOUS') ||
      process.env.JWT_SECRET_PREVIOUS ||
      env.JWT_SECRET_PREVIOUS ||
      ''
    ).trim();
    const secretsToTry = [primarySecret, previousSecret].filter(
      (s, idx, arr) => Boolean(s) && arr.indexOf(s) === idx,
    );

    for (const secret of secretsToTry) {
      try {
        payload = await this.jwtService.verifyAsync<JwtPayload>(token, {
          secret,
        });
        break;
      } catch {
        // tenta a chave anterior (se existir) para rotação sem downtime
      }
    }

    if (!payload) {
      throw new UnauthorizedException('Sessão expirada ou token inválido.');
    }

    // Impede que um Refresh Token seja utilizado como Access Token
    if (payload.tokenType === 'refresh') {
      throw new UnauthorizedException(
        'Token inválido para autenticação de recurso. Utilize um Access Token.',
      );
    }

    // Verifica se as sessões anteriores do utilizador ou a sessão específica (sid) foram revogadas
    if (this.redisService && payload.sub) {
      try {
        if (payload.sid) {
          const isSessionRevoked = await this.redisService.get<string>(
            `auth:session_revoked:${payload.sid}`,
          );
          if (isSessionRevoked) {
            throw new UnauthorizedException(
              'Esta sessão foi encerrada remotamente. Por favor, inicie sessão novamente.',
            );
          }
        }

        if (payload.iat) {
          const revokedAt = await this.redisService.get<number | string>(
            `auth:revoked_at:${payload.sub}`,
          );
          if (revokedAt !== null && revokedAt !== undefined) {
            const revokedTimestamp = Number(revokedAt);
            if (!Number.isNaN(revokedTimestamp) && payload.iat < revokedTimestamp) {
              throw new UnauthorizedException(
                'Sessão revogada ou encerrada. Por favor, inicie sessão novamente.',
              );
            }
          }
        }
      } catch (err) {
        if (err instanceof UnauthorizedException) {
          throw err;
        }
      }
    }

    // Attach user payload to request
    (request as unknown as { user: JwtPayload }).user = payload;

    return true;
  }

  private extractTokenFromHeader(request: Request): string | undefined {
    const authorization = request.headers.authorization;
    if (!authorization) {
      return undefined;
    }

    const [type, token] = authorization.split(' ');
    return type === 'Bearer' ? token : undefined;
  }
}

import crypto from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { env } from '../../config/env.config.js';
import { isOriginAllowed } from '../../config/security.config.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CSRF_COOKIE_NAME = 'XSRF-TOKEN';
const CSRF_TTL_MS = 24 * 60 * 60 * 1000; // 24 horas

/**
 * Parse leve de cabeçalho Cookie sem dependências externas (`cookie-parser` não necessário).
 */
export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;

  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = pair.slice(0, eqIndex).trim();
    const rawVal = pair.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function getCsrfSecret(): string {
  const dedicated = (process.env.CSRF_SECRET || env.CSRF_SECRET || '').trim();
  const base = dedicated || process.env.JWT_SECRET || env.JWT_SECRET;
  return crypto
    .createHash('sha256')
    .update(`autonomous:csrf:${base}`)
    .digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Gera um token CSRF assinado com HMAC-SHA256 (formato: `<nonce>.<issuedAt>.<hmac>`).
 */
export function generateSignedCsrfToken(): string {
  const nonce = crypto.randomBytes(20).toString('hex');
  const issuedAt = Date.now().toString();
  const payload = `${nonce}.${issuedAt}`;
  const sig = crypto
    .createHmac('sha256', getCsrfSecret())
    .update(payload)
    .digest('hex');
  return `${payload}.${sig}`;
}

/**
 * Valida integridade HMAC e expiração (24h) de um token CSRF assinado.
 */
export function verifySignedCsrfToken(token?: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return false;
  const [nonce, issuedAtStr, providedSig] = parts;
  if (!nonce || !issuedAtStr || !providedSig) return false;

  const issuedAt = Number(issuedAtStr);
  if (!Number.isFinite(issuedAt) || Date.now() - issuedAt > CSRF_TTL_MS || issuedAt > Date.now() + 60_000) {
    return false;
  }

  const expectedSig = crypto
    .createHmac('sha256', getCsrfSecret())
    .update(`${nonce}.${issuedAtStr}`)
    .digest('hex');

  return safeEqual(providedSig, expectedSig);
}

/**
 * Define o cookie XSRF-TOKEN com atributos seguros (`SameSite=Strict`, `Path=/`, `Secure` em produção).
 */
export function attachCsrfCookie(res: Response, token: string): void {
  const isProd = (process.env.NODE_ENV || env.NODE_ENV) === 'production';
  const parts = [
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'SameSite=Strict',
    `Max-Age=${Math.floor(CSRF_TTL_MS / 1000)}`,
  ];
  if (isProd) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

/**
 * Guarda global de protecção contra CSRF (Cross-Site Request Forgery).
 *
 * Comportamento inteligente sem quebrar clientes API stateless (Mobile / Swagger / Parceiros):
 * - Pedidos de leitura (GET/HEAD/OPTIONS): permitidos.
 * - Pedidos mutantes (POST/PUT/PATCH/DELETE) SEM cookies: permitidos (autenticação stateless via Bearer JWT).
 * - Pedidos mutantes COM cookies de sessão/CSRF (ex.: clientes web baseados em cookies):
 *   1. Valida `Origin` (ou `Referer`) contra a allowlist configurada em `CORS_ORIGIN`.
 *   2. Exige Double-Submit Cookie CSRF válido: `Cookie: XSRF-TOKEN=<token>` deve coincidir em tempo
 *      constante com o cabeçalho `X-CSRF-Token` (ou `X-XSRF-Token`) e possuir assinatura HMAC-SHA256 válida.
 * - Webhooks externos assinados por HMAC (`/webhooks/`) são isentos.
 */
@Injectable()
export class CsrfProtectionGuard implements CanActivate {
  private readonly logger = new Logger(CsrfProtectionGuard.name);

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;

    const req = context.switchToHttp().getRequest<Request>();
    const method = (req.method || 'GET').toUpperCase();
    if (!MUTATING_METHODS.has(method)) {
      return true;
    }

    const path = (req.originalUrl || req.url || '').split('?')[0] || '';
    if (path.includes('/webhooks/')) {
      return true;
    }

    const cookieHeader = req.headers?.cookie;
    if (!cookieHeader || !cookieHeader.trim()) {
      // Cliente puramente stateless (Authorization: Bearer) — não vulnerável a CSRF via cookie
      return true;
    }

    const cookies = parseCookieHeader(cookieHeader);
    const hasSessionOrCsrfCookie = Object.keys(cookies).some((name) =>
      /^(xsrf-token|csrf|session|sid|connect\.sid|access_token|refresh_token|auth|autonomous_)/i.test(
        name,
      ),
    );

    // Se o cliente enviou Authorization Bearer explícito e nenhum cookie de sessão/CSRF está presente, permite
    const authHeader = String(req.headers?.authorization || '');
    if (authHeader.startsWith('Bearer ') && !hasSessionOrCsrfCookie) {
      return true;
    }

    // 1. Verificar Origin / Referer quando presentes (em modo estrito)
    const origin = typeof req.headers?.origin === 'string' ? req.headers.origin.trim() : '';
    const referer = typeof req.headers?.referer === 'string' ? req.headers.referer.trim() : '';
    const sourceOrigin = origin || this.extractOriginFromReferer(referer);
    const configuredOrigins = (process.env.CORS_ORIGIN || env.CORS_ORIGIN || '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    const allowAll =
      process.env.CORS_ALLOW_ALL !== undefined
        ? ['true', '1', 'yes', 'on'].includes(process.env.CORS_ALLOW_ALL.toLowerCase())
        : env.CORS_ALLOW_ALL;

    if (sourceOrigin && !isOriginAllowed(sourceOrigin, configuredOrigins, allowAll)) {
      this.logger.warn(
        `[CSRF_BLOCKED] Origem não autorizada em pedido com cookie: origin=${sourceOrigin} | path=${path}`,
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: 'CSRF_ORIGIN_MISMATCH',
        message: 'Pedido bloqueado por protecção CSRF: origem não autorizada.',
      });
    }

    // 2. Verificar Double-Submit CSRF Token assinado com HMAC-SHA256
    const cookieToken = cookies[CSRF_COOKIE_NAME] || cookies['autonomous_csrf'] || '';
    const headerToken = String(
      req.headers?.['x-csrf-token'] || req.headers?.['x-xsrf-token'] || '',
    ).trim();

    if (
      !cookieToken ||
      !headerToken ||
      !safeEqual(cookieToken, headerToken) ||
      !verifySignedCsrfToken(headerToken)
    ) {
      this.logger.warn(
        `[CSRF_BLOCKED] Token CSRF ausente ou inválido em pedido com cookie | method=${method} | path=${path}`,
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: 'CSRF_VALIDATION_FAILED',
        message:
          'Token CSRF ausente ou inválido. Obtenha um token válido em GET /api/security/csrf-token e envie-o no cabeçalho X-CSRF-Token.',
      });
    }

    return true;
  }

  private extractOriginFromReferer(referer: string): string {
    if (!referer) return '';
    try {
      return new URL(referer).origin;
    } catch {
      return '';
    }
  }
}

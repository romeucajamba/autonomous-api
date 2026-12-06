import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiThrottlerGuard } from './throuttler.guard.js';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';
import { GlobalExceptionFilter } from '../filters/global-exception.js';

function createMockContext(req: Record<string, any>) {
  const headers: Record<string, string | number> = {};
  const res = {
    header: vi.fn((name: string, val: string | number) => {
      headers[name] = val;
    }),
    setHeader: vi.fn((name: string, val: string | number) => {
      headers[name] = val;
    }),
    getHeader: vi.fn((name: string) => headers[name]),
    headers,
  };

  const context = {
    getType: () => 'http',
    getHandler: () => function mockHandler() {},
    getClass: () => class MockController {},
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
  } as any;

  return { context, res, headers };
}

describe('Rate Limiting Distribuído (Secção 25)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.THROTTLE_MULTIPLIER_MOBILE = '1.5';
    process.env.THROTTLE_MULTIPLIER_PARTNER = '3';
    process.env.THROTTLE_MULTIPLIER_PUBLIC = '0.6';
    process.env.THROTTLE_IP_CEILING_MULTIPLIER = '2';
    process.env.PARTNER_API_KEYS = 'partner_key_alpha_2026,partner_key_beta_2026';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('RedisThrottlerStorage (Distribuído + Auto-Reparo TTL + BlockDuration + Fallback)', () => {
    it('deve sincronizar contadores no Redis, reparar TTL ausente (-1) e ativar blockDuration ao exceder limite', async () => {
      const store = new Map<string, number>();
      const blocks = new Map<string, number>();

      const mockRedis = {
        pttl: vi.fn(async (key: string) => {
          if (key.startsWith('throttle:block:')) {
            return blocks.has(key) ? blocks.get(key)! : -2;
          }
          // Simula chave órfã sem TTL na 2.ª chamada para testar auto-reparo
          if (store.get(key) === 2) return -1;
          return 45_000;
        }),
        incr: vi.fn(async (key: string) => {
          const next = (store.get(key) || 0) + 1;
          store.set(key, next);
          return next;
        }),
        expire: vi.fn().mockResolvedValue(true),
        set: vi.fn(async (key: string, _val: string, ttlSec: number) => {
          blocks.set(key, ttlSec * 1000);
          return 'OK';
        }),
      };

      const storage = new RedisThrottlerStorage(mockRedis as any);

      const r1 = await storage.increment('k1', 60_000, 2, 120_000, 'default');
      expect(r1.totalHits).toBe(1);
      expect(r1.isBlocked).toBe(false);
      expect(mockRedis.expire).toHaveBeenCalledTimes(1);

      // 2.ª chamada com pttl=-1 deve acionar auto-reparo de EXPIRE
      const r2 = await storage.increment('k1', 60_000, 2, 120_000, 'default');
      expect(r2.totalHits).toBe(2);
      expect(mockRedis.expire).toHaveBeenCalledTimes(2);

      // 3.ª chamada excede limite (2) e grava bloqueio de 120s no Redis
      const r3 = await storage.increment('k1', 60_000, 2, 120_000, 'default');
      expect(r3.totalHits).toBe(3);
      expect(r3.isBlocked).toBe(true);
      expect(r3.timeToBlockExpire).toBe(120);

      // 4.ª chamada encontra blockKey ativo no Redis
      const r4 = await storage.increment('k1', 60_000, 2, 120_000, 'default');
      expect(r4.isBlocked).toBe(true);
      expect(r4.timeToBlockExpire).toBe(120);
    });

    it('deve aplicar fallback em memória com suporte a blockDuration quando Redis falhar', async () => {
      const brokenRedis = {
        pttl: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
        incr: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
        expire: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
        set: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      };

      const storage = new RedisThrottlerStorage(brokenRedis as any);

      const r1 = await storage.increment('fallback-key', 60_000, 1, 90_000, 'default');
      expect(r1.totalHits).toBe(1);
      expect(r1.isBlocked).toBe(false);

      const r2 = await storage.increment('fallback-key', 60_000, 1, 90_000, 'default');
      expect(r2.totalHits).toBe(2);
      expect(r2.isBlocked).toBe(true);
      expect(r2.timeToBlockExpire).toBe(90);
    });
  });

  describe('ApiThrottlerGuard (IP, Utilizador Autenticado, Tipos de Cliente & 429 Retry-After)', () => {
    it('deve classificar corretamente tipos de cliente e aplicar limites diferenciados sem relaxar rotas sensíveis', () => {
      const storage = { increment: vi.fn() } as any;
      const guard = new ApiThrottlerGuard({ throttlers: [] }, storage, new Reflector());

      // Partner verificado via X-Partner-Key
      expect(
        guard.resolveClientTier({ headers: { 'x-partner-key': 'partner_key_alpha_2026' } }, null),
      ).toBe('partner');
      // Chave parceira inválida não promove para partner
      expect(
        guard.resolveClientTier({ headers: { 'x-partner-key': 'invalid-key' } }, null),
      ).toBe('public');
      // App móvel
      expect(
        guard.resolveClientTier({ headers: { 'x-client-type': 'mobile' } }, { sub: 'u1' }),
      ).toBe('mobile');
      expect(
        guard.resolveClientTier({ headers: { origin: 'capacitor://localhost' } }, null),
      ).toBe('mobile');
      // Web autenticado
      expect(guard.resolveClientTier({ headers: {} }, { sub: 'u1' })).toBe('web');
      // Público anónimo
      expect(guard.resolveClientTier({ headers: {} }, null)).toBe('public');

      // Rotas gerais (base 100): public=60, web=100, mobile=150, partner=300
      expect(guard.computeEffectiveLimit(100, 'public', false)).toBe(60);
      expect(guard.computeEffectiveLimit(100, 'web', false)).toBe(100);
      expect(guard.computeEffectiveLimit(100, 'mobile', false)).toBe(150);
      expect(guard.computeEffectiveLimit(100, 'partner', false)).toBe(300);

      // Rotas sensíveis (ex.: login = 5/min): mobile/web/public mantêm 5 estrito!
      expect(guard.computeEffectiveLimit(5, 'public', true)).toBe(5);
      expect(guard.computeEffectiveLimit(5, 'web', true)).toBe(5);
      expect(guard.computeEffectiveLimit(5, 'mobile', true)).toBe(5);
      expect(guard.computeEffectiveLimit(5, 'partner', true)).toBe(10);
    });

    it('deve identificar utilizador autenticado via JWT antes do JwtAuthGuard e bloquear com 429 + Retry-After', async () => {
      const hits = new Map<string, number>();
      const storage = {
        increment: vi.fn(async (key: string, ttl: number) => {
          const next = (hits.get(key) || 0) + 1;
          hits.set(key, next);
          return {
            totalHits: next,
            timeToExpire: Math.ceil(ttl / 1000),
            isBlocked: false,
            timeToBlockExpire: 0,
          };
        }),
      } as any;

      const mockJwtService = {
        verifyAsync: vi.fn().mockResolvedValue({
          sub: 'usr-mobile-42',
          role: 'CLIENT',
          tokenType: 'access',
        }),
      } as any;

      const guard = new ApiThrottlerGuard(
        { throttlers: [] },
        storage,
        new Reflector(),
        mockJwtService,
      );

      // Mesmo rodando de dois IPs diferentes, o mesmo utilizador autenticado é bloqueado no 3.º pedido (limite sensível = 2)
      const makeCall = (ip: string) => {
        const { context, headers } = createMockContext({
          headers: {
            authorization: 'Bearer fake.jwt.token',
            'x-forwarded-for': ip,
            'x-client-type': 'mobile',
          },
        });
        return {
          headers,
          promise: (guard as any).handleRequest({
            context,
            limit: 2,
            ttl: 60_000,
            throttler: { name: 'default', limit: 2, ttl: 60_000 },
            blockDuration: 0,
            generateKey: (_ctx: any, suffix: string, name: string) => `${name}:${suffix}`,
          }),
        };
      };

      const call1 = makeCall('197.216.10.1');
      await expect(call1.promise).resolves.toBe(true);
      expect(call1.headers['X-RateLimit-Limit']).toBe(2);
      expect(call1.headers['X-RateLimit-Remaining']).toBe(1);
      expect(call1.headers['X-RateLimit-Tier']).toBe('mobile');
      expect(call1.headers['X-RateLimit-Scope']).toBe('ip+user');

      const call2 = makeCall('197.216.10.2');
      await expect(call2.promise).resolves.toBe(true);
      expect(call2.headers['X-RateLimit-Remaining']).toBe(0);

      // 3.ª tentativa do mesmo utilizador num 3.º IP diferente deve disparar 429 + Retry-After!
      const call3 = makeCall('197.216.10.3');
      let thrown: HttpException | undefined;
      try {
        await call3.promise;
      } catch (err) {
        thrown = err as HttpException;
      }

      expect(thrown).toBeInstanceOf(HttpException);
      expect(thrown!.getStatus()).toBe(429);
      expect(call3.headers['Retry-After']).toBe(60);
      expect(call3.headers['X-RateLimit-Remaining']).toBe(0);

      // Verifica padronização final pelo GlobalExceptionFilter
      const filter = new GlobalExceptionFilter();
      const jsonMock = vi.fn();
      const setHeaderMock = vi.fn();
      filter.catch(thrown, {
        switchToHttp: () => ({
          getResponse: () => ({
            status: vi.fn().mockReturnValue({ json: jsonMock }),
            setHeader: setHeaderMock,
            getHeader: vi.fn().mockReturnValue(undefined),
          }),
          getRequest: () => ({
            method: 'POST',
            url: '/requests',
            requestId: 'req-429-test',
            headers: {},
          }),
        }),
      } as any);

      expect(setHeaderMock).toHaveBeenCalledWith('Retry-After', '60');
      const body429 = jsonMock.mock.calls[0][0];
      expect(body429.statusCode).toBe(429);
      expect(body429.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(body429.details.retryAfterSeconds).toBe(60);
      expect(body429.details.clientTier).toBe('mobile');
      expect(body429.details.scope).toBe('user');
    });
  });
});

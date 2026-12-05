import { describe, it, expect, vi } from 'vitest';
import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { ApiAccessGuard } from './api-access.guard.js';

const STRONG_TEST_TOKEN =
  'aut_api_9f8e7d6c5b4a3928171605f4e3d2c1b0a9f8e7d6c5b4a3928171605f4e3d2c1b';

function createHttpContext(options: {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
}): ExecutionContext {
  const req = {
    method: options.method || 'GET',
    url: options.url || '/categories',
    originalUrl: options.url || '/categories',
    headers: options.headers || {},
  };
  return {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

describe('ApiAccessGuard', () => {
  const mockConfig = {
    get: (key: string) => {
      if (key === 'API_ACCESS_GUARD_ENABLED') return true;
      if (key === 'API_ACCESS_TOKEN') return STRONG_TEST_TOKEN;
      if (key === 'JWT_SECRET') return 'test_jwt_secret_key_with_at_least_32_characters';
      return undefined;
    },
  } as any;

  it('deve bloquear requisição sem token/hash Bearer com 401 e mensagem clara', async () => {
    const guard = new ApiAccessGuard(mockConfig);
    const ctx = createHttpContext({ headers: {} });

    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(ctx)).rejects.toThrow(/Bearer/i);
  });

  it('deve bloquear requisição com token/hash inválido', async () => {
    const guard = new ApiAccessGuard(mockConfig);
    const ctx = createHttpContext({
      headers: { authorization: 'Bearer token_errado_qualquer' },
    });

    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('deve permitir acesso quando Authorization: Bearer <API_ACCESS_TOKEN> é válido', async () => {
    const guard = new ApiAccessGuard(mockConfig);
    const ctx = createHttpContext({
      headers: { authorization: `Bearer ${STRONG_TEST_TOKEN}` },
    });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('deve permitir acesso quando X-API-Access-Token: Bearer <API_ACCESS_TOKEN> é válido (mesmo junto com JWT)', async () => {
    const guard = new ApiAccessGuard(mockConfig);
    const ctx = createHttpContext({
      headers: {
        'x-api-access-token': `Bearer ${STRONG_TEST_TOKEN}`,
        authorization: 'Bearer user-jwt-token',
      },
    });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('deve permitir acesso quando Authorization contém um JWT de utilizador válido assinado pelo servidor', async () => {
    const mockJwtService = {
      verifyAsync: vi.fn().mockResolvedValue({
        sub: 'usr-1',
        role: 'CLIENT',
        tokenType: 'access',
      }),
    } as any;
    const guard = new ApiAccessGuard(mockConfig, mockJwtService);
    const ctx = createHttpContext({
      headers: { authorization: 'Bearer valid.server.jwt' },
    });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('deve permitir preflight CORS (OPTIONS) sem exigir token', async () => {
    const guard = new ApiAccessGuard(mockConfig);
    const ctx = createHttpContext({ method: 'OPTIONS', headers: {} });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('deve permitir webhook GPAY com webhook-secret-key ou x-gpay-signature e bloquear sem autenticação', async () => {
    const guard = new ApiAccessGuard(mockConfig);

    const gpaySecretCtx = createHttpContext({
      method: 'POST',
      url: '/payments/webhooks/gpay',
      headers: { 'webhook-secret-key': 'gpaygo_webhook_secret_from_panel' },
    });
    await expect(guard.canActivate(gpaySecretCtx)).resolves.toBe(true);

    const signedCtx = createHttpContext({
      method: 'POST',
      url: '/payments/webhooks/gpay',
      headers: { 'x-gpay-signature': 'sha256=abcdef' },
    });
    await expect(guard.canActivate(signedCtx)).resolves.toBe(true);

    const unsignedCtx = createHttpContext({
      method: 'POST',
      url: '/payments/webhooks/gpay',
      headers: {},
    });
    await expect(guard.canActivate(unsignedCtx)).rejects.toThrow(UnauthorizedException);
  });

  it('deve permitir sondas de infraestrutura (/api/health/live e /api/health/ready), mantendo /api/health protegido', async () => {
    const guard = new ApiAccessGuard(mockConfig);

    await expect(
      guard.canActivate(createHttpContext({ method: 'GET', url: '/api/health/live' })),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(createHttpContext({ method: 'GET', url: '/api/health/ready' })),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(createHttpContext({ method: 'GET', url: '/api/health' })),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('deve deixar passar quando API_ACCESS_GUARD_ENABLED=false', async () => {
    const disabledConfig = {
      get: (key: string) => {
        if (key === 'API_ACCESS_GUARD_ENABLED') return false;
        if (key === 'API_ACCESS_TOKEN') return STRONG_TEST_TOKEN;
        return undefined;
      },
    } as any;
    const guard = new ApiAccessGuard(disabledConfig);
    const ctx = createHttpContext({ headers: {} });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });
});

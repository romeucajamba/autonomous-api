import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InternalServerErrorException,
  ValidationPipe,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IsString } from 'class-validator';
import {
  buildHelmetOptions,
  buildValidationPipeOptions,
  isOriginAllowed,
} from '../../config/security.config.js';
import { InputSanitizationPipe } from '../../common/pipes/input-sanitization.pipe.js';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.js';
import { SecretsManagerService } from './secrets-manager.service.js';
import { WebhookSignatureService } from './webhook-signature.service.js';
import { AppController } from '../../bootstrap/app.controller.js';
import { AppService } from '../../bootstrap/app.service.js';

class StrictSampleDto {
  @IsString()
  name!: string;
}

describe('Segurança a Nível de API (Secção 24)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('deve configurar Helmet com CSP, HSTS em produção, X-Frame-Options DENY e NoSniff', () => {
    const prodHelmet = buildHelmetOptions({ isProduction: true, swaggerEnabled: false });
    expect(prodHelmet.frameguard).toEqual({ action: 'deny' });
    expect(prodHelmet.noSniff).toBe(true);
    expect(prodHelmet.hidePoweredBy).toBe(true);
    expect(prodHelmet.hsts).toEqual({
      maxAge: 31_536_000,
      includeSubDomains: true,
      preload: true,
    });
    const csp = prodHelmet.contentSecurityPolicy as { directives: Record<string, unknown> };
    expect(csp.directives.defaultSrc).toEqual(["'self'"]);
    expect(csp.directives.scriptSrc).toEqual(["'self'"]);
    expect(csp.directives.frameAncestors).toEqual(["'none'"]);
  });

  it('deve restringir CORS estritamente aos domínios autorizados quando CORS_ALLOW_ALL=false', () => {
    const allowed = ['https://app.autonomous.ao', '*.autonomous.ao'];
    expect(isOriginAllowed('https://app.autonomous.ao', allowed, false)).toBe(true);
    expect(isOriginAllowed('https://admin.autonomous.ao', allowed, false)).toBe(true);
    expect(isOriginAllowed('capacitor://localhost', allowed, false)).toBe(true);
    expect(isOriginAllowed('https://evil-attacker.com', allowed, false)).toBe(false);
    expect(isOriginAllowed('https://autonomous.ao.evil.com', allowed, false)).toBe(false);
  });

  it('deve sanitizar XSS, null bytes e prototype pollution preservando passwords, e bloquear Mass Assignment', async () => {
    const sanitizer = new InputSanitizationPipe();
    const dirty = JSON.parse(
      '{"name":"  <script>alert(1)</script>João  ","bio":"javascript:alert(2) onerror=hack()","password":"<Sec#123>","__proto__":{"isAdmin":true}}',
    );
    const cleaned = sanitizer.transform(dirty, { type: 'body' }) as Record<string, any>;

    expect(cleaned.name).toBe('João');
    expect(cleaned.bio).not.toContain('javascript:');
    expect(cleaned.bio).not.toContain('onerror=');
    expect(cleaned.password).toBe('<Sec#123>');
    expect(Object.prototype.hasOwnProperty.call(cleaned, '__proto__')).toBe(false);
    expect(({} as any).isAdmin).toBeUndefined();

    // Proteção contra Mass Assignment via ValidationPipe estrito
    const pipe = new ValidationPipe(buildValidationPipeOptions());
    await expect(
      pipe.transform(
        { name: 'Romeu', role: 'SUPER_ADMIN', isAdmin: true },
        { type: 'body', metatype: StrictSampleDto },
      ),
    ).rejects.toThrow();
  });

  it('deve ocultar stack traces e mensagens internas em erros 500 no ambiente de produção', () => {
    process.env.NODE_ENV = 'production';
    const filter = new GlobalExceptionFilter();

    const jsonMock = vi.fn();
    const statusMock = vi.fn().mockReturnValue({ json: jsonMock });

    const mockHost = {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusMock }),
        getRequest: () => ({
          method: 'POST',
          url: '/payments',
          requestId: 'req-prod-500',
          headers: {},
        }),
      }),
    } as any;

    filter.catch(
      new InternalServerErrorException('FATAL: relation "secret_internal_table" does not exist'),
      mockHost,
    );

    expect(statusMock).toHaveBeenCalledWith(500);
    const payload = jsonMock.mock.calls[0][0];
    expect(payload.statusCode).toBe(500);
    expect(payload.message).not.toContain('secret_internal_table');
    expect(payload.stack).toBeUndefined();
    expect(payload.details).toBeUndefined();
    expect(payload.requestId).toBe('req-prod-500');
  });

  it('deve suportar rotação dual-key de segredos sem expor valores e gerar candidatos CSPRNG', () => {
    process.env.JWT_SECRET = 'active_jwt_secret_key_very_long_1234567890';
    process.env.JWT_SECRET_PREVIOUS = 'previous_jwt_secret_key_very_long_1234567890';
    process.env.JWT_SECRET_ROTATED_AT = new Date(Date.now() - 10 * 86400_000).toISOString();
    process.env.API_ACCESS_TOKEN = 'aut_api_active_token_123456789012345678901234';
    process.env.API_ACCESS_TOKEN_PREVIOUS = 'aut_api_prev_token_123456789012345678901234';

    const secrets = new SecretsManagerService();
    expect(secrets.getJwtVerificationSecrets()).toHaveLength(2);
    expect(secrets.getApiAccessTokens()).toHaveLength(2);

    const status = secrets.getRotationStatus();
    const jwtItem = status.items.find((i) => i.name === 'JWT_SECRET')!;
    expect(jwtItem.configured).toBe(true);
    expect(jwtItem.dualKeyGraceActive).toBe(true);
    expect(jwtItem.rotationDue).toBe(false);
    // Garante que o relatório nunca contém o valor real do segredo
    expect(JSON.stringify(status)).not.toContain('active_jwt_secret_key');

    const candidate = secrets.generateRotationCandidate('jwt');
    expect(candidate.candidate.startsWith('aut_jwt_')).toBe(true);
    expect(candidate.candidate.length).toBeGreaterThan(80);
  });

  it('deve verificar assinaturas HMAC-SHA256 de webhooks, suportar rotação dual-key e bloquear replay expirado', () => {
    const verifier = new WebhookSignatureService();
    const rawBody = JSON.stringify({ event: 'transaction.updated', data: { status: 'Success' } });
    const nowTs = String(Math.floor(Date.now() / 1000));
    const oldTs = String(Math.floor(Date.now() / 1000) - 900); // 15 min atrás (expirado)

    const activeSecret = 'whsec_active_key_2026';
    const prevSecret = 'whsec_previous_key_2026';

    const validSigActive = verifier.signPayload(rawBody, activeSecret, nowTs);
    const validSigPrev = verifier.signPayload(rawBody, prevSecret, nowTs);
    const expiredSig = verifier.signPayload(rawBody, activeSecret, oldTs);

    expect(
      verifier.verifyIncomingWebhook({
        rawPayload: rawBody,
        signatureHeader: validSigActive,
        timestampHeader: nowTs,
        secrets: [activeSecret, prevSecret],
      }).valid,
    ).toBe(true);

    // Aceita chave anterior durante janela de rotação sem downtime
    expect(
      verifier.verifyIncomingWebhook({
        rawPayload: rawBody,
        signatureHeader: validSigPrev,
        timestampHeader: nowTs,
        secrets: [activeSecret, prevSecret],
      }).valid,
    ).toBe(true);

    // Rejeita payload adulterado
    expect(
      verifier.verifyIncomingWebhook({
        rawPayload: `${rawBody} `,
        signatureHeader: validSigActive,
        timestampHeader: nowTs,
        secrets: [activeSecret],
      }).valid,
    ).toBe(false);

    // Rejeita replay fora da janela de 300s
    expect(
      verifier.verifyIncomingWebhook({
        rawPayload: rawBody,
        signatureHeader: expiredSig,
        timestampHeader: oldTs,
        secrets: [activeSecret],
      }).valid,
    ).toBe(false);
  });

  it('deve servir rotas versionadas (/v1 e /v2) mantendo retrocompatibilidade sem prefixo', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        {
          provide: AppService,
          useValue: {
            getInfo: () => ({ name: 'autonomous-api', version: '0.0.1', status: 'online' }),
          },
        },
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    app.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: ['1', VERSION_NEUTRAL],
    });
    await app.init();

    const server = app.getHttpServer();

    const neutralRes = await request(server).get('/').expect(200);
    expect(neutralRes.body.name).toBe('autonomous-api');

    const v1Res = await request(server).get('/v1').expect(200);
    expect(v1Res.body.name).toBe('autonomous-api');

    const v2Res = await request(server).get('/v2/info').expect(200);
    expect(v2Res.body.apiVersion).toBe('v2');
    expect(v2Res.body.supportedVersions).toEqual(['v1', 'v2']);
    expect(v2Res.body.security.helmet).toBe(true);

    await app.close();
  });
});

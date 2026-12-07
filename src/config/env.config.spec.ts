import { describe, it, expect } from 'vitest';
import { getEnvFilePaths, validateEnv } from './env.config.js';

describe('Environment Configuration (Zod Schema)', () => {
  const validMockConfig = {
    NODE_ENV: 'development',
    PORT: '3000',
    APP_NAME: 'autonomous-api',
    DATABASE_URL: 'postgresql://autonomous:pass@localhost:5432/autonomous_db?schema=public',
    REDIS_URL: 'redis://localhost:6379/0',
    JWT_SECRET: 'min_32_characters_secret_key_for_testing_purposes_only',
    JWT_ACCESS_EXPIRATION: '15m',
    JWT_REFRESH_EXPIRATION: '7d',
    THROTTLE_TTL: '60',
    THROTTLE_LIMIT: '100',
    SWAGGER_ENABLED: 'true',
    RUN_MIGRATIONS: 'true',
    OMBALA_BASE_URL: 'https://api.useombala.ao',
    OMBALA_API_TOKEN: 'mock_test_ombala_token_xyz',
    OMBALA_FROM: '900000000',
  };

  it('deve validar e converter strings para números e booleanos com sucesso', () => {
    const parsed = validateEnv(validMockConfig);

    expect(parsed.PORT).toBe(3000);
    expect(parsed.THROTTLE_TTL).toBe(60);
    expect(parsed.THROTTLE_LIMIT).toBe(100);
    expect(parsed.SWAGGER_ENABLED).toBe(true);
    expect(parsed.RUN_MIGRATIONS).toBe(true);
    expect(parsed.NODE_ENV).toBe('development');
  });

  it('deve aceitar valores booleanos como false, 0 e off', () => {
    const parsed = validateEnv({
      ...validMockConfig,
      SWAGGER_ENABLED: 'false',
      RUN_MIGRATIONS: '0',
    });

    expect(parsed.SWAGGER_ENABLED).toBe(false);
    expect(parsed.RUN_MIGRATIONS).toBe(false);
  });

  it('deve lançar erro se DATABASE_URL estiver ausente', () => {
    const invalidConfig = { ...validMockConfig };
    delete (invalidConfig as any).DATABASE_URL;

    expect(() => validateEnv(invalidConfig)).toThrow(
      'CONFIG_VALIDATION_ERROR',
    );
  });

  it('deve lançar erro se REDIS_URL estiver ausente', () => {
    const invalidConfig = { ...validMockConfig };
    delete (invalidConfig as any).REDIS_URL;

    expect(() => validateEnv(invalidConfig)).toThrow(
      'CONFIG_VALIDATION_ERROR',
    );
  });

  it('deve lançar erro se JWT_SECRET for menor que 32 caracteres', () => {
    const invalidConfig = {
      ...validMockConfig,
      JWT_SECRET: 'curto_demais',
    };

    expect(() => validateEnv(invalidConfig)).toThrow(
      '32 caracteres',
    );
  });

  it('deve carregar as credenciais do Gateway Ombala a partir das variáveis de ambiente', () => {
    const parsed = validateEnv(validMockConfig);

    expect(parsed.OMBALA_BASE_URL).toBe('https://api.useombala.ao');
    expect(parsed.OMBALA_API_TOKEN).toBe('mock_test_ombala_token_xyz');
    expect(parsed.OMBALA_FROM).toBe('900000000');
  });

  it('deve lançar erro se OMBALA_API_TOKEN estiver ausente', () => {
    const invalidConfig = { ...validMockConfig };
    delete (invalidConfig as any).OMBALA_API_TOKEN;

    expect(() => validateEnv(invalidConfig)).toThrow(
      'CONFIG_VALIDATION_ERROR',
    );
  });

  it('deve definir LOG_FORMAT como json por padrão em produção e staging', () => {
    const prodParsed = validateEnv({
      ...validMockConfig,
      NODE_ENV: 'production',
      CORS_ORIGIN: 'https://autonomous.ao',
    });
    expect(prodParsed.LOG_FORMAT).toBe('json');

    const stagingParsed = validateEnv({
      ...validMockConfig,
      NODE_ENV: 'staging',
      CORS_ORIGIN: 'https://staging.autonomous.ao',
    });
    expect(stagingParsed.LOG_FORMAT).toBe('json');
  });

  it('deve rejeitar CORS_ORIGIN="*" em ambiente de produção quando CORS_ALLOW_ALL=false', () => {
    expect(() =>
      validateEnv({
        ...validMockConfig,
        NODE_ENV: 'production',
        CORS_ALLOW_ALL: 'false',
        CORS_ORIGIN: '*',
      }),
    ).toThrow('CORS_ORIGIN');
  });

  it('deve permitir CORS aberto em fase de integração quando CORS_ALLOW_ALL=true', () => {
    const parsed = validateEnv({
      ...validMockConfig,
      NODE_ENV: 'production',
      CORS_ALLOW_ALL: 'true',
      CORS_ORIGIN: '*',
    });
    expect(parsed.CORS_ALLOW_ALL).toBe(true);
    expect(parsed.CORS_ORIGIN).toBe('*');
  });

  it('deve rejeitar API_ACCESS_TOKEN fraco (menor que 32 caracteres)', () => {
    expect(() =>
      validateEnv({
        ...validMockConfig,
        API_ACCESS_TOKEN: 'token-fraco-123',
      }),
    ).toThrow('API_ACCESS_TOKEN');
  });

  it('deve ler exclusivamente o ficheiro .env em qualquer ambiente (sem carregar .env.development/.env.production/.env.staging)', () => {
    expect(getEnvFilePaths('development')).toEqual(['.env']);
    expect(getEnvFilePaths('staging')).toEqual(['.env']);
    expect(getEnvFilePaths('production')).toEqual(['.env']);
    expect(getEnvFilePaths('test')).toEqual(['.env']);
  });
});

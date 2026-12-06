import crypto from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { env } from '../../config/env.config.js';

export type RotatableSecretKind =
  | 'jwt'
  | 'api_access_token'
  | 'webhook_secret'
  | 'encryption_key';

export interface SecretRotationItemStatus {
  name: string;
  configured: boolean;
  dualKeyGraceActive: boolean;
  rotatedAt: string | null;
  ageDays: number | null;
  maxAgeDays: number;
  rotationDue: boolean;
  source: 'env_or_secret_file';
}

@Injectable()
export class SecretsManagerService {
  /**
   * Devolve as chaves JWT válidas para verificação (chave ativa + chave anterior durante janela de rotação)
   */
  getJwtVerificationSecrets(): string[] {
    const active = (process.env.JWT_SECRET || env.JWT_SECRET || '').trim();
    const previous = (
      process.env.JWT_SECRET_PREVIOUS ||
      env.JWT_SECRET_PREVIOUS ||
      ''
    ).trim();

    return [active, previous].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);
  }

  /**
   * Devolve os tokens de acesso globais da API válidos (ativo + anterior durante rotação)
   */
  getApiAccessTokens(): string[] {
    const active = (process.env.API_ACCESS_TOKEN || env.API_ACCESS_TOKEN || '').trim();
    const previous = (
      process.env.API_ACCESS_TOKEN_PREVIOUS ||
      env.API_ACCESS_TOKEN_PREVIOUS ||
      ''
    ).trim();

    return [active, previous].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);
  }

  /**
   * Devolve as chaves válidas para verificação de webhooks GpayGo (ativa + anterior)
   */
  getGpayWebhookSecrets(): string[] {
    const active = (
      process.env.GPAY_WEBHOOK_SECRET_KEY ||
      env.GPAY_WEBHOOK_SECRET_KEY ||
      ''
    ).trim();
    const previous = (
      process.env.GPAY_WEBHOOK_SECRET_KEY_PREVIOUS ||
      env.GPAY_WEBHOOK_SECRET_KEY_PREVIOUS ||
      ''
    ).trim();

    return [active, previous].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);
  }

  private evaluateRotationItem(
    name: string,
    activeValue: string,
    previousValue: string,
    rotatedAtRaw: string,
    maxAgeDays: number,
  ): SecretRotationItemStatus {
    const configured = Boolean(activeValue.trim());
    const dualKeyGraceActive = Boolean(previousValue.trim());
    const rotatedDate = rotatedAtRaw ? new Date(rotatedAtRaw) : null;
    const validDate = rotatedDate && !Number.isNaN(rotatedDate.getTime()) ? rotatedDate : null;
    const ageDays = validDate
      ? Math.max(0, Math.floor((Date.now() - validDate.getTime()) / (24 * 60 * 60 * 1000)))
      : null;

    const rotationDue = configured && (ageDays === null || ageDays >= maxAgeDays);

    return {
      name,
      configured,
      dualKeyGraceActive,
      rotatedAt: validDate ? validDate.toISOString() : null,
      ageDays,
      maxAgeDays,
      rotationDue,
      source: 'env_or_secret_file',
    };
  }

  /**
   * Relatório de conformidade e rotação de chaves (NUNCA expõe os valores dos segredos)
   */
  getRotationStatus() {
    const maxAgeDays = Number(
      process.env.KEY_ROTATION_MAX_AGE_DAYS || env.KEY_ROTATION_MAX_AGE_DAYS || 90,
    );

    const items: SecretRotationItemStatus[] = [
      this.evaluateRotationItem(
        'JWT_SECRET',
        process.env.JWT_SECRET || env.JWT_SECRET || '',
        process.env.JWT_SECRET_PREVIOUS || env.JWT_SECRET_PREVIOUS || '',
        process.env.JWT_SECRET_ROTATED_AT || env.JWT_SECRET_ROTATED_AT || '',
        maxAgeDays,
      ),
      this.evaluateRotationItem(
        'API_ACCESS_TOKEN',
        process.env.API_ACCESS_TOKEN || env.API_ACCESS_TOKEN || '',
        process.env.API_ACCESS_TOKEN_PREVIOUS || env.API_ACCESS_TOKEN_PREVIOUS || '',
        process.env.API_ACCESS_TOKEN_ROTATED_AT || env.API_ACCESS_TOKEN_ROTATED_AT || '',
        maxAgeDays,
      ),
      this.evaluateRotationItem(
        'GPAY_WEBHOOK_SECRET_KEY',
        process.env.GPAY_WEBHOOK_SECRET_KEY || env.GPAY_WEBHOOK_SECRET_KEY || '',
        process.env.GPAY_WEBHOOK_SECRET_KEY_PREVIOUS ||
          env.GPAY_WEBHOOK_SECRET_KEY_PREVIOUS ||
          '',
        '',
        maxAgeDays,
      ),
      this.evaluateRotationItem(
        'DATA_ENCRYPTION_KEY',
        process.env.DATA_ENCRYPTION_KEY || env.DATA_ENCRYPTION_KEY || '',
        '',
        '',
        maxAgeDays,
      ),
    ];

    return {
      evaluatedAt: new Date().toISOString(),
      policyMaxAgeDays: maxAgeDays,
      secretFilesSupported: true,
      anyRotationDue: items.some((i) => i.rotationDue),
      items,
      zeroDowntimeProcedure: [
        '1. Mova o segredo atual para *_PREVIOUS no cofre/Coolify.',
        '2. Defina o novo segredo gerado na variável principal e atualize *_ROTATED_AT com a data ISO atual.',
        '3. Após expirar a janela de graça (ex.: 7 dias para JWT_REFRESH_EXPIRATION), remova *_PREVIOUS.',
      ],
    };
  }

  /**
   * Gera um novo segredo criptograficamente seguro (CSPRNG) pronto para rotação sem downtime
   */
  generateRotationCandidate(kind: RotatableSecretKind) {
    const prefixMap: Record<RotatableSecretKind, { envVar: string; prefix: string; bytes: number }> =
      {
        jwt: { envVar: 'JWT_SECRET', prefix: 'aut_jwt_', bytes: 48 },
        api_access_token: { envVar: 'API_ACCESS_TOKEN', prefix: 'aut_api_', bytes: 48 },
        webhook_secret: { envVar: 'GPAY_WEBHOOK_SECRET_KEY', prefix: 'aut_whk_', bytes: 32 },
        encryption_key: { envVar: 'DATA_ENCRYPTION_KEY', prefix: '', bytes: 32 },
      };

    const spec = prefixMap[kind];
    const candidate = `${spec.prefix}${crypto.randomBytes(spec.bytes).toString('hex')}`;

    return {
      kind,
      targetEnvVar: spec.envVar,
      previousEnvVar: `${spec.envVar}_PREVIOUS`,
      rotatedAt: new Date().toISOString(),
      candidate,
      warning:
        'Guarde este valor exclusivamente no cofre de segredos / variáveis do Coolify. Nunca o commite no Git.',
    };
  }
}

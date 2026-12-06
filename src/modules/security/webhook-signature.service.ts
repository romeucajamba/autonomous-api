import crypto from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { env } from '../../config/env.config.js';

export interface VerifyHmacInput {
  rawPayload: Buffer | string;
  signatureHeader?: string;
  timestampHeader?: string;
  secrets: string[];
  toleranceSeconds?: number;
}

export interface WebhookVerificationResult {
  valid: boolean;
  method: 'hmac_sha256' | 'secret_key' | 'none';
  reason?: string;
}

@Injectable()
export class WebhookSignatureService {
  /**
   * Gera assinatura HMAC-SHA256 no formato `sha256=<hex>` sobre o payload bruto (com timestamp opcional)
   */
  signPayload(
    rawPayload: Buffer | string,
    secret: string,
    timestamp?: string | number,
  ): string {
    const payloadStr = Buffer.isBuffer(rawPayload)
      ? rawPayload.toString('utf8')
      : rawPayload;
    const signedContent =
      timestamp !== undefined && String(timestamp).trim() !== ''
        ? `${String(timestamp).trim()}.${payloadStr}`
        : payloadStr;

    const digest = crypto
      .createHmac('sha256', secret)
      .update(signedContent, 'utf8')
      .digest('hex');

    return `sha256=${digest}`;
  }

  /**
   * Comparação criptográfica em tempo constante via SHA-256 (imune a timing attacks)
   */
  constantTimeCompare(a: string, b: string): boolean {
    const digestA = crypto.createHash('sha256').update(a).digest();
    const digestB = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(digestA, digestB);
  }

  /**
   * Verifica chave secreta simples de webhook contra lista de segredos válidos (suporta rotação dual-key)
   */
  verifySecretKey(providedSecret?: string, secrets: string[] = []): boolean {
    const clean = providedSecret?.trim();
    if (!clean || secrets.length === 0) return false;

    return secrets.some((secret) => {
      const candidate = secret.trim();
      return Boolean(candidate) && this.constantTimeCompare(clean, candidate);
    });
  }

  /**
   * Verifica assinatura HMAC-SHA256 de payload bruto com proteção anti-replay por timestamp
   */
  verifyHmacSignature(input: VerifyHmacInput): WebhookVerificationResult {
    const rawSignature = input.signatureHeader?.trim();
    if (!rawSignature) {
      return { valid: false, method: 'hmac_sha256', reason: 'Assinatura HMAC ausente.' };
    }

    const validSecrets = input.secrets.map((s) => s.trim()).filter(Boolean);
    if (validSecrets.length === 0) {
      return {
        valid: false,
        method: 'hmac_sha256',
        reason: 'Nenhum segredo de webhook configurado no servidor.',
      };
    }

    const toleranceSec =
      input.toleranceSeconds ??
      Number(
        process.env.WEBHOOK_REPLAY_TOLERANCE_SECONDS ||
          env.WEBHOOK_REPLAY_TOLERANCE_SECONDS ||
          300,
      );

    // Proteção anti-replay quando X-Webhook-Timestamp é fornecido
    const rawTs = input.timestampHeader?.trim();
    if (rawTs) {
      const numericTs = Number(rawTs);
      const tsSeconds =
        Number.isFinite(numericTs) && numericTs > 1_000_000_000_000
          ? Math.floor(numericTs / 1000)
          : numericTs;
      const nowSeconds = Math.floor(Date.now() / 1000);

      if (!Number.isFinite(tsSeconds) || Math.abs(nowSeconds - tsSeconds) > toleranceSec) {
        return {
          valid: false,
          method: 'hmac_sha256',
          reason: `Timestamp do webhook expirado ou fora da janela de tolerância (${toleranceSec}s).`,
        };
      }
    }

    const normalizedSig = rawSignature.toLowerCase().startsWith('sha256=')
      ? rawSignature.slice(7).trim().toLowerCase()
      : rawSignature.toLowerCase();

    for (const secret of validSecrets) {
      const expectedWithTs = rawTs
        ? this.signPayload(input.rawPayload, secret, rawTs).slice(7)
        : null;
      const expectedRaw = this.signPayload(input.rawPayload, secret).slice(7);

      if (
        (expectedWithTs && this.constantTimeCompare(normalizedSig, expectedWithTs)) ||
        (!rawTs && this.constantTimeCompare(normalizedSig, expectedRaw))
      ) {
        return { valid: true, method: 'hmac_sha256' };
      }
    }

    return {
      valid: false,
      method: 'hmac_sha256',
      reason: 'Assinatura HMAC-SHA256 do payload do webhook inválida.',
    };
  }

  /**
   * Verificação unificada para webhooks de gateways de pagamento:
   * - Se houver cabeçalho HMAC (`X-Gpay-Signature` / `X-Webhook-Signature`), valida assinatura criptográfica do payload.
   * - Caso contrário, valida `webhook-secret-key` (padrão GpayGo) em tempo constante com suporte a rotação dual-key.
   */
  verifyIncomingWebhook(input: {
    rawPayload: Buffer | string;
    secretKeyHeader?: string;
    signatureHeader?: string;
    timestampHeader?: string;
    secrets: string[];
  }): WebhookVerificationResult {
    if (input.signatureHeader?.trim()) {
      return this.verifyHmacSignature({
        rawPayload: input.rawPayload,
        signatureHeader: input.signatureHeader,
        timestampHeader: input.timestampHeader,
        secrets: input.secrets,
      });
    }

    if (input.secretKeyHeader?.trim()) {
      const ok = this.verifySecretKey(input.secretKeyHeader, input.secrets);
      return ok
        ? { valid: true, method: 'secret_key' }
        : { valid: false, method: 'secret_key', reason: 'Chave secreta do webhook inválida.' };
    }

    return {
      valid: false,
      method: 'none',
      reason: 'Nenhuma credencial ou assinatura de webhook fornecida.',
    };
  }
}

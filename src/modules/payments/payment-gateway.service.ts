import crypto from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import axios from 'axios';
import { env } from '../../config/env.config.js';
import { WebhookSignatureService } from '../security/webhook-signature.service.js';

export interface GatewayChargeInput {
  paymentMethod: 'reference';
  amount: number;
  currency: string;
  requestId?: string | null;
  clientName: string;
  clientPhone?: string | null;
  clientEmail?: string | null;
  description: string;
  transactionType?: string;
  transactionId?: string;
  redirectUrl?: string;
}

export interface GpayGoApiResponse {
  success?: boolean;
  data?: {
    id?: string;
    responseStatus?: {
      successful?: boolean;
      status?: string;
      code?: number;
      message?: string;
      source?: string;
      sourceDetails?: {
        attempt?: number;
        type?: string;
        code?: string;
        message?: string;
      };
      reference?: {
        referenceNumber?: string;
        dueDate?: string;
        entity?: string;
        nib?: string | null;
      };
    };
  };
  [key: string]: unknown;
}

export interface GatewayChargeResult {
  provider: 'gpaygo' | 'gpaygo_sandbox';
  transactionId: string;
  status: 'processing' | 'succeeded' | 'payment_failed';
  paymentInstructions: Record<string, unknown>;
  rawResponse: Record<string, unknown>;
}

export type NormalizedWebhookStatus = 'succeeded' | 'failed' | 'canceled' | 'pending';

@Injectable()
export class PaymentGatewayService {
  private readonly logger = new Logger(PaymentGatewayService.name);

  constructor(
    @Optional() private readonly webhookSignatureService?: WebhookSignatureService,
  ) {}

  /**
   * Gera um transaction_id único iniciado com `AUT0N0M0S` e sufixo variável criptográfico
   * (ex.: AUT0N0M0S6772K9M4) para cada pagamento GpayGo.
   */
  generateGpayTransactionId(): string {
    const digits = crypto.randomInt(1000, 10000);
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789';
    const bytes = crypto.randomBytes(4);
    let suffix = '';
    for (let i = 0; i < bytes.length; i++) {
      suffix += alphabet[bytes[i] % alphabet.length];
    }
    return `AUT0N0M0S${digits}${suffix}`;
  }

  /**
   * Normaliza telefone angolano para 9 dígitos (ex.: "+244 943 558 106" -> "943558106")
   */
  normalizeCustomerPhone(phone?: string | null): string {
    if (!phone) return '900000000';
    const digits = phone.replace(/\D/g, '');
    if (digits.startsWith('244') && digits.length >= 12) {
      return digits.slice(3, 12);
    }
    if (digits.length >= 9) {
      return digits.slice(-9);
    }
    return digits || '900000000';
  }

  /**
   * Normaliza estados retornados pela GpayGo (API ou Webhook) para o domínio interno.
   * Reconhece variações: Success, Sucess, Sucesso, Concluído, Completed, Paid, Succeeded, Approved.
   */
  normalizeGpayStatus(rawStatus?: string | null): NormalizedWebhookStatus {
    const normalized = (rawStatus || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();

    if (
      [
        'paid',
        'succeeded',
        'success',
        'sucess',
        'sucesso',
        'concluido',
        'completed',
        'approved',
        'confirmed',
      ].includes(normalized)
    ) {
      return 'succeeded';
    }
    if (['canceled', 'cancelled', 'cancelado'].includes(normalized)) {
      return 'canceled';
    }
    if (['failed', 'falhado', 'error', 'expired', 'expirado', 'rejected', 'declined'].includes(normalized)) {
      return 'failed';
    }
    return 'pending';
  }

  /**
   * Inicia cobrança por referência na GpayGo (https://paypay-gateway.gpaygo.com/)
   * com cabeçalho `gpay-x-api: Bearer <GPAY_API_KEY>`, mantendo fallback sandbox quando
   * GPAY_API_KEY não está configurado no ambiente.
   */
  async createCharge(input: GatewayChargeInput): Promise<GatewayChargeResult> {
    const apiUrl = (process.env.GPAY_API_URL || env.GPAY_API_URL || '').trim();
    const apiKey = (process.env.GPAY_API_KEY || env.GPAY_API_KEY || '').trim();
    const txId = input.transactionId || this.generateGpayTransactionId();

    if (apiUrl && apiKey) {
      const bearerValue = /^Bearer\s+/i.test(apiKey) ? apiKey : `Bearer ${apiKey}`;
      const redirectUrl =
        input.redirectUrl ||
        (process.env.GPAY_REDIRECT_URL || env.GPAY_REDIRECT_URL || '').trim() ||
        `${(env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')}/payments/webhooks/gpay`;

      const payload = {
        amount: input.amount,
        redirect_url: redirectUrl,
        customer: {
          name: (input.clientName || 'Cliente Autonomous').trim(),
          phone: this.normalizeCustomerPhone(input.clientPhone),
          email: (input.clientEmail || 'cliente@autonomous.ao').trim(),
        },
        description: input.description,
        payment_method: 'reference',
        transaction_type: input.transactionType || 'payment',
        transaction_id: txId,
      };

      try {
        const res = await axios.post<GpayGoApiResponse>(apiUrl, payload, {
          headers: {
            'gpay-x-api': bearerValue,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        });

        const body = res.data || {};
        const responseStatus = body.data?.responseStatus;
        const ref = responseStatus?.reference;
        const gatewayId = body.data?.id || null;
        const normalizedStatus = this.normalizeGpayStatus(responseStatus?.status);

        const mappedStatus: 'processing' | 'succeeded' | 'payment_failed' =
          body.success === false ||
          responseStatus?.successful === false ||
          normalizedStatus === 'failed'
            ? 'payment_failed'
            : normalizedStatus === 'succeeded'
              ? 'succeeded'
              : 'processing';

        const dueDate =
          ref?.dueDate || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

        this.logger.log(
          `[GPAYGO_LIVE] Referência gerada na GpayGo | tx=${txId} | entity=${ref?.entity || 'N/A'} | ref=${ref?.referenceNumber || 'N/A'} | status=${responseStatus?.status || mappedStatus} | request=${input.requestId || 'direct'}`,
        );

        return {
          provider: 'gpaygo',
          transactionId: txId,
          status: mappedStatus,
          paymentInstructions: {
            gateway: 'gpaygo',
            gatewayId,
            transactionId: txId,
            entity: ref?.entity || null,
            referenceNumber: ref?.referenceNumber || null,
            reference: ref?.referenceNumber || txId,
            dueDate,
            expiresAt: dueDate,
            amount: input.amount,
            currency: input.currency,
            code: responseStatus?.code ?? null,
            gatewayStatus: responseStatus?.status || 'Pending',
            message:
              responseStatus?.message || 'A solicitação foi aceita para processamento.',
          },
          rawResponse: body as Record<string, unknown>,
        };
      } catch (err) {
        this.logger.warn(
          `[GPAYGO_FALLBACK] Gateway GpayGo indisponível ou erro HTTP, a emitir referência em modo contingência: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const referenceNumber = String(crypto.randomInt(100000000, 999999999));
    const instructions = {
      gateway: 'gpaygo_sandbox',
      gatewayId: crypto.randomUUID(),
      entity: '11445',
      referenceNumber,
      reference: referenceNumber,
      transactionId: txId,
      dueDate: expiresAt,
      expiresAt,
      amount: input.amount,
      currency: input.currency,
      gatewayStatus: 'Pending',
      message: 'A solicitação foi aceita para processamento (modo sandbox).',
    };

    return {
      provider: 'gpaygo_sandbox',
      transactionId: txId,
      status: 'processing',
      paymentInstructions: instructions,
      rawResponse: {
        success: true,
        mode: 'sandbox',
        data: {
          id: instructions.gatewayId,
          responseStatus: {
            successful: true,
            status: 'Pending',
            code: 101,
            message: instructions.message,
            source: 'REF',
            reference: {
              referenceNumber,
              dueDate: expiresAt,
              entity: '11445',
            },
          },
        },
        instructions,
      },
    };
  }

  private getWebhookSecrets(): string[] {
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
    return [active, previous].filter((s, idx, arr) => Boolean(s) && arr.indexOf(s) === idx);
  }

  /**
   * Valida a chave secreta do webhook GpayGo (`req.headers["webhook-secret-key"]`)
   * contra `GPAY_WEBHOOK_SECRET_KEY` (e `GPAY_WEBHOOK_SECRET_KEY_PREVIOUS` durante rotação) em tempo constante.
   */
  verifyWebhookSecretKey(providedSecretKey?: string): boolean {
    const secrets = this.getWebhookSecrets();
    if (!providedSecretKey || !providedSecretKey.trim() || secrets.length === 0) return false;

    if (this.webhookSignatureService) {
      return this.webhookSignatureService.verifySecretKey(providedSecretKey, secrets);
    }

    const digestProvided = crypto
      .createHash('sha256')
      .update(providedSecretKey.trim())
      .digest();
    return secrets.some((expected) => {
      const digestExpected = crypto.createHash('sha256').update(expected).digest();
      return crypto.timingSafeEqual(digestProvided, digestExpected);
    });
  }

  /**
   * Autentica o webhook GpayGo via HMAC-SHA256 (`X-Gpay-Signature` / `X-Webhook-Signature` + anti-replay `X-Webhook-Timestamp`)
   * ou via cabeçalho `webhook-secret-key` (padrão oficial GpayGo) com suporte a rotação dual-key.
   */
  verifyWebhookAuth(
    webhookSecretKey?: string,
    options?: {
      rawBody?: Buffer | string;
      signatureHeader?: string;
      timestampHeader?: string;
    },
  ): boolean {
    const secrets = this.getWebhookSecrets();
    if (secrets.length === 0) return false;

    if (options?.signatureHeader && options.rawBody !== undefined) {
      const verifier = this.webhookSignatureService ?? new WebhookSignatureService();
      const result = verifier.verifyHmacSignature({
        rawPayload: options.rawBody,
        signatureHeader: options.signatureHeader,
        timestampHeader: options.timestampHeader,
        secrets,
      });
      return result.valid;
    }

    return this.verifyWebhookSecretKey(webhookSecretKey);
  }
}

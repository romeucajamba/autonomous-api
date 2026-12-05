import crypto from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { env } from '../../config/env.config.js';

export interface GatewayChargeInput {
  paymentMethod: 'gpay_multicaixa' | 'gpay_reference' | 'bank_transfer';
  amount: number;
  currency: string;
  requestId: string;
  clientName: string;
  description: string;
}

export interface GatewayChargeResult {
  provider: string;
  transactionId: string;
  status: 'processing' | 'succeeded' | 'payment_failed';
  paymentInstructions: Record<string, unknown>;
  rawResponse: Record<string, unknown>;
}

@Injectable()
export class PaymentGatewayService {
  private readonly logger = new Logger(PaymentGatewayService.name);

  /**
   * Inicia cobrança num gateway externo (GPAY / Multicaixa Express / Transferência)
   * com fallback automático para modo sandbox quando GPAY_API_URL não está configurado
   */
  async createCharge(input: GatewayChargeInput): Promise<GatewayChargeResult> {
    const generatedRef =
      input.paymentMethod === 'bank_transfer'
        ? `TRF-${crypto.randomInt(10000000, 99999999)}`
        : `GPAY-${crypto.randomInt(10000000, 99999999)}`;

    if (
      input.paymentMethod !== 'bank_transfer' &&
      env.GPAY_API_URL &&
      env.GPAY_API_KEY
    ) {
      try {
        const res = await axios.post(
          `${env.GPAY_API_URL.replace(/\/$/, '')}/charges`,
          {
            merchantId: env.GPAY_MERCHANT_ID || undefined,
            method: input.paymentMethod,
            amount: input.amount,
            currency: input.currency,
            externalReference: input.requestId,
            customerName: input.clientName,
            description: input.description,
          },
          {
            headers: {
              Authorization: `Bearer ${env.GPAY_API_KEY}`,
              'Content-Type': 'application/json',
            },
            timeout: 8000,
          },
        );

        const data = res.data || {};
        const txId = String(data.transactionId || data.reference || generatedRef);
        this.logger.log(
          `[GPAY_LIVE] Cobrança criada no gateway GPAY (${txId}) para Request ${input.requestId}`,
        );

        return {
          provider: 'gpay',
          transactionId: txId,
          status: data.status === 'succeeded' ? 'succeeded' : 'processing',
          paymentInstructions: {
            entity: data.entity || '00123',
            reference: txId,
            expiresAt:
              data.expiresAt ||
              new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          },
          rawResponse: data,
        };
      } catch (err) {
        this.logger.warn(
          `[GPAY_FALLBACK] Gateway GPAY indisponível, a emitir referência em modo contingência: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const instructions =
      input.paymentMethod === 'bank_transfer'
        ? {
            bankName: 'BAI / BFA (Conta Escrow Autonomous)',
            iban: 'AO06004000001234567890123',
            reference: generatedRef,
            amount: input.amount,
            currency: input.currency,
            expiresAt,
          }
        : {
            gateway: 'gpay_sandbox',
            entity: '00950',
            reference: generatedRef,
            amount: input.amount,
            currency: input.currency,
            expiresAt,
          };

    return {
      provider: input.paymentMethod === 'bank_transfer' ? 'bank_transfer' : 'gpay_sandbox',
      transactionId: generatedRef,
      status: 'processing',
      paymentInstructions: instructions,
      rawResponse: { mode: 'sandbox', reference: generatedRef, instructions },
    };
  }

  /**
   * Verifica assinatura HMAC-SHA256 de webhooks recebidos do gateway GPAY
   */
  verifyWebhookSignature(payload: unknown, signature?: string): boolean {
    if (!signature) return false;
    const secret = env.GPAY_WEBHOOK_SECRET || 'gpay-dev-webhook-secret';
    const expected = crypto
      .createHmac('sha256', secret)
      .update(JSON.stringify(payload))
      .digest('hex');

    const cleanSig = signature.replace(/^sha256=/i, '');
    if (cleanSig.length !== expected.length) return false;
    return crypto.timingSafeEqual(
      Buffer.from(cleanSig, 'utf8'),
      Buffer.from(expected, 'utf8'),
    );
  }
}

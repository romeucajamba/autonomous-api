import crypto from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { PaymentGatewayService } from './payment-gateway.service.js';
import { env } from '../../config/env.config.js';

describe('PaymentGatewayService', () => {
  const service = new PaymentGatewayService();

  it('deve gerar referência GPAY em modo sandbox com instruções de pagamento', async () => {
    const result = await service.createCharge({
      paymentMethod: 'gpay_multicaixa',
      amount: 15000,
      currency: 'AOA',
      requestId: 'req-gpay-1',
      clientName: 'Ana Cliente',
      description: 'Reparação elétrica',
    });

    expect(result.transactionId).toMatch(/^GPAY-\d{8}$/);
    expect(result.status).toBe('processing');
    expect(result.paymentInstructions.amount).toBe(15000);
    expect(result.paymentInstructions.currency).toBe('AOA');
  });

  it('deve gerar instruções de transferência bancária com IBAN de escrow', async () => {
    const result = await service.createCharge({
      paymentMethod: 'bank_transfer',
      amount: 32000,
      currency: 'AOA',
      requestId: 'req-trf-1',
      clientName: 'João Cliente',
      description: 'Canalização geral',
    });

    expect(result.provider).toBe('bank_transfer');
    expect(result.transactionId).toMatch(/^TRF-\d{8}$/);
    expect(String(result.paymentInstructions.iban)).toMatch(/^AO06/);
  });

  it('deve validar assinatura HMAC-SHA256 válida e rejeitar assinatura ausente ou adulterada', () => {
    const payload = { transactionId: 'GPAY-12345678', status: 'succeeded', amount: 15000 };
    const secret = env.GPAY_WEBHOOK_SECRET || 'gpay-dev-webhook-secret';
    const validSig = crypto
      .createHmac('sha256', secret)
      .update(JSON.stringify(payload))
      .digest('hex');

    expect(service.verifyWebhookSignature(payload, validSig)).toBe(true);
    expect(service.verifyWebhookSignature(payload, `sha256=${validSig}`)).toBe(true);
    expect(service.verifyWebhookSignature(payload, undefined)).toBe(false);
    expect(service.verifyWebhookSignature(payload, '0'.repeat(64))).toBe(false);
    expect(service.verifyWebhookSignature({ ...payload, amount: 99999 }, validSig)).toBe(false);
  });
});

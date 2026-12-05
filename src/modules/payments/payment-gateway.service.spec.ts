import { describe, it, expect, vi, afterEach } from 'vitest';
import axios from 'axios';
import { PaymentGatewayService } from './payment-gateway.service.js';

describe('PaymentGatewayService (GpayGo Exclusive Reference Integration)', () => {
  const service = new PaymentGatewayService();

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.GPAY_API_KEY;
    delete process.env.GPAY_API_URL;
    delete process.env.GPAY_REDIRECT_URL;
    delete process.env.GPAY_WEBHOOK_SECRET_KEY;
  });

  it('deve gerar transaction_id único iniciado por AUT0N0M0S e variável a cada pagamento', () => {
    const id1 = service.generateGpayTransactionId();
    const id2 = service.generateGpayTransactionId();

    expect(id1).toMatch(/^AUT0N0M0S\d{4}[A-Z0-9]{4}$/);
    expect(id2).toMatch(/^AUT0N0M0S\d{4}[A-Z0-9]{4}$/);
    expect(id1).not.toBe(id2);
  });

  it('deve enviar payload oficial GpayGo com cabeçalho gpay-x-api Bearer e extrair entidade/referência/validade', async () => {
    process.env.GPAY_API_URL = 'https://paypay-gateway.gpaygo.com/';
    process.env.GPAY_API_KEY = 'test_gpay_live_token_123';
    process.env.GPAY_REDIRECT_URL = 'https://webhook-test-production-71d3.up.railway.app/test';

    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({
      data: {
        success: true,
        data: {
          id: 'b99a79af-e7da-4383-9a4e-3da30461ff9e',
          responseStatus: {
            successful: true,
            status: 'Pending',
            code: 101,
            message: 'A solicitação foi aceita para processamento.',
            source: 'REF',
            sourceDetails: { attempt: 1, type: 'NONE', code: 'NONE', message: 'OK' },
            reference: {
              referenceNumber: '534265764',
              dueDate: '2026-03-10T12:17:11',
              entity: '11445',
            },
          },
        },
      },
    } as any);

    const result = await service.createCharge({
      paymentMethod: 'reference',
      amount: 19000,
      currency: 'AOA',
      requestId: 'req-gpaygo-1',
      clientName: 'cajamba',
      clientPhone: '+244 943 558 106',
      clientEmail: 'romeucajamba07@gmail.com',
      description: 'Teste dia 14-09-2026',
      transactionType: 'payment',
      transactionId: 'AUT0N0M0S6772A9F1',
    });

    expect(postSpy).toHaveBeenCalledWith(
      'https://paypay-gateway.gpaygo.com/',
      {
        amount: 19000,
        redirect_url: 'https://webhook-test-production-71d3.up.railway.app/test',
        customer: {
          name: 'cajamba',
          phone: '943558106',
          email: 'romeucajamba07@gmail.com',
        },
        description: 'Teste dia 14-09-2026',
        payment_method: 'reference',
        transaction_type: 'payment',
        transaction_id: 'AUT0N0M0S6772A9F1',
      },
      expect.objectContaining({
        headers: expect.objectContaining({
          'gpay-x-api': 'Bearer test_gpay_live_token_123',
          'Content-Type': 'application/json',
        }),
      }),
    );

    expect(result.provider).toBe('gpaygo');
    expect(result.transactionId).toBe('AUT0N0M0S6772A9F1');
    expect(result.status).toBe('processing');
    expect(result.paymentInstructions).toMatchObject({
      gateway: 'gpaygo',
      gatewayId: 'b99a79af-e7da-4383-9a4e-3da30461ff9e',
      entity: '11445',
      referenceNumber: '534265764',
      dueDate: '2026-03-10T12:17:11',
      amount: 19000,
    });
  });

  it('deve gerar referência GpayGo em modo sandbox com prefixo AUT0N0M0S quando GPAY_API_KEY não está configurado', async () => {
    const result = await service.createCharge({
      paymentMethod: 'reference',
      amount: 15000,
      currency: 'AOA',
      requestId: 'req-gpay-1',
      clientName: 'Ana Cliente',
      description: 'Reparação elétrica',
    });

    expect(result.provider).toBe('gpaygo_sandbox');
    expect(result.transactionId).toMatch(/^AUT0N0M0S\d{4}[A-Z0-9]{4}$/);
    expect(result.status).toBe('processing');
    expect(result.paymentInstructions.amount).toBe(15000);
    expect(result.paymentInstructions.currency).toBe('AOA');
  });

  it('deve autenticar webhook GpayGo exclusivamente via cabeçalho webhook-secret-key comparado com GPAY_WEBHOOK_SECRET_KEY', () => {
    process.env.GPAY_WEBHOOK_SECRET_KEY = 'minha_secret_key_do_painel_gpaygo';

    expect(service.verifyWebhookAuth('minha_secret_key_do_painel_gpaygo')).toBe(true);
    expect(service.verifyWebhookAuth('chave_incorreta')).toBe(false);
    expect(service.verifyWebhookAuth(undefined)).toBe(false);
  });

  it('deve normalizar corretamente todas as variações de status GpayGo (Sucess, Concluído, Sucesso, Paid, Failed)', () => {
    expect(service.normalizeGpayStatus('Sucess')).toBe('succeeded');
    expect(service.normalizeGpayStatus('Success')).toBe('succeeded');
    expect(service.normalizeGpayStatus('sucesso')).toBe('succeeded');
    expect(service.normalizeGpayStatus('Concluído')).toBe('succeeded');
    expect(service.normalizeGpayStatus('concluido')).toBe('succeeded');
    expect(service.normalizeGpayStatus('paid')).toBe('succeeded');
    expect(service.normalizeGpayStatus('Completed')).toBe('succeeded');
    expect(service.normalizeGpayStatus('failed')).toBe('failed');
    expect(service.normalizeGpayStatus('expired')).toBe('failed');
    expect(service.normalizeGpayStatus('cancelled')).toBe('canceled');
    expect(service.normalizeGpayStatus('Pending')).toBe('pending');
  });
});

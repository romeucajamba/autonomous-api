import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { PaymentsController } from '../../src/modules/payments/payments.controller.js';
import { PaymentsService } from '../../src/modules/payments/payments.service.js';
import { PaymentsRepository } from '../../src/modules/payments/payments.repository.js';
import { PaymentGatewayService } from '../../src/modules/payments/payment-gateway.service.js';
import { RefundsController } from '../../src/modules/refunds/refunds.controller.js';
import { RefundsService } from '../../src/modules/refunds/refunds.service.js';
import { RefundsRepository } from '../../src/modules/refunds/refunds.repository.js';
import { FinancialAuditService } from '../../src/modules/security/financial-audit.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';
import { PrismaService } from '../../src/infra/prisma/prisma.service.js';
import { Role } from '../../src/generated/prisma/client.js';
import {
  createIntegrationApp,
  createInMemoryFinancialAuditPrisma,
  type IntegrationTestContext,
} from './test-harness.js';

describe('Integration: Fluxo Crítico GpayGo (Referência Única AUT0N0M0S, Webhook, Crédito Carteira Prestador, Reembolso & SHA-256)', () => {
  let ctx: IntegrationTestContext;
  let financialAuditService: FinancialAuditService;
  let auditLogsRef: any[];
  let clientToken: string;
  let providerToken: string;

  const clientWallet = { id: 'card-client-1', userId: 'usr-client-1', balance: 100000 };
  const providerWallet = { id: 'card-prov-1', userId: 'usr-prov-1', balance: 5000 };

  const requestsMap = new Map<string, any>();
  const paymentsMap = new Map<string, any>();
  const refundsMap = new Map<string, any>();

  beforeEach(async () => {
    clientWallet.balance = 100000;
    providerWallet.balance = 5000;
    requestsMap.clear();
    paymentsMap.clear();
    refundsMap.clear();

    requestsMap.set('req-pay-1', {
      id: 'req-pay-1',
      clientId: 'prof-client-1',
      providerId: 'prof-prov-1',
      serviceName: 'Instalação Elétrica',
      status: 'completed',
      agreedAmount: 20000,
      priceAmount: 20000,
      currency: 'AOA',
      isUrgent: false,
      client: {
        id: 'prof-client-1',
        userId: 'usr-client-1',
        name: 'Ana Cliente',
        phone: '943558106',
        user: { email: 'ana@autonomous.ao', phone: '943558106' },
      },
      provider: {
        id: 'prof-prov-1',
        userId: 'usr-prov-1',
        name: 'Pedro Eletricista',
        phone: '923000002',
        user: { email: 'pedro@autonomous.ao', phone: '923000002' },
      },
    });

    let paySeq = 1;
    let refundSeq = 1;

    const mockPaymentsRepo: Partial<PaymentsRepository> & Record<string, any> = {
      findProfileWithUserByUserId: vi.fn(async (userId: string) => {
        if (userId === 'usr-prov-1') {
          return {
            id: 'prof-prov-1',
            userId: 'usr-prov-1',
            name: 'Pedro Eletricista',
            phone: '923000002',
            user: { email: 'pedro@autonomous.ao', phone: '923000002' },
          };
        }
        return {
          id: 'prof-client-1',
          userId: 'usr-client-1',
          name: 'Ana Cliente',
          phone: '943558106',
          user: { email: 'ana@autonomous.ao', phone: '943558106' },
        };
      }),
      findLatestUnpaidRequestForProvider: vi.fn(async () => requestsMap.get('req-pay-1') ?? null),
      findLatestUnpaidRequestForClient: vi.fn(async () => requestsMap.get('req-pay-1') ?? null),
      findRequestById: vi.fn(async (id: string) => requestsMap.get(id) ?? null),
      findByRequestId: vi.fn(
        async (requestId: string) =>
          [...paymentsMap.values()].find((p) => p.requestId === requestId) ?? null,
      ),
      findById: vi.fn(async (id: string) => paymentsMap.get(id) ?? null),
      findByGpayTransactionId: vi.fn(
        async (txId: string) =>
          [...paymentsMap.values()].find(
            (p) => p.gpayTransactionId === txId || p.stripePaymentIntentId === txId,
          ) ?? null,
      ),
      createPaymentTransaction: vi.fn(async (data: any) => {
        const id = `pay-${paySeq++}`;
        const reqObj = data.requestId ? requestsMap.get(data.requestId) : null;
        if (reqObj && data.gpayTransactionId) {
          reqObj.gpayTransactionId = data.gpayTransactionId;
        }
        const payment = {
          id,
          ...data,
          status: data.status || 'processing',
          escrowStatus: data.escrowStatus || 'held',
          refundedAmount: 0,
          client: reqObj?.client || null,
          provider: reqObj?.provider || null,
          request: reqObj,
          createdAt: new Date(),
        };
        paymentsMap.set(id, payment);
        return payment;
      }),
      confirmPaymentTransaction: vi.fn(async (paymentId: string) => {
        const payment = paymentsMap.get(paymentId);
        const creditAmount = payment.providerNet ?? payment.amount;
        providerWallet.balance += creditAmount;
        payment.status = 'succeeded';
        payment.paidAt = new Date();
        payment.escrowStatus = 'released';
        payment.releasedAt = new Date();
        return payment;
      }),
      markPaymentFailed: vi.fn(async (paymentId: string, _reqId: string | null, status: string) => {
        const payment = paymentsMap.get(paymentId);
        payment.status = status;
        return payment;
      }),
    };

    const mockRefundsRepo: Partial<RefundsRepository> & Record<string, any> = {
      findPaymentForRefund: vi.fn(async (paymentId: string) => {
        const p = paymentsMap.get(paymentId);
        if (!p) return null;
        return {
          ...p,
          escrowStatus: 'held',
          refunds: [...refundsMap.values()].filter((r) => r.paymentId === paymentId),
          request: {
            ...p.request,
            disputes: [],
          },
        };
      }),
      findClientWalletCard: vi.fn(async () => clientWallet),
      processRefundAtomic: vi.fn(async (data: any) => {
        const payment = paymentsMap.get(data.paymentId);
        clientWallet.balance += data.amount;
        payment.refundedAmount = (payment.refundedAmount || 0) + data.amount;
        payment.platformNet = Math.max(0, (payment.platformNet ?? 0) - data.platformFeeReversed);
        const refundRecord = {
          id: `ref-${refundSeq++}`,
          ...data,
          status: 'processed',
          createdAt: new Date(),
        };
        refundsMap.set(refundRecord.id, refundRecord);
        return { updatedPayment: payment, refundRecord, creditedCardId: clientWallet.id };
      }),
    };

    const { prisma: auditPrisma, logs } = createInMemoryFinancialAuditPrisma();
    auditLogsRef = logs;

    const mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    const mockNotifications = { notifyUser: vi.fn().mockResolvedValue(undefined) };

    ctx = await createIntegrationApp({
      controllers: [PaymentsController, RefundsController],
      providers: [
        PaymentsService,
        PaymentGatewayService,
        RefundsService,
        FinancialAuditService,
        { provide: PaymentsRepository, useValue: mockPaymentsRepo },
        { provide: RefundsRepository, useValue: mockRefundsRepo },
        { provide: PrismaService, useValue: auditPrisma },
        { provide: AuditService, useValue: mockAudit },
        { provide: NotificationsService, useValue: mockNotifications },
      ],
    });

    financialAuditService = ctx.app.get(FinancialAuditService);
    clientToken = ctx.signToken({
      sub: 'usr-client-1',
      profileId: 'prof-client-1',
      role: Role.CLIENT,
    });
    providerToken = ctx.signToken({
      sub: 'usr-prov-1',
      profileId: 'prof-prov-1',
      role: Role.PROVIDER,
    });
  });

  afterEach(async () => {
    delete process.env.GPAY_WEBHOOK_SECRET_KEY;
    await ctx.app.close();
  });

  it('deve rejeitar pagamento sem token JWT (401) e rejeitar métodos fora da GpayGo ou campos extras (400)', async () => {
    await request(ctx.app.getHttpServer())
      .post('/payments')
      .send({ amount: 19000, payment_method: 'reference' })
      .expect(401);

    // Método não-GpayGo ("wallet") deve ser rejeitado com 400
    await request(ctx.app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${providerToken}`)
      .send({ amount: 19000, payment_method: 'wallet' })
      .expect(400);

    // Campo extra não permitido pelo contrato (somente amount e payment_method) deve devolver 400
    await request(ctx.app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${providerToken}`)
      .send({ amount: 19000, payment_method: 'reference', transaction_id: 'FORJADO' })
      .expect(400);
  });

  it('deve criar pagamento GpayGo com apenas amount e payment_method -> gerar AUT0N0M0S -> webhook Sucess credita carteira do prestador e mantém ledger SHA-256 íntegro', async () => {
    process.env.GPAY_WEBHOOK_SECRET_KEY = 'int_test_gpaygo_webhook_secret';

    // 1. Prestador cria pagamento enviando APENAS amount e payment_method ("reference")
    const createRes = await request(ctx.app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${providerToken}`)
      .send({
        amount: 20000,
        payment_method: 'reference',
      })
      .expect(201);

    const txId = createRes.body.paymentReference.transactionId;
    expect(txId).toMatch(/^AUT0N0M0S\d{4}[A-Z0-9]{4}$/);
    expect(createRes.body.paymentReference.entity).toBeDefined();
    expect(createRes.body.paymentReference.referenceNumber).toBeDefined();
    expect(createRes.body.payment.status).toBe('processing');
    expect(providerWallet.balance).toBe(5000); // ainda não creditado enquanto pendente

    // 2. Cliente consulta a referência gerada para efetuar o pagamento
    const fetchRes = await request(ctx.app.getHttpServer())
      .get('/payments/requests/req-pay-1/reference')
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(200);

    expect(fetchRes.body.paymentReference.transactionId).toBe(txId);
    expect(fetchRes.body.paymentReference.amount).toBe(20000);

    // 3. GpayGo chama webhook informando status "Sucess" -> confirma e credita carteira digital do prestador
    const webhookRes = await request(ctx.app.getHttpServer())
      .post('/payments/webhooks/gpay')
      .set('webhook-secret-key', 'int_test_gpaygo_webhook_secret')
      .send({
        event: 'transaction.updated',
        data: {
          transaction_id: txId,
          status: 'Sucess',
          amount: 20000,
          payment_method: 'reference',
          reference: {
            entity: createRes.body.paymentReference.entity,
            referenceNumber: createRes.body.paymentReference.referenceNumber,
            dueDate: createRes.body.paymentReference.dueDate,
            nib: null,
          },
        },
      })
      .expect(200);

    expect(webhookRes.body.payment.status).toBe('succeeded');
    expect(webhookRes.body.creditedToProvider).toBe(18000); // 90% líquido (10% comissão = 2.000)
    expect(providerWallet.balance).toBe(5000 + 18000);

    // 4. Ledger financeiro imutável SHA-256 íntegro e resistente a adulteração
    expect(auditLogsRef).toHaveLength(2);
    const chainOk = await financialAuditService.verifyChainIntegrity();
    expect(chainOk.valid).toBe(true);
    expect(chainOk.checkedEntries).toBe(2);

    auditLogsRef[0].amount = 999999;
    const chainBroken = await financialAuditService.verifyChainIntegrity();
    expect(chainBroken.valid).toBe(false);
    expect(chainBroken.brokenEntries.some((b) => b.id === auditLogsRef[0].id)).toBe(true);
  });

  it('deve permitir ao prestador emitir referência GpayGo por :requestId com apenas amount e payment_method e confirmar via status Concluído', async () => {
    process.env.GPAY_WEBHOOK_SECRET_KEY = 'int_test_gpaygo_webhook_secret';

    const genRes = await request(ctx.app.getHttpServer())
      .post('/payments/requests/req-pay-1/gpay-reference')
      .set('Authorization', `Bearer ${providerToken}`)
      .send({
        amount: 19000,
        payment_method: 'reference',
      })
      .expect(201);

    const txId = genRes.body.paymentReference.transactionId;
    expect(txId).toMatch(/^AUT0N0M0S\d{4}[A-Z0-9]{4}$/);

    const webhookRes = await request(ctx.app.getHttpServer())
      .post('/payments/webhooks/gpay')
      .set('webhook-secret-key', 'int_test_gpaygo_webhook_secret')
      .send({
        event: 'transaction.updated',
        data: {
          transaction_id: txId,
          status: 'Concluído',
          amount: 19000,
          payment_method: 'reference',
        },
      })
      .expect(200);

    expect(webhookRes.body.payment.status).toBe('succeeded');
    expect(providerWallet.balance).toBe(5000 + 17100);
  });
});

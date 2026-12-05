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

describe('Integration: Fluxo Crítico de Pagamento, Cupão, Escrow, Comissão, Reembolso e Auditoria SHA-256', () => {
  let ctx: IntegrationTestContext;
  let financialAuditService: FinancialAuditService;
  let auditLogsRef: any[];
  let clientToken: string;

  const clientWallet = { id: 'card-client-1', userId: 'usr-client-1', balance: 100000 };
  const providerWallet = { id: 'card-prov-1', userId: 'usr-prov-1', balance: 5000 };

  const requestsMap = new Map<string, any>();
  const paymentsMap = new Map<string, any>();
  const refundsMap = new Map<string, any>();
  const invoicesMap = new Map<string, any>();

  const promoCoupon = {
    id: 'cpn-1',
    code: 'WELCOME20',
    discountType: 'percentage',
    discountValue: 20,
    minOrderAmount: 5000,
    maxDiscountAmount: 10000,
    maxUses: 100,
    usedCount: 0,
    maxUsesPerUser: 2,
    isActive: true,
    categoryId: null,
    validFrom: new Date(Date.now() - 86400000),
    validUntil: new Date(Date.now() + 86400000),
  };

  beforeEach(async () => {
    clientWallet.balance = 100000;
    providerWallet.balance = 5000;
    requestsMap.clear();
    paymentsMap.clear();
    refundsMap.clear();
    invoicesMap.clear();
    promoCoupon.usedCount = 0;

    requestsMap.set('req-pay-1', {
      id: 'req-pay-1',
      clientId: 'prof-client-1',
      providerId: 'prof-prov-1',
      serviceName: 'Instalação Elétrica',
      status: 'completed',
      agreedAmount: 20000,
      priceAmount: 20000,
      isUrgent: false,
      client: { id: 'prof-client-1', userId: 'usr-client-1', name: 'Ana Cliente' },
      provider: { id: 'prof-prov-1', userId: 'usr-prov-1', name: 'Pedro Eletricista' },
    });

    requestsMap.set('req-pay-2', {
      id: 'req-pay-2',
      clientId: 'prof-client-1',
      providerId: 'prof-prov-1',
      serviceName: 'Pintura Interior',
      status: 'accepted',
      agreedAmount: 30000,
      priceAmount: 30000,
      isUrgent: false,
      client: { id: 'prof-client-1', userId: 'usr-client-1', name: 'Ana Cliente' },
      provider: { id: 'prof-prov-1', userId: 'usr-prov-1', name: 'Pedro Eletricista' },
    });

    let paySeq = 1;
    let refundSeq = 1;

    const mockPaymentsRepo: Partial<PaymentsRepository> & Record<string, any> = {
      findRequestById: vi.fn(async (id: string) => requestsMap.get(id) ?? null),
      findByRequestId: vi.fn(
        async (requestId: string) =>
          [...paymentsMap.values()].find((p) => p.requestId === requestId) ?? null,
      ),
      findById: vi.fn(async (id: string) => paymentsMap.get(id) ?? null),
      findCouponByCode: vi.fn(async (code: string) =>
        code === promoCoupon.code ? promoCoupon : null,
      ),
      countCouponRedemptionsByUser: vi.fn().mockResolvedValue(0),
      findUserWalletCard: vi.fn(async (userId: string) =>
        userId === 'usr-client-1' ? clientWallet : null,
      ),
      createPaymentTransaction: vi.fn(async (data: any) => {
        if (data.debitWallet) {
          if (clientWallet.balance < data.amount) {
            throw new Error('Saldo insuficiente');
          }
          clientWallet.balance -= data.amount;
        }
        if (data.couponId) promoCoupon.usedCount += 1;

        const id = `pay-${paySeq++}`;
        const reqObj = requestsMap.get(data.requestId);
        const invoice = {
          id: `inv-${id}`,
          invoiceNumber: `FT-2026-000${paySeq}`,
          paymentId: id,
          totalAmount: data.amount,
          status: 'issued',
        };
        invoicesMap.set(id, invoice);

        const payment = {
          id,
          ...data,
          platformFee: data.platformNet,
          status: data.status || 'succeeded',
          escrowStatus: data.escrowStatus || 'held',
          refundedAmount: 0,
          client: reqObj.client,
          provider: reqObj.provider,
          request: reqObj,
          invoice,
          createdAt: new Date(),
        };
        paymentsMap.set(id, payment);
        return payment;
      }),
      releasePaymentTransaction: vi.fn(async (paymentId: string) => {
        const payment = paymentsMap.get(paymentId);
        providerWallet.balance += payment.providerNet;
        payment.escrowStatus = 'released';
        payment.releasedAt = new Date();
        return payment;
      }),
    };

    const mockRefundsRepo: Partial<RefundsRepository> & Record<string, any> = {
      findPaymentForRefund: vi.fn(async (paymentId: string) => {
        const p = paymentsMap.get(paymentId);
        if (!p) return null;
        return {
          ...p,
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
        if (payment.refundedAmount >= payment.amount) {
          payment.status = 'refunded';
          payment.escrowStatus = 'refunded';
        }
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
  });

  afterEach(async () => {
    await ctx.app.close();
  });

  it('deve rejeitar pagamento sem token JWT (401 Unauthorized)', async () => {
    await request(ctx.app.getHttpServer())
      .post('/payments')
      .send({ requestId: 'req-pay-1', paymentMethod: 'wallet' })
      .expect(401);
  });

  it('deve executar pagamento com cupão -> retenção escrow -> libertação ao prestador -> reembolso parcial e manter ledger SHA-256 íntegro', async () => {
    // 1. Pagamento com cupão WELCOME20 (20% desconto sobre 20.000 = 4.000 => total 16.000 AOA)
    const payRes = await request(ctx.app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        requestId: 'req-pay-1',
        paymentMethod: 'wallet',
        couponCode: 'WELCOME20',
      })
      .expect(201);

    const payment1 = payRes.body.payment;
    expect(payment1.amount).toBe(16000);
    expect(payment1.discountAmount).toBe(4000);
    expect(payment1.platformNet).toBe(2000); // 10% sobre agreedAmount (20.000)
    expect(payment1.providerNet).toBe(18000); // prestador recebe 90% integral (plataforma absorve cupão)
    expect(payment1.escrowStatus).toBe('held');
    expect(clientWallet.balance).toBe(84000);

    // 2. Libertação de escrow para o prestador após conclusão do serviço
    const releaseRes = await request(ctx.app.getHttpServer())
      .post(`/payments/${payment1.id}/release`)
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(200);

    expect(releaseRes.body.payment.escrowStatus).toBe('released');
    expect(providerWallet.balance).toBe(5000 + 18000);

    // 3. Segundo pagamento em escrow (30.000 AOA) seguido de reembolso parcial (15.000 AOA)
    const pay2Res = await request(ctx.app.getHttpServer())
      .post('/payments')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        requestId: 'req-pay-2',
        paymentMethod: 'wallet',
      })
      .expect(201);

    const payment2 = pay2Res.body.payment;
    expect(clientWallet.balance).toBe(54000);

    const refundRes = await request(ctx.app.getHttpServer())
      .post('/refunds')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        paymentId: payment2.id,
        amount: 15000,
        reason: 'Acordo de reembolso parcial por atraso',
      })
      .expect(200);

    expect(refundRes.body.refund.refundType).toBe('partial');
    expect(refundRes.body.refund.platformFeeReversed).toBe(1500); // 50% da comissão de 3.000
    expect(clientWallet.balance).toBe(69000);

    // 4. Verificação da cadeia imutável SHA-256 no FinancialAuditLog (4 eventos financeiros)
    expect(auditLogsRef).toHaveLength(4);
    const chainOk = await financialAuditService.verifyChainIntegrity();
    expect(chainOk.valid).toBe(true);
    expect(chainOk.checkedEntries).toBe(4);

    // 5. Adulteração de 1 evento na cadeia deve ser detetada imediatamente
    auditLogsRef[1].amount = 999999;
    const chainBroken = await financialAuditService.verifyChainIntegrity();
    expect(chainBroken.valid).toBe(false);
    expect(chainBroken.brokenEntries.some((b) => b.id === auditLogsRef[1].id)).toBe(true);
  });
});

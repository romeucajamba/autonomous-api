import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { IdempotencyService } from './idempotency.service.js';
import { ReconciliationService } from './reconciliation.service.js';

describe('Secção 26 — Reconciliação Financeira, Idempotência & Replay de Webhooks', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('IdempotencyService (Pagamentos, Saques, Reembolsos)', () => {
    it('deve executar apenas uma vez para mesma Idempotency-Key + payload e rejeitar payload divergente (409)', async () => {
      const records = new Map<string, any>();
      const locks = new Set<string>();

      const mockPrisma = {
        financialIdempotencyRecord: {
          findUnique: vi.fn(async ({ where }: any) => {
            const k = `${where.scope_userId_idempotencyKey.scope}:${where.scope_userId_idempotencyKey.userId}:${where.scope_userId_idempotencyKey.idempotencyKey}`;
            return records.get(k) || null;
          }),
          create: vi.fn(async ({ data }: any) => {
            const k = `${data.scope}:${data.userId}:${data.idempotencyKey}`;
            const rec = { id: 'idem-1', ...data };
            records.set(k, rec);
            return rec;
          }),
          update: vi.fn(async ({ where, data }: any) => {
            for (const [k, rec] of records.entries()) {
              if (rec.id === where.id) {
                const updated = { ...rec, ...data };
                records.set(k, updated);
                return updated;
              }
            }
            return null;
          }),
        },
      };

      const mockRedis = {
        get: vi.fn(async (k: string) => (locks.has(k) ? '1' : null)),
        set: vi.fn(async (k: string) => {
          locks.add(k);
          return 'OK';
        }),
        del: vi.fn(async (k: string) => {
          locks.delete(k);
          return 1;
        }),
      };

      const service = new IdempotencyService(mockPrisma as any, mockRedis as any);
      const executor = vi.fn().mockResolvedValue({
        message: 'Pagamento criado',
        payment: { id: 'pay-99', amount: 19000 },
      });

      // Chave demasiado curta -> 400
      await expect(
        service.execute(
          { idempotencyKey: 'short', scope: 'payment_create', userId: 'u1', payload: { amount: 19000 } },
          executor,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      // 1.ª execução cria pagamento
      const res1 = await service.execute(
        {
          idempotencyKey: 'idem-key-payment-0001',
          scope: 'payment_create',
          userId: 'u1',
          payload: { amount: 19000, payment_method: 'reference' },
          statusCode: 201,
        },
        executor,
      );
      expect(executor).toHaveBeenCalledTimes(1);
      expect(res1.payment.id).toBe('pay-99');

      // 2.ª execução (mesma chave + mesmo payload com ordem diferente de chaves) -> replay sem reexecutar
      const res2 = (await service.execute(
        {
          idempotencyKey: 'idem-key-payment-0001',
          scope: 'payment_create',
          userId: 'u1',
          payload: { payment_method: 'reference', amount: 19000 },
          statusCode: 201,
        },
        executor,
      )) as any;
      expect(executor).toHaveBeenCalledTimes(1);
      expect(res2.idempotentReplay).toBe(true);
      expect(res2.payment.id).toBe('pay-99');

      // 3.ª execução (mesma chave + payload DIFERENTE) -> 409 Conflict!
      await expect(
        service.execute(
          {
            idempotencyKey: 'idem-key-payment-0001',
            scope: 'payment_create',
            userId: 'u1',
            payload: { amount: 25000, payment_method: 'reference' },
          },
          executor,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('ReconciliationService (Gateway, Carteiras, Webhooks & Ajustes Auditados)', () => {
    it('deve detetar divergências de extrato GpayGo, split e saldo de carteira e notificar equipa financeira', async () => {
      process.env.ALERT_EMAIL_TO = 'financeiro@autonomous.ao';

      const createdDiscrepancies: any[] = [];
      const mockPrisma = {
        reconciliationRun: {
          create: vi.fn().mockResolvedValue({ id: 'run-1', status: 'running' }),
          update: vi.fn(async ({ data }: any) => ({ id: 'run-1', ...data })),
        },
        webhookEventLog: {
          findMany: vi.fn().mockResolvedValue([]),
        },
        payment: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: 'pay-1',
              stripePaymentIntentId: 'AUT0N0M0S1111AAAA',
              amount: 19000,
              platformNet: 1900,
              providerNet: 17100,
              status: 'pending',
              escrowStatus: 'none',
              requestId: 'req-1',
              createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
              request: { id: 'req-1', status: 'completed', escrowStatus: 'none', paymentStatus: 'pending' },
            },
            {
              id: 'pay-2',
              stripePaymentIntentId: 'AUT0N0M0S2222BBBB',
              amount: 10000,
              platformNet: 1000,
              providerNet: 8500, // split errado (9500 !== 10000)
              status: 'succeeded',
              escrowStatus: 'released',
              requestId: 'req-2',
              createdAt: new Date(Date.now() - 60 * 60 * 1000),
              request: { id: 'req-2', status: 'completed', escrowStatus: 'released', paymentStatus: 'succeeded' },
            },
          ]),
        },
        card: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: 'card-ok',
              userId: 'u-ok',
              balance: 15000,
              transactions: [
                { id: 't1', direction: 'credit', amount: 20000, balanceBefore: 0, balanceAfter: 20000 },
                { id: 't2', direction: 'debit', amount: 5000, balanceBefore: 20000, balanceAfter: 15000 },
              ],
            },
            {
              id: 'card-drift',
              userId: 'u-drift',
              balance: 12000, // deveria ser 15000 (delta = -3000)
              transactions: [
                { id: 't3', direction: 'credit', amount: 15000, balanceBefore: 0, balanceAfter: 15000 },
              ],
            },
          ]),
        },
        reconciliationDiscrepancy: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn(async ({ data }: any) => {
            const item = { id: `disc-${createdDiscrepancies.length + 1}`, ...data };
            createdDiscrepancies.push(item);
            return item;
          }),
        },
      };

      const mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
      const mockEmail = { sendNotificationEmail: vi.fn().mockResolvedValue(true) };

      const service = new ReconciliationService(
        mockPrisma as any,
        mockAudit as any,
        undefined,
        mockEmail as any,
      );

      const res = await service.runReconciliation(
        {
          scope: 'full',
          lookbackHours: 24,
          gatewayStatement: [
            // pay-1 está pending internamente mas Success no gateway -> gateway_status_mismatch
            { transactionId: 'AUT0N0M0S1111AAAA', amount: 19000, status: 'Success' },
            // transação no gateway inexistente internamente -> missing_in_internal
            { transactionId: 'AUT0N0M0S9999ZZZZ', amount: 8000, status: 'Sucesso' },
          ],
        },
        'admin-fin-1',
      );

      expect(res.run.status).toBe('completed_with_discrepancies');
      expect(res.run.paymentsChecked).toBe(2);
      expect(res.run.walletsChecked).toBe(2);

      const categories = createdDiscrepancies.map((d) => d.category);
      expect(categories).toContain('gateway_status_mismatch');
      expect(categories).toContain('missing_in_internal');
      expect(categories).toContain('missing_in_gateway');
      expect(categories).toContain('split_mismatch');
      expect(categories).toContain('wallet_balance_mismatch');

      const walletDisc = createdDiscrepancies.find((d) => d.category === 'wallet_balance_mismatch');
      expect(walletDisc.entityId).toBe('card-drift');
      expect(walletDisc.expectedAmount).toBe(15000);
      expect(walletDisc.actualAmount).toBe(12000);
      expect(walletDisc.deltaAmount).toBe(-3000);

      // Alerta automático enviado à equipa financeira via Brevo
      expect(mockEmail.sendNotificationEmail).toHaveBeenCalledWith(
        'financeiro@autonomous.ao',
        expect.stringContaining('[RECONCILIAÇÃO]'),
        expect.any(String),
        'Equipa Financeira',
      );
    });

    it('deve reprocessar webhooks perdidos/falhados idempotentemente e aplicar ajuste auditado em carteira', async () => {
      const cardState = { id: 'card-1', userId: 'u-prov-1', balance: 12000, currency: 'AOA' };
      const cardTxs: any[] = [];
      const adjustments: any[] = [];

      const txProxy = {
        payment: {
          findUnique: vi.fn().mockResolvedValue({ id: 'pay-10', status: 'pending', currency: 'AOA' }),
          update: vi.fn().mockResolvedValue({ id: 'pay-10', status: 'succeeded' }),
        },
        request: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        card: {
          findFirst: vi.fn().mockResolvedValue(cardState),
          findUnique: vi.fn().mockResolvedValue(cardState),
          update: vi.fn(async ({ data }: any) => {
            cardState.balance = data.balance;
            return cardState;
          }),
        },
        cardTransaction: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn(async ({ data }: any) => {
            cardTxs.push(data);
            return { id: `ctx-${cardTxs.length}`, ...data };
          }),
        },
        reconciliationAdjustment: {
          create: vi.fn(async ({ data }: any) => {
            const adj = { id: 'adj-1', ...data };
            adjustments.push(adj);
            return adj;
          }),
        },
        reconciliationDiscrepancy: {
          update: vi.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
        },
      };

      const mockPrisma = {
        $transaction: vi.fn(async (cb: any) => cb(txProxy)),
        webhookEventLog: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: 'wh-1',
              transactionId: 'AUT0N0M0S7777WXYZ',
              signatureValid: true,
              status: 'failed',
              attempts: 1,
              payload: { data: { transaction_id: 'AUT0N0M0S7777WXYZ', status: 'Success' } },
            },
          ]),
          update: vi.fn().mockResolvedValue({ id: 'wh-1', status: 'replayed' }),
        },
        payment: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'pay-10',
            requestId: 'req-10',
            status: 'pending',
            amount: 10000,
            providerNet: 9000,
            provider: { userId: 'u-prov-1' },
            request: { id: 'req-10' },
          }),
        },
        reconciliationDiscrepancy: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'disc-wallet-1',
            entityType: 'Card',
            entityId: 'card-1',
            currency: 'AOA',
            status: 'open',
          }),
        },
        reconciliationAdjustment: {
          update: vi.fn().mockResolvedValue({ id: 'adj-1' }),
        },
      };

      const mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
      const mockFinAudit = { record: vi.fn().mockResolvedValue({ id: 'fa-1' }) };

      const service = new ReconciliationService(
        mockPrisma as any,
        mockAudit as any,
        mockFinAudit as any,
      );

      // 1. Replay de webhook falhado liquida pagamento e credita carteira (+9000 -> 21000)
      const replayRes = await service.replayPendingWebhooks({ limit: 10, actorUserId: 'admin-1' });
      expect(replayRes.replayed).toBe(1);
      expect(replayRes.failed).toBe(0);
      expect(cardState.balance).toBe(21000);
      expect(cardTxs[0].reference).toBe('AUT0N0M0S7777WXYZ');

      // 2. Ajuste manual de crédito em carteira (+3000 -> 24000) + registo em FinancialAuditLog
      const adjRes = await service.applyAdjustment(
        'disc-wallet-1',
        {
          adjustmentType: 'wallet_credit',
          amount: 3000,
          resolutionStatus: 'adjusted',
          reason: 'Acerto após conferência com extrato bancário GpayGo.',
        },
        'fin-user-1',
        '127.0.0.1',
      );

      expect(cardState.balance).toBe(24000);
      expect(adjRes.adjustment.amountDelta).toBe(3000);
      expect(adjRes.discrepancy.status).toBe('adjusted');
      expect(mockFinAudit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionType: 'reconciliation_adjustment',
          amount: 3000,
        }),
      );
    });
  });
});

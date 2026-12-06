import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { PaymentsService } from './payments.service.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

describe('Fluxos Oficiais de Pagamento — Método 1 (Cartão + Saldo Digital) & Método 2 (Referência do Prestador)', () => {
  let service: PaymentsService;
  let mockRepo: any;
  let mockAudit: any;
  let mockGateway: any;
  let mockNotifications: any;
  let mockFinancialAudit: any;

  const clientUser: JwtPayload = {
    sub: 'user-client-1',
    email: 'cliente@autonomous.ao',
    role: Role.CLIENT,
    profileId: 'prof-client-1',
    name: 'Carlos Cliente',
  };

  const providerUser: JwtPayload = {
    sub: 'user-provider-1',
    email: 'prestador@autonomous.ao',
    role: Role.PROVIDER,
    profileId: 'prof-provider-1',
    name: 'João Prestador',
  };

  beforeEach(() => {
    mockRepo = {
      findProfileWithUserByUserId: vi.fn(),
      findProfileByUserId: vi.fn(),
      findProfileById: vi.fn(),
      findRequestById: vi.fn(),
      findByRequestId: vi.fn(),
      findByGpayTransactionId: vi.fn(),
      findLatestUnpaidRequestForClient: vi.fn(),
      findLatestUnpaidRequestForProvider: vi.fn(),
      ensureActiveVirtualCardForUser: vi.fn(),
      getUserTopupUsageForAml: vi.fn().mockResolvedValue({
        dailyToppedUp: 0,
        monthlyToppedUp: 0,
      }),
      createPendingCardTopup: vi.fn(),
      findCardTopupByProviderReference: vi.fn(),
      confirmCardTopupTransaction: vi.fn(),
      markCardTopupFailed: vi.fn(),
      executeWalletToProviderTransferAtomic: vi.fn(),
      createPaymentTransaction: vi.fn(),
      confirmPaymentTransaction: vi.fn(),
      markPaymentFailed: vi.fn(),
    };

    mockAudit = {
      log: vi.fn().mockResolvedValue(undefined),
    };

    mockGateway = {
      createCharge: vi.fn().mockResolvedValue({
        provider: 'gpaygo',
        transactionId: 'AUT0N0M0S8842ABCD',
        status: 'processing',
        paymentInstructions: {
          gateway: 'gpaygo',
          gatewayId: 'gp-id-1',
          entity: '11445',
          referenceNumber: '901234567',
          dueDate: '2026-12-07T23:59:59Z',
          transactionId: 'AUT0N0M0S8842ABCD',
        },
        rawResponse: { success: true },
      }),
      verifyWebhookAuth: vi.fn().mockReturnValue(true),
      normalizeGpayStatus: vi.fn((s: string) =>
        ['sucess', 'success', 'paid', 'concluido'].includes(s.toLowerCase())
          ? 'succeeded'
          : s.toLowerCase() === 'pending'
            ? 'pending'
            : 'failed',
      ),
    };

    mockNotifications = {
      notifyUser: vi.fn().mockResolvedValue(undefined),
    };

    mockFinancialAudit = {
      record: vi.fn().mockResolvedValue(undefined),
    };

    service = new PaymentsService(
      mockRepo,
      mockAudit,
      mockGateway,
      mockNotifications,
      mockFinancialAudit,
    );
  });

  describe('Método 1A — Carregamento do Cartão do Cliente via Referência GpayGo (> 99 AOA)', () => {
    it('deve rejeitar carregamento igual ou inferior a 99 AOA', async () => {
      await expect(
        service.createWalletTopupReference({ amount: 99 }, clientUser, '127.0.0.1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('deve guardar carregamento como pending, gerar referência GpayGo e creditar cartão do cliente ao receber webhook Sucess', async () => {
      mockRepo.findProfileWithUserByUserId.mockResolvedValue({
        id: 'prof-client-1',
        name: 'Carlos Cliente',
        phone: '923111222',
        user: { name: 'Carlos Cliente', email: 'cliente@autonomous.ao', phone: '923111222' },
      });
      mockRepo.ensureActiveVirtualCardForUser.mockResolvedValue({
        id: 'card-client-1',
        userId: 'user-client-1',
        lastFour: '4455',
        balance: 0,
        currency: 'AOA',
        isActive: true,
        blockedByAdmin: false,
      });
      mockRepo.createPendingCardTopup.mockResolvedValue({
        id: 'topup-1',
        cardId: 'card-client-1',
        userId: 'user-client-1',
        amount: 15000,
        currency: 'AOA',
        method: 'gpay_reference',
        status: 'pending',
        providerReference: 'AUT0N0M0S8842ABCD',
      });

      // 1. Cliente solicita carregamento de 15.000 AOA
      const topupResult = await service.createWalletTopupReference(
        { amount: 15000 },
        clientUser,
        '192.168.1.10',
      );

      expect(mockGateway.createCharge).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentMethod: 'reference',
          amount: 15000,
          transactionType: 'topup',
        }),
      );
      expect(topupResult.topup.status).toBe('pending');
      expect(topupResult.paymentReference.entity).toBe('11445');
      expect(topupResult.paymentReference.referenceNumber).toBe('901234567');
      expect(topupResult.paymentReference.transactionId).toBe('AUT0N0M0S8842ABCD');

      // 2. GpayGo notifica via webhook após pagamento no Multicaixa Express / ATM
      mockRepo.findByGpayTransactionId.mockResolvedValue(null);
      mockRepo.findCardTopupByProviderReference.mockResolvedValue({
        id: 'topup-1',
        cardId: 'card-client-1',
        userId: 'user-client-1',
        amount: 15000,
        currency: 'AOA',
        status: 'pending',
        providerReference: 'AUT0N0M0S8842ABCD',
        user: { email: 'cliente@autonomous.ao', phone: '923111222' },
      });
      mockRepo.confirmCardTopupTransaction.mockResolvedValue({
        alreadyCompleted: false,
        topup: { id: 'topup-1', status: 'completed', amount: 15000 },
        updatedCard: { id: 'card-client-1', balance: 15000, currency: 'AOA' },
      });

      const webhookResult = await service.handleGpayWebhook(
        {
          event: 'transaction.updated',
          data: {
            transaction_id: 'AUT0N0M0S8842ABCD',
            status: 'Sucess',
            // GpayGo envia `amount` já descontado da taxa e `original_amount` com o valor real pago
            amount: 14550,
            fee_amount: 450,
            original_amount: 15000,
            reference: { entity: '11445', referenceNumber: '901234567' },
          },
        } as any,
        'valid-secret',
        '54.10.20.30',
      );

      expect((webhookResult as any).type).toBe('card_topup');
      expect((webhookResult as any).creditedToClient).toBe(15000);
      expect((webhookResult as any).card.balance).toBe(15000);
      expect(mockRepo.confirmCardTopupTransaction).toHaveBeenCalledWith(
        'topup-1',
        'gpaygo_webhook',
      );
      expect(mockFinancialAudit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionType: 'card_topup_confirmed',
          amount: 15000,
          status: 'completed',
          metadata: expect.objectContaining({
            originalAmount: 15000,
            discountedGatewayAmount: 14550,
          }),
        }),
      );
    });

    it('deve rejeitar webhook GpayGo quando original_amount divergir do valor esperado do carregamento', async () => {
      mockRepo.findByGpayTransactionId.mockResolvedValue(null);
      mockRepo.findCardTopupByProviderReference.mockResolvedValue({
        id: 'topup-1',
        cardId: 'card-client-1',
        userId: 'user-client-1',
        amount: 15000,
        currency: 'AOA',
        status: 'pending',
        providerReference: 'AUT0N0M0S8842ABCD',
      });

      await expect(
        service.handleGpayWebhook(
          {
            event: 'transaction.updated',
            data: {
              transaction_id: 'AUT0N0M0S8842ABCD',
              status: 'Sucess',
              amount: 950,
              original_amount: 1000,
            },
          } as any,
          'valid-secret',
          '54.10.20.30',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockRepo.confirmCardTopupTransaction).not.toHaveBeenCalled();
    });
  });

  describe('Método 1B — Pagamento com Saldo Digital do Cartão (Débito Cliente -> Crédito Prestador)', () => {
    it('deve debitar automaticamente o cartão do cliente e creditar a carteira do prestador via POST /payments/wallet/pay ou payment_method=wallet', async () => {
      mockRepo.findProfileWithUserByUserId.mockResolvedValue({
        id: 'prof-client-1',
        name: 'Carlos Cliente',
        phone: '923111222',
        user: { email: 'cliente@autonomous.ao', phone: '923111222' },
      });
      mockRepo.findProfileById.mockResolvedValue({
        id: 'prof-provider-1',
        userId: 'user-provider-1',
        name: 'João Prestador',
        phone: '924333444',
        user: { email: 'prestador@autonomous.ao', phone: '924333444' },
      });
      mockRepo.executeWalletToProviderTransferAtomic.mockResolvedValue({
        payment: {
          id: 'pay-wallet-1',
          amount: 10000,
          providerNet: 9000,
          platformNet: 1000,
          status: 'succeeded',
          currency: 'AOA',
        },
        invoice: { id: 'inv-1', invoiceNumber: 'INV-2026-123456' },
        clientWallet: {
          cardId: 'card-client-1',
          balanceBefore: 15000,
          balanceAfter: 5000,
          debitedAmount: 10000,
          currency: 'AOA',
        },
        providerWallet: {
          cardId: 'card-provider-1',
          balanceBefore: 0,
          balanceAfter: 9000,
          creditedAmount: 9000,
          currency: 'AOA',
        },
      });

      const res = await service.createPayment(
        {
          amount: 10000,
          payment_method: 'wallet',
          providerId: 'prof-provider-1',
          description: 'Serviço de eletricidade',
        },
        clientUser,
        '192.168.1.10',
      );

      expect(mockRepo.executeWalletToProviderTransferAtomic).toHaveBeenCalledWith(
        expect.objectContaining({
          clientUserId: 'user-client-1',
          providerUserId: 'user-provider-1',
          amount: 10000,
          providerNet: 9000,
          platformNet: 1000,
        }),
      );
      expect((res as any).clientWallet.balanceAfter).toBe(5000);
      expect((res as any).providerWallet.balanceAfter).toBe(9000);
      expect((res as any).payment.status).toBe('succeeded');
      expect(mockNotifications.notifyUser).toHaveBeenCalledTimes(2);
    });

    it('deve impedir que o utilizador transfira saldo para a sua própria carteira', async () => {
      mockRepo.findProfileWithUserByUserId.mockResolvedValue({
        id: 'prof-client-1',
        name: 'Carlos',
      });
      mockRepo.findProfileById.mockResolvedValue({
        id: 'prof-client-1',
        userId: 'user-client-1',
        name: 'Carlos',
      });

      await expect(
        service.payServiceWithWallet(
          { amount: 5000, providerId: 'prof-client-1' },
          clientUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Método 2 — Prestador gera Referência GpayGo por si -> Cliente paga -> Webhook credita Prestador', () => {
    it('deve permitir ao prestador gerar referência directa (>= 100 AOA) e receber crédito automático via webhook GpayGo', async () => {
      mockRepo.findProfileWithUserByUserId.mockResolvedValue({
        id: 'prof-provider-1',
        name: 'João Prestador',
        phone: '924333444',
        user: { email: 'prestador@autonomous.ao', phone: '924333444' },
      });
      mockRepo.ensureActiveVirtualCardForUser.mockResolvedValue({
        id: 'card-provider-1',
        userId: 'user-provider-1',
        balance: 0,
      });
      mockRepo.createPaymentTransaction.mockResolvedValue({
        id: 'pay-direct-1',
        providerId: 'prof-provider-1',
        amount: 20000,
        providerNet: 18000,
        platformNet: 2000,
        currency: 'AOA',
        status: 'processing',
        stripePaymentIntentId: 'AUT0N0M0S8842ABCD',
        gatewayProvider: 'gpaygo',
      });

      // 1. Prestador gera referência de 20.000 AOA para entregar ao cliente
      const genRes = await service.generateDirectProviderReference(
        {
          amount: 20000,
          clientName: 'Maria Cliente',
          clientPhone: '923555666',
          description: 'Pintura residencial',
        },
        providerUser,
        '10.0.0.5',
      );

      expect(genRes.paymentReference.entity).toBe('11445');
      expect(genRes.paymentReference.referenceNumber).toBe('901234567');
      expect(genRes.payment.status).toBe('processing');

      // 2. Cliente paga no Multicaixa Express/ATM -> GpayGo chama webhook
      mockRepo.findByGpayTransactionId.mockResolvedValue({
        id: 'pay-direct-1',
        requestId: null,
        providerId: 'prof-provider-1',
        amount: 20000,
        providerNet: 18000,
        platformNet: 2000,
        currency: 'AOA',
        status: 'processing',
        provider: { userId: 'user-provider-1', name: 'João Prestador' },
        client: null,
      });
      mockRepo.confirmPaymentTransaction.mockResolvedValue({
        id: 'pay-direct-1',
        status: 'succeeded',
        escrowStatus: 'released',
      });

      const whRes = await service.handleGpayWebhook(
        {
          event: 'transaction.updated',
          data: {
            transaction_id: 'AUT0N0M0S8842ABCD',
            status: 'Sucess',
            // GpayGo envia `amount` com desconto de taxa, mas `original_amount` é o valor original (20.000 AOA)
            amount: 19400,
            fee_amount: 600,
            original_amount: 20000,
            reference: { entity: '11445', referenceNumber: '901234567' },
          },
        } as any,
        'valid-secret',
        '54.10.20.30',
      );

      expect((whRes as any).creditedToProvider).toBe(18000);
      expect(mockRepo.confirmPaymentTransaction).toHaveBeenCalledWith('pay-direct-1', null);
      expect(mockFinancialAudit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionType: 'payment_confirmed',
          amount: 20000,
          metadata: expect.objectContaining({
            transactionId: 'AUT0N0M0S8842ABCD',
            referenceNumber: '901234567',
            originalAmount: 20000,
            discountedGatewayAmount: 19400,
            feeAmount: 600,
          }),
        }),
      );
      expect(mockNotifications.notifyUser).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-provider-1',
          title: expect.stringContaining('Carteira digital creditada'),
        }),
      );
    });

    it('deve identificar pagamento pelo número da referência (mesmo dentro de metadata JSON) e rejeitar divergência de referenceNumber', async () => {
      mockRepo.findByGpayTransactionId.mockResolvedValue({
        id: 'pay-ref-1',
        requestId: null,
        providerId: 'prof-provider-1',
        amount: 20000,
        providerNet: 18000,
        platformNet: 2000,
        currency: 'AOA',
        status: 'processing',
        stripePaymentIntentId: 'AUT0N0M0S8842ABCD',
        gatewayResponse: {
          transactionId: 'AUT0N0M0S8842ABCD',
          referenceNumber: '901234567',
        },
        provider: { userId: 'user-provider-1', name: 'João Prestador' },
        client: null,
      });
      mockRepo.confirmPaymentTransaction.mockResolvedValue({
        id: 'pay-ref-1',
        status: 'succeeded',
        escrowStatus: 'released',
      });

      // 1. Webhook com referenceNumber em data.metadata JSON e transaction_id ausente -> identifica e confirma!
      const okRes = await service.handleGpayWebhook(
        {
          event: 'transaction.updated',
          data: {
            transaction_id: '',
            status: 'Sucess',
            amount: 19400,
            original_amount: 20000,
            metadata: JSON.stringify({ referenceNumber: '901234567', entity: '11445' }),
          },
        } as any,
        'valid-secret',
        '54.10.20.30',
      );
      expect((okRes as any).creditedToProvider).toBe(18000);
      expect(mockRepo.findByGpayTransactionId).toHaveBeenCalledWith(null, '901234567');

      // 2. Webhook com transaction_id certo mas referenceNumber divergente -> rejeita com BadRequestException!
      await expect(
        service.handleGpayWebhook(
          {
            event: 'transaction.updated',
            data: {
              transaction_id: 'AUT0N0M0S8842ABCD',
              status: 'Sucess',
              original_amount: 20000,
              reference: { entity: '11445', referenceNumber: '999999999' },
            },
          } as any,
          'valid-secret',
          '54.10.20.30',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { RefundsService } from './refunds.service.js';
import { Role } from '../../generated/prisma/client.js';
import { BadRequestException } from '@nestjs/common';

describe('RefundsService', () => {
  let service: RefundsService;
  let mockRepo: any;
  let mockAudit: any;

  beforeEach(() => {
    mockRepo = {
      findProfileByUserId: vi.fn(),
      findPaymentForRefund: vi.fn(),
      findRefundedPayments: vi.fn(),
      processRefundAtomic: vi.fn(),
    };
    mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    service = new RefundsService(mockRepo, mockAudit);
  });

  it('deve reembolsar pagamento retido (held) e devolver saldo à carteira do cliente', async () => {
    mockRepo.findPaymentForRefund.mockResolvedValue({
      id: 'pay-1',
      requestId: 'req-1',
      clientId: 'prof-cli',
      amount: 15000,
      currency: 'AOA',
      status: 'succeeded',
      escrowStatus: 'held',
      client: { id: 'prof-cli', userId: 'usr-cli', name: 'Carlos' },
      request: { status: 'accepted' },
    });
    mockRepo.processRefundAtomic.mockResolvedValue({
      updatedPayment: {
        id: 'pay-1',
        requestId: 'req-1',
        amount: 15000,
        currency: 'AOA',
        escrowStatus: 'refunded',
      },
      creditedCardId: 'card-1',
    });

    const result = await service.createRefund(
      { paymentId: 'pay-1', reason: 'Prestador não apareceu' },
      { sub: 'usr-cli', email: 'c@t.ao', role: Role.CLIENT, profileId: 'prof-cli' },
    );

    expect(result.refund.escrowStatus).toBe('refunded');
    expect(result.refund.creditedCardId).toBe('card-1');
  });

  it('deve impedir cliente comum de pedir reembolso automático se valor já foi libertado', async () => {
    mockRepo.findPaymentForRefund.mockResolvedValue({
      id: 'pay-1',
      clientId: 'prof-cli',
      amount: 15000,
      status: 'succeeded',
      escrowStatus: 'released',
      client: { id: 'prof-cli', userId: 'usr-cli', name: 'Carlos' },
    });

    await expect(
      service.createRefund(
        { paymentId: 'pay-1', reason: 'Mudei de ideia' },
        { sub: 'usr-cli', email: 'c@t.ao', role: Role.CLIENT, profileId: 'prof-cli' },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve processar reembolso parcial revertendo comissão da plataforma proporcionalmente', async () => {
    mockRepo.findPaymentForRefund.mockResolvedValue({
      id: 'pay-2',
      requestId: 'req-2',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      amount: 20000,
      platformNet: 2000,
      serviceFee: 2000,
      providerNet: 18000,
      refundedAmount: 0,
      currency: 'AOA',
      status: 'succeeded',
      escrowStatus: 'held',
      client: { id: 'prof-cli', userId: 'usr-cli', name: 'Carlos' },
      request: { status: 'accepted', disputes: [] },
    });
    mockRepo.processRefundAtomic.mockResolvedValue({
      updatedPayment: {
        id: 'pay-2',
        requestId: 'req-2',
        amount: 20000,
        currency: 'AOA',
        escrowStatus: 'partially_refunded',
      },
      creditedCardId: 'card-1',
      refundRecord: { id: 'ref-partial-1' },
    });

    const result = await service.createRefund(
      { paymentId: 'pay-2', amount: 10000, reason: 'Acordo de reembolso parcial 50%' },
      { sub: 'usr-cli', email: 'c@t.ao', role: Role.CLIENT, profileId: 'prof-cli' },
    );

    expect(result.refund.refundType).toBe('partial');
    expect(result.refund.platformFeeReversed).toBe(1000);
    expect(result.refund.providerNetAdjusted).toBe(9000);
    expect(result.refund.escrowStatus).toBe('partially_refunded');
  });

  it('deve encaminhar reembolso para aprovação manual quando existe disputa aberta', async () => {
    mockRepo.findPaymentForRefund.mockResolvedValue({
      id: 'pay-3',
      requestId: 'req-3',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      amount: 20000,
      platformNet: 2000,
      providerNet: 18000,
      refundedAmount: 0,
      currency: 'AOA',
      status: 'succeeded',
      escrowStatus: 'held',
      client: { id: 'prof-cli', userId: 'usr-cli', name: 'Carlos' },
      request: { status: 'accepted', disputes: [{ id: 'disp-1', status: 'open' }] },
    });
    mockRepo.createPendingRefund = vi.fn().mockResolvedValue({
      id: 'ref-manual-1',
      approvalMode: 'manual',
      status: 'pending_approval',
      amount: 20000,
    });

    const result = await service.createRefund(
      { paymentId: 'pay-3', reason: 'Aguardando resolução da disputa' },
      { sub: 'usr-cli', email: 'c@t.ao', role: Role.CLIENT, profileId: 'prof-cli' },
    );

    expect(result.refund.status).toBe('pending_approval');
    expect(result.refund.approvalMode).toBe('manual');
    expect(mockRepo.processRefundAtomic).not.toHaveBeenCalled();
  });
});

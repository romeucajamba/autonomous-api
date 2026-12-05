import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PaymentsService } from './payments.service.js';
import { Role } from '../../generated/prisma/client.js';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';

describe('PaymentsService', () => {
  let service: PaymentsService;
  let mockRepo: any;
  let mockAudit: any;

  beforeEach(() => {
    mockRepo = {
      findRequestById: vi.fn(),
      findByRequestId: vi.fn(),
      findById: vi.fn(),
      findMany: vi.fn(),
      findProfileByUserId: vi.fn(),
      createPaymentTransaction: vi.fn(),
      confirmPaymentTransaction: vi.fn(),
      releasePaymentTransaction: vi.fn(),
    };
    mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    service = new PaymentsService(mockRepo, mockAudit);
  });

  it('deve processar pagamento via wallet calculando comissão de 10% e providerNet de 90%', async () => {
    mockRepo.findRequestById.mockResolvedValue({
      id: 'req-1',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      status: 'accepted',
      agreedAmount: 20000,
      currency: 'AOA',
      isUrgent: false,
      client: { id: 'prof-cli', userId: 'usr-cli' },
      provider: { id: 'prof-prov', userId: 'usr-prov' },
    });
    mockRepo.findByRequestId.mockResolvedValue(null);
    mockRepo.createPaymentTransaction.mockImplementation(async (data: any) => ({
      id: 'pay-1',
      ...data,
    }));

    const result = await service.createPayment(
      { requestId: 'req-1', paymentMethod: 'wallet' },
      { sub: 'usr-cli', email: 'c@t.ao', role: Role.CLIENT, profileId: 'prof-cli' },
    );

    expect(result.payment.amount).toBe(20000);
    expect(result.payment.platformNet).toBe(2000);
    expect(result.payment.providerNet).toBe(18000);
    expect(result.payment.status).toBe('succeeded');
  });

  it('deve impedir pagamento duplicado na mesma solicitação', async () => {
    mockRepo.findRequestById.mockResolvedValue({
      id: 'req-1',
      clientId: 'prof-cli',
      status: 'accepted',
      agreedAmount: 10000,
      client: { id: 'prof-cli', userId: 'usr-cli' },
    });
    mockRepo.findByRequestId.mockResolvedValue({ id: 'pay-existing', status: 'succeeded' });

    await expect(
      service.createPayment(
        { requestId: 'req-1', paymentMethod: 'wallet' },
        { sub: 'usr-cli', email: 'c@t.ao', role: Role.CLIENT, profileId: 'prof-cli' },
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('deve impedir que outro utilizador pague solicitação de terceiro', async () => {
    mockRepo.findRequestById.mockResolvedValue({
      id: 'req-1',
      clientId: 'prof-other',
      status: 'accepted',
      agreedAmount: 10000,
      client: { id: 'prof-other', userId: 'usr-other' },
    });

    await expect(
      service.createPayment(
        { requestId: 'req-1', paymentMethod: 'wallet' },
        { sub: 'usr-cli', email: 'c@t.ao', role: Role.CLIENT, profileId: 'prof-cli' },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('deve impedir libertação de pagamento antes do serviço estar concluído', async () => {
    mockRepo.findById.mockResolvedValue({
      id: 'pay-1',
      requestId: 'req-1',
      clientId: 'prof-cli',
      status: 'succeeded',
      escrowStatus: 'held',
      client: { userId: 'usr-cli' },
      request: { status: 'accepted' },
    });

    await expect(
      service.releasePayment('pay-1', {
        sub: 'usr-cli',
        email: 'c@t.ao',
        role: Role.CLIENT,
        profileId: 'prof-cli',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve aplicar cupão promocional de 20% no pagamento e retornar desconto aplicado', async () => {
    mockRepo.findRequestById.mockResolvedValue({
      id: 'req-2',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      status: 'accepted',
      agreedAmount: 20000,
      currency: 'AOA',
      isUrgent: false,
      serviceName: 'Canalização',
      clientName: 'Cliente',
      providerName: 'Prestador',
      client: { id: 'prof-cli', userId: 'usr-cli' },
      provider: { id: 'prof-prov', userId: 'usr-prov' },
    });
    mockRepo.findByRequestId.mockResolvedValue(null);
    mockRepo.findCouponByCode = vi.fn().mockResolvedValue({
      id: 'cpn-1',
      code: 'PROMO20',
      discountType: 'percentage',
      discountValue: 20,
      minOrderAmount: 5000,
      maxDiscountAmount: 10000,
      maxUses: 50,
      usedCount: 2,
      maxUsesPerUser: 1,
      isActive: true,
      validFrom: null,
      validUntil: null,
      categoryId: null,
    });
    mockRepo.countCouponRedemptionsByUser = vi.fn().mockResolvedValue(0);
    mockRepo.createPaymentTransaction.mockImplementation(async (data: any) => ({
      id: 'pay-2',
      ...data,
    }));

    const res = await service.createPayment(
      { requestId: 'req-2', paymentMethod: 'wallet', couponCode: 'promo20' },
      { sub: 'usr-cli', email: 'c@t.ao', role: Role.CLIENT, profileId: 'prof-cli' },
    );

    expect(res.discountAmount).toBe(4000);
    expect(res.payment.amount).toBe(16000);
    expect(res.couponCode).toBe('PROMO20');
  });

  it('deve listar múltiplos métodos de pagamento incluindo transferência bancária e GPAY', async () => {
    mockRepo.getUserActiveCards = vi.fn().mockResolvedValue([]);
    const res = await service.getAvailablePaymentMethods({
      sub: 'usr-cli',
      email: 'c@t.ao',
      role: Role.CLIENT,
    });

    const codes = res.methods.map((m) => m.code);
    expect(codes).toContain('wallet');
    expect(codes).toContain('card');
    expect(codes).toContain('bank_transfer');
    expect(codes).toContain('gpay_multicaixa');
    expect(codes).toContain('gpay_reference');
  });
});

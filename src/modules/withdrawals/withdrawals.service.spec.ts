import { describe, it, expect, beforeEach, vi } from 'vitest';
import { WithdrawalsService } from './withdrawals.service.js';
import { Role } from '../../generated/prisma/client.js';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

describe('WithdrawalsService', () => {
  let service: WithdrawalsService;
  let mockRepo: any;
  let mockAudit: any;

  beforeEach(() => {
    mockRepo = {
      findProfileByUserId: vi.fn(),
      findById: vi.fn(),
      findMany: vi.fn(),
      createWithdrawalAtomic: vi.fn(),
      updateStatus: vi.fn(),
    };
    mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    service = new WithdrawalsService(mockRepo, mockAudit);
  });

  it('deve criar pedido de saque para prestador', async () => {
    mockRepo.createWithdrawalAtomic.mockResolvedValue({
      id: 'w-1',
      providerId: 'prof-1',
      amount: 10000,
      currency: 'AOA',
      method: 'flex_pay',
      status: 'processing',
    });

    const result = await service.requestWithdrawal(
      { amount: 10000, method: 'flex_pay' },
      { sub: 'usr-1', email: 'p@t.ao', role: Role.PROVIDER, profileId: 'prof-1' },
    );

    expect(result.withdrawal.status).toBe('processing');
    expect(mockAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'WITHDRAWAL_REQUESTED' }),
    );
  });

  it('deve impedir cliente de solicitar saque', async () => {
    await expect(
      service.requestWithdrawal(
        { amount: 10000, method: 'bank' },
        { sub: 'usr-1', email: 'c@t.ao', role: Role.CLIENT, profileId: 'prof-1' },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('deve impedir liquidação de saque que não esteja em processing', async () => {
    mockRepo.findById.mockResolvedValue({
      id: 'w-1',
      providerId: 'prof-1',
      amount: 5000,
      status: 'paid',
      provider: { userId: 'usr-1' },
    });

    await expect(
      service.processWithdrawal(
        'w-1',
        { status: 'paid' },
        { sub: 'adm-1', email: 'a@t.ao', role: Role.ADMIN },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve validar formato de IBAN bancário para saques via método bank', async () => {
    await expect(
      service.requestWithdrawal(
        {
          amount: 20000,
          method: 'bank',
          iban: 'IBAN-INVALIDO',
          bankName: 'BAI',
          accountHolderName: 'João Silva',
        },
        { sub: 'usr-1', email: 'p@t.ao', role: Role.PROVIDER, profileId: 'prof-1' },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve aceitar IBAN angolano válido e notificar o prestador em aprovação automática', async () => {
    const mockNotify = { notifyUser: vi.fn().mockResolvedValue({}) };
    const svcWithNotify = new WithdrawalsService(
      mockRepo,
      mockAudit,
      mockNotify as any,
    );

    mockRepo.createWithdrawalAtomic.mockResolvedValue({
      id: 'w-auto-1',
      providerId: 'prof-1',
      amount: 25000,
      currency: 'AOA',
      method: 'bank',
      iban: 'AO06004000001234567890123',
      approvalMode: 'auto',
      status: 'paid',
    });

    const res = await svcWithNotify.requestWithdrawal(
      {
        amount: 25000,
        method: 'bank',
        iban: 'AO06004000001234567890123',
        bankName: 'BAI',
        accountHolderName: 'João Silva',
      },
      { sub: 'usr-1', email: 'p@t.ao', role: Role.PROVIDER, profileId: 'prof-1' },
    );

    expect(res.withdrawal.status).toBe('paid');
    expect(mockNotify.notifyUser).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'usr-1',
        type: 'withdrawal_paid',
      }),
    );
  });

  it('deve retornar limites diário e mensal de saque do prestador', async () => {
    mockRepo.getUsageForLimits = vi.fn().mockResolvedValue({
      dailyUsed: 50000,
      monthlyUsed: 200000,
    });

    const limits = await service.getLimits({
      sub: 'usr-1',
      email: 'p@t.ao',
      role: Role.PROVIDER,
      profileId: 'prof-1',
    });

    expect(limits.daily.used).toBe(50000);
    expect(limits.daily.remaining).toBe(limits.daily.limit - 50000);
    expect(limits.monthly.used).toBe(200000);
  });

  it('deve notificar o prestador quando o saque é rejeitado pelo financeiro', async () => {
    const mockNotify = { notifyUser: vi.fn().mockResolvedValue({}) };
    const svcWithNotify = new WithdrawalsService(
      mockRepo,
      mockAudit,
      mockNotify as any,
    );

    mockRepo.findById.mockResolvedValue({
      id: 'w-2',
      providerId: 'prof-1',
      amount: 100000,
      currency: 'AOA',
      status: 'pending_approval',
      provider: { userId: 'usr-1', phone: '+244923000111' },
    });
    mockRepo.updateStatus.mockResolvedValue({
      id: 'w-2',
      status: 'rejected',
      rejectionReason: 'IBAN não coincide com o titular',
    });

    const res = await svcWithNotify.processWithdrawal(
      'w-2',
      { status: 'rejected', note: 'IBAN não coincide com o titular' },
      { sub: 'fin-1', email: 'f@t.ao', role: Role.FINANCIAL },
    );

    expect(res.withdrawal.status).toBe('rejected');
    expect(mockNotify.notifyUser).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'usr-1',
        type: 'withdrawal_rejected',
      }),
    );
  });
});

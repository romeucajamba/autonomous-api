import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { WalletService } from './wallet.service.js';
import { Role } from '../../generated/prisma/client.js';

describe('WalletService', () => {
  let service: WalletService;
  let mockRepo: any;
  let mockAudit: any;

  beforeEach(() => {
    mockRepo = {
      findProfileByUserId: vi.fn(),
      getUserCards: vi.fn().mockResolvedValue([{ id: 'card-1', cardType: 'virtual', balance: 50000, currency: 'AOA' }]),
      ensureClientWallet: vi.fn().mockResolvedValue({
        id: 'wallet-auto-1',
        cardType: 'virtual',
        brand: 'Multicaixa',
        balance: 0,
        currency: 'AOA',
      }),
      getClientPaymentAggregates: vi.fn().mockResolvedValue({
        totalSpent: 20000,
        totalPayments: 2,
        heldInEscrow: 5000,
        totalRefunded: 0,
      }),
      getProviderEarningsAggregates: vi.fn().mockResolvedValue({
        availableBalance: 36000,
        pendingRelease: 9000,
        totalEarned: 45000,
        totalWithdrawn: 9000,
        pendingWithdrawals: 0,
        completedPaidServices: 5,
      }),
      creditWalletBalance: vi.fn().mockResolvedValue({
        id: 'card-1',
        balance: 75000,
        currency: 'AOA',
      }),
      getRecentPaymentsForProfile: vi.fn().mockResolvedValue([]),
      getRecentWithdrawalsForProvider: vi.fn().mockResolvedValue([]),
    };
    mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    service = new WalletService(mockRepo, mockAudit);
  });

  it('deve retornar saldo de carteira para cliente', async () => {
    const res = await service.getBalance({
      sub: 'usr-1',
      email: 'cli@t.ao',
      role: Role.CLIENT,
      profileId: 'prof-1',
    });

    expect(res.availableBalance).toBe(50000);
    expect(res.currency).toBe('AOA');
  });

  it('deve retornar saldo disponível para saque para prestador', async () => {
    const res = await service.getBalance({
      sub: 'usr-2',
      email: 'prov@t.ao',
      role: Role.PROVIDER,
      profileId: 'prof-2',
    });

    expect(res.availableBalance).toBe(36000);
    expect((res as any).pendingRelease).toBe(9000);
  });

  it('deve provisionar automaticamente carteira virtual se cliente não possuir nenhuma', async () => {
    mockRepo.getUserCards.mockResolvedValueOnce([]);
    const res = await service.getBalance({
      sub: 'usr-1',
      email: 'cli@t.ao',
      role: Role.CLIENT,
      profileId: 'prof-1',
      name: 'Cliente Novo',
    });

    expect(mockRepo.ensureClientWallet).toHaveBeenCalledWith('usr-1', 'Cliente Novo');
    expect(res.wallet?.id).toBe('wallet-auto-1');
    expect(res.availableBalance).toBe(0);
  });

  it('deve carregar saldo e registar auditoria no topUp', async () => {
    const res = await service.topUp(
      { amount: 25000 },
      { sub: 'usr-1', email: 'cli@t.ao', role: Role.CLIENT },
    );

    expect(res.balance).toBe(75000);
    expect(mockAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'WALLET_TOPUP' }),
    );
  });

  it('deve efetuar transferência interna entre carteiras e impedir auto-transferência', async () => {
    mockRepo.findRecipientUser = vi.fn().mockResolvedValue({
      id: 'usr-2',
      name: 'Maria Destinatária',
      email: 'maria@t.ao',
    });
    mockRepo.executeInternalTransferAtomic = vi.fn().mockResolvedValue({
      transfer: {
        id: 'trf-1',
        amount: 10000,
        reference: 'WTR-1234',
        status: 'completed',
      },
      newSenderBalance: 40000,
    });

    const res = await service.transferInternal(
      { recipient: 'maria@t.ao', amount: 10000, description: 'Pagamento direto' },
      { sub: 'usr-1', email: 'cli@t.ao', role: Role.CLIENT, name: 'Carlos' },
    );

    expect(res.newBalance).toBe(40000);
    expect(res.transfer.reference).toBe('WTR-1234');

    mockRepo.findRecipientUser.mockResolvedValueOnce({
      id: 'usr-1',
      name: 'Carlos',
    });
    await expect(
      service.transferInternal(
        { recipient: 'usr-1', amount: 5000 },
        { sub: 'usr-1', email: 'cli@t.ao', role: Role.CLIENT },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { VirtualCardService } from './virtual-card.service.js';
import { Role } from '../../generated/prisma/client.js';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { env } from '../../config/env.config.js';

describe('VirtualCardService', () => {
  let service: VirtualCardService;
  let mockRepo: any;
  let mockAudit: any;

  beforeEach(() => {
    mockRepo = {
      findByUserId: vi.fn(),
      findByIdAndUserId: vi.fn(),
      countByUserId: vi.fn().mockResolvedValue(1),
      createVirtualCard: vi.fn(),
      topUp: vi.fn(),
      setActiveState: vi.fn(),
    };
    mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    service = new VirtualCardService(mockRepo, mockAudit);
  });

  it('deve emitir cartão virtual Multicaixa', async () => {
    mockRepo.createVirtualCard.mockImplementation(async (data: any) => ({
      id: 'vc-1',
      ...data,
      balance: 0,
    }));

    const res = await service.issueVirtualCard(
      { brand: 'Multicaixa' },
      { sub: 'usr-1', email: 'c@t.ao', role: Role.CLIENT, name: 'Ana Silva' },
    );

    expect(res.card.brand).toBe('Multicaixa');
    expect(res.card.cardholderName).toBe('ANA SILVA');
  });

  it('deve bloquear emissão acima do limite de 3 cartões virtuais', async () => {
    mockRepo.countByUserId.mockResolvedValue(3);

    await expect(
      service.issueVirtualCard(
        { brand: 'Visa' },
        { sub: 'usr-1', email: 'c@t.ao', role: Role.CLIENT },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve impedir recarga em cartão congelado', async () => {
    mockRepo.findByIdAndUserId.mockResolvedValue({
      id: 'vc-1',
      isActive: false,
      balance: 0,
    });

    await expect(
      service.topUpVirtualCard('vc-1', { amount: 5000 }, 'usr-1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve impedir desbloqueio pelo cliente quando o cartão foi bloqueado pelo Administrador', async () => {
    mockRepo.findByIdAndUserId.mockResolvedValue({
      id: 'vc-1',
      isActive: false,
      blockedByAdmin: true,
      expiryMonth: 12,
      expiryYear: 2030,
      cardNumber: '5067 **** **** 1234',
    });

    await expect(
      service.unfreezeVirtualCard('vc-1', 'usr-1'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('deve bloquear carregamento acima do limite AML anti-lavagem de dinheiro', async () => {
    mockRepo.findByIdAndUserId.mockResolvedValue({
      id: 'vc-1',
      isActive: true,
      blockedByAdmin: false,
      expiryMonth: 12,
      expiryYear: 2030,
      cardNumber: '5067 **** **** 1234',
    });

    await expect(
      service.topUpVirtualCard('vc-1', { amount: 900000, method: 'bank_transfer' }, 'usr-1'),
    ).rejects.toThrow(BadRequestException);
    expect(mockAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'AML_TOPUP_LIMIT_EXCEEDED' }),
    );
  });

  it('deve iniciar carregamento por referência Multicaixa e confirmar automaticamente via webhook HMAC', async () => {
    mockRepo.findByIdAndUserId.mockResolvedValue({
      id: 'vc-1',
      isActive: true,
      blockedByAdmin: false,
      currency: 'AOA',
      expiryMonth: 12,
      expiryYear: 2030,
      cardNumber: '5067 **** **** 1234',
    });
    mockRepo.getUserTopupUsageForAml = vi
      .fn()
      .mockResolvedValue({ dailyToppedUp: 0, monthlyToppedUp: 0 });
    mockRepo.createPendingTopup = vi.fn().mockResolvedValue({
      id: 'top-1',
      cardId: 'vc-1',
      amount: 25000,
      method: 'multicaixa_reference',
      status: 'pending',
      providerReference: 'MCX-999888777',
    });

    const init = await service.topUpVirtualCard(
      'vc-1',
      { amount: 25000, method: 'multicaixa_reference' },
      'usr-1',
    );
    expect((init as any).topup.status).toBe('pending');

    const payload = { providerReference: 'MCX-999888777', status: 'completed' as const };
    const sig = crypto
      .createHmac(
        'sha256',
        process.env.GPAY_WEBHOOK_SECRET_KEY ||
          env.GPAY_WEBHOOK_SECRET_KEY ||
          'gpaygo-dev-webhook-secret',
      )
      .update(JSON.stringify(payload))
      .digest('hex');

    mockRepo.findTopupByReference = vi.fn().mockResolvedValue({
      id: 'top-1',
      cardId: 'vc-1',
      userId: 'usr-1',
      amount: 25000,
      currency: 'AOA',
      status: 'pending',
      providerReference: 'MCX-999888777',
    });
    mockRepo.confirmPendingTopupAtomic = vi.fn().mockResolvedValue({
      updatedTopup: { id: 'top-1', status: 'completed' },
      updatedCard: { id: 'vc-1', balance: 25000, isActive: true, expiryMonth: 12, expiryYear: 2030, cardNumber: '5067 **** **** 1234' },
    });

    const confirmed = await service.handleTopupWebhook(payload, sig);
    expect(confirmed.topup?.status).toBe('completed');
    expect(confirmed.card?.balance).toBe(25000);
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { UserAddressesService } from './user-addresses.service.js';

describe('UserAddressesService', () => {
  let service: UserAddressesService;
  let mockRepo: any;
  let mockAudit: any;

  beforeEach(() => {
    mockRepo = {
      findByUserId: vi.fn(),
      findByIdAndUserId: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      setDefault: vi.fn(),
      delete: vi.fn(),
    };
    mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    service = new UserAddressesService(mockRepo, mockAudit);
  });

  it('deve criar morada com cidade padrão Luanda e gravar auditoria', async () => {
    mockRepo.create.mockResolvedValue({
      id: 'addr-1',
      label: 'home',
      city: 'Luanda',
      isDefault: true,
    });

    const created = await service.createAddress('usr-1', {
      label: 'home' as any,
      street: 'Rua da Missão 12',
      neighborhood: 'Ingombota',
      isDefault: true,
    });

    expect(mockRepo.create).toHaveBeenCalledWith(
      'usr-1',
      expect.objectContaining({ city: 'Luanda', street: 'Rua da Missão 12' }),
    );
    expect(created.id).toBe('addr-1');
    expect(mockAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'USER_ADDRESS_CREATED', entityId: 'addr-1' }),
    );
  });

  it('deve definir morada como padrão quando pertence ao utilizador', async () => {
    mockRepo.findByIdAndUserId.mockResolvedValue({ id: 'addr-2', userId: 'usr-1' });
    mockRepo.setDefault.mockResolvedValue({ id: 'addr-2', isDefault: true });

    const updated = await service.setDefaultAddress('addr-2', 'usr-1');

    expect(updated.isDefault).toBe(true);
    expect(mockAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'USER_ADDRESS_SET_DEFAULT', entityId: 'addr-2' }),
    );
  });

  it('deve lançar NotFoundException ao atualizar ou eliminar morada inexistente/de outro utilizador', async () => {
    mockRepo.findByIdAndUserId.mockResolvedValue(null);

    await expect(
      service.updateAddress('addr-x', 'usr-1', { street: 'Nova Rua' }),
    ).rejects.toThrow(NotFoundException);

    await expect(service.deleteAddress('addr-x', 'usr-1')).rejects.toThrow(NotFoundException);
  });
});

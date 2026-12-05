import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AuditService } from './audit.service.js';

describe('AuditService', () => {
  let service: AuditService;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      auditLog: {
        create: vi.fn(),
      },
    };
    service = new AuditService(mockPrisma);
  });

  it('deve persistir registo de auditoria na base de dados', async () => {
    mockPrisma.auditLog.create.mockResolvedValue({ id: 'audit-1' });

    await service.log({
      userId: 'usr-1',
      action: 'PAYMENT_RELEASED',
      entity: 'Payment',
      entityId: 'pay-1',
      details: { amount: 15000 },
      ipAddress: '127.0.0.1',
    });

    expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'usr-1',
        action: 'PAYMENT_RELEASED',
        entity: 'Payment',
        entityId: 'pay-1',
        ipAddress: '127.0.0.1',
      }),
    });
  });

  it('não deve lançar exceção caso a gravação na base de dados falhe (resiliência)', async () => {
    mockPrisma.auditLog.create.mockRejectedValue(new Error('DB temporarily unreachable'));

    await expect(
      service.log({
        action: 'AUTH_LOGIN',
        entity: 'User',
      }),
    ).resolves.toBeUndefined();
  });
});

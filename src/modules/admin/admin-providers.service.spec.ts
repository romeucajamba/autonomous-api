import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { AdminProvidersService } from './admin-providers.service.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

describe('AdminProvidersService', () => {
  let service: AdminProvidersService;
  let mockRepo: any;
  let mockAudit: any;
  let mockMetrics: any;

  const adminUser: JwtPayload = {
    sub: 'admin-1',
    email: 'admin@autonomous.ao',
    role: Role.ADMIN,
    sessionId: 'sess-admin-1',
  };

  beforeEach(() => {
    mockRepo = {
      findProvidersByApprovalStatus: vi.fn(),
      findProviderProfile: vi.fn(),
      updateProviderApproval: vi.fn(),
      suspendProviderAccount: vi.fn(),
      getPlatformOverview: vi.fn(),
      findAuditLogs: vi.fn(),
      findVerificationsForAdmin: vi.fn(),
      findVerificationById: vi.fn(),
      updateVerificationStatus: vi.fn(),
    };
    mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    mockMetrics = { recalculateAndSyncBadges: vi.fn().mockResolvedValue(undefined) };

    service = new AdminProvidersService(mockRepo, mockAudit, mockMetrics);
  });

  it('deve aprovar prestador pendente, recalcular selos e gravar auditoria', async () => {
    mockRepo.findProviderProfile.mockResolvedValue({
      id: 'prof-1',
      userId: 'usr-prov-1',
      name: 'Carlos Electricista',
    });
    mockRepo.updateProviderApproval.mockResolvedValue({
      id: 'prof-1',
      approvalStatus: 'approved',
      onboardingCompleted: true,
    });

    const result = await service.approveProvider('prof-1', 'Documentação válida', adminUser, '10.0.0.1');

    expect(result.profile.approvalStatus).toBe('approved');
    expect(mockMetrics.recalculateAndSyncBadges).toHaveBeenCalledWith('prof-1');
    expect(mockAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin-1',
        action: 'ADMIN_PROVIDER_APPROVED',
        entityId: 'prof-1',
      }),
    );
  });

  it('deve lançar NotFoundException ao tentar aprovar prestador inexistente', async () => {
    mockRepo.findProviderProfile.mockResolvedValue(null);

    await expect(service.approveProvider('inexistente', undefined, adminUser)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('deve rejeitar candidatura de prestador com motivo e registar auditoria', async () => {
    mockRepo.findProviderProfile.mockResolvedValue({
      id: 'prof-2',
      userId: 'usr-prov-2',
      name: 'Candidato Inválido',
    });
    mockRepo.updateProviderApproval.mockResolvedValue({
      id: 'prof-2',
      approvalStatus: 'rejected',
    });

    const result = await service.rejectProvider('prof-2', 'BI ilegível', adminUser);

    expect(result.profile.approvalStatus).toBe('rejected');
    expect(mockAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ADMIN_PROVIDER_REJECTED',
        entityId: 'prof-2',
      }),
    );
  });

  it('deve suspender conta e perfil de prestador', async () => {
    mockRepo.findProviderProfile.mockResolvedValue({
      id: 'prof-3',
      userId: 'usr-prov-3',
      name: 'Prestador Suspenso',
    });
    mockRepo.suspendProviderAccount.mockResolvedValue({
      id: 'prof-3',
      approvalStatus: 'suspended',
    });

    const result = await service.suspendProvider('prof-3', 'Reclamações recorrentes', adminUser);

    expect(mockRepo.suspendProviderAccount).toHaveBeenCalledWith(
      'prof-3',
      'usr-prov-3',
      'Reclamações recorrentes',
    );
    expect(result.profile.approvalStatus).toBe('suspended');
  });

  it('deve aprovar verificação documental e sincronizar badges do prestador', async () => {
    mockRepo.findVerificationById.mockResolvedValue({
      id: 'ver-1',
      providerId: 'prof-1',
      verificationType: 'identity_bi',
    });
    mockRepo.updateVerificationStatus.mockResolvedValue({
      id: 'ver-1',
      status: 'verified',
    });

    const result = await service.reviewVerification('ver-1', 'verified', 'Conforme', adminUser);

    expect(result.verification.status).toBe('verified');
    expect(mockMetrics.recalculateAndSyncBadges).toHaveBeenCalledWith('prof-1');
    expect(mockAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ADMIN_PROVIDER_VERIFICATION_APPROVED',
        entityId: 'ver-1',
      }),
    );
  });

  it('deve paginar corretamente a listagem de prestadores e logs de auditoria', async () => {
    mockRepo.findProvidersByApprovalStatus.mockResolvedValue({
      items: [{ id: 'prof-1' }],
      total: 25,
    });
    mockRepo.findAuditLogs.mockResolvedValue({
      items: [{ id: 'log-1', action: 'AUTH_LOGIN' }],
      total: 1,
    });

    const providers = await service.listProvidersForReview({ page: 2, limit: 10 });
    const logs = await service.listAuditLogs({ page: 1, limit: 30, action: 'AUTH_LOGIN' });

    expect(providers.meta).toEqual({ total: 25, page: 2, limit: 10, totalPages: 3 });
    expect(logs.data).toHaveLength(1);
    expect(logs.meta.totalPages).toBe(1);
  });
});

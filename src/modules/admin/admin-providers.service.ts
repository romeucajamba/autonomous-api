import { Injectable, Optional, NotFoundException, Logger } from '@nestjs/common';
import { AdminProvidersRepository } from './admin-providers.repository.js';
import { ProviderMetricsService } from '../providers/provider-metrics.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@Injectable()
export class AdminProvidersService {
  private readonly logger = new Logger(AdminProvidersService.name);

  constructor(
    private readonly repository: AdminProvidersRepository,
    private readonly auditService: AuditService,
    @Optional() private readonly providerMetricsService?: ProviderMetricsService,
  ) {}

  async listProvidersForReview(params: {
    page?: number;
    limit?: number;
    approvalStatus?: string;
    search?: string;
  }) {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const skip = (page - 1) * limit;

    const { items, total } = await this.repository.findProvidersByApprovalStatus({
      skip,
      take: limit,
      approvalStatus: params.approvalStatus || 'pending',
      search: params.search,
    });

    return {
      data: items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async approveProvider(
    profileIdOrUserId: string,
    note: string | undefined,
    admin: JwtPayload,
    ipAddress?: string,
  ) {
    const profile = await this.repository.findProviderProfile(profileIdOrUserId);
    if (!profile) {
      throw new NotFoundException('Perfil de prestador não encontrado.');
    }

    const updated = await this.repository.updateProviderApproval(profile.id, {
      approvalStatus: 'approved',
      approvalNote: note?.trim() || 'Aprovado pela administração.',
      onboardingCompleted: true,
    });

    // Atribui/recalcula automaticamente selos (ex.: VERIFIED) ao aprovar o prestador
    if (this.providerMetricsService) {
      await this.providerMetricsService.recalculateAndSyncBadges(profile.id);
    }

    this.logger.log(
      `[ADMIN_PROVIDER_APPROVED] Prestador ${profile.id} (${profile.name}) aprovado pelo Admin ${admin.sub} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: admin.sub,
      action: 'ADMIN_PROVIDER_APPROVED',
      entity: 'Profile',
      entityId: profile.id,
      details: {
        providerName: profile.name,
        providerUserId: profile.userId,
        note: note || null,
      },
      ipAddress,
    });

    return {
      message: 'Prestador aprovado com sucesso e visível na plataforma.',
      profile: updated,
    };
  }

  async rejectProvider(
    profileIdOrUserId: string,
    note: string | undefined,
    admin: JwtPayload,
    ipAddress?: string,
  ) {
    const profile = await this.repository.findProviderProfile(profileIdOrUserId);
    if (!profile) {
      throw new NotFoundException('Perfil de prestador não encontrado.');
    }

    const updated = await this.repository.updateProviderApproval(profile.id, {
      approvalStatus: 'rejected',
      approvalNote: note?.trim() || 'Perfil rejeitado pela administração.',
    });

    this.logger.log(
      `[ADMIN_PROVIDER_REJECTED] Prestador ${profile.id} (${profile.name}) rejeitado pelo Admin ${admin.sub} | Motivo: ${note || 'N/A'}`,
    );

    await this.auditService.log({
      userId: admin.sub,
      action: 'ADMIN_PROVIDER_REJECTED',
      entity: 'Profile',
      entityId: profile.id,
      details: {
        providerName: profile.name,
        providerUserId: profile.userId,
        note: note || null,
      },
      ipAddress,
    });

    return {
      message: 'Candidatura do prestador rejeitada.',
      profile: updated,
    };
  }

  async suspendProvider(
    profileIdOrUserId: string,
    reason: string | undefined,
    admin: JwtPayload,
    ipAddress?: string,
  ) {
    const profile = await this.repository.findProviderProfile(profileIdOrUserId);
    if (!profile) {
      throw new NotFoundException('Perfil de prestador não encontrado.');
    }

    const finalReason = reason?.trim() || 'Prestador suspenso pela administração.';
    const updated = await this.repository.suspendProviderAccount(
      profile.id,
      profile.userId,
      finalReason,
    );

    await this.auditService.log({
      userId: admin.sub,
      action: 'ADMIN_PROVIDER_SUSPENDED',
      entity: 'Profile',
      entityId: profile.id,
      details: {
        providerName: profile.name,
        providerUserId: profile.userId,
        reason: finalReason,
      },
      ipAddress,
    });

    return {
      message: 'Prestador suspenso com sucesso e removido da disponibilidade imediata.',
      profile: updated,
    };
  }

  async getPlatformOverview() {
    return this.repository.getPlatformOverview();
  }

  async listAuditLogs(params: {
    page?: number;
    limit?: number;
    userId?: string;
    action?: string;
    entity?: string;
  }) {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 30));
    const skip = (page - 1) * limit;

    const { items, total } = await this.repository.findAuditLogs({
      skip,
      take: limit,
      userId: params.userId,
      action: params.action,
      entity: params.entity,
    });

    return {
      data: items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async listVerifications(params: { page?: number; limit?: number; status?: string }) {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const skip = (page - 1) * limit;

    const { items, total } = await this.repository.findVerificationsForAdmin({
      skip,
      take: limit,
      status: params.status,
    });

    return {
      data: items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async reviewVerification(
    verificationId: string,
    status: 'verified' | 'rejected',
    note: string | undefined,
    admin: JwtPayload,
    ipAddress?: string,
  ) {
    const verification = await this.repository.findVerificationById(verificationId);
    if (!verification) {
      throw new NotFoundException('Pedido de verificação documental não encontrado.');
    }

    const updated = await this.repository.updateVerificationStatus(verificationId, {
      status,
      reviewNote: note?.trim(),
      reviewedBy: admin.sub,
      verifiedAt: status === 'verified' ? new Date() : null,
    });

    if (this.providerMetricsService) {
      await this.providerMetricsService.recalculateAndSyncBadges(verification.providerId);
    }

    await this.auditService.log({
      userId: admin.sub,
      action:
        status === 'verified'
          ? 'ADMIN_PROVIDER_VERIFICATION_APPROVED'
          : 'ADMIN_PROVIDER_VERIFICATION_REJECTED',
      entity: 'ProviderVerification',
      entityId: verificationId,
      details: {
        providerId: verification.providerId,
        verificationType: verification.verificationType,
        status,
        note: note || null,
      },
      ipAddress,
    });

    return {
      message:
        status === 'verified'
          ? 'Verificação documental aprovada e selos do prestador atualizados.'
          : 'Verificação documental rejeitada.',
      verification: updated,
    };
  }
}

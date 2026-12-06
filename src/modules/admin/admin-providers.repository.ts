import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { sanitizePrismaSearchTerm } from '../../common/utils/search-sanitizer.util.js';
import { Prisma } from '../../generated/prisma/client.js';

@Injectable()
export class AdminProvidersRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findProvidersByApprovalStatus(params: {
    skip: number;
    take: number;
    approvalStatus?: string;
    search?: string;
  }) {
    const where: Prisma.ProfileWhereInput = {
      role: 'professional',
    };

    if (params.approvalStatus) {
      where.approvalStatus = params.approvalStatus;
    }

    if (params.search) {
      const term = sanitizePrismaSearchTerm(params.search, 100);
      if (term) {
        where.OR = [
          { name: { contains: term, mode: 'insensitive' } },
          { workArea: { contains: term, mode: 'insensitive' } },
          { phone: { contains: term, mode: 'insensitive' } },
        ];
      }
    }

    const [items, total] = await Promise.all([
      this.prisma.profile.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: [{ approvalRequestedAt: 'desc' }, { createdAt: 'desc' }],
        include: {
          user: {
            select: { id: true, email: true, status: true, role: true, createdAt: true },
          },
          certificates: true,
          posts: { take: 5, orderBy: { createdAt: 'desc' } },
        },
      }),
      this.prisma.profile.count({ where }),
    ]);

    return { items, total };
  }

  async findProviderProfile(idOrUserId: string) {
    const byId = await this.prisma.profile.findFirst({
      where: { id: idOrUserId, role: 'professional' },
      include: {
        user: { select: { id: true, email: true, status: true } },
      },
    });
    if (byId) return byId;

    return this.prisma.profile.findFirst({
      where: { userId: idOrUserId, role: 'professional' },
      include: {
        user: { select: { id: true, email: true, status: true } },
      },
    });
  }

  async updateProviderApproval(
    profileId: string,
    data: {
      approvalStatus: 'approved' | 'rejected' | 'pending';
      approvalNote?: string;
      onboardingCompleted?: boolean;
    },
  ) {
    return this.prisma.profile.update({
      where: { id: profileId },
      data: {
        approvalStatus: data.approvalStatus,
        approvalNote: data.approvalNote,
        approvalReviewedAt: new Date(),
        ...(data.onboardingCompleted !== undefined
          ? { onboardingCompleted: data.onboardingCompleted }
          : {}),
      },
      include: {
        user: { select: { id: true, email: true, status: true } },
      },
    });
  }

  async getPlatformOverview() {
    const [
      usersByRole,
      pendingProviders,
      totalProviders,
      requestsByStatus,
      paymentAgg,
      flaggedReviews,
      processingWithdrawals,
      openDisputes,
      escalatedDisputes,
      pendingRefunds,
      blockedVirtualCards,
      activeCoupons,
    ] = await Promise.all([
      this.prisma.user.groupBy({
        by: ['role'],
        _count: { id: true },
      }),
      this.prisma.profile.count({
        where: { role: 'professional', approvalStatus: 'pending' },
      }),
      this.prisma.profile.count({
        where: { role: 'professional' },
      }),
      this.prisma.request.groupBy({
        by: ['status'],
        _count: { id: true },
      }),
      this.prisma.payment.aggregate({
        where: { status: 'succeeded' },
        _sum: { amount: true, platformNet: true, providerNet: true },
        _count: { id: true },
      }),
      this.prisma.review.count({
        where: { OR: [{ inappropriateBehavior: true }, { isReported: true }] },
      }),
      this.prisma.withdrawal.count({
        where: { status: { in: ['processing', 'pending_approval'] } },
      }),
      this.prisma.dispute.count({
        where: { status: { in: ['open', 'in_review'] } },
      }),
      this.prisma.dispute.count({
        where: { status: 'escalated' },
      }),
      this.prisma.refund.count({
        where: { status: 'pending_approval' },
      }),
      this.prisma.card.count({
        where: { cardType: 'virtual', blockedByAdmin: true },
      }),
      this.prisma.coupon.count({
        where: { isActive: true },
      }),
    ]);

    return {
      usersByRole: usersByRole.map((u) => ({ role: u.role, count: u._count.id })),
      totalProviders,
      pendingProviders,
      requestsByStatus: requestsByStatus.map((r) => ({ status: r.status, count: r._count.id })),
      financials: {
        totalSucceededPayments: paymentAgg._count.id || 0,
        grossVolume: paymentAgg._sum.amount || 0,
        platformRevenue: paymentAgg._sum.platformNet || 0,
        providerEarnings: paymentAgg._sum.providerNet || 0,
      },
      alerts: {
        flaggedReviews,
        processingWithdrawals,
        pendingProviders,
        openDisputes,
        escalatedDisputes,
        pendingRefunds,
        blockedVirtualCards,
        activeCoupons,
      },
    };
  }

  async suspendProviderAccount(profileId: string, userId: string | null, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const profile = await tx.profile.update({
        where: { id: profileId },
        data: {
          isAvailableNow: false,
          approvalNote: reason,
        },
        include: { user: { select: { id: true, email: true, status: true } } },
      });

      if (userId) {
        await tx.user.update({
          where: { id: userId },
          data: { status: 'SUSPENDED' },
        });
      }

      return profile;
    });
  }

  async findAuditLogs(params: {
    skip: number;
    take: number;
    userId?: string;
    action?: string;
    entity?: string;
  }) {
    const where: Prisma.AuditLogWhereInput = {};
    if (params.userId) where.userId = params.userId;
    if (params.action) {
      const action = sanitizePrismaSearchTerm(params.action, 80);
      if (action) where.action = { contains: action, mode: 'insensitive' };
    }
    if (params.entity) {
      const entity = sanitizePrismaSearchTerm(params.entity, 80);
      if (entity) where.entity = { contains: entity, mode: 'insensitive' };
    }

    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
        include: {
          user: { select: { id: true, name: true, email: true, role: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return { items, total };
  }

  // --- Verificações Documentais & Antecedentes ---

  async findVerificationsForAdmin(params: {
    skip: number;
    take: number;
    status?: string;
  }) {
    const model = (this.prisma as any).providerVerification;
    const where: Record<string, unknown> = {};
    if (params.status) {
      where.status = params.status;
    }

    const [items, total] = await Promise.all([
      model.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
        include: {
          provider: {
            select: {
              id: true,
              name: true,
              phone: true,
              workArea: true,
              approvalStatus: true,
            },
          },
        },
      }),
      model.count({ where }),
    ]);

    return { items, total };
  }

  async findVerificationById(id: string) {
    return (this.prisma as any).providerVerification.findUnique({
      where: { id },
      include: {
        provider: { select: { id: true, name: true, userId: true } },
      },
    });
  }

  async updateVerificationStatus(
    id: string,
    data: {
      status: 'verified' | 'rejected';
      reviewNote?: string;
      reviewedBy: string;
      verifiedAt?: Date | null;
    },
  ) {
    return (this.prisma as any).providerVerification.update({
      where: { id },
      data,
    });
  }
}

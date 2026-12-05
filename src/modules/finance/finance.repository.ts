import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';

export interface DateRangeFilter {
  startDate?: Date;
  endDate?: Date;
}

@Injectable()
export class FinanceRepository {
  constructor(private readonly prisma: PrismaService) {}

  private buildCreatedAtFilter(range: DateRangeFilter): Prisma.DateTimeFilter | undefined {
    if (!range.startDate && !range.endDate) return undefined;
    const filter: Prisma.DateTimeFilter = {};
    if (range.startDate) filter.gte = range.startDate;
    if (range.endDate) filter.lte = range.endDate;
    return filter;
  }

  async getFinancialSummary(range: DateRangeFilter) {
    const createdAt = this.buildCreatedAtFilter(range);
    const paymentDateWhere = createdAt ? { createdAt } : {};
    const withdrawalDateWhere = createdAt ? { createdAt } : {};

    const [
      succeededPayments,
      heldPayments,
      releasedPayments,
      refundedPayments,
      paidWithdrawals,
      processingWithdrawals,
      clientCardsBalance,
    ] = await Promise.all([
      this.prisma.payment.aggregate({
        where: { ...paymentDateWhere, status: 'succeeded' },
        _sum: {
          amount: true,
          platformNet: true,
          providerNet: true,
          serviceFee: true,
          urgentBonus: true,
        },
        _count: { id: true },
      }),
      this.prisma.payment.aggregate({
        where: { ...paymentDateWhere, status: 'succeeded', escrowStatus: 'held' },
        _sum: { amount: true, providerNet: true, platformNet: true },
        _count: { id: true },
      }),
      this.prisma.payment.aggregate({
        where: { ...paymentDateWhere, status: 'succeeded', escrowStatus: 'released' },
        _sum: { amount: true, providerNet: true, platformNet: true },
        _count: { id: true },
      }),
      this.prisma.payment.aggregate({
        where: { ...paymentDateWhere, escrowStatus: 'refunded' },
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.withdrawal.aggregate({
        where: { ...withdrawalDateWhere, status: 'paid' },
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.withdrawal.aggregate({
        where: { ...withdrawalDateWhere, status: 'processing' },
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.card.aggregate({
        where: { isActive: true },
        _sum: { balance: true },
      }),
    ]);

    return {
      currency: 'AOA',
      grossMerchandiseVolume: succeededPayments._sum.amount || 0,
      totalSucceededPayments: succeededPayments._count.id || 0,
      platformCommissions: succeededPayments._sum.platformNet || 0,
      serviceFees: succeededPayments._sum.serviceFee || 0,
      urgentBonuses: succeededPayments._sum.urgentBonus || 0,
      providerNetTotal: succeededPayments._sum.providerNet || 0,
      escrow: {
        heldAmount: heldPayments._sum.amount || 0,
        heldCount: heldPayments._count.id || 0,
        releasedAmount: releasedPayments._sum.amount || 0,
        releasedProviderNet: releasedPayments._sum.providerNet || 0,
        releasedCount: releasedPayments._count.id || 0,
      },
      refunds: {
        totalRefunded: refundedPayments._sum.amount || 0,
        refundCount: refundedPayments._count.id || 0,
      },
      withdrawals: {
        totalPaid: paidWithdrawals._sum.amount || 0,
        paidCount: paidWithdrawals._count.id || 0,
        totalProcessing: processingWithdrawals._sum.amount || 0,
        processingCount: processingWithdrawals._count.id || 0,
      },
      liabilities: {
        clientWalletsFloat: clientCardsBalance._sum.balance || 0,
        providerPayableBalance: Math.max(
          0,
          (releasedPayments._sum.providerNet || 0) - (paidWithdrawals._sum.amount || 0),
        ),
      },
    };
  }

  async getLedgerEntries(params: DateRangeFilter & { skip: number; take: number }) {
    const createdAt = this.buildCreatedAtFilter(params);
    const where: Prisma.PaymentWhereInput = createdAt ? { createdAt } : {};

    const [payments, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
        include: {
          request: { select: { id: true, serviceName: true, status: true, paymentMethod: true } },
          client: { select: { id: true, name: true } },
          provider: { select: { id: true, name: true, workArea: true } },
        },
      }),
      this.prisma.payment.count({ where }),
    ]);

    return { payments, total };
  }

  async getReconciliationData(range: DateRangeFilter) {
    const createdAt = this.buildCreatedAtFilter(range);
    const dateWhere = createdAt ? { createdAt } : {};

    const [paidRequestsWithoutPayment, paymentsWithMismatch, orphanedCompletedRequests] =
      await Promise.all([
        this.prisma.request.findMany({
          where: {
            ...dateWhere,
            paymentStatus: 'paid',
            payments: { none: {} },
          },
          select: { id: true, serviceName: true, priceAmount: true, createdAt: true },
          take: 50,
        }),
        this.prisma.payment.findMany({
          where: {
            ...dateWhere,
            status: 'succeeded',
          },
          select: {
            id: true,
            requestId: true,
            amount: true,
            platformNet: true,
            providerNet: true,
            escrowStatus: true,
            request: {
              select: { id: true, clientTotal: true, paymentStatus: true, escrowStatus: true },
            },
          },
          take: 500,
        }),
        this.prisma.request.count({
          where: {
            ...dateWhere,
            status: 'completed',
            paymentStatus: 'paid',
            escrowStatus: 'held',
          },
        }),
      ]);

    const discrepancies = paymentsWithMismatch
      .filter((p) => {
        const splitSum = (p.platformNet || 0) + (p.providerNet || 0);
        const splitMismatch = p.platformNet !== null && p.providerNet !== null && splitSum !== p.amount;
        const escrowMismatch = p.request && p.request.escrowStatus !== p.escrowStatus;
        return splitMismatch || escrowMismatch;
      })
      .map((p) => ({
        paymentId: p.id,
        requestId: p.requestId,
        amount: p.amount,
        platformNet: p.platformNet,
        providerNet: p.providerNet,
        paymentEscrowStatus: p.escrowStatus,
        requestEscrowStatus: p.request?.escrowStatus,
      }));

    return {
      checkedPaymentsCount: paymentsWithMismatch.length,
      paidRequestsWithoutPaymentCount: paidRequestsWithoutPayment.length,
      paidRequestsWithoutPayment,
      discrepanciesCount: discrepancies.length,
      discrepancies,
      completedServicesAwaitingRelease: orphanedCompletedRequests,
      crossCheck: {
        totalPaymentsReceived: paymentsWithMismatch.reduce((s, p) => s + p.amount, 0),
        totalPlatformCommissions: paymentsWithMismatch.reduce(
          (s, p) => s + (p.platformNet || 0),
          0,
        ),
        totalProviderAllocated: paymentsWithMismatch.reduce(
          (s, p) => s + (p.providerNet || 0),
          0,
        ),
        totalReleasedToProviders: paymentsWithMismatch
          .filter((p) => p.escrowStatus === 'released')
          .reduce((s, p) => s + (p.providerNet || 0), 0),
        totalHeldInEscrow: paymentsWithMismatch
          .filter((p) => p.escrowStatus === 'held')
          .reduce((s, p) => s + p.amount, 0),
      },
      isHealthy: paidRequestsWithoutPayment.length === 0 && discrepancies.length === 0,
    };
  }

  async getProviderPayoutsReport(skip: number, take: number) {
    const [providers, total] = await Promise.all([
      this.prisma.profile.findMany({
        where: { role: 'professional' },
        skip,
        take,
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          workArea: true,
          phone: true,
          providerPayments: {
            where: { status: 'succeeded' },
            select: { amount: true, providerNet: true, platformNet: true, escrowStatus: true },
          },
          withdrawals: {
            where: { status: { in: ['paid', 'processing'] } },
            select: { amount: true, status: true },
          },
        },
      }),
      this.prisma.profile.count({ where: { role: 'professional' } }),
    ]);

    const rows = providers.map((p) => {
      const grossBilled = p.providerPayments.reduce((s, x) => s + x.amount, 0);
      const platformFees = p.providerPayments.reduce((s, x) => s + (x.platformNet || 0), 0);
      const releasedNet = p.providerPayments
        .filter((x) => x.escrowStatus === 'released')
        .reduce((s, x) => s + (x.providerNet || 0), 0);
      const heldNet = p.providerPayments
        .filter((x) => x.escrowStatus === 'held')
        .reduce((s, x) => s + (x.providerNet || 0), 0);
      const withdrawnPaid = p.withdrawals
        .filter((w) => w.status === 'paid')
        .reduce((s, w) => s + w.amount, 0);
      const withdrawnProcessing = p.withdrawals
        .filter((w) => w.status === 'processing')
        .reduce((s, w) => s + w.amount, 0);

      return {
        providerId: p.id,
        providerName: p.name,
        workArea: p.workArea,
        grossBilled,
        platformFees,
        releasedNet,
        heldNet,
        withdrawnPaid,
        withdrawnProcessing,
        payableBalance: Math.max(0, releasedNet - withdrawnPaid - withdrawnProcessing),
      };
    });

    return { rows, total };
  }

  /**
   * Pagamentos concluídos no período para séries temporais de volume e analytics por categoria/região
   */
  async getSucceededPaymentsForAnalytics(range: DateRangeFilter) {
    const createdAt = this.buildCreatedAtFilter(range);
    return this.prisma.payment.findMany({
      where: {
        ...(createdAt ? { createdAt } : {}),
        status: 'succeeded',
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        amount: true,
        platformNet: true,
        providerNet: true,
        serviceFee: true,
        refundedAmount: true,
        platformFeeReversed: true,
        escrowStatus: true,
        createdAt: true,
        request: {
          select: {
            categoryId: true,
            location: true,
            serviceName: true,
          },
        },
        provider: {
          select: {
            workArea: true,
            serviceProvince: true,
          },
        },
      },
    });
  }

  async getCategoryNamesMap(): Promise<Record<string, string>> {
    const cats = await this.prisma.serviceCategory.findMany({
      select: { id: true, name: true },
    });
    const map: Record<string, string> = {};
    for (const c of cats) {
      map[c.id] = c.name;
    }
    return map;
  }

  /**
   * Relatório detalhado de saques pendentes e processados
   */
  async getWithdrawalsReport(
    range: DateRangeFilter & { status?: string; skip: number; take: number },
  ) {
    const createdAt = this.buildCreatedAtFilter(range);
    const baseWhere: Prisma.WithdrawalWhereInput = createdAt ? { createdAt } : {};
    const where: Prisma.WithdrawalWhereInput = {
      ...baseWhere,
      ...(range.status ? { status: range.status } : {}),
    };

    const [byStatus, byMethod, byApprovalMode, items, total] = await Promise.all([
      this.prisma.withdrawal.groupBy({
        by: ['status'],
        where: baseWhere,
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.withdrawal.groupBy({
        by: ['method'],
        where: baseWhere,
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.withdrawal.groupBy({
        by: ['approvalMode'],
        where: baseWhere,
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.withdrawal.findMany({
        where,
        skip: range.skip,
        take: range.take,
        orderBy: { createdAt: 'desc' },
        include: {
          provider: { select: { id: true, name: true, phone: true, workArea: true } },
        },
      }),
      this.prisma.withdrawal.count({ where }),
    ]);

    return {
      summary: {
        byStatus: byStatus.map((s) => ({
          status: s.status,
          count: s._count.id,
          totalAmount: s._sum.amount || 0,
        })),
        byMethod: byMethod.map((m) => ({
          method: m.method || 'unspecified',
          count: m._count.id,
          totalAmount: m._sum.amount || 0,
        })),
        byApprovalMode: byApprovalMode.map((a) => ({
          approvalMode: a.approvalMode,
          count: a._count.id,
          totalAmount: a._sum.amount || 0,
        })),
      },
      items,
      total,
    };
  }

  /**
   * Relatório detalhado de reembolsos por período (totais, parciais e comissão revertida)
   */
  async getRefundsReport(
    range: DateRangeFilter & {
      status?: string;
      refundType?: string;
      skip: number;
      take: number;
    },
  ) {
    const createdAt = this.buildCreatedAtFilter(range);
    const baseWhere: Prisma.RefundWhereInput = createdAt ? { createdAt } : {};
    const where: Prisma.RefundWhereInput = {
      ...baseWhere,
      ...(range.status ? { status: range.status } : {}),
      ...(range.refundType ? { refundType: range.refundType } : {}),
    };

    const [agg, byType, byStatus, items, total] = await Promise.all([
      this.prisma.refund.aggregate({
        where: baseWhere,
        _sum: { amount: true, platformFeeReversed: true, providerNetAdjusted: true },
        _count: { id: true },
      }),
      this.prisma.refund.groupBy({
        by: ['refundType'],
        where: baseWhere,
        _sum: { amount: true, platformFeeReversed: true },
        _count: { id: true },
      }),
      this.prisma.refund.groupBy({
        by: ['status'],
        where: baseWhere,
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.refund.findMany({
        where,
        skip: range.skip,
        take: range.take,
        orderBy: { createdAt: 'desc' },
        include: {
          client: { select: { id: true, name: true } },
          provider: { select: { id: true, name: true } },
          request: { select: { id: true, serviceName: true } },
        },
      }),
      this.prisma.refund.count({ where }),
    ]);

    return {
      summary: {
        totalCount: agg._count.id || 0,
        totalRefundedAmount: agg._sum.amount || 0,
        totalPlatformFeeReversed: agg._sum.platformFeeReversed || 0,
        totalProviderNetAdjusted: agg._sum.providerNetAdjusted || 0,
        byType: byType.map((t) => ({
          refundType: t.refundType,
          count: t._count.id,
          totalAmount: t._sum.amount || 0,
          platformFeeReversed: t._sum.platformFeeReversed || 0,
        })),
        byStatus: byStatus.map((s) => ({
          status: s.status,
          count: s._count.id,
          totalAmount: s._sum.amount || 0,
        })),
      },
      items,
      total,
    };
  }

  /**
   * Snapshot em tempo real para o Dashboard Financeiro
   */
  async getRealtimeDashboardSnapshot() {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const prev24h = new Date(now.getTime() - 48 * 60 * 60 * 1000);

    const [
      todayPayments,
      last24hPayments,
      prev24hPayments,
      activeEscrow,
      pendingWithdrawals,
      pendingRefunds,
      openDisputesExposure,
      todayTopups,
      recentPayments,
    ] = await Promise.all([
      this.prisma.payment.aggregate({
        where: { status: 'succeeded', createdAt: { gte: startOfToday } },
        _sum: { amount: true, platformNet: true, providerNet: true },
        _count: { id: true },
      }),
      this.prisma.payment.aggregate({
        where: { status: 'succeeded', createdAt: { gte: last24h } },
        _sum: { amount: true, platformNet: true },
        _count: { id: true },
      }),
      this.prisma.payment.aggregate({
        where: { status: 'succeeded', createdAt: { gte: prev24h, lt: last24h } },
        _sum: { amount: true, platformNet: true },
        _count: { id: true },
      }),
      this.prisma.payment.aggregate({
        where: { status: 'succeeded', escrowStatus: 'held' },
        _sum: { amount: true, providerNet: true },
        _count: { id: true },
      }),
      this.prisma.withdrawal.aggregate({
        where: { status: { in: ['pending_approval', 'processing'] } },
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.refund.aggregate({
        where: { status: 'pending_approval' },
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.dispute.findMany({
        where: { status: { in: ['open', 'in_review', 'escalated'] } },
        select: { id: true, payment: { select: { amount: true } } },
      }),
      this.prisma.cardTopup.aggregate({
        where: { status: 'completed', createdAt: { gte: startOfToday } },
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.payment.findMany({
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          amount: true,
          platformNet: true,
          status: true,
          escrowStatus: true,
          createdAt: true,
          request: { select: { serviceName: true, paymentMethod: true } },
        },
      }),
    ]);

    const current24hVol = last24hPayments._sum.amount || 0;
    const previous24hVol = prev24hPayments._sum.amount || 0;
    const growthPercent24h =
      previous24hVol > 0
        ? Number((((current24hVol - previous24hVol) / previous24hVol) * 100).toFixed(1))
        : current24hVol > 0
          ? 100
          : 0;

    return {
      generatedAt: now.toISOString(),
      currency: 'AOA',
      today: {
        transactionsCount: todayPayments._count.id || 0,
        grossVolume: todayPayments._sum.amount || 0,
        platformRevenue: todayPayments._sum.platformNet || 0,
        providerNet: todayPayments._sum.providerNet || 0,
        cardTopupsVolume: todayTopups._sum.amount || 0,
        cardTopupsCount: todayTopups._count.id || 0,
      },
      last24Hours: {
        grossVolume: current24hVol,
        previous24hVolume: previous24hVol,
        growthPercent: growthPercent24h,
        platformRevenue: last24hPayments._sum.platformNet || 0,
        transactionsCount: last24hPayments._count.id || 0,
      },
      livePools: {
        escrowHeldAmount: activeEscrow._sum.amount || 0,
        escrowHeldCount: activeEscrow._count.id || 0,
        pendingWithdrawalsAmount: pendingWithdrawals._sum.amount || 0,
        pendingWithdrawalsCount: pendingWithdrawals._count.id || 0,
        pendingManualRefundsAmount: pendingRefunds._sum.amount || 0,
        pendingManualRefundsCount: pendingRefunds._count.id || 0,
        openDisputesCount: openDisputesExposure.length,
        openDisputesExposureAmount: openDisputesExposure.reduce(
          (sum, d) => sum + (d.payment?.amount || 0),
          0,
        ),
      },
      recentActivity: recentPayments,
    };
  }
}

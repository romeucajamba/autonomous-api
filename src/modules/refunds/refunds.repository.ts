import crypto from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';

@Injectable()
export class RefundsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findProfileByUserId(userId: string) {
    return this.prisma.profile.findUnique({ where: { userId } });
  }

  async findPaymentForRefund(paymentId: string) {
    return this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        request: {
          include: {
            disputes: {
              where: { status: { in: ['open', 'in_review', 'escalated'] } },
              select: { id: true, status: true },
            },
          },
        },
        client: { select: { id: true, name: true, userId: true, phone: true } },
        provider: { select: { id: true, name: true, userId: true, phone: true } },
        refunds: {
          where: { status: { in: ['pending_approval', 'processed'] } },
        },
      },
    });
  }

  async findRefundById(id: string) {
    return this.prisma.refund.findUnique({
      where: { id },
      include: {
        payment: {
          include: {
            request: true,
            client: { select: { id: true, name: true, userId: true, phone: true } },
            provider: { select: { id: true, name: true, userId: true, phone: true } },
          },
        },
        dispute: { select: { id: true, status: true, subject: true } },
      },
    });
  }

  async createPendingRefund(params: {
    paymentId: string;
    requestId: string | null;
    disputeId?: string | null;
    clientId: string | null;
    providerId: string | null;
    requestedBy: string;
    amount: number;
    originalPaymentAmount: number;
    refundType: 'full' | 'partial';
    platformFeeReversed: number;
    providerNetAdjusted: number;
    currency: string;
    reason: string;
  }) {
    return this.prisma.refund.create({
      data: {
        paymentId: params.paymentId,
        requestId: params.requestId,
        disputeId: params.disputeId || null,
        clientId: params.clientId,
        providerId: params.providerId,
        requestedBy: params.requestedBy,
        amount: params.amount,
        originalPaymentAmount: params.originalPaymentAmount,
        refundType: params.refundType,
        platformFeeReversed: params.platformFeeReversed,
        providerNetAdjusted: params.providerNetAdjusted,
        currency: params.currency,
        reason: params.reason,
        approvalMode: 'manual',
        status: 'pending_approval',
      },
    });
  }

  async rejectRefund(id: string, reviewedBy: string, note?: string) {
    return this.prisma.refund.update({
      where: { id },
      data: {
        status: 'rejected',
        reviewedBy,
        reviewNote: note?.trim() || 'Pedido de reembolso rejeitado após análise.',
        reviewedAt: new Date(),
      },
    });
  }

  async findRefundedPayments(params: {
    skip: number;
    take: number;
    clientId?: string;
    providerId?: string;
    status?: string;
    refundType?: string;
    startDate?: Date;
    endDate?: Date;
  }) {
    const where: Prisma.RefundWhereInput = {};
    if (params.clientId) where.clientId = params.clientId;
    if (params.providerId) where.providerId = params.providerId;
    if (params.status) where.status = params.status;
    if (params.refundType) where.refundType = params.refundType;
    if (params.startDate || params.endDate) {
      where.createdAt = {
        ...(params.startDate ? { gte: params.startDate } : {}),
        ...(params.endDate ? { lte: params.endDate } : {}),
      };
    }

    const [items, total] = await Promise.all([
      this.prisma.refund.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
        include: {
          request: {
            select: { id: true, serviceName: true, status: true, cancelReason: true },
          },
          client: { select: { id: true, name: true } },
          provider: { select: { id: true, name: true } },
          dispute: { select: { id: true, status: true, subject: true } },
        },
      }),
      this.prisma.refund.count({ where }),
    ]);

    return { items, total };
  }

  /**
   * Executa o reembolso (total ou parcial) de forma atómica:
   * - Atualiza Payment e reverte comissão da plataforma proporcionalmente
   * - Atualiza Request e marca Invoice como refunded (se total)
   * - Credita a carteira/cartão virtual do cliente e regista CardTransaction
   * - Cria ou finaliza o registo de Refund
   */
  async processRefundAtomic(params: {
    paymentId: string;
    requestId: string | null;
    disputeId?: string | null;
    existingRefundId?: string;
    clientId?: string | null;
    providerId?: string | null;
    clientUserId: string | null;
    clientName: string;
    requestedBy?: string;
    reviewedBy?: string;
    reviewNote?: string;
    amount: number;
    originalPaymentAmount?: number;
    alreadyRefundedAmount?: number;
    currentPlatformNet?: number;
    currentServiceFee?: number;
    currentProviderNet?: number;
    platformFeeReversed?: number;
    providerNetAdjusted?: number;
    refundType?: 'full' | 'partial';
    approvalMode?: 'auto' | 'manual';
    currency?: string;
    reason: string;
    cancelledBy: string;
    currentRequestStatus?: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const totalPaymentAmount = params.originalPaymentAmount ?? params.amount;
      const prevRefunded = params.alreadyRefundedAmount ?? 0;
      const newRefundedTotal = prevRefunded + params.amount;
      const isFullRefund =
        params.refundType === 'full' || newRefundedTotal >= totalPaymentAmount;
      const resolvedRefundType: 'full' | 'partial' = isFullRefund ? 'full' : 'partial';

      const feeReversed = params.platformFeeReversed ?? 0;
      const providerAdjusted = params.providerNetAdjusted ?? Math.max(0, params.amount - feeReversed);

      const nextPlatformNet = Math.max(0, (params.currentPlatformNet ?? 0) - feeReversed);
      const nextServiceFee = Math.max(0, (params.currentServiceFee ?? 0) - feeReversed);
      const nextProviderNet = Math.max(0, (params.currentProviderNet ?? 0) - providerAdjusted);

      const updatedPayment = await tx.payment.update({
        where: { id: params.paymentId },
        data: {
          escrowStatus: isFullRefund ? 'refunded' : 'partially_refunded',
          ...(isFullRefund ? { status: 'canceled' } : {}),
          refundedAmount: newRefundedTotal,
          platformFeeReversed: { increment: feeReversed },
          ...(params.currentPlatformNet !== undefined ? { platformNet: nextPlatformNet } : {}),
          ...(params.currentServiceFee !== undefined ? { serviceFee: nextServiceFee } : {}),
          ...(params.currentProviderNet !== undefined ? { providerNet: nextProviderNet } : {}),
        },
      });

      if (params.requestId) {
        const shouldCancelRequest =
          isFullRefund &&
          params.currentRequestStatus !== 'cancelled' &&
          params.currentRequestStatus !== 'rejected' &&
          params.currentRequestStatus !== 'completed';

        await tx.request.update({
          where: { id: params.requestId },
          data: {
            escrowStatus: isFullRefund ? 'refunded' : 'partially_refunded',
            paymentStatus: isFullRefund ? 'refunded' : 'partially_refunded',
            ...(params.currentPlatformNet !== undefined ? { platformNet: nextPlatformNet } : {}),
            ...(params.currentServiceFee !== undefined ? { serviceFee: nextServiceFee } : {}),
            ...(params.currentProviderNet !== undefined ? { providerNet: nextProviderNet } : {}),
            cancelReason: params.reason,
            ...(shouldCancelRequest
              ? {
                  status: 'cancelled',
                  cancelledAt: now,
                  cancelledBy: params.cancelledBy,
                }
              : {}),
          },
        });
      }

      if (isFullRefund) {
        await tx.invoice.updateMany({
          where: { paymentId: params.paymentId },
          data: { status: 'refunded' },
        });
      }

      let creditedCardId: string | null = null;
      if (params.clientUserId) {
        const card = await tx.card.findFirst({
          where: { userId: params.clientUserId, isActive: true },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
        });

        if (card) {
          const updatedCard = await tx.card.update({
            where: { id: card.id },
            data: { balance: { increment: params.amount } },
          });
          creditedCardId = card.id;

          await tx.cardTransaction.create({
            data: {
              cardId: card.id,
              userId: params.clientUserId,
              type: 'refund',
              direction: 'credit',
              amount: params.amount,
              balanceBefore: card.balance,
              balanceAfter: updatedCard.balance,
              currency: params.currency || 'AOA',
              status: 'completed',
              reference: `REF-${params.paymentId.slice(0, 8)}`,
              description: `Reembolso (${resolvedRefundType}): ${params.reason}`,
            },
          });
        } else {
          const lastFour = String(crypto.randomInt(1000, 10000));
          const createdCard = await tx.card.create({
            data: {
              userId: params.clientUserId,
              cardNumber: `5067 **** **** ${lastFour}`,
              lastFour,
              cardholderName: params.clientName.toUpperCase(),
              expiryMonth: now.getMonth() + 1,
              expiryYear: now.getFullYear() + 4,
              brand: 'Multicaixa',
              cardType: 'virtual',
              balance: params.amount,
              currency: 'AOA',
              isDefault: true,
              isActive: true,
            },
          });
          creditedCardId = createdCard.id;

          await tx.cardTransaction.create({
            data: {
              cardId: createdCard.id,
              userId: params.clientUserId,
              type: 'refund',
              direction: 'credit',
              amount: params.amount,
              balanceBefore: 0,
              balanceAfter: params.amount,
              currency: params.currency || 'AOA',
              status: 'completed',
              reference: `REF-${params.paymentId.slice(0, 8)}`,
              description: `Reembolso (${resolvedRefundType}): ${params.reason}`,
            },
          });
        }
      }

      const refundRecord = params.existingRefundId
        ? await tx.refund.update({
            where: { id: params.existingRefundId },
            data: {
              amount: params.amount,
              refundType: resolvedRefundType,
              platformFeeReversed: feeReversed,
              providerNetAdjusted: providerAdjusted,
              status: 'processed',
              creditedCardId,
              reviewedBy: params.reviewedBy,
              reviewNote: params.reviewNote,
              reviewedAt: now,
              processedAt: now,
            },
          })
        : await tx.refund.create({
            data: {
              paymentId: params.paymentId,
              requestId: params.requestId,
              disputeId: params.disputeId || null,
              clientId: params.clientId || null,
              providerId: params.providerId || null,
              requestedBy: params.requestedBy || params.clientUserId || 'system',
              amount: params.amount,
              originalPaymentAmount: totalPaymentAmount,
              refundType: resolvedRefundType,
              platformFeeReversed: feeReversed,
              providerNetAdjusted: providerAdjusted,
              currency: params.currency || 'AOA',
              reason: params.reason,
              approvalMode: params.approvalMode || 'auto',
              status: 'processed',
              creditedCardId,
              reviewedBy: params.reviewedBy,
              reviewNote: params.reviewNote,
              reviewedAt: params.reviewedBy ? now : null,
              processedAt: now,
            },
          });

      return { updatedPayment, creditedCardId, refundRecord };
    });
  }
}

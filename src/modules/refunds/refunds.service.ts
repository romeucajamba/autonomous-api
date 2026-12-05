import {
  Injectable,
  Optional,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { RefundsRepository } from './refunds.repository.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { FinancialAuditService } from '../security/financial-audit.service.js';
import { CreateRefundDto } from './dto/create-refund.dto.js';
import { ReviewRefundDto } from './dto/review-refund.dto.js';
import { QueryRefundsDto } from './dto/query-refunds.dto.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly repository: RefundsRepository,
    private readonly auditService: AuditService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly financialAuditService?: FinancialAuditService,
  ) {}

  private isStaffReviewer(role: Role): boolean {
    return (
      role === Role.SUPER_ADMIN ||
      role === Role.ADMIN ||
      role === Role.FINANCIAL
    );
  }

  /**
   * Calcula a reversão proporcional da comissão da plataforma e ajuste do valor do prestador
   */
  private computeCommissionReversal(
    payment: any,
    refundAmount: number,
    remainingRefundable: number,
  ) {
    const currentPlatformNet = payment.platformNet ?? 0;
    const isFull = refundAmount >= remainingRefundable;
    const platformFeeReversed = isFull
      ? currentPlatformNet
      : Math.round(currentPlatformNet * (refundAmount / Math.max(1, remainingRefundable)));
    const providerNetAdjusted = Math.max(0, refundAmount - platformFeeReversed);

    return {
      refundType: (isFull ? 'full' : 'partial') as 'full' | 'partial',
      platformFeeReversed,
      providerNetAdjusted,
    };
  }

  async createRefund(
    dto: CreateRefundDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const payment = await this.repository.findPaymentForRefund(dto.paymentId);
    if (!payment) {
      throw new NotFoundException('Pagamento não encontrado.');
    }

    const isAdminOrFinancial = this.isStaffReviewer(currentUser.role);
    const isClient =
      payment.client?.userId === currentUser.sub ||
      payment.clientId === currentUser.profileId;

    if (!isClient && !isAdminOrFinancial) {
      throw new ForbiddenException(
        'Apenas o cliente titular, administrador ou financeiro podem solicitar o reembolso.',
      );
    }

    if (payment.escrowStatus === 'refunded') {
      throw new BadRequestException('Este pagamento já foi reembolsado integralmente.');
    }

    if (payment.status !== 'succeeded') {
      throw new BadRequestException(
        `Apenas pagamentos confirmados (succeeded) são elegíveis para reembolso (estado atual: ${payment.status}).`,
      );
    }

    const alreadyRefunded = (payment as any).refundedAmount ?? 0;
    const remainingRefundable = Math.max(0, payment.amount - alreadyRefunded);
    if (remainingRefundable <= 0) {
      throw new BadRequestException('Não existe saldo remanescente elegível para reembolso neste pagamento.');
    }

    const refundAmount = dto.amount ?? remainingRefundable;
    if (refundAmount <= 0 || refundAmount > remainingRefundable) {
      throw new BadRequestException(
        `Valor de reembolso inválido. Máximo disponível para reembolso: ${remainingRefundable} ${payment.currency}.`,
      );
    }

    const openDisputes = (payment.request as any)?.disputes || [];
    const linkedDisputeId = dto.disputeId || openDisputes[0]?.id || null;
    const hasOpenDispute = Boolean(linkedDisputeId);

    // Cliente comum não pode pedir reembolso automático se o valor já foi libertado sem disputa aberta
    if (payment.escrowStatus === 'released' && !isAdminOrFinancial && !hasOpenDispute) {
      throw new BadRequestException(
        'Este pagamento já foi libertado ao prestador. Para reembolso após conclusão, abra primeiro uma disputa ou contacte o suporte/administração.',
      );
    }

    const { refundType, platformFeeReversed, providerNetAdjusted } =
      this.computeCommissionReversal(payment, refundAmount, remainingRefundable);

    // Fluxo de aprovação:
    // - Casos de disputa ou após libertação (solicitados pelo cliente) -> aprovação MANUAL
    // - Casos simples (retido em escrow sem disputa) ou execução direta por Admin/Financeiro -> AUTOMÁTICO / imediato
    const requiresManualApproval =
      !isAdminOrFinancial &&
      (hasOpenDispute ||
        payment.escrowStatus === 'released' ||
        payment.request?.status === 'completed');

    if (requiresManualApproval && this.repository.createPendingRefund) {
      const pendingRefund = await this.repository.createPendingRefund({
        paymentId: payment.id,
        requestId: payment.requestId,
        disputeId: linkedDisputeId,
        clientId: payment.clientId,
        providerId: payment.providerId,
        requestedBy: currentUser.sub,
        amount: refundAmount,
        originalPaymentAmount: payment.amount,
        refundType,
        platformFeeReversed,
        providerNetAdjusted,
        currency: payment.currency,
        reason: dto.reason.trim(),
      });

      await this.auditService.log({
        userId: currentUser.sub,
        action: 'REFUND_REQUESTED_MANUAL',
        entity: 'Refund',
        entityId: pendingRefund.id,
        details: {
          paymentId: payment.id,
          disputeId: linkedDisputeId,
          amount: refundAmount,
          refundType,
          platformFeeReversed,
        },
        ipAddress,
      });

      return {
        message:
          'Solicitação de reembolso registada e encaminhada para aprovação manual (caso de disputa/pós-serviço).',
        refund: pendingRefund,
      };
    }

    const { updatedPayment, creditedCardId, refundRecord } =
      await this.repository.processRefundAtomic({
        paymentId: payment.id,
        requestId: payment.requestId,
        disputeId: linkedDisputeId,
        clientId: payment.clientId,
        providerId: payment.providerId,
        clientUserId: payment.client?.userId || null,
        clientName: payment.client?.name || 'CLIENTE AUTONOMOUS',
        requestedBy: currentUser.sub,
        reviewedBy: isAdminOrFinancial ? currentUser.sub : undefined,
        amount: refundAmount,
        originalPaymentAmount: payment.amount,
        alreadyRefundedAmount: alreadyRefunded,
        currentPlatformNet: payment.platformNet ?? 0,
        currentServiceFee: payment.serviceFee ?? 0,
        currentProviderNet: payment.providerNet ?? 0,
        platformFeeReversed,
        providerNetAdjusted,
        refundType,
        approvalMode: isAdminOrFinancial ? 'manual' : 'auto',
        currency: payment.currency,
        reason: dto.reason.trim(),
        cancelledBy: isAdminOrFinancial ? 'admin' : 'client',
        currentRequestStatus: payment.request?.status,
      });

    if (this.notificationsService && payment.client?.userId) {
      await this.notificationsService.notifyUser({
        userId: payment.client.userId,
        type: 'refund_processed',
        title: `Reembolso ${refundType === 'partial' ? 'parcial' : 'total'} processado`,
        body: `Foram creditados ${refundAmount} ${payment.currency} na sua carteira virtual (comissão revertida: ${platformFeeReversed} ${payment.currency}).`,
        phone: (payment.client as any).phone || undefined,
        critical: true,
        data: {
          paymentId: payment.id,
          refundId: refundRecord?.id,
          amount: refundAmount,
          refundType,
          platformFeeReversed,
        },
      });
    }

    this.logger.log(
      `[REFUND_PROCESSED] Pagamento ${payment.id} (${refundAmount}/${payment.amount} ${payment.currency}, ${refundType}, comissão revertida: ${platformFeeReversed}) reembolsado para carteira ${creditedCardId} por ${currentUser.sub} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PAYMENT_REFUNDED',
      entity: 'Payment',
      entityId: payment.id,
      details: {
        refundId: refundRecord?.id,
        requestId: payment.requestId,
        amount: refundAmount,
        refundType,
        platformFeeReversed,
        providerNetAdjusted,
        creditedCardId,
        reason: dto.reason.trim(),
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'refund_processed',
        entity: 'Refund',
        entityId: refundRecord?.id || payment.id,
        actorUserId: currentUser.sub,
        targetUserId: payment.client?.userId || null,
        amount: refundAmount,
        currency: payment.currency,
        platformFee: -platformFeeReversed,
        status: 'processed',
        ipAddress,
        metadata: { paymentId: payment.id, refundType, platformFeeReversed },
      });
    }

    return {
      message:
        refundType === 'partial'
          ? `Reembolso parcial de ${refundAmount} ${payment.currency} processado e creditado na carteira virtual do cliente.`
          : 'Reembolso total processado com sucesso e creditado na carteira virtual do cliente.',
      refund: {
        id: refundRecord?.id,
        paymentId: updatedPayment.id,
        requestId: updatedPayment.requestId,
        amount: refundAmount,
        refundType,
        platformFeeReversed,
        providerNetAdjusted,
        approvalMode: isAdminOrFinancial ? 'manual' : 'auto',
        status: 'processed',
        currency: updatedPayment.currency,
        escrowStatus: updatedPayment.escrowStatus,
        creditedCardId,
        reason: dto.reason.trim(),
      },
    };
  }

  /**
   * Aprovação ou rejeição manual de pedido de reembolso (Admin / Financeiro)
   */
  async reviewRefund(
    refundId: string,
    dto: ReviewRefundDto,
    reviewer: JwtPayload,
    ipAddress?: string,
  ) {
    const refund = await this.repository.findRefundById(refundId);
    if (!refund) {
      throw new NotFoundException('Pedido de reembolso não encontrado.');
    }

    if (refund.status !== 'pending_approval') {
      throw new BadRequestException(
        `Este pedido de reembolso já foi analisado (estado atual: ${refund.status}).`,
      );
    }

    if (dto.decision === 'reject') {
      const rejected = await this.repository.rejectRefund(
        refundId,
        reviewer.sub,
        dto.note,
      );

      if (this.notificationsService && refund.payment.client?.userId) {
        await this.notificationsService.notifyUser({
          userId: refund.payment.client.userId,
          type: 'refund_rejected',
          title: 'Pedido de reembolso rejeitado',
          body: `O seu pedido de reembolso de ${refund.amount} ${refund.currency} foi recusado${dto.note ? `: ${dto.note}` : '.'}`,
          phone: refund.payment.client.phone || undefined,
          data: { refundId, paymentId: refund.paymentId },
        });
      }

      await this.auditService.log({
        userId: reviewer.sub,
        action: 'REFUND_REJECTED',
        entity: 'Refund',
        entityId: refundId,
        details: { paymentId: refund.paymentId, note: dto.note || null },
        ipAddress,
      });

      return {
        message: 'Pedido de reembolso rejeitado com sucesso.',
        refund: rejected,
      };
    }

    const payment = refund.payment;
    const alreadyRefunded = payment.refundedAmount ?? 0;
    const remainingRefundable = Math.max(0, payment.amount - alreadyRefunded);
    const finalAmount = dto.approvedAmount ?? refund.amount;

    if (finalAmount <= 0 || finalAmount > remainingRefundable) {
      throw new BadRequestException(
        `Valor aprovado inválido. Máximo reembolsável: ${remainingRefundable} ${payment.currency}.`,
      );
    }

    const { refundType, platformFeeReversed, providerNetAdjusted } =
      this.computeCommissionReversal(payment, finalAmount, remainingRefundable);

    const { creditedCardId, refundRecord } =
      await this.repository.processRefundAtomic({
        paymentId: payment.id,
        requestId: payment.requestId,
        disputeId: refund.disputeId,
        existingRefundId: refund.id,
        clientId: payment.clientId,
        providerId: payment.providerId,
        clientUserId: payment.client?.userId || null,
        clientName: payment.client?.name || 'CLIENTE AUTONOMOUS',
        requestedBy: refund.requestedBy,
        reviewedBy: reviewer.sub,
        reviewNote: dto.note?.trim(),
        amount: finalAmount,
        originalPaymentAmount: payment.amount,
        alreadyRefundedAmount: alreadyRefunded,
        currentPlatformNet: payment.platformNet ?? 0,
        currentServiceFee: payment.serviceFee ?? 0,
        currentProviderNet: payment.providerNet ?? 0,
        platformFeeReversed,
        providerNetAdjusted,
        refundType,
        approvalMode: 'manual',
        currency: payment.currency,
        reason: refund.reason,
        cancelledBy: 'admin',
        currentRequestStatus: payment.request?.status,
      });

    if (this.notificationsService && payment.client?.userId) {
      await this.notificationsService.notifyUser({
        userId: payment.client.userId,
        type: 'refund_processed',
        title: 'Reembolso aprovado e creditado!',
        body: `O seu reembolso de ${finalAmount} ${payment.currency} foi aprovado pela equipa financeira e creditado na sua carteira.`,
        phone: payment.client.phone || undefined,
        critical: true,
        data: { refundId, paymentId: payment.id, creditedCardId },
      });
    }

    await this.auditService.log({
      userId: reviewer.sub,
      action: 'REFUND_APPROVED_MANUAL',
      entity: 'Refund',
      entityId: refundId,
      details: {
        paymentId: payment.id,
        approvedAmount: finalAmount,
        refundType,
        platformFeeReversed,
        creditedCardId,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'refund_processed',
        entity: 'Refund',
        entityId: refundId,
        actorUserId: reviewer.sub,
        targetUserId: payment.client?.userId || null,
        amount: finalAmount,
        currency: payment.currency,
        platformFee: -platformFeeReversed,
        status: 'processed',
        ipAddress,
        metadata: { paymentId: payment.id, refundType, approvalMode: 'manual' },
      });
    }

    return {
      message: 'Pedido de reembolso aprovado e creditado com sucesso.',
      refund: refundRecord,
    };
  }

  async getRefundById(id: string, currentUser: JwtPayload) {
    const refund = await this.repository.findRefundById(id);
    if (!refund) {
      throw new NotFoundException('Reembolso não encontrado.');
    }

    if (!this.isStaffReviewer(currentUser.role) && currentUser.role !== Role.SUPPORT) {
      const isClient =
        refund.payment.client?.userId === currentUser.sub ||
        refund.clientId === currentUser.profileId;
      const isProvider =
        refund.payment.provider?.userId === currentUser.sub ||
        refund.providerId === currentUser.profileId;
      if (!isClient && !isProvider) {
        throw new ForbiddenException('Sem permissão para consultar este reembolso.');
      }
    }

    return refund;
  }

  async listRefunds(query: QueryRefundsDto, currentUser: JwtPayload) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    let clientId: string | undefined;
    let providerId: string | undefined;

    if (currentUser.role === Role.CLIENT) {
      const profile = currentUser.profileId
        ? { id: currentUser.profileId }
        : await this.repository.findProfileByUserId(currentUser.sub);
      clientId = profile?.id;
    } else if (currentUser.role === Role.PROVIDER) {
      const profile = currentUser.profileId
        ? { id: currentUser.profileId }
        : await this.repository.findProfileByUserId(currentUser.sub);
      providerId = profile?.id;
    }

    const startDate = query.startDate ? new Date(query.startDate) : undefined;
    const endDate = query.endDate
      ? new Date(
          query.endDate.length <= 10
            ? `${query.endDate}T23:59:59.999Z`
            : query.endDate,
        )
      : undefined;

    const { items, total } = await this.repository.findRefundedPayments({
      skip,
      take: limit,
      clientId,
      providerId,
      status: query.status,
      refundType: query.refundType,
      startDate,
      endDate,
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
}

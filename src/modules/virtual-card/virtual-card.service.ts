import crypto from 'node:crypto';
import {
  Injectable,
  Optional,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import { VirtualCardRepository } from './virtual-card.repository.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { FinancialAuditService } from '../security/financial-audit.service.js';
import { PaymentGatewayService } from '../payments/payment-gateway.service.js';
import { IssueVirtualCardDto } from './dto/issue-virtual-card.dto.js';
import { VirtualCardTopupDto } from './dto/virtual-card-topup.dto.js';
import {
  UpdateCardLimitsDto,
  AdminBlockCardDto,
  TopupWebhookDto,
} from './dto/virtual-card-controls.dto.js';
import { env } from '../../config/env.config.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@Injectable()
export class VirtualCardService {
  private readonly logger = new Logger(VirtualCardService.name);
  private static readonly MAX_VIRTUAL_CARDS = 3;

  constructor(
    private readonly repository: VirtualCardRepository,
    private readonly auditService: AuditService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly financialAuditService?: FinancialAuditService,
    @Optional() private readonly paymentGatewayService?: PaymentGatewayService,
  ) {}

  private getAmlLimits() {
    return {
      singleMax: env.TOPUP_SINGLE_MAX ?? 500000,
      dailyLimit: env.TOPUP_DAILY_LIMIT ?? 1000000,
      monthlyLimit: env.TOPUP_MONTHLY_LIMIT ?? 5000000,
    };
  }

  private formatCardStatus(card: any) {
    const status = card.blockedByAdmin
      ? 'blocked_by_admin'
      : card.isActive
        ? 'active'
        : 'frozen';
    return {
      ...card,
      maskedNumber: card.cardNumber,
      expiry: `${String(card.expiryMonth).padStart(2, '0')}/${card.expiryYear}`,
      status,
    };
  }

  async listMyVirtualCards(userId: string) {
    const cards = await this.repository.findByUserId(userId);
    return cards.map((c) => this.formatCardStatus(c));
  }

  async getVirtualCard(id: string, userId: string) {
    const card = await this.repository.findByIdAndUserId(id, userId);
    if (!card) {
      throw new NotFoundException('Cartão virtual não encontrado.');
    }
    const usage = this.repository.getCardSpendUsage
      ? await this.repository.getCardSpendUsage(card.id)
      : { dailySpent: 0, monthlySpent: 0 };

    return {
      ...this.formatCardStatus(card),
      usage,
    };
  }

  async issueVirtualCard(
    dto: IssueVirtualCardDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const currentCount = await this.repository.countByUserId(currentUser.sub);
    if (currentCount >= VirtualCardService.MAX_VIRTUAL_CARDS) {
      throw new BadRequestException(
        `Limite máximo de ${VirtualCardService.MAX_VIRTUAL_CARDS} cartões virtuais por conta atingido.`,
      );
    }

    const brand = dto.brand || 'Multicaixa';
    const prefix =
      brand === 'Visa' ? '4532' : brand === 'Mastercard' ? '5412' : '5067';
    const lastFour = String(crypto.randomInt(1000, 10000));
    const now = new Date();

    const card = await this.repository.createVirtualCard({
      userId: currentUser.sub,
      cardNumber: `${prefix} **** **** ${lastFour}`,
      lastFour,
      cardholderName: (dto.cardholderName || currentUser.name || 'UTILIZADOR')
        .trim()
        .toUpperCase(),
      expiryMonth: now.getMonth() + 1,
      expiryYear: now.getFullYear() + 4,
      brand,
      isDefault: Boolean(dto.isDefault),
    });

    this.logger.log(
      `[VIRTUAL_CARD_ISSUED] Cartão virtual ${card.id} (${brand} ****${lastFour}) emitido para ${currentUser.sub} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'VIRTUAL_CARD_ISSUED',
      entity: 'Card',
      entityId: card.id,
      details: { brand, lastFour },
      ipAddress,
    });

    return {
      message: 'Cartão virtual emitido com sucesso.',
      card: this.formatCardStatus(card),
    };
  }

  /**
   * Consulta limites AML (anti-lavagem de dinheiro) de carregamento do utilizador
   */
  async getTopupAmlLimits(userId: string) {
    const policy = this.getAmlLimits();
    const usage = this.repository.getUserTopupUsageForAml
      ? await this.repository.getUserTopupUsageForAml(userId)
      : { dailyToppedUp: 0, monthlyToppedUp: 0 };

    return {
      currency: 'AOA',
      singleTransactionMax: policy.singleMax,
      daily: {
        limit: policy.dailyLimit,
        used: usage.dailyToppedUp,
        remaining: Math.max(0, policy.dailyLimit - usage.dailyToppedUp),
      },
      monthly: {
        limit: policy.monthlyLimit,
        used: usage.monthlyToppedUp,
        remaining: Math.max(0, policy.monthlyLimit - usage.monthlyToppedUp),
      },
    };
  }

  /**
   * Valida regras anti-lavagem de dinheiro (AML) antes de qualquer carregamento
   */
  private async enforceAmlTopupLimits(
    userId: string,
    amount: number,
    ipAddress?: string,
  ) {
    const policy = this.getAmlLimits();
    if (amount > policy.singleMax) {
      await this.auditService.log({
        userId,
        action: 'AML_TOPUP_LIMIT_EXCEEDED',
        entity: 'CardTopup',
        details: { reason: 'single_max', amount, limit: policy.singleMax },
        ipAddress,
      });
      throw new BadRequestException(
        `Limite anti-lavagem (AML) excedido: o valor máximo por carregamento único é ${policy.singleMax} AOA.`,
      );
    }

    if (!this.repository.getUserTopupUsageForAml) return;

    const usage = await this.repository.getUserTopupUsageForAml(userId);
    if (usage.dailyToppedUp + amount > policy.dailyLimit) {
      const remaining = Math.max(0, policy.dailyLimit - usage.dailyToppedUp);
      await this.auditService.log({
        userId,
        action: 'AML_TOPUP_LIMIT_EXCEEDED',
        entity: 'CardTopup',
        details: {
          reason: 'daily_limit',
          amount,
          dailyUsed: usage.dailyToppedUp,
          limit: policy.dailyLimit,
        },
        ipAddress,
      });
      throw new BadRequestException(
        `Limite diário anti-lavagem (AML) excedido (limite: ${policy.dailyLimit} AOA, disponível hoje: ${remaining} AOA).`,
      );
    }

    if (usage.monthlyToppedUp + amount > policy.monthlyLimit) {
      const remaining = Math.max(0, policy.monthlyLimit - usage.monthlyToppedUp);
      await this.auditService.log({
        userId,
        action: 'AML_TOPUP_LIMIT_EXCEEDED',
        entity: 'CardTopup',
        details: {
          reason: 'monthly_limit',
          amount,
          monthlyUsed: usage.monthlyToppedUp,
          limit: policy.monthlyLimit,
        },
        ipAddress,
      });
      throw new BadRequestException(
        `Limite mensal anti-lavagem (AML) excedido (limite: ${policy.monthlyLimit} AOA, disponível no mês: ${remaining} AOA).`,
      );
    }
  }

  /**
   * Carregamento do cartão virtual (Transferência Bancária, Referência Multicaixa, Express, GPAY ou Instantâneo)
   */
  async topUpVirtualCard(
    id: string,
    dto: VirtualCardTopupDto,
    userId: string,
    ipAddress?: string,
  ) {
    const card = await this.getVirtualCard(id, userId);
    if ((card as any).blockedByAdmin) {
      throw new ForbiddenException(
        'Este cartão virtual encontra-se bloqueado pela administração.',
      );
    }
    if (!card.isActive) {
      throw new BadRequestException(
        'Não é possível carregar um cartão virtual congelado/inativo.',
      );
    }

    await this.enforceAmlTopupLimits(userId, dto.amount, ipAddress);

    const method = dto.method || 'instant';
    const providerReference =
      dto.reference?.trim() ||
      (method === 'bank_transfer'
        ? `TRF-VC-${crypto.randomInt(10000000, 99999999)}`
        : method === 'multicaixa_reference'
          ? `MCX-${crypto.randomInt(100000000, 999999999)}`
          : `TOPUP-${crypto.randomInt(10000000, 99999999)}`);

    // Métodos assíncronos (Transferência Bancária / Referência Multicaixa / Express / GPAY)
    if (method !== 'instant' && this.repository.createPendingTopup) {
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      let finalProviderReference = providerReference;
      let paymentInstructions: Record<string, unknown>;

      if (method === 'bank_transfer') {
        paymentInstructions = {
          method: 'bank_transfer',
          bankName: 'BAI / BFA — Conta Recargas Autonomous',
          iban: 'AO06004000001234567890123',
          beneficiary: 'AUTONOMOUS PAGAMENTOS LDA',
          reference: providerReference,
          amount: dto.amount,
          currency: card.currency || 'AOA',
          expiresAt,
        };
      } else if (this.paymentGatewayService) {
        // Integração real com GpayGo para carregamento por referência Multicaixa Express / ATM
        const charge = await this.paymentGatewayService.createCharge({
          paymentMethod: 'reference',
          amount: dto.amount,
          currency: card.currency || 'AOA',
          requestId: null,
          clientName: card.cardholderName || 'Cliente Autonomous',
          description: `Carregamento de cartão virtual (${card.lastFour})`,
          transactionType: 'topup',
        });
        finalProviderReference = charge.transactionId;
        paymentInstructions = {
          method,
          gateway: charge.provider,
          transactionId: charge.transactionId,
          ...charge.paymentInstructions,
          reference:
            (charge.paymentInstructions.referenceNumber as string) || charge.transactionId,
        };
      } else {
        paymentInstructions = {
          method,
          entity: '11445',
          reference: providerReference,
          amount: dto.amount,
          currency: card.currency || 'AOA',
          expiresAt,
        };
      }

      const topup = await this.repository.createPendingTopup({
        cardId: card.id,
        userId,
        amount: dto.amount,
        currency: card.currency || 'AOA',
        method,
        providerReference: finalProviderReference,
        paymentInstructions,
      });

      await this.auditService.log({
        userId,
        action: 'VIRTUAL_CARD_TOPUP_INITIATED',
        entity: 'CardTopup',
        entityId: topup.id,
        details: {
          cardId: card.id,
          amount: dto.amount,
          method,
          providerReference: finalProviderReference,
        },
        ipAddress,
      });

      if (this.financialAuditService) {
        await this.financialAuditService.record({
          transactionType: 'card_topup_initiated',
          entity: 'CardTopup',
          entityId: topup.id,
          actorUserId: userId,
          amount: dto.amount,
          currency: card.currency || 'AOA',
          status: 'pending',
          ipAddress,
          metadata: { method, providerReference: finalProviderReference },
        });
      }

      return {
        message:
          method === 'bank_transfer'
            ? 'Instruções de transferência bancária geradas. O saldo será creditado automaticamente após confirmação.'
            : 'Referência GpayGo (Multicaixa Express / ATM) gerada em estado pendente. O saldo será creditado automaticamente no seu cartão assim que a GpayGo confirmar via webhook.',
        topup,
        paymentInstructions,
      };
    }

    // Modo instantâneo (compatível com testes existentes e recargas diretas)
    if (this.repository.executeInstantTopupAtomic) {
      const { updatedCard, topup } = await this.repository.executeInstantTopupAtomic({
        cardId: card.id,
        userId,
        amount: dto.amount,
        currency: card.currency || 'AOA',
        method,
        providerReference,
      });

      await this.auditService.log({
        userId,
        action: 'VIRTUAL_CARD_TOPUP',
        entity: 'Card',
        entityId: card.id,
        details: {
          topupId: topup.id,
          amount: dto.amount,
          newBalance: updatedCard.balance,
          reference: providerReference,
        },
        ipAddress,
      });

      return {
        message: `Carregamento de ${dto.amount} AOA realizado no cartão virtual.`,
        card: this.formatCardStatus(updatedCard),
        topup,
      };
    }

    const updated = await this.repository.topUp(card.id, dto.amount);
    await this.auditService.log({
      userId,
      action: 'VIRTUAL_CARD_TOPUP',
      entity: 'Card',
      entityId: card.id,
      details: {
        amount: dto.amount,
        newBalance: updated.balance,
        reference: dto.reference || null,
      },
      ipAddress,
    });

    return {
      message: `Carregamento de ${dto.amount} AOA realizado no cartão virtual.`,
      card: updated,
    };
  }

  /**
   * Webhook do provedor de pagamentos para confirmação automática de carregamento de cartão virtual
   */
  async handleTopupWebhook(
    dto: TopupWebhookDto,
    signature?: string,
    ipAddress?: string,
  ) {
    if (!this.verifyWebhookSignature(dto, signature)) {
      throw new UnauthorizedException('Assinatura HMAC do webhook de carregamento inválida.');
    }

    const topup = await this.repository.findTopupByReference(dto.providerReference);
    if (!topup) {
      throw new NotFoundException(
        `Carregamento não encontrado para referência "${dto.providerReference}".`,
      );
    }

    if (topup.status === 'completed') {
      return { message: 'Carregamento já confirmado anteriormente.', topup };
    }

    if (dto.status === 'failed') {
      const failed = await this.repository.markTopupFailed(topup.id);
      await this.auditService.log({
        userId: topup.userId,
        action: 'VIRTUAL_CARD_TOPUP_FAILED',
        entity: 'CardTopup',
        entityId: topup.id,
        details: { providerReference: dto.providerReference },
        ipAddress,
      });
      return { message: 'Carregamento marcado como falhado via webhook.', topup: failed };
    }

    const result = await this.repository.confirmPendingTopupAtomic(
      topup.id,
      'provider_webhook',
    );

    if (this.notificationsService && result) {
      await this.notificationsService.notifyUser({
        userId: topup.userId,
        type: 'card_topup_confirmed',
        title: 'Carregamento de cartão virtual confirmado!',
        body: `O carregamento de ${topup.amount} ${topup.currency} (Ref.: ${topup.providerReference}) foi creditado no seu cartão virtual.`,
        email: topup.user?.email,
        phone: topup.user?.phone || undefined,
        data: { topupId: topup.id, cardId: topup.cardId, amount: topup.amount },
      });
    }

    await this.auditService.log({
      userId: topup.userId,
      action: 'VIRTUAL_CARD_TOPUP_WEBHOOK_CONFIRMED',
      entity: 'CardTopup',
      entityId: topup.id,
      details: {
        providerReference: dto.providerReference,
        amount: topup.amount,
        newBalance: result?.updatedCard.balance,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'card_topup_confirmed',
        entity: 'CardTopup',
        entityId: topup.id,
        actorUserId: topup.userId,
        amount: topup.amount,
        currency: topup.currency,
        status: 'completed',
        ipAddress,
        metadata: { providerReference: dto.providerReference, source: 'webhook' },
      });
    }

    return {
      message: 'Carregamento confirmado automaticamente via webhook e saldo creditado.',
      topup: result?.updatedTopup,
      card: result ? this.formatCardStatus(result.updatedCard) : null,
    };
  }

  /**
   * Confirmação manual (Admin / Financeiro) de um carregamento pendente (ex.: transferência bancária verificada)
   */
  async confirmTopupManually(
    topupId: string,
    staffUser: JwtPayload,
    ipAddress?: string,
  ) {
    const topup = await this.repository.findTopupById(topupId);
    if (!topup) {
      throw new NotFoundException('Pedido de carregamento não encontrado.');
    }
    if (topup.status === 'completed') {
      return { message: 'Este carregamento já foi confirmado.', topup };
    }
    if (topup.status !== 'pending') {
      throw new BadRequestException(
        `Apenas carregamentos pendentes podem ser confirmados (estado atual: ${topup.status}).`,
      );
    }

    const result = await this.repository.confirmPendingTopupAtomic(
      topup.id,
      staffUser.sub,
    );

    if (this.notificationsService && result) {
      await this.notificationsService.notifyUser({
        userId: topup.userId,
        type: 'card_topup_confirmed',
        title: 'Carregamento confirmado pela equipa financeira!',
        body: `${topup.amount} ${topup.currency} foram creditados no seu cartão virtual.`,
        email: topup.user?.email,
        phone: topup.user?.phone || undefined,
        data: { topupId: topup.id, cardId: topup.cardId },
      });
    }

    await this.auditService.log({
      userId: staffUser.sub,
      action: 'VIRTUAL_CARD_TOPUP_MANUAL_CONFIRMED',
      entity: 'CardTopup',
      entityId: topup.id,
      details: { amount: topup.amount, userId: topup.userId },
      ipAddress,
    });

    return {
      message: 'Carregamento confirmado e saldo creditado com sucesso.',
      topup: result?.updatedTopup,
      card: result ? this.formatCardStatus(result.updatedCard) : null,
    };
  }

  verifyWebhookSignature(payload: unknown, signature?: string): boolean {
    if (!signature) return false;
    const secret =
      process.env.GPAY_WEBHOOK_SECRET_KEY ||
      env.GPAY_WEBHOOK_SECRET_KEY ||
      'gpaygo-dev-webhook-secret';
    const expected = crypto
      .createHmac('sha256', secret)
      .update(JSON.stringify(payload))
      .digest('hex');
    const cleanSig = signature.replace(/^sha256=/i, '');
    if (cleanSig.length !== expected.length) return false;
    return crypto.timingSafeEqual(
      Buffer.from(cleanSig, 'utf8'),
      Buffer.from(expected, 'utf8'),
    );
  }

  /**
   * Definir limites de utilização do cartão virtual (por transação, diário e mensal)
   */
  async updateCardLimits(
    id: string,
    dto: UpdateCardLimitsDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const card = await this.repository.findByIdAndUserId(id, currentUser.sub);
    if (!card) {
      throw new NotFoundException('Cartão virtual não encontrado.');
    }

    if (
      dto.dailySpendLimit &&
      dto.monthlySpendLimit &&
      dto.dailySpendLimit > dto.monthlySpendLimit
    ) {
      throw new BadRequestException(
        'O limite diário de utilização não pode ser superior ao limite mensal.',
      );
    }

    const updated = await this.repository.updateLimits(card.id, dto);

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'VIRTUAL_CARD_LIMITS_UPDATED',
      entity: 'Card',
      entityId: card.id,
      details: { ...dto },
      ipAddress,
    });

    return {
      message: 'Limites de utilização do cartão virtual atualizados com sucesso.',
      card: this.formatCardStatus(updated),
    };
  }

  /**
   * Histórico de transações do cartão virtual
   */
  async getCardTransactions(
    cardId: string,
    userId: string,
    page = 1,
    limit = 20,
  ) {
    const card = await this.repository.findByIdAndUserId(cardId, userId);
    if (!card) {
      throw new NotFoundException('Cartão virtual não encontrado.');
    }
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const { items, total } = await this.repository.findCardTransactions({
      cardId: card.id,
      skip: (safePage - 1) * safeLimit,
      take: safeLimit,
    });

    return {
      cardId: card.id,
      data: items,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit) || 1,
      },
    };
  }

  /**
   * Histórico de carregamentos de um cartão ou de toda a conta do utilizador
   */
  async listTopupHistory(params: {
    userId: string;
    cardId?: string;
    status?: string;
    page?: number;
    limit?: number;
  }) {
    if (params.cardId) {
      const card = await this.repository.findByIdAndUserId(
        params.cardId,
        params.userId,
      );
      if (!card) {
        throw new NotFoundException('Cartão virtual não encontrado.');
      }
    }

    const safePage = Math.max(1, Number(params.page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const { items, total } = await this.repository.findTopups({
      userId: params.userId,
      cardId: params.cardId,
      status: params.status,
      skip: (safePage - 1) * safeLimit,
      take: safeLimit,
    });

    return {
      data: items,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit) || 1,
      },
    };
  }

  async freezeVirtualCard(id: string, userId: string, ipAddress?: string) {
    const card = await this.getVirtualCard(id, userId);
    const updated = await this.repository.setActiveState(card.id, false);

    await this.auditService.log({
      userId,
      action: 'VIRTUAL_CARD_FROZEN',
      entity: 'Card',
      entityId: card.id,
      ipAddress,
    });

    return {
      message: 'Cartão virtual congelado com sucesso.',
      card: this.formatCardStatus(updated),
    };
  }

  async unfreezeVirtualCard(id: string, userId: string, ipAddress?: string) {
    const card = await this.getVirtualCard(id, userId);
    if ((card as any).blockedByAdmin) {
      throw new ForbiddenException(
        'Este cartão virtual foi bloqueado pela administração e só pode ser desbloqueado por um administrador.',
      );
    }

    const updated = await this.repository.setActiveState(card.id, true);

    await this.auditService.log({
      userId,
      action: 'VIRTUAL_CARD_UNFROZEN',
      entity: 'Card',
      entityId: card.id,
      ipAddress,
    });

    return {
      message: 'Cartão virtual reativado com sucesso.',
      card: this.formatCardStatus(updated),
    };
  }

  // --- Controlo Administrativo de Cartões Virtuais ---

  async adminListVirtualCards(params: {
    userId?: string;
    blockedByAdmin?: boolean;
    isActive?: boolean;
    page?: number;
    limit?: number;
  }) {
    const safePage = Math.max(1, Number(params.page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const { items, total } = await this.repository.findAllVirtualCardsForAdmin({
      skip: (safePage - 1) * safeLimit,
      take: safeLimit,
      userId: params.userId,
      blockedByAdmin: params.blockedByAdmin,
      isActive: params.isActive,
    });

    return {
      data: items.map((c) => this.formatCardStatus(c)),
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit) || 1,
      },
    };
  }

  async adminBlockVirtualCard(
    cardId: string,
    dto: AdminBlockCardDto,
    admin: JwtPayload,
    ipAddress?: string,
  ) {
    const card = await this.repository.findById(cardId);
    if (!card || card.cardType !== 'virtual') {
      throw new NotFoundException('Cartão virtual não encontrado.');
    }

    const updated = await this.repository.setAdminBlockState(
      card.id,
      true,
      admin.sub,
      dto.reason.trim(),
    );

    if (this.notificationsService) {
      await this.notificationsService.notifyUser({
        userId: card.userId,
        type: 'card_blocked_admin',
        title: 'Cartão virtual bloqueado pela administração',
        body: `O seu cartão virtual terminado em ${card.lastFour} foi bloqueado pela administração. Motivo: ${dto.reason.trim()}.`,
        email: card.user?.email,
        phone: card.user?.phone || undefined,
        critical: true,
        data: { cardId: card.id, reason: dto.reason.trim() },
      });
    }

    await this.auditService.log({
      userId: admin.sub,
      action: 'ADMIN_VIRTUAL_CARD_BLOCKED',
      entity: 'Card',
      entityId: card.id,
      details: { targetUserId: card.userId, reason: dto.reason.trim() },
      ipAddress,
    });

    return {
      message: 'Cartão virtual do cliente bloqueado pelo administrador com sucesso.',
      card: this.formatCardStatus(updated),
    };
  }

  async adminUnblockVirtualCard(
    cardId: string,
    admin: JwtPayload,
    ipAddress?: string,
  ) {
    const card = await this.repository.findById(cardId);
    if (!card || card.cardType !== 'virtual') {
      throw new NotFoundException('Cartão virtual não encontrado.');
    }

    const updated = await this.repository.setAdminBlockState(
      card.id,
      false,
      admin.sub,
    );

    if (this.notificationsService) {
      await this.notificationsService.notifyUser({
        userId: card.userId,
        type: 'card_unblocked_admin',
        title: 'Cartão virtual desbloqueado!',
        body: `O seu cartão virtual terminado em ${card.lastFour} foi desbloqueado pela administração e está novamente ativo.`,
        email: card.user?.email,
        phone: card.user?.phone || undefined,
        data: { cardId: card.id },
      });
    }

    await this.auditService.log({
      userId: admin.sub,
      action: 'ADMIN_VIRTUAL_CARD_UNBLOCKED',
      entity: 'Card',
      entityId: card.id,
      details: { targetUserId: card.userId },
      ipAddress,
    });

    return {
      message: 'Cartão virtual do cliente desbloqueado com sucesso.',
      card: this.formatCardStatus(updated),
    };
  }
}

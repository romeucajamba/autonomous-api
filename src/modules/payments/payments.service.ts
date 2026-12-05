import {
  Injectable,
  Optional,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import crypto from 'node:crypto';
import { PaymentsRepository } from './payments.repository.js';
import { PaymentGatewayService } from './payment-gateway.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { FinancialAuditService } from '../security/financial-audit.service.js';
import { CreatePaymentDto } from './dto/create-payment.dto.js';
import { QueryPaymentsDto } from './dto/query-payments.dto.js';
import {
  CreateCouponDto,
  UpdateCouponDto,
  ValidateCouponDto,
  GpayWebhookDto,
} from './dto/coupon.dto.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private static readonly PLATFORM_FEE_RATE = 0.1; // 10% comissão da plataforma
  private static readonly URGENT_BONUS_RATE = 0.15; // 15% taxa de urgência

  constructor(
    private readonly repository: PaymentsRepository,
    private readonly auditService: AuditService,
    @Optional() private readonly gatewayService?: PaymentGatewayService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly financialAuditService?: FinancialAuditService,
  ) {}

  /**
   * Valida e calcula o desconto de um cupão promocional
   */
  private async resolveCouponDiscount(
    couponCode: string,
    orderAmount: number,
    userId: string,
    categoryId?: string | null,
  ) {
    const normalized = couponCode.trim().toUpperCase();
    const coupon = await this.repository.findCouponByCode(normalized);

    if (!coupon || !coupon.isActive) {
      throw new NotFoundException(`Cupão "${normalized}" inválido ou inativo.`);
    }

    const now = new Date();
    if (coupon.validFrom && now < coupon.validFrom) {
      throw new BadRequestException('Este cupão ainda não está dentro do período de validade.');
    }
    if (coupon.validUntil && now > coupon.validUntil) {
      throw new BadRequestException('Este cupão promocional já expirou.');
    }
    if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) {
      throw new BadRequestException('Este cupão atingiu o limite máximo de utilizações.');
    }
    if (orderAmount < coupon.minOrderAmount) {
      throw new BadRequestException(
        `O valor mínimo do serviço para usar este cupão é ${coupon.minOrderAmount} AOA.`,
      );
    }
    if (coupon.categoryId && categoryId && coupon.categoryId !== categoryId) {
      throw new BadRequestException(
        'Este cupão não é válido para a categoria deste serviço.',
      );
    }

    const userUses = await this.repository.countCouponRedemptionsByUser(
      coupon.id,
      userId,
    );
    if (userUses >= coupon.maxUsesPerUser) {
      throw new BadRequestException(
        'Já atingiu o número máximo de utilizações permitidas para este cupão.',
      );
    }

    let discount =
      coupon.discountType === 'percentage'
        ? Math.round((orderAmount * Math.min(100, coupon.discountValue)) / 100)
        : coupon.discountValue;

    if (coupon.maxDiscountAmount !== null && discount > coupon.maxDiscountAmount) {
      discount = coupon.maxDiscountAmount;
    }

    discount = Math.min(discount, Math.max(0, orderAmount - 1));

    return {
      coupon,
      discountAmount: discount,
    };
  }

  /**
   * Efetua ou inicia o pagamento de uma solicitação de serviço (suporta cupões, GPAY, transferência, cartão e carteira)
   */
  async createPayment(
    dto: CreatePaymentDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const request = await this.repository.findRequestById(dto.requestId);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    const isClient =
      request.client.userId === currentUser.sub ||
      request.clientId === currentUser.profileId;

    if (!isClient && currentUser.role !== Role.ADMIN) {
      throw new ForbiddenException(
        'Acesso negado: apenas o cliente contratante pode efetuar o pagamento desta solicitação.',
      );
    }

    if (request.status === 'cancelled' || request.status === 'rejected') {
      throw new BadRequestException(
        `Não é possível pagar uma solicitação com estado "${request.status}".`,
      );
    }

    const existingPayment = await this.repository.findByRequestId(request.id);
    if (existingPayment && existingPayment.status === 'succeeded') {
      throw new ConflictException('Esta solicitação de serviço já foi paga.');
    }
    if (existingPayment) {
      throw new ConflictException(
        `Já existe um pagamento (${existingPayment.status}) associado a esta solicitação.`,
      );
    }

    const agreedAmount = request.agreedAmount ?? request.priceAmount ?? 0;
    if (agreedAmount <= 0) {
      throw new BadRequestException(
        'O valor acordado da solicitação deve ser superior a 0 para processar o pagamento.',
      );
    }

    const isUrgent = Boolean(dto.isUrgent ?? request.isUrgent);
    const urgentBonus = isUrgent
      ? Math.round(agreedAmount * PaymentsService.URGENT_BONUS_RATE)
      : 0;

    const grossTotal = agreedAmount + urgentBonus;

    let couponId: string | undefined;
    let couponCode: string | undefined;
    let discountAmount = 0;

    if (dto.couponCode) {
      const resolved = await this.resolveCouponDiscount(
        dto.couponCode,
        grossTotal,
        request.client.userId || currentUser.sub,
        (request as any).categoryId,
      );
      couponId = resolved.coupon.id;
      couponCode = resolved.coupon.code;
      discountAmount = resolved.discountAmount;
    }

    const clientTotal = Math.max(1, grossTotal - discountAmount);
    const serviceFee = Math.round(agreedAmount * PaymentsService.PLATFORM_FEE_RATE);
    const requestFee = 0;
    const platformNet = serviceFee + requestFee;
    const providerNet = Math.max(0, grossTotal - platformNet);

    const isInstantWallet =
      dto.paymentMethod === 'wallet' || dto.paymentMethod === 'card';
    const txRef = `pay_${crypto.randomBytes(12).toString('hex')}`;

    let gpayRef: string | undefined;
    let gatewayProvider: string = isInstantWallet ? 'internal_wallet' : 'gpay_sandbox';
    let gatewayResponse: Record<string, unknown> | undefined;
    let paymentInstructions: Record<string, unknown> | undefined;
    let paymentStatus: string = isInstantWallet ? 'succeeded' : 'processing';

    if (!isInstantWallet) {
      if (this.gatewayService) {
        const charge = await this.gatewayService.createCharge({
          paymentMethod: dto.paymentMethod as
            | 'gpay_multicaixa'
            | 'gpay_reference'
            | 'bank_transfer',
          amount: clientTotal,
          currency: request.currency || 'AOA',
          requestId: request.id,
          clientName: request.clientName || currentUser.name || 'Cliente',
          description: `Serviço: ${request.serviceName}`,
        });
        gpayRef = charge.transactionId;
        gatewayProvider = charge.provider;
        gatewayResponse = charge.rawResponse;
        paymentInstructions = charge.paymentInstructions;
        paymentStatus = charge.status;
      } else {
        gpayRef = dto.paymentMethod.startsWith('gpay_')
          ? `GPAY-${crypto.randomInt(10000000, 99999999)}`
          : `TRF-${crypto.randomInt(10000000, 99999999)}`;
      }
    }

    const payment = await this.repository.createPaymentTransaction({
      requestId: request.id,
      clientId: request.clientId,
      clientUserId: request.client.userId || currentUser.sub,
      providerId: request.providerId,
      amount: clientTotal,
      currency: request.currency || 'AOA',
      status: paymentStatus,
      stripePaymentIntentId: txRef,
      paymentMethod: dto.paymentMethod,
      gpayTransactionId: gpayRef,
      paidAt: paymentStatus === 'succeeded' ? new Date() : null,
      isUrgent,
      escrowStatus: 'held',
      agreedAmount,
      requestFee,
      serviceFee,
      urgentBonus,
      providerNet,
      platformNet,
      debitWallet: isInstantWallet,
      cardId: dto.cardId,
      couponId,
      couponCode,
      discountAmount,
      gatewayProvider,
      gatewayResponse,
      serviceName: request.serviceName,
      clientName: request.clientName,
      providerName: request.providerName,
    });

    if (this.notificationsService && request.provider?.userId) {
      await this.notificationsService.notifyUser({
        userId: request.provider.userId,
        type: 'payment_update',
        title:
          paymentStatus === 'succeeded'
            ? 'Pagamento recebido em garantia (Escrow)'
            : 'Pagamento iniciado pelo cliente',
        body: `Pagamento de ${clientTotal} ${payment.currency} referente a "${request.serviceName}" registado (${paymentStatus}).`,
        data: { paymentId: payment.id, requestId: request.id },
      });
    }

    this.logger.log(
      `[PAYMENT_CREATED] Pagamento ${payment.id} (${clientTotal} ${payment.currency}, desconto: ${discountAmount}) criado via ${dto.paymentMethod} para Request ${request.id} | Status: ${payment.status} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PAYMENT_CREATED',
      entity: 'Payment',
      entityId: payment.id,
      details: {
        requestId: request.id,
        amount: clientTotal,
        discountAmount,
        couponCode: couponCode || null,
        platformNet,
        providerNet,
        paymentMethod: dto.paymentMethod,
        gatewayProvider,
        status: payment.status,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'payment_created',
        entity: 'Payment',
        entityId: payment.id,
        actorUserId: currentUser.sub,
        targetUserId: request.provider?.userId || null,
        amount: clientTotal,
        currency: payment.currency,
        platformFee: platformNet,
        status: payment.status,
        ipAddress,
        metadata: { requestId: request.id, paymentMethod: dto.paymentMethod, discountAmount },
      });
    }

    return {
      message:
        paymentStatus === 'succeeded'
          ? 'Pagamento processado com sucesso! Fatura emitida e valor protegido em escrow até à conclusão do serviço.'
          : 'Referência de pagamento gerada. Aguardando confirmação do gateway/transferência.',
      payment,
      discountAmount,
      couponCode: couponCode || null,
      gpayReference: gpayRef,
      paymentInstructions,
    };
  }

  /**
   * Webhook do gateway externo GPAY para confirmação automática de pagamentos
   */
  async handleGpayWebhook(
    dto: GpayWebhookDto,
    signature?: string,
    ipAddress?: string,
  ) {
    if (
      this.gatewayService &&
      !this.gatewayService.verifyWebhookSignature(dto, signature)
    ) {
      throw new UnauthorizedException('Assinatura HMAC do webhook GPAY inválida.');
    }

    const payment = await this.repository.findByGpayTransactionId(dto.transactionId);
    if (!payment) {
      throw new NotFoundException(
        `Pagamento não encontrado para transação GPAY "${dto.transactionId}".`,
      );
    }

    if (dto.status === 'succeeded') {
      if (payment.status === 'succeeded') {
        return { message: 'Pagamento já confirmado anteriormente.', payment };
      }

      const updated = await this.repository.confirmPaymentTransaction(
        payment.id,
        payment.requestId,
      );

      if (this.notificationsService && payment.client?.userId) {
        await this.notificationsService.notifyUser({
          userId: payment.client.userId,
          type: 'payment_update',
          title: 'Pagamento GPAY confirmado!',
          body: `O pagamento de ${payment.amount} ${payment.currency} foi confirmado e a sua fatura já está disponível.`,
          data: { paymentId: payment.id, requestId: payment.requestId },
        });
      }

      await this.auditService.log({
        action: 'PAYMENT_WEBHOOK_CONFIRMED',
        entity: 'Payment',
        entityId: payment.id,
        details: { transactionId: dto.transactionId, amount: payment.amount },
        ipAddress,
      });

      return { message: 'Webhook GPAY processado e pagamento confirmado.', payment: updated };
    }

    const failedStatus = dto.status === 'canceled' ? 'canceled' : 'payment_failed';
    const updated = await this.repository.markPaymentFailed(
      payment.id,
      payment.requestId,
      failedStatus,
    );

    await this.auditService.log({
      action: 'PAYMENT_WEBHOOK_FAILED',
      entity: 'Payment',
      entityId: payment.id,
      details: { transactionId: dto.transactionId, status: failedStatus },
      ipAddress,
    });

    return { message: 'Webhook GPAY processado: pagamento marcado como falhado/cancelado.', payment: updated };
  }

  /**
   * Confirma pagamento pendente (ex.: confirmação de transferência/referência Multicaixa)
   */
  async confirmPayment(
    paymentId: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const payment = await this.repository.findById(paymentId);
    if (!payment) {
      throw new NotFoundException('Pagamento não encontrado.');
    }

    if (payment.status === 'succeeded') {
      return { message: 'Este pagamento já se encontra confirmado.', payment };
    }

    if (payment.status === 'canceled') {
      throw new BadRequestException('Não é possível confirmar um pagamento cancelado/reembolsado.');
    }

    const updated = await this.repository.confirmPaymentTransaction(
      payment.id,
      payment.requestId,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PAYMENT_CONFIRMED',
      entity: 'Payment',
      entityId: payment.id,
      details: { requestId: payment.requestId, amount: payment.amount },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'payment_confirmed',
        entity: 'Payment',
        entityId: payment.id,
        actorUserId: currentUser.sub,
        targetUserId: payment.provider?.userId || null,
        amount: payment.amount,
        currency: payment.currency,
        platformFee: payment.platformNet ?? 0,
        status: 'succeeded',
        ipAddress,
        metadata: { requestId: payment.requestId },
      });
    }

    return {
      message: 'Pagamento confirmado e fatura emitida com sucesso.',
      payment: updated,
    };
  }

  /**
   * Liberta pagamento ao prestador após a conclusão do serviço
   */
  async releasePayment(
    paymentId: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const payment = await this.repository.findById(paymentId);
    if (!payment) {
      throw new NotFoundException('Pagamento não encontrado.');
    }

    const isClient =
      payment.client?.userId === currentUser.sub ||
      payment.clientId === currentUser.profileId;
    const isAdminOrFinancial =
      currentUser.role === Role.ADMIN || currentUser.role === Role.FINANCIAL;

    if (!isClient && !isAdminOrFinancial) {
      throw new ForbiddenException(
        'Apenas o cliente contratante, administrador ou financeiro podem libertar este pagamento.',
      );
    }

    if (payment.status !== 'succeeded') {
      throw new BadRequestException(
        'Apenas pagamentos confirmados (succeeded) podem ser libertados.',
      );
    }

    if (payment.escrowStatus === 'released') {
      return { message: 'O pagamento já foi libertado ao prestador.', payment };
    }

    if (payment.escrowStatus === 'refunded') {
      throw new BadRequestException('Este pagamento foi reembolsado e não pode ser libertado.');
    }

    if (payment.request && payment.request.status !== 'completed') {
      throw new BadRequestException(
        `O serviço precisa estar concluído (completed) antes de libertar o pagamento (estado atual: ${payment.request.status}).`,
      );
    }

    const updated = await this.repository.releasePaymentTransaction(
      payment.id,
      payment.requestId,
    );

    if (this.notificationsService && payment.provider?.userId) {
      await this.notificationsService.notifyUser({
        userId: payment.provider.userId,
        type: 'payment_update',
        title: 'Pagamento libertado para o seu saldo!',
        body: `${payment.providerNet ?? payment.amount} ${payment.currency} foram libertados e estão disponíveis para saque.`,
        data: { paymentId: payment.id, requestId: payment.requestId },
      });
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PAYMENT_RELEASED',
      entity: 'Payment',
      entityId: payment.id,
      details: {
        requestId: payment.requestId,
        providerId: payment.providerId,
        providerNet: payment.providerNet,
        platformNet: payment.platformNet,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'payment_released',
        entity: 'Payment',
        entityId: payment.id,
        actorUserId: currentUser.sub,
        targetUserId: payment.provider?.userId || null,
        amount: payment.providerNet ?? payment.amount,
        currency: payment.currency,
        platformFee: payment.platformNet ?? 0,
        status: 'released',
        ipAddress,
        metadata: { requestId: payment.requestId, providerId: payment.providerId },
      });
    }

    return {
      message: 'Pagamento libertado com sucesso para o saldo disponível do prestador.',
      payment: updated,
    };
  }

  /**
   * Lista métodos de pagamento disponíveis + cartões/carteira salvos do utilizador
   */
  async getAvailablePaymentMethods(currentUser: JwtPayload) {
    const savedCards = this.repository.getUserActiveCards
      ? await this.repository.getUserActiveCards(currentUser.sub)
      : [];

    return {
      methods: [
        {
          code: 'wallet',
          label: 'Carteira Virtual Autonomous',
          instant: true,
          supportedCurrencies: ['AOA'],
        },
        {
          code: 'card',
          label: 'Cartão Bancário / Multicaixa',
          instant: true,
          supportedCurrencies: ['AOA'],
        },
        {
          code: 'gpay_multicaixa',
          label: 'GPAY / Multicaixa Express',
          instant: false,
          supportedCurrencies: ['AOA'],
        },
        {
          code: 'gpay_reference',
          label: 'Referência de Pagamento GPAY',
          instant: false,
          supportedCurrencies: ['AOA'],
        },
        {
          code: 'bank_transfer',
          label: 'Transferência Bancária (IBAN)',
          instant: false,
          supportedCurrencies: ['AOA'],
        },
      ],
      savedCards,
    };
  }

  // --- Cupões Promocionais ---

  async validateCoupon(dto: ValidateCouponDto, currentUser: JwtPayload) {
    const { coupon, discountAmount } = await this.resolveCouponDiscount(
      dto.code,
      dto.orderAmount,
      currentUser.sub,
      dto.categoryId,
    );

    return {
      valid: true,
      code: coupon.code,
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
      originalAmount: dto.orderAmount,
      discountAmount,
      finalAmount: Math.max(1, dto.orderAmount - discountAmount),
    };
  }

  async createCoupon(dto: CreateCouponDto, adminId: string, ipAddress?: string) {
    const code = dto.code.trim().toUpperCase();
    const existing = await this.repository.findCouponByCode(code);
    if (existing) {
      throw new ConflictException(`Já existe um cupão com o código "${code}".`);
    }

    if (dto.discountType === 'percentage' && dto.discountValue > 100) {
      throw new BadRequestException('O desconto percentual não pode exceder 100%.');
    }

    const coupon = await this.repository.createCoupon({
      code,
      description: dto.description?.trim(),
      discountType: dto.discountType,
      discountValue: dto.discountValue,
      minOrderAmount: dto.minOrderAmount ?? 0,
      maxDiscountAmount: dto.maxDiscountAmount,
      maxUses: dto.maxUses,
      maxUsesPerUser: dto.maxUsesPerUser ?? 1,
      categoryId: dto.categoryId,
      validFrom: dto.validFrom ? new Date(dto.validFrom) : undefined,
      validUntil: dto.validUntil ? new Date(dto.validUntil) : undefined,
      isActive: dto.isActive !== undefined ? dto.isActive : true,
    });

    await this.auditService.log({
      userId: adminId,
      action: 'COUPON_CREATED',
      entity: 'Coupon',
      entityId: coupon.id,
      details: { code: coupon.code, discountType: coupon.discountType, discountValue: coupon.discountValue },
      ipAddress,
    });

    return coupon;
  }

  async listCoupons(onlyActive?: boolean) {
    return this.repository.listCoupons(onlyActive);
  }

  async updateCoupon(id: string, dto: UpdateCouponDto, adminId: string, ipAddress?: string) {
    const existing = await this.repository.findCouponById(id);
    if (!existing) {
      throw new NotFoundException('Cupão não encontrado.');
    }

    const updated = await this.repository.updateCoupon(id, {
      description: dto.description !== undefined ? dto.description.trim() : undefined,
      discountValue: dto.discountValue,
      minOrderAmount: dto.minOrderAmount,
      maxDiscountAmount: dto.maxDiscountAmount,
      maxUses: dto.maxUses,
      validUntil: dto.validUntil ? new Date(dto.validUntil) : undefined,
      isActive: dto.isActive,
    });

    await this.auditService.log({
      userId: adminId,
      action: 'COUPON_UPDATED',
      entity: 'Coupon',
      entityId: id,
      details: { code: updated.code, isActive: updated.isActive },
      ipAddress,
    });

    return updated;
  }

  async deleteCoupon(id: string, adminId: string, ipAddress?: string) {
    const existing = await this.repository.findCouponById(id);
    if (!existing) {
      throw new NotFoundException('Cupão não encontrado.');
    }

    await this.repository.deleteCoupon(id);

    await this.auditService.log({
      userId: adminId,
      action: 'COUPON_DELETED',
      entity: 'Coupon',
      entityId: id,
      details: { code: existing.code },
      ipAddress,
    });

    return { message: 'Cupão eliminado com sucesso.' };
  }

  // --- Faturação Automática (Recibos & Faturas) ---

  async listInvoices(query: QueryPaymentsDto, currentUser: JwtPayload) {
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

    const { items, total } = await this.repository.findInvoices({
      skip,
      take: limit,
      clientId,
      providerId,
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

  async getInvoiceByPaymentId(paymentId: string, currentUser: JwtPayload) {
    await this.getPaymentById(paymentId, currentUser);
    const invoice = await this.repository.findInvoiceByPaymentId(paymentId);
    if (!invoice) {
      throw new NotFoundException(
        'Fatura/recibo ainda não emitido para este pagamento (aguardando confirmação).',
      );
    }
    return invoice;
  }

  async getInvoiceById(invoiceId: string, currentUser: JwtPayload) {
    const invoice = await this.repository.findInvoiceById(invoiceId);
    if (!invoice) {
      throw new NotFoundException('Fatura/recibo não encontrado.');
    }

    if (currentUser.role !== Role.ADMIN && currentUser.role !== Role.FINANCIAL) {
      const isClient =
        invoice.client?.userId === currentUser.sub ||
        invoice.clientId === currentUser.profileId;
      const isProvider =
        invoice.provider?.userId === currentUser.sub ||
        invoice.providerId === currentUser.profileId;
      if (!isClient && !isProvider) {
        throw new ForbiddenException('Não tem permissão para consultar esta fatura.');
      }
    }

    return invoice;
  }

  /**
   * Listar pagamentos conforme o papel do utilizador
   */
  async listPayments(query: QueryPaymentsDto, currentUser: JwtPayload) {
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

    const { items, total } = await this.repository.findMany({
      skip,
      take: limit,
      clientId,
      providerId,
      status: query.status,
      escrowStatus: query.escrowStatus,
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

  /**
   * Consultar detalhes de um pagamento específico
   */
  async getPaymentById(id: string, currentUser: JwtPayload) {
    const payment = await this.repository.findById(id);
    if (!payment) {
      throw new NotFoundException('Pagamento não encontrado.');
    }

    if (currentUser.role !== Role.ADMIN && currentUser.role !== Role.FINANCIAL) {
      const isClient =
        payment.client?.userId === currentUser.sub ||
        payment.clientId === currentUser.profileId;
      const isProvider =
        payment.provider?.userId === currentUser.sub ||
        payment.providerId === currentUser.profileId;

      if (!isClient && !isProvider) {
        throw new ForbiddenException('Não tem permissão para consultar este pagamento.');
      }
    }

    return payment;
  }
}

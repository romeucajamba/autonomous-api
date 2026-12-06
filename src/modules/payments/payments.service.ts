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
import { ReconciliationService } from '../finance/reconciliation.service.js';
import { QueuesService } from '../../infra/queues/queues.service.js';
import {
  CreatePaymentDto,
  CreateWalletTopupReferenceDto,
  GenerateProviderReferenceDto,
  PayWithWalletDto,
  ProviderGenerateReferenceDto,
} from './dto/create-payment.dto.js';
import { env } from '../../config/env.config.js';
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
    @Optional() private readonly queuesService?: QueuesService,
    @Optional() private readonly reconciliationService?: ReconciliationService,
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
   * Extrai os dados estruturados da referência GpayGo a partir de um Payment armazenado
   */
  private extractPaymentReferenceInfo(payment: any, request?: { gpayTransactionId?: string | null }) {
    const raw = (payment?.gatewayResponse || {}) as any;
    const refFromLive = raw?.data?.responseStatus?.reference;
    const refFromSandbox = raw?.instructions;
    const txId =
      request?.gpayTransactionId ||
      payment?.gpayTransactionId ||
      refFromSandbox?.transactionId ||
      null;

    return {
      gateway: payment.gatewayProvider || 'gpaygo',
      gatewayId: raw?.data?.id || null,
      transactionId: txId,
      entity: refFromLive?.entity || refFromSandbox?.entity || null,
      referenceNumber:
        refFromLive?.referenceNumber ||
        refFromSandbox?.referenceNumber ||
        txId ||
        null,
      dueDate: refFromLive?.dueDate || refFromSandbox?.dueDate || refFromSandbox?.expiresAt || null,
      amount: payment.amount,
      currency: payment.currency || 'AOA',
      status: payment.status,
      escrowStatus: payment.escrowStatus,
    };
  }

  /**
   * Fluxo oficial pós-serviço: depois de terminar o serviço (`completed`), o PRESTADOR
   * cria uma referência de pagamento GpayGo para o cliente efetuar o pagamento.
   */
  async generateProviderPaymentReference(
    requestId: string,
    dto: GenerateProviderReferenceDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const request = await this.repository.findRequestById(requestId);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    const isProvider =
      request.provider?.userId === currentUser.sub ||
      request.providerId === currentUser.profileId;

    if (!isProvider && currentUser.role !== Role.ADMIN) {
      throw new ForbiddenException(
        'Apenas o prestador atribuído a este serviço pode gerar a referência de pagamento para o cliente.',
      );
    }

    if (request.status !== 'completed') {
      throw new BadRequestException(
        `O serviço deve ser marcado como concluído (completed) antes de gerar a referência de pagamento (estado atual: ${request.status}).`,
      );
    }

    const existingPayment = await this.repository.findByRequestId(request.id);
    if (existingPayment && existingPayment.status === 'succeeded') {
      throw new ConflictException('Esta solicitação de serviço já foi paga.');
    }

    // Idempotência: se já existe uma referência ativa pendente, devolve os mesmos dados
    const existingGpayTxId =
      request.gpayTransactionId || (existingPayment as any)?.gpayTransactionId;
    if (existingPayment && existingPayment.status === 'processing' && existingGpayTxId) {
      const existingRef = this.extractPaymentReferenceInfo(existingPayment, request);
      return {
        message: 'Já existe uma referência de pagamento ativa para esta solicitação.',
        payment: existingPayment,
        paymentReference: existingRef,
        paymentInstructions: existingRef,
      };
    }

    const agreedAmount = dto.amount;
    if (!agreedAmount || agreedAmount <= 0) {
      throw new BadRequestException(
        'Informe o valor final do serviço (amount > 0) para gerar a referência de pagamento.',
      );
    }

    const isUrgent = Boolean(request.isUrgent);
    const urgentBonus = isUrgent
      ? Math.round(agreedAmount * PaymentsService.URGENT_BONUS_RATE)
      : 0;
    const grossTotal = agreedAmount + urgentBonus;

    const clientTotal = Math.max(1, grossTotal);
    const serviceFee = Math.round(agreedAmount * PaymentsService.PLATFORM_FEE_RATE);
    const platformNet = serviceFee;
    const providerNet = Math.max(0, grossTotal - platformNet);

    const clientWithUser = request.client as
      | { phone?: string | null; user?: { email?: string | null; phone?: string | null } }
      | undefined;

    let gpayRef: string;
    let gatewayProvider = 'gpaygo_sandbox';
    let gatewayResponse: Record<string, unknown> | undefined;
    let paymentInstructions: Record<string, unknown>;
    let paymentStatus = 'processing';

    if (this.gatewayService) {
      const charge = await this.gatewayService.createCharge({
        paymentMethod: dto.payment_method,
        amount: clientTotal,
        currency: request.currency || 'AOA',
        requestId: request.id,
        clientName: request.clientName || request.client?.name || 'Cliente',
        clientPhone: clientWithUser?.phone || clientWithUser?.user?.phone || undefined,
        clientEmail: clientWithUser?.user?.email || undefined,
        description: `Serviço concluído: ${request.serviceName}`,
        transactionType: 'payment',
      });
      gpayRef = charge.transactionId;
      gatewayProvider = charge.provider;
      gatewayResponse = charge.rawResponse;
      paymentInstructions = charge.paymentInstructions;
      paymentStatus = charge.status;
    } else {
      gpayRef = `AUT0N0M0S${crypto.randomInt(1000, 10000)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      paymentInstructions = {
        gateway: 'gpaygo_sandbox',
        entity: '11445',
        referenceNumber: String(crypto.randomInt(100000000, 999999999)),
        transactionId: gpayRef,
        amount: clientTotal,
        currency: request.currency || 'AOA',
        dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      };
      gatewayResponse = { mode: 'sandbox', instructions: paymentInstructions };
    }

    const txData = {
      requestId: request.id,
      clientId: request.clientId,
      clientUserId: request.client?.userId || request.clientId,
      providerId: request.providerId,
      amount: clientTotal,
      currency: request.currency || 'AOA',
      status: paymentStatus,
      stripePaymentIntentId: gpayRef,
      paymentMethod: dto.payment_method,
      gpayTransactionId: gpayRef,
      paidAt: paymentStatus === 'succeeded' ? new Date() : null,
      isUrgent,
      escrowStatus: 'held',
      agreedAmount,
      requestFee: 0,
      serviceFee,
      urgentBonus,
      providerNet,
      platformNet,
      debitWallet: false,
      discountAmount: 0,
      gatewayProvider,
      gatewayResponse: {
        ...(gatewayResponse || {}),
        transactionId: gpayRef,
        referenceNumber:
          (paymentInstructions.referenceNumber as string | null) ??
          (paymentInstructions.reference as string | null) ??
          null,
      },
      serviceName: request.serviceName,
      clientName: request.clientName,
      providerName: request.providerName,
    };

    const payment =
      existingPayment && this.repository.replaceFailedPaymentTransaction
        ? await this.repository.replaceFailedPaymentTransaction(existingPayment.id, txData)
        : await this.repository.createPaymentTransaction(txData);

    const paymentReference = {
      ...this.extractPaymentReferenceInfo(payment, { gpayTransactionId: gpayRef }),
      transactionId: gpayRef,
      entity: (paymentInstructions.entity as string | null) ?? null,
      referenceNumber:
        (paymentInstructions.referenceNumber as string | null) ??
        (paymentInstructions.reference as string | null) ??
        gpayRef,
      dueDate:
        (paymentInstructions.dueDate as string | null) ??
        (paymentInstructions.expiresAt as string | null) ??
        null,
      gatewayId: (paymentInstructions.gatewayId as string | null) ?? null,
    };

    // Notifica imediatamente o cliente com Entidade, Referência, Valor e Validade para pagar
    if (this.notificationsService && request.client?.userId) {
      await this.notificationsService.notifyUser({
        userId: request.client.userId,
        type: 'payment_reference_ready',
        title: `Referência de pagamento disponível — ${request.serviceName}`,
        body: `O prestador concluiu o serviço e emitiu a referência GpayGo: Entidade ${paymentReference.entity || 'N/A'} | Ref. ${paymentReference.referenceNumber} | Valor ${clientTotal} ${payment.currency}.`,
        email: clientWithUser?.user?.email || undefined,
        phone: clientWithUser?.phone || clientWithUser?.user?.phone || undefined,
        critical: true,
        data: {
          paymentId: payment.id,
          requestId: request.id,
          ...paymentReference,
        },
      });
    }

    this.logger.log(
      `[GPAY_PROVIDER_REF] Prestador ${currentUser.sub} gerou referência ${paymentReference.referenceNumber} (Entidade: ${paymentReference.entity || 'N/A'}, tx: ${gpayRef}) para Request ${request.id} (${clientTotal} ${payment.currency}) | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PAYMENT_REFERENCE_GENERATED_BY_PROVIDER',
      entity: 'Payment',
      entityId: payment.id,
      details: {
        requestId: request.id,
        transactionId: gpayRef,
        entity: paymentReference.entity,
        referenceNumber: paymentReference.referenceNumber,
        dueDate: paymentReference.dueDate,
        amount: clientTotal,
        platformNet,
        providerNet,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'payment_created',
        entity: 'Payment',
        entityId: payment.id,
        actorUserId: currentUser.sub,
        targetUserId: request.client?.userId || null,
        amount: clientTotal,
        currency: payment.currency,
        platformFee: platformNet,
        status: payment.status,
        ipAddress,
        metadata: {
          requestId: request.id,
          initiatedBy: 'provider',
          paymentMethod: 'gpay_reference',
          entity: paymentReference.entity,
          referenceNumber: paymentReference.referenceNumber,
        },
      });
    }

    return {
      message:
        'Referência de pagamento GpayGo gerada com sucesso e enviada ao cliente para liquidação.',
      payment,
      paymentReference,
      paymentInstructions,
    };
  }

  /**
   * Consulta a referência de pagamento GpayGo emitida para uma solicitação (Cliente, Prestador ou Admin)
   */
  async getPaymentReferenceForRequest(requestId: string, currentUser: JwtPayload) {
    const request = await this.repository.findRequestById(requestId);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    const isClient =
      request.client?.userId === currentUser.sub ||
      request.clientId === currentUser.profileId;
    const isProvider =
      request.provider?.userId === currentUser.sub ||
      request.providerId === currentUser.profileId;
    const isStaff =
      currentUser.role === Role.ADMIN ||
      currentUser.role === Role.FINANCIAL ||
      currentUser.role === Role.SUPER_ADMIN;

    if (!isClient && !isProvider && !isStaff) {
      throw new ForbiddenException(
        'Acesso negado: apenas o cliente, o prestador do serviço ou a administração podem consultar esta referência.',
      );
    }

    const payment = await this.repository.findByRequestId(request.id);
    if (!payment) {
      throw new NotFoundException(
        'Ainda não foi emitida nenhuma referência de pagamento para esta solicitação.',
      );
    }

    const paymentReference = this.extractPaymentReferenceInfo(payment, request);
    return {
      requestId: request.id,
      serviceName: request.serviceName,
      paymentId: payment.id,
      paymentReference,
    };
  }

  /**
   * Método 1A — Carregamento do Cartão do Cliente via Referência GpayGo (>= 100 AOA / acima de 99 Kz).
   * Guarda o carregamento com status "pending", solicita referência na GpayGo (Multicaixa Express / ATM)
   * e credita automaticamente o cartão do cliente quando o webhook da GpayGo confirmar o pagamento.
   */
  async createWalletTopupReference(
    dto: CreateWalletTopupReferenceDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    if (!dto.amount || dto.amount < 100) {
      throw new BadRequestException(
        'O valor mínimo para carregar o cartão via referência GpayGo é 100 AOA (acima de 99 Kz).',
      );
    }

    // Validação AML (limites único, diário e mensal configurados no ambiente)
    const singleMax = env.TOPUP_SINGLE_MAX ?? 500000;
    const dailyLimit = env.TOPUP_DAILY_LIMIT ?? 1000000;
    const monthlyLimit = env.TOPUP_MONTHLY_LIMIT ?? 5000000;

    if (dto.amount > singleMax) {
      throw new BadRequestException(
        `Limite anti-lavagem (AML) excedido: o valor máximo por carregamento único é ${singleMax} AOA.`,
      );
    }

    if (this.repository.getUserTopupUsageForAml) {
      const usage = await this.repository.getUserTopupUsageForAml(currentUser.sub);
      if (usage.dailyToppedUp + dto.amount > dailyLimit) {
        const remaining = Math.max(0, dailyLimit - usage.dailyToppedUp);
        throw new BadRequestException(
          `Limite diário anti-lavagem (AML) excedido (limite: ${dailyLimit} AOA, disponível hoje: ${remaining} AOA).`,
        );
      }
      if (usage.monthlyToppedUp + dto.amount > monthlyLimit) {
        const remaining = Math.max(0, monthlyLimit - usage.monthlyToppedUp);
        throw new BadRequestException(
          `Limite mensal anti-lavagem (AML) excedido (limite: ${monthlyLimit} AOA, disponível no mês: ${remaining} AOA).`,
        );
      }
    }

    const authProfile = this.repository.findProfileWithUserByUserId
      ? await this.repository.findProfileWithUserByUserId(currentUser.sub)
      : await this.repository.findProfileByUserId(currentUser.sub);
    const authUserObj = (authProfile as any)?.user as
      | { name?: string | null; email?: string | null; phone?: string | null }
      | undefined;
    const customerName =
      authProfile?.name || authUserObj?.name || currentUser.name || 'Cliente Autonomous';
    const customerPhone = authProfile?.phone || authUserObj?.phone || undefined;
    const customerEmail = authUserObj?.email || currentUser.email || undefined;

    const card = await this.repository.ensureActiveVirtualCardForUser(
      currentUser.sub,
      customerName,
      dto.cardId,
    );
    if (!card) {
      throw new NotFoundException('Cartão virtual não encontrado para esta conta.');
    }
    if ((card as any).blockedByAdmin) {
      throw new ForbiddenException(
        'O seu cartão virtual encontra-se bloqueado pela administração.',
      );
    }
    if (!card.isActive) {
      throw new BadRequestException(
        'Não é possível carregar um cartão virtual congelado/inativo.',
      );
    }

    const currency = card.currency || 'AOA';
    let gpayTxId: string;
    let gatewayProvider = 'gpaygo_sandbox';
    let gatewayResponse: Record<string, unknown> | undefined;
    let paymentInstructions: Record<string, unknown>;

    if (this.gatewayService) {
      const charge = await this.gatewayService.createCharge({
        paymentMethod: 'reference',
        amount: dto.amount,
        currency,
        requestId: null,
        clientName: customerName,
        clientPhone: customerPhone,
        clientEmail: customerEmail,
        description: `Carregamento de cartão Autonomous (${card.lastFour})`,
        transactionType: 'topup',
      });
      gpayTxId = charge.transactionId;
      gatewayProvider = charge.provider;
      gatewayResponse = charge.rawResponse;
      paymentInstructions = charge.paymentInstructions;
    } else {
      gpayTxId = `AUT0N0M0S${crypto.randomInt(1000, 10000)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      paymentInstructions = {
        gateway: 'gpaygo_sandbox',
        entity: '11445',
        referenceNumber: String(crypto.randomInt(100000000, 999999999)),
        transactionId: gpayTxId,
        amount: dto.amount,
        currency,
        dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      };
      gatewayResponse = { mode: 'sandbox', instructions: paymentInstructions };
    }

    const paymentReference = {
      gateway: gatewayProvider,
      gatewayId: (paymentInstructions.gatewayId as string | null) ?? null,
      transactionId: gpayTxId,
      entity: (paymentInstructions.entity as string | null) ?? null,
      referenceNumber:
        (paymentInstructions.referenceNumber as string | null) ??
        (paymentInstructions.reference as string | null) ??
        gpayTxId,
      dueDate:
        (paymentInstructions.dueDate as string | null) ??
        (paymentInstructions.expiresAt as string | null) ??
        null,
      amount: dto.amount,
      currency,
      status: 'pending',
    };

    const topup = await this.repository.createPendingCardTopup({
      cardId: card.id,
      userId: currentUser.sub,
      amount: dto.amount,
      currency,
      method: 'gpay_reference',
      providerReference: gpayTxId,
      paymentInstructions: {
        ...paymentInstructions,
        ...paymentReference,
        rawResponse: gatewayResponse,
      },
    });

    if (this.notificationsService) {
      await this.notificationsService.notifyUser({
        userId: currentUser.sub,
        type: 'payment_reference_ready',
        title: 'Referência de carregamento de cartão gerada',
        body: `Pague no Multicaixa Express ou ATM: Entidade ${paymentReference.entity || 'N/A'} | Ref. ${paymentReference.referenceNumber} | Valor ${dto.amount} ${currency}. O saldo será creditado automaticamente no seu cartão.`,
        email: customerEmail,
        phone: customerPhone,
        data: { topupId: topup.id, cardId: card.id, ...paymentReference },
      });
    }

    this.logger.log(
      `[GPAY_TOPUP_CREATED] Carregamento ${topup.id} (${dto.amount} ${currency}, tx: ${gpayTxId}) criado em estado pending para user=${currentUser.sub} | card=${card.id} | IP=${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'WALLET_TOPUP_REFERENCE_CREATED',
      entity: 'CardTopup',
      entityId: topup.id,
      details: {
        cardId: card.id,
        transactionId: gpayTxId,
        amount: dto.amount,
        entity: paymentReference.entity,
        referenceNumber: paymentReference.referenceNumber,
        gatewayProvider,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'card_topup_initiated',
        entity: 'CardTopup',
        entityId: topup.id,
        actorUserId: currentUser.sub,
        amount: dto.amount,
        currency,
        status: 'pending',
        ipAddress,
        metadata: {
          cardId: card.id,
          transactionId: gpayTxId,
          method: 'gpay_reference',
          entity: paymentReference.entity,
          referenceNumber: paymentReference.referenceNumber,
        },
      });
    }

    return {
      message:
        'Referência GpayGo gerada e guardada com estado pendente. Efectue o pagamento no Multicaixa Express ou ATM; o valor será creditado automaticamente no seu cartão assim que a GpayGo confirmar.',
      topup,
      card: {
        id: card.id,
        lastFour: card.lastFour,
        balance: card.balance,
        currency,
      },
      paymentReference,
      paymentInstructions,
    };
  }

  /**
   * Método 1B — Pagamento de Serviço usando o Saldo Digital do Cartão do Cliente.
   * Debita automaticamente o cartão do cliente e credita automaticamente a carteira do prestador
   * numa única transacção atómica, emitindo fatura/recibo.
   */
  async payServiceWithWallet(
    dto: PayWithWalletDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    if (!dto.amount || dto.amount < 100) {
      throw new BadRequestException(
        'O valor mínimo para pagamento por saldo de cartão é 100 AOA (acima de 99 Kz).',
      );
    }

    const clientProfile = this.repository.findProfileWithUserByUserId
      ? await this.repository.findProfileWithUserByUserId(currentUser.sub)
      : await this.repository.findProfileByUserId(currentUser.sub);

    const clientProfileId = clientProfile?.id || currentUser.profileId;
    if (!clientProfileId) {
      throw new BadRequestException('Perfil de cliente não encontrado para o utilizador autenticado.');
    }

    let linkedRequest: any = null;
    if (dto.requestId) {
      linkedRequest = await this.repository.findRequestById(dto.requestId);
      if (!linkedRequest) {
        throw new NotFoundException('Solicitação de serviço não encontrada.');
      }
      const isRequestClient =
        linkedRequest.client?.userId === currentUser.sub ||
        linkedRequest.clientId === clientProfileId;
      if (!isRequestClient && currentUser.role !== Role.ADMIN) {
        throw new ForbiddenException(
          'Acesso negado: apenas o cliente da solicitação pode pagá-la com o seu cartão.',
        );
      }
      const existingPayment = await this.repository.findByRequestId(linkedRequest.id);
      if (existingPayment && existingPayment.status === 'succeeded') {
        throw new ConflictException('Esta solicitação de serviço já foi paga.');
      }
    } else if (!dto.providerId && this.repository.findLatestUnpaidRequestForClient) {
      linkedRequest = await this.repository.findLatestUnpaidRequestForClient(clientProfileId);
    }

    const targetProviderId = linkedRequest?.providerId || dto.providerId;
    if (!targetProviderId) {
      throw new BadRequestException(
        'Informe o "requestId" do serviço ou o "providerId" do prestador destinatário para transferir o valor a partir do seu cartão.',
      );
    }

    const providerProfile =
      linkedRequest?.provider?.userId
        ? linkedRequest.provider
        : await this.repository.findProfileById(targetProviderId);

    if (!providerProfile || !providerProfile.userId) {
      throw new NotFoundException('Prestador de serviços destinatário não encontrado.');
    }

    if (providerProfile.userId === currentUser.sub) {
      throw new BadRequestException(
        'Não é permitido transferir saldo do seu próprio cartão para a sua própria carteira.',
      );
    }

    const amount = dto.amount;
    const currency = linkedRequest?.currency || 'AOA';
    const isUrgent = Boolean(linkedRequest?.isUrgent);
    const serviceFee = Math.round(amount * PaymentsService.PLATFORM_FEE_RATE);
    const platformNet = serviceFee;
    const providerNet = Math.max(0, amount - platformNet);

    const clientName =
      linkedRequest?.clientName ||
      clientProfile?.name ||
      currentUser.name ||
      'Cliente Autonomous';
    const providerName =
      linkedRequest?.providerName || providerProfile.name || 'Prestador Autonomous';
    const serviceName =
      dto.description?.trim() ||
      linkedRequest?.serviceName ||
      `Transferência para ${providerName}`;
    const transactionRef = `WLT-${crypto.randomInt(100000, 999999)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const settlement = await this.repository.executeWalletToProviderTransferAtomic({
      requestId: linkedRequest?.id || null,
      clientId: linkedRequest?.clientId || clientProfileId,
      clientUserId: currentUser.sub,
      clientName,
      providerId: providerProfile.id || targetProviderId,
      providerUserId: providerProfile.userId,
      providerName,
      cardId: dto.cardId,
      amount,
      currency,
      agreedAmount: amount,
      serviceFee,
      urgentBonus: 0,
      providerNet,
      platformNet,
      isUrgent,
      transactionRef,
      serviceName,
    });

    if (this.notificationsService) {
      await this.notificationsService.notifyUser({
        userId: currentUser.sub,
        type: 'payment_update',
        title: 'Pagamento efetuado com saldo do cartão',
        body: `Foram debitados ${amount} ${currency} do seu cartão para ${providerName} (${serviceName}). Saldo atual: ${settlement.clientWallet.balanceAfter} ${currency}.`,
        email: (clientProfile as any)?.user?.email || currentUser.email || undefined,
        phone: clientProfile?.phone || (clientProfile as any)?.user?.phone || undefined,
        data: {
          paymentId: settlement.payment.id,
          requestId: linkedRequest?.id || null,
          debitedAmount: amount,
          newBalance: settlement.clientWallet.balanceAfter,
        },
      });

      await this.notificationsService.notifyUser({
        userId: providerProfile.userId,
        type: 'payment_update',
        title: 'Carteira creditada — Pagamento recebido!',
        body: `Recebeu ${settlement.providerWallet.creditedAmount} ${currency} na sua carteira digital pagos por ${clientName} (${serviceName}). Novo saldo: ${settlement.providerWallet.balanceAfter} ${currency}.`,
        email: (providerProfile as any)?.user?.email || undefined,
        phone: (providerProfile as any)?.phone || (providerProfile as any)?.user?.phone || undefined,
        data: {
          paymentId: settlement.payment.id,
          requestId: linkedRequest?.id || null,
          creditedAmount: settlement.providerWallet.creditedAmount,
          newBalance: settlement.providerWallet.balanceAfter,
        },
      });
    }

    this.logger.log(
      `[WALLET_SERVICE_PAYMENT] Pagamento ${settlement.payment.id} (${amount} ${currency}, líquido prestador: ${settlement.providerWallet.creditedAmount}) debitado do cliente ${currentUser.sub} e creditado ao prestador ${providerProfile.userId} | IP=${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PAYMENT_WALLET_TRANSFER_COMPLETED',
      entity: 'Payment',
      entityId: settlement.payment.id,
      details: {
        requestId: linkedRequest?.id || null,
        providerId: providerProfile.id || targetProviderId,
        transactionRef,
        amount,
        platformNet,
        providerNet: settlement.providerWallet.creditedAmount,
        clientBalanceAfter: settlement.clientWallet.balanceAfter,
        providerBalanceAfter: settlement.providerWallet.balanceAfter,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'payment_wallet_settlement',
        entity: 'Payment',
        entityId: settlement.payment.id,
        actorUserId: currentUser.sub,
        targetUserId: providerProfile.userId,
        amount,
        currency,
        platformFee: platformNet,
        status: 'succeeded',
        ipAddress,
        metadata: {
          requestId: linkedRequest?.id || null,
          transactionRef,
          clientCardId: settlement.clientWallet.cardId,
          providerCardId: settlement.providerWallet.cardId,
          creditedToProvider: settlement.providerWallet.creditedAmount,
        },
      });
    }

    return {
      message:
        'Pagamento concluído com sucesso! O valor foi debitado do seu cartão e creditado imediatamente na carteira do prestador.',
      payment: settlement.payment,
      invoice: settlement.invoice,
      clientWallet: settlement.clientWallet,
      providerWallet: settlement.providerWallet,
    };
  }

  /**
   * Método 2 — Prestador gera Referência de Pagamento GpayGo directamente por si
   * (com ou sem requestId) para entregar ao cliente pagar no Multicaixa Express ou ATM.
   * Assim que a GpayGo notificar sucesso via webhook, a carteira do prestador é creditada automaticamente.
   */
  async generateDirectProviderReference(
    dto: ProviderGenerateReferenceDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    if (!dto.amount || dto.amount < 100) {
      throw new BadRequestException(
        'O valor mínimo para gerar referência de pagamento é 100 AOA (acima de 99 Kz).',
      );
    }

    // Se o prestador especificou uma solicitação existente, delega/valida o fluxo vinculado ao serviço
    if (dto.requestId) {
      const request = await this.repository.findRequestById(dto.requestId);
      if (!request) {
        throw new NotFoundException('Solicitação de serviço não encontrada.');
      }
      if (request.status === 'completed') {
        return this.generateProviderPaymentReference(
          dto.requestId,
          { amount: dto.amount, payment_method: 'reference' },
          currentUser,
          ipAddress,
        );
      }
      const isProvider =
        request.provider?.userId === currentUser.sub ||
        request.providerId === currentUser.profileId;
      if (!isProvider && currentUser.role !== Role.ADMIN) {
        throw new ForbiddenException(
          'Apenas o prestador atribuído a esta solicitação pode gerar a referência de pagamento.',
        );
      }
    }

    const providerProfile = this.repository.findProfileWithUserByUserId
      ? await this.repository.findProfileWithUserByUserId(currentUser.sub)
      : await this.repository.findProfileByUserId(currentUser.sub);

    const providerProfileId = providerProfile?.id || currentUser.profileId;
    if (!providerProfileId) {
      throw new BadRequestException(
        'Perfil de prestador não encontrado para o utilizador autenticado.',
      );
    }

    // Garante que o prestador tem cartão virtual activo pronto a receber o crédito do webhook
    if (this.repository.ensureActiveVirtualCardForUser) {
      await this.repository.ensureActiveVirtualCardForUser(
        currentUser.sub,
        providerProfile?.name || currentUser.name,
      );
    }

    const linkedRequest = dto.requestId
      ? await this.repository.findRequestById(dto.requestId)
      : null;

    if (linkedRequest) {
      const existingPayment = await this.repository.findByRequestId(linkedRequest.id);
      if (existingPayment && existingPayment.status === 'succeeded') {
        throw new ConflictException('Esta solicitação de serviço já foi paga.');
      }
    }

    const amount = dto.amount;
    const currency = linkedRequest?.currency || 'AOA';
    const serviceFee = Math.round(amount * PaymentsService.PLATFORM_FEE_RATE);
    const platformNet = serviceFee;
    const providerNet = Math.max(0, amount - platformNet);

    const requestClient = linkedRequest?.client as
      | { id?: string; userId?: string; name?: string; phone?: string | null; user?: { email?: string | null; phone?: string | null } }
      | undefined;

    const customerName =
      dto.clientName?.trim() ||
      requestClient?.name ||
      linkedRequest?.clientName ||
      'Cliente Autonomous';
    const customerPhone =
      dto.clientPhone?.trim() ||
      requestClient?.phone ||
      requestClient?.user?.phone ||
      providerProfile?.phone ||
      undefined;
    const customerEmail =
      dto.clientEmail?.trim() ||
      requestClient?.user?.email ||
      (providerProfile as any)?.user?.email ||
      currentUser.email ||
      undefined;
    const description =
      dto.description?.trim() ||
      (linkedRequest?.serviceName
        ? `Serviço: ${linkedRequest.serviceName}`
        : `Cobrança por referência — ${providerProfile?.name || currentUser.name || 'Prestador'}`);

    let gpayRef: string;
    let gatewayProvider = 'gpaygo_sandbox';
    let gatewayResponse: Record<string, unknown> | undefined;
    let paymentInstructions: Record<string, unknown>;
    let paymentStatus = 'processing';

    if (this.gatewayService) {
      const charge = await this.gatewayService.createCharge({
        paymentMethod: 'reference',
        amount,
        currency,
        requestId: linkedRequest?.id || null,
        clientName: customerName,
        clientPhone: customerPhone,
        clientEmail: customerEmail,
        description,
        transactionType: 'payment',
      });
      gpayRef = charge.transactionId;
      gatewayProvider = charge.provider;
      gatewayResponse = charge.rawResponse;
      paymentInstructions = charge.paymentInstructions;
      paymentStatus = charge.status;
    } else {
      gpayRef = `AUT0N0M0S${crypto.randomInt(1000, 10000)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      paymentInstructions = {
        gateway: 'gpaygo_sandbox',
        entity: '11445',
        referenceNumber: String(crypto.randomInt(100000000, 999999999)),
        transactionId: gpayRef,
        amount,
        currency,
        dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      };
      gatewayResponse = { mode: 'sandbox', instructions: paymentInstructions };
    }

    const existingPayment = linkedRequest
      ? await this.repository.findByRequestId(linkedRequest.id)
      : null;

    const txData = {
      requestId: linkedRequest?.id || null,
      clientId: linkedRequest?.clientId || null,
      clientUserId: requestClient?.userId || null,
      providerId: providerProfileId,
      amount,
      currency,
      status: paymentStatus,
      stripePaymentIntentId: gpayRef,
      paymentMethod: 'reference',
      gpayTransactionId: gpayRef,
      paidAt: paymentStatus === 'succeeded' ? new Date() : null,
      isUrgent: Boolean(linkedRequest?.isUrgent),
      escrowStatus: 'held',
      agreedAmount: amount,
      requestFee: 0,
      serviceFee,
      urgentBonus: 0,
      providerNet,
      platformNet,
      debitWallet: false,
      discountAmount: 0,
      gatewayProvider,
      gatewayResponse: {
        ...(gatewayResponse || {}),
        transactionId: gpayRef,
        referenceNumber:
          (paymentInstructions.referenceNumber as string | null) ??
          (paymentInstructions.reference as string | null) ??
          null,
      },
      serviceName: description,
      clientName: customerName,
      providerName: providerProfile?.name || currentUser.name || 'Prestador Autonomous',
    };

    const payment =
      existingPayment && this.repository.replaceFailedPaymentTransaction
        ? await this.repository.replaceFailedPaymentTransaction(existingPayment.id, txData)
        : await this.repository.createPaymentTransaction(txData);

    const paymentReference = {
      ...this.extractPaymentReferenceInfo(payment, { gpayTransactionId: gpayRef }),
      transactionId: gpayRef,
      entity: (paymentInstructions.entity as string | null) ?? null,
      referenceNumber:
        (paymentInstructions.referenceNumber as string | null) ??
        (paymentInstructions.reference as string | null) ??
        gpayRef,
      dueDate:
        (paymentInstructions.dueDate as string | null) ??
        (paymentInstructions.expiresAt as string | null) ??
        null,
      gatewayId: (paymentInstructions.gatewayId as string | null) ?? null,
    };

    if (this.notificationsService && requestClient?.userId) {
      await this.notificationsService.notifyUser({
        userId: requestClient.userId,
        type: 'payment_reference_ready',
        title: 'Referência de pagamento disponível',
        body: `O prestador emitiu uma referência GpayGo: Entidade ${paymentReference.entity || 'N/A'} | Ref. ${paymentReference.referenceNumber} | Valor ${amount} ${currency}. Pague no Multicaixa Express ou ATM.`,
        email: customerEmail,
        phone: customerPhone,
        critical: true,
        data: { paymentId: payment.id, requestId: linkedRequest?.id || null, ...paymentReference },
      });
    }

    this.logger.log(
      `[GPAY_PROVIDER_DIRECT_REF] Prestador ${currentUser.sub} gerou referência directa ${paymentReference.referenceNumber} (Entidade: ${paymentReference.entity || 'N/A'}, tx: ${gpayRef}, ${amount} ${currency}) | Request: ${linkedRequest?.id || 'direct'} | IP=${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PAYMENT_DIRECT_REFERENCE_GENERATED_BY_PROVIDER',
      entity: 'Payment',
      entityId: payment.id,
      details: {
        requestId: linkedRequest?.id || null,
        transactionId: gpayRef,
        entity: paymentReference.entity,
        referenceNumber: paymentReference.referenceNumber,
        amount,
        platformNet,
        providerNet,
      },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'payment_created',
        entity: 'Payment',
        entityId: payment.id,
        actorUserId: currentUser.sub,
        targetUserId: requestClient?.userId || null,
        amount,
        currency,
        platformFee: platformNet,
        status: payment.status,
        ipAddress,
        metadata: {
          requestId: linkedRequest?.id || null,
          initiatedBy: 'provider_direct',
          transactionId: gpayRef,
          entity: paymentReference.entity,
          referenceNumber: paymentReference.referenceNumber,
        },
      });
    }

    return {
      message:
        'Referência de pagamento GpayGo gerada com sucesso! Entregue a Entidade e a Referência ao cliente para pagar no Multicaixa Express ou ATM; a sua carteira será creditada automaticamente após confirmação da GpayGo.',
      payment,
      paymentReference,
      paymentInstructions,
    };
  }

  /**
   * Cria um pagamento por referência GpayGo OU via saldo digital da carteira ("wallet").
   */
  async createPayment(
    dto: CreatePaymentDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    // Método 1B: pagamento instantâneo debitando o cartão do cliente e creditando o prestador
    if (dto.payment_method === 'wallet') {
      return this.payServiceWithWallet(
        {
          amount: dto.amount,
          requestId: dto.requestId,
          providerId: dto.providerId,
          cardId: dto.cardId,
          description: dto.description,
        },
        currentUser,
        ipAddress,
      );
    }

    if (dto.payment_method !== 'reference') {
      throw new BadRequestException(
        'Método de pagamento inválido. Utilize "reference" (GpayGo) ou "wallet" (saldo do cartão).',
      );
    }

    const authProfile = this.repository.findProfileWithUserByUserId
      ? await this.repository.findProfileWithUserByUserId(currentUser.sub)
      : await this.repository.findProfileByUserId(currentUser.sub);

    const profileId = authProfile?.id || currentUser.profileId || null;
    const isProviderActor = currentUser.role === Role.PROVIDER;

    // Resolve automaticamente a solicitação mais recente ainda não paga do utilizador autenticado
    let linkedRequest: any = null;
    if (profileId) {
      if (isProviderActor && this.repository.findLatestUnpaidRequestForProvider) {
        linkedRequest = await this.repository.findLatestUnpaidRequestForProvider(profileId);
      } else if (!isProviderActor && this.repository.findLatestUnpaidRequestForClient) {
        linkedRequest = await this.repository.findLatestUnpaidRequestForClient(profileId);
      }
    }

    const existingPayment = linkedRequest
      ? await this.repository.findByRequestId(linkedRequest.id)
      : null;

    if (existingPayment && existingPayment.status === 'succeeded') {
      throw new ConflictException('Esta solicitação de serviço já foi paga.');
    }

    const amount = dto.amount;
    const currency = linkedRequest?.currency || 'AOA';
    const serviceFee = Math.round(amount * PaymentsService.PLATFORM_FEE_RATE);
    const platformNet = serviceFee;
    const providerNet = Math.max(0, amount - platformNet);

    const requestClient = linkedRequest?.client as
      | { id?: string; userId?: string; name?: string; phone?: string | null; user?: { email?: string | null; phone?: string | null } }
      | undefined;
    const authUserObj = (authProfile as any)?.user as
      | { name?: string | null; email?: string | null; phone?: string | null }
      | undefined;

    const customerName =
      requestClient?.name ||
      linkedRequest?.clientName ||
      authProfile?.name ||
      authUserObj?.name ||
      currentUser.name ||
      'Cliente Autonomous';
    const customerPhone =
      requestClient?.phone ||
      requestClient?.user?.phone ||
      authProfile?.phone ||
      authUserObj?.phone ||
      undefined;
    const customerEmail =
      requestClient?.user?.email ||
      authUserObj?.email ||
      currentUser.email ||
      undefined;

    const description = linkedRequest?.serviceName
      ? `Serviço: ${linkedRequest.serviceName}`
      : `Pagamento Autonomous (${customerName})`;

    let gpayRef: string;
    let gatewayProvider = 'gpaygo_sandbox';
    let gatewayResponse: Record<string, unknown> | undefined;
    let paymentInstructions: Record<string, unknown>;
    let paymentStatus = 'processing';

    if (this.gatewayService) {
      const charge = await this.gatewayService.createCharge({
        paymentMethod: 'reference',
        amount,
        currency,
        requestId: linkedRequest?.id || null,
        clientName: customerName,
        clientPhone: customerPhone,
        clientEmail: customerEmail,
        description,
        transactionType: 'payment',
      });
      gpayRef = charge.transactionId;
      gatewayProvider = charge.provider;
      gatewayResponse = charge.rawResponse;
      paymentInstructions = charge.paymentInstructions;
      paymentStatus = charge.status;
    } else {
      gpayRef = `AUT0N0M0S${crypto.randomInt(1000, 10000)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      paymentInstructions = {
        gateway: 'gpaygo_sandbox',
        entity: '11445',
        referenceNumber: String(crypto.randomInt(100000000, 999999999)),
        transactionId: gpayRef,
        amount,
        currency,
        dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      };
      gatewayResponse = { mode: 'sandbox', instructions: paymentInstructions };
    }

    const clientId = linkedRequest?.clientId || (!isProviderActor ? profileId : null);
    const providerId = linkedRequest?.providerId || (isProviderActor ? profileId : null);
    const clientUserId = requestClient?.userId || (!isProviderActor ? currentUser.sub : null);

    const txData = {
      requestId: linkedRequest?.id || null,
      clientId,
      clientUserId,
      providerId,
      amount,
      currency,
      status: paymentStatus,
      stripePaymentIntentId: gpayRef,
      paymentMethod: 'reference',
      gpayTransactionId: gpayRef,
      paidAt: paymentStatus === 'succeeded' ? new Date() : null,
      isUrgent: Boolean(linkedRequest?.isUrgent),
      escrowStatus: 'held',
      agreedAmount: amount,
      requestFee: 0,
      serviceFee,
      urgentBonus: 0,
      providerNet,
      platformNet,
      debitWallet: false,
      discountAmount: 0,
      gatewayProvider,
      gatewayResponse: {
        ...(gatewayResponse || {}),
        transactionId: gpayRef,
        referenceNumber:
          (paymentInstructions.referenceNumber as string | null) ??
          (paymentInstructions.reference as string | null) ??
          null,
      },
      serviceName: linkedRequest?.serviceName || description,
      clientName: customerName,
      providerName: linkedRequest?.providerName || (isProviderActor ? authProfile?.name : undefined),
    };

    const payment =
      existingPayment && this.repository.replaceFailedPaymentTransaction
        ? await this.repository.replaceFailedPaymentTransaction(existingPayment.id, txData)
        : await this.repository.createPaymentTransaction(txData);

    const paymentReference = {
      ...this.extractPaymentReferenceInfo(payment, { gpayTransactionId: gpayRef }),
      transactionId: gpayRef,
      entity: (paymentInstructions.entity as string | null) ?? null,
      referenceNumber:
        (paymentInstructions.referenceNumber as string | null) ??
        (paymentInstructions.reference as string | null) ??
        gpayRef,
      dueDate:
        (paymentInstructions.dueDate as string | null) ??
        (paymentInstructions.expiresAt as string | null) ??
        null,
      gatewayId: (paymentInstructions.gatewayId as string | null) ?? null,
    };

    // Se o prestador criou a referência para um pedido, notifica o cliente com Entidade & Referência
    if (this.notificationsService && isProviderActor && requestClient?.userId) {
      await this.notificationsService.notifyUser({
        userId: requestClient.userId,
        type: 'payment_reference_ready',
        title: `Referência de pagamento disponível`,
        body: `Referência GpayGo gerada: Entidade ${paymentReference.entity || 'N/A'} | Ref. ${paymentReference.referenceNumber} | Valor ${amount} ${currency}.`,
        email: customerEmail,
        phone: customerPhone,
        critical: true,
        data: { paymentId: payment.id, requestId: linkedRequest?.id || null, ...paymentReference },
      });
    }

    this.logger.log(
      `[GPAY_PAYMENT_CREATED] Pagamento ${payment.id} (${amount} ${currency}, tx: ${gpayRef}) criado via GpayGo (reference) por ${currentUser.sub} | Request: ${linkedRequest?.id || 'direct'} | Status: ${payment.status} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PAYMENT_CREATED',
      entity: 'Payment',
      entityId: payment.id,
      details: {
        requestId: linkedRequest?.id || null,
        transactionId: gpayRef,
        amount,
        platformNet,
        providerNet,
        paymentMethod: 'reference',
        gatewayProvider,
        entity: paymentReference.entity,
        referenceNumber: paymentReference.referenceNumber,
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
        targetUserId: linkedRequest?.provider?.userId || (isProviderActor ? currentUser.sub : null),
        amount,
        currency: payment.currency,
        platformFee: platformNet,
        status: payment.status,
        ipAddress,
        metadata: {
          requestId: linkedRequest?.id || null,
          transactionId: gpayRef,
          paymentMethod: 'reference',
          entity: paymentReference.entity,
          referenceNumber: paymentReference.referenceNumber,
        },
      });
    }

    return {
      message: 'Referência de pagamento GpayGo gerada e guardada com sucesso.',
      payment,
      paymentReference,
      paymentInstructions,
    };
  }

  /**
   * Extrai o número da referência GpayGo do webhook (suporta data.reference.referenceNumber,
   * JSON em data.metadata e campo plano legado dto.reference).
   */
  private extractGpayWebhookReferenceNumber(dto: GpayWebhookDto): string {
    const direct = (dto.data?.reference?.referenceNumber || dto.reference || '').trim();
    if (direct) return direct;

    const rawMeta = dto.data?.metadata;
    if (rawMeta && typeof rawMeta === 'object' && 'referenceNumber' in rawMeta) {
      return String((rawMeta as Record<string, unknown>).referenceNumber || '').trim();
    }
    if (typeof rawMeta === 'string' && rawMeta.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(rawMeta) as Record<string, unknown>;
        if (parsed?.referenceNumber) {
          return String(parsed.referenceNumber).trim();
        }
      } catch {
        // Ignora metadata não-JSON
      }
    }
    return '';
  }

  /**
   * Extrai o número de referência armazenado num Payment ou CardTopup (quando distinto do transactionId)
   * para validação cruzada com o webhook da GpayGo.
   */
  private extractStoredReferenceNumber(record: any): string | null {
    const gw = (record?.gatewayResponse || record?.paymentInstructions || {}) as any;
    const candidate =
      gw?.referenceNumber ||
      gw?.data?.responseStatus?.reference?.referenceNumber ||
      gw?.instructions?.referenceNumber ||
      gw?.reference ||
      null;
    const clean = candidate ? String(candidate).trim() : '';
    if (!clean) return null;
    // Ignora caso o fallback tenha sido o próprio transactionId
    if (clean === record?.stripePaymentIntentId || clean === record?.providerReference) {
      return null;
    }
    return clean;
  }

  /**
   * Resolve o valor original canónico do webhook da GpayGo.
   * Na GpayGo, `data.amount` vem já descontado da taxa do gateway, enquanto
   * `data.original_amount` representa o valor real/original pago pelo cliente.
   */
  private resolveGpayWebhookOriginalAmount(dto: GpayWebhookDto): number | null {
    const candidates = [
      dto.data?.original_amount,
      dto.original_amount,
      dto.data?.gross_amount,
    ];
    for (const candidate of candidates) {
      if (candidate !== undefined && candidate !== null && Number.isFinite(Number(candidate))) {
        return Math.round(Number(candidate));
      }
    }
    return null;
  }

  /**
   * Webhook oficial da GpayGo para confirmação ou falha automática de pagamentos por referência.
   * Autenticado via cabeçalho `webhook-secret-key` (GPAY_WEBHOOK_SECRET_KEY).
   * Quando o status muda para Sucess/Success/Concluído/Sucesso/Paid, confirma o pagamento,
   * emite fatura e credita automaticamente a carteira digital do prestador.
   */
  async handleGpayWebhook(
    dto: GpayWebhookDto,
    webhookSecretKey?: string,
    ipAddress?: string,
    signatureContext?: {
      rawBody?: Buffer | string;
      signatureHeader?: string;
      timestampHeader?: string;
    },
  ) {
    const signatureValid =
      !this.gatewayService ||
      this.gatewayService.verifyWebhookAuth(webhookSecretKey, signatureContext);

    const incomingTxId = (dto.data?.transaction_id || dto.transactionId || '').trim();
    const incomingReferenceNumber = this.extractGpayWebhookReferenceNumber(dto);
    const incomingEvent = dto.event || 'transaction.updated';

    const webhookLog = this.reconciliationService
      ? await this.reconciliationService.recordIncomingWebhook({
          provider: 'gpaygo',
          eventType: incomingEvent,
          transactionId: incomingTxId || incomingReferenceNumber || null,
          payload: dto as unknown as Record<string, unknown>,
          signatureValid,
          ipAddress,
        })
      : null;

    if (!signatureValid) {
      throw new UnauthorizedException(
        'Chave secreta (webhook-secret-key) ou assinatura HMAC do webhook GpayGo inválida ou ausente.',
      );
    }

    const transactionId = incomingTxId;
    const referenceNumber = incomingReferenceNumber;
    const rawStatus = dto.data?.status || dto.status || '';
    const eventName = incomingEvent;

    if (!transactionId && !referenceNumber) {
      await this.reconciliationService?.markWebhookEventOutcome(webhookLog?.id, {
        status: 'failed',
        error: 'data.transaction_id e referenceNumber em falta',
      });
      throw new BadRequestException(
        'Payload do webhook GpayGo inválido: forneça data.transaction_id e/ou referenceNumber.',
      );
    }

    const payment = await this.repository.findByGpayTransactionId(
      transactionId || null,
      referenceNumber || null,
    );
    if (!payment) {
      // Se não for um Payment de serviço, verifica se é um carregamento de cartão (CardTopup) do cliente
      const topup = this.repository.findCardTopupByProviderReference
        ? await this.repository.findCardTopupByProviderReference(
            transactionId || null,
            referenceNumber || null,
          )
        : null;

      if (topup) {
        return this.handleGpayCardTopupWebhook(
          topup,
          rawStatus,
          eventName,
          transactionId || topup.providerReference,
          referenceNumber,
          dto,
          webhookLog?.id,
          ipAddress,
        );
      }

      await this.reconciliationService?.markWebhookEventOutcome(webhookLog?.id, {
        status: 'failed',
        error: `Pagamento ou carregamento não encontrado para tx=${transactionId || 'N/A'} ref=${referenceNumber || 'N/A'}`,
      });
      throw new NotFoundException(
        `Pagamento não encontrado para transação GpayGo "${transactionId || referenceNumber}".`,
      );
    }

    // Validação cruzada de identificadores (transaction_id + número de referência)
    const storedPaymentTxId = (
      payment.stripePaymentIntentId ||
      (payment.request as any)?.gpayTransactionId ||
      ''
    ).trim();
    const storedPaymentRef = this.extractStoredReferenceNumber(payment);

    if (transactionId && storedPaymentTxId && transactionId !== storedPaymentTxId) {
      const msg = `Divergência de transaction_id no webhook GpayGo: recebido="${transactionId}" != esperado="${storedPaymentTxId}".`;
      this.logger.error(`[GPAY_WEBHOOK_TXID_MISMATCH] ${msg}`);
      await this.reconciliationService?.markWebhookEventOutcome(webhookLog?.id, {
        status: 'failed',
        paymentId: payment.id,
        error: msg,
      });
      throw new BadRequestException(msg);
    }

    if (referenceNumber && storedPaymentRef && referenceNumber !== storedPaymentRef) {
      const msg = `Divergência de número de referência no webhook GpayGo (${storedPaymentTxId}): recebido="${referenceNumber}" != esperado="${storedPaymentRef}".`;
      this.logger.error(`[GPAY_WEBHOOK_REF_MISMATCH] ${msg}`);
      await this.reconciliationService?.markWebhookEventOutcome(webhookLog?.id, {
        status: 'failed',
        paymentId: payment.id,
        error: msg,
      });
      throw new BadRequestException(msg);
    }

    const effectiveTxId = transactionId || storedPaymentTxId;
    const effectiveRefNumber = referenceNumber || storedPaymentRef || null;

    const normalizedStatus = this.gatewayService
      ? this.gatewayService.normalizeGpayStatus(rawStatus)
      : ['paid', 'succeeded', 'success', 'sucess', 'sucesso', 'concluido', 'completed'].includes(
            rawStatus
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .trim()
              .toLowerCase(),
          )
        ? 'succeeded'
        : rawStatus.toLowerCase() === 'canceled' || rawStatus.toLowerCase() === 'cancelled'
          ? 'canceled'
          : rawStatus.toLowerCase() === 'pending'
            ? 'pending'
            : 'failed';

    const webhookOriginalAmount = this.resolveGpayWebhookOriginalAmount(dto);
    const webhookMeta = {
      event: eventName,
      transactionId: effectiveTxId,
      rawStatus,
      referenceNumber: effectiveRefNumber,
      entity: dto.data?.reference?.entity || null,
      originalAmount: webhookOriginalAmount,
      discountedGatewayAmount: dto.data?.amount ?? dto.amount ?? null,
      feeAmount: dto.data?.fee_amount ?? null,
      netAmount: dto.data?.net_amount ?? null,
      grossAmount: dto.data?.gross_amount ?? null,
      verificationUrl: dto.data?.verification_url || null,
    };

    if (normalizedStatus === 'pending') {
      return {
        message: 'Evento GpayGo recebido: pagamento ainda pendente de liquidação.',
        payment,
      };
    }

    if (normalizedStatus === 'succeeded') {
      if (payment.status === 'succeeded') {
        return { message: 'Pagamento já confirmado anteriormente.', payment };
      }

      // Valida integridade do montante usando EXCLUSIVAMENTE `original_amount` (ignorando `amount` com desconto GpayGo)
      if (webhookOriginalAmount !== null && webhookOriginalAmount !== payment.amount) {
        const mismatchMsg = `Divergência de montante no webhook GpayGo (${transactionId}): original_amount=${webhookOriginalAmount} AOA != esperado=${payment.amount} AOA.`;
        this.logger.error(`[GPAY_WEBHOOK_AMOUNT_MISMATCH] ${mismatchMsg}`);
        await this.reconciliationService?.markWebhookEventOutcome(webhookLog?.id, {
          status: 'failed',
          paymentId: payment.id,
          error: mismatchMsg,
        });
        throw new BadRequestException(mismatchMsg);
      }

      const updated = await this.repository.confirmPaymentTransaction(
        payment.id,
        payment.requestId,
      );

      const creditedToProvider =
        payment.providerNet && payment.providerNet > 0 ? payment.providerNet : payment.amount;

      if (this.notificationsService && payment.client?.userId) {
        await this.notificationsService.notifyUser({
          userId: payment.client.userId,
          type: 'payment_update',
          title: 'Pagamento por referência GpayGo confirmado!',
          body: `O pagamento de ${payment.amount} ${payment.currency} foi confirmado e a sua fatura já está disponível.`,
          data: { paymentId: payment.id, requestId: payment.requestId, transactionId },
        });
      }

      if (this.notificationsService && payment.provider?.userId) {
        await this.notificationsService.notifyUser({
          userId: payment.provider.userId,
          type: 'payment_update',
          title: 'Pagamento confirmado — Carteira digital creditada!',
          body: `Foram creditados ${creditedToProvider} ${payment.currency} na sua carteira digital referentes ao pagamento GpayGo (${transactionId}).`,
          data: {
            paymentId: payment.id,
            requestId: payment.requestId,
            transactionId,
            creditedAmount: creditedToProvider,
          },
        });
      }

      await this.auditService.log({
        action: 'PAYMENT_WEBHOOK_CONFIRMED',
        entity: 'Payment',
        entityId: payment.id,
        details: { ...webhookMeta, amount: payment.amount, creditedToProvider },
        ipAddress,
      });

      if (this.financialAuditService) {
        await this.financialAuditService.record({
          transactionType: 'payment_confirmed',
          entity: 'Payment',
          entityId: payment.id,
          actorUserId: payment.client?.userId || null,
          targetUserId: payment.provider?.userId || null,
          amount: payment.amount,
          currency: payment.currency,
          platformFee: payment.platformNet ?? 0,
          status: 'succeeded',
          ipAddress,
          metadata: { ...webhookMeta, creditedToProvider },
        });
      }

      if (this.queuesService) {
        await this.queuesService
          .enqueuePaymentJob(
            {
              type: 'payment_post_settlement',
              paymentId: payment.id,
              requestId: payment.requestId,
              transactionId,
              amount: payment.amount,
              creditedAmount: creditedToProvider,
              clientEmail: (payment.client as any)?.user?.email || null,
              clientName: payment.client?.name || null,
              providerEmail: (payment.provider as any)?.user?.email || null,
              providerName: payment.provider?.name || null,
              serviceTitle: (payment.request as any)?.serviceName || 'Serviço Autonomous',
              referenceNumber: webhookMeta.referenceNumber,
            },
            `payment-post-${payment.id}`,
          )
          .catch(() => {});
      }

      await this.reconciliationService?.markWebhookEventOutcome(webhookLog?.id, {
        status: 'processed',
        paymentId: payment.id,
      });

      return {
        message: 'Webhook GpayGo processado: pagamento confirmado e carteira do prestador creditada.',
        payment: updated,
        creditedToProvider,
      };
    }

    const failedStatus = normalizedStatus === 'canceled' ? 'canceled' : 'payment_failed';
    const updated = await this.repository.markPaymentFailed(
      payment.id,
      payment.requestId,
      failedStatus,
    );

    if (this.notificationsService && payment.client?.userId) {
      await this.notificationsService.notifyUser({
        userId: payment.client.userId,
        type: 'payment_update',
        title: 'Pagamento por referência não concluído',
        body: `O pagamento por referência (${transactionId}) foi marcado como "${rawStatus || failedStatus}". Pode gerar uma nova referência se desejar.`,
        data: { paymentId: payment.id, requestId: payment.requestId, transactionId, status: failedStatus },
      });
    }

    await this.auditService.log({
      action: 'PAYMENT_WEBHOOK_FAILED',
      entity: 'Payment',
      entityId: payment.id,
      details: { ...webhookMeta, status: failedStatus },
      ipAddress,
    });

    if (this.financialAuditService) {
      await this.financialAuditService.record({
        transactionType: 'payment_failed',
        entity: 'Payment',
        entityId: payment.id,
        actorUserId: payment.client?.userId || null,
        targetUserId: payment.provider?.userId || null,
        amount: payment.amount,
        currency: payment.currency,
        platformFee: 0,
        status: failedStatus,
        ipAddress,
        metadata: webhookMeta,
      });
    }

    return {
      message: 'Webhook GpayGo processado: pagamento marcado como falhado/cancelado.',
      payment: updated,
    };
  }

  /**
   * Processamento via Webhook GpayGo para Carregamento de Cartão do Cliente (CardTopup -> Card.balance += amount).
   */
  private async handleGpayCardTopupWebhook(
    topup: any,
    rawStatus: string,
    eventName: string,
    transactionId: string,
    referenceNumber: string,
    dto: GpayWebhookDto,
    webhookLogId?: string,
    ipAddress?: string,
  ) {
    // Validação cruzada de identificadores (transaction_id + número de referência) no carregamento de cartão
    const storedTopupTxId = (topup.providerReference || '').trim();
    const storedTopupRef = this.extractStoredReferenceNumber(topup);

    if (transactionId && storedTopupTxId && transactionId !== storedTopupTxId) {
      const msg = `Divergência de transaction_id no webhook GpayGo de carregamento: recebido="${transactionId}" != esperado="${storedTopupTxId}".`;
      this.logger.error(`[GPAY_TOPUP_TXID_MISMATCH] ${msg}`);
      await this.reconciliationService?.markWebhookEventOutcome(webhookLogId, {
        status: 'failed',
        error: msg,
      });
      throw new BadRequestException(msg);
    }

    if (referenceNumber && storedTopupRef && referenceNumber !== storedTopupRef) {
      const msg = `Divergência de número de referência no webhook GpayGo de carregamento (${storedTopupTxId}): recebido="${referenceNumber}" != esperado="${storedTopupRef}".`;
      this.logger.error(`[GPAY_TOPUP_REF_MISMATCH] ${msg}`);
      await this.reconciliationService?.markWebhookEventOutcome(webhookLogId, {
        status: 'failed',
        error: msg,
      });
      throw new BadRequestException(msg);
    }

    const effectiveTxId = transactionId || storedTopupTxId;
    const effectiveRefNumber = referenceNumber || storedTopupRef || null;

    const normalizedStatus = this.gatewayService
      ? this.gatewayService.normalizeGpayStatus(rawStatus)
      : ['paid', 'succeeded', 'success', 'sucess', 'sucesso', 'concluido', 'completed'].includes(
            rawStatus
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .trim()
              .toLowerCase(),
          )
        ? 'succeeded'
        : rawStatus.toLowerCase() === 'canceled' || rawStatus.toLowerCase() === 'cancelled'
          ? 'canceled'
          : rawStatus.toLowerCase() === 'pending'
            ? 'pending'
            : 'failed';

    const webhookOriginalAmount = this.resolveGpayWebhookOriginalAmount(dto);
    const webhookMeta = {
      event: eventName,
      transactionId: effectiveTxId,
      rawStatus,
      referenceNumber: effectiveRefNumber,
      entity: dto.data?.reference?.entity || null,
      originalAmount: webhookOriginalAmount,
      discountedGatewayAmount: dto.data?.amount ?? dto.amount ?? null,
      feeAmount: dto.data?.fee_amount ?? null,
      netAmount: dto.data?.net_amount ?? null,
    };

    if (normalizedStatus === 'pending') {
      return {
        message: 'Evento GpayGo recebido: carregamento de cartão ainda pendente de liquidação.',
        type: 'card_topup',
        topup,
      };
    }

    if (normalizedStatus === 'succeeded') {
      // Valida contra `original_amount` (valor real pago sem desconto de taxa GpayGo)
      if (webhookOriginalAmount !== null && webhookOriginalAmount !== topup.amount) {
        const mismatchMsg = `Divergência de montante no webhook GpayGo de carregamento (${transactionId}): original_amount=${webhookOriginalAmount} AOA != esperado=${topup.amount} AOA.`;
        this.logger.error(`[GPAY_TOPUP_AMOUNT_MISMATCH] ${mismatchMsg}`);
        await this.reconciliationService?.markWebhookEventOutcome(webhookLogId, {
          status: 'failed',
          error: mismatchMsg,
        });
        throw new BadRequestException(mismatchMsg);
      }
      const confirmed = await this.repository.confirmCardTopupTransaction(
        topup.id,
        'gpaygo_webhook',
      );
      if (confirmed?.alreadyCompleted) {
        return {
          message: 'Carregamento de cartão já confirmado anteriormente.',
          type: 'card_topup',
          topup: confirmed.topup,
          card: confirmed.updatedCard,
        };
      }

      const newBalance = confirmed?.updatedCard?.balance ?? topup.amount;

      if (this.notificationsService) {
        await this.notificationsService.notifyUser({
          userId: topup.userId,
          type: 'card_topup_confirmed',
          title: 'Cartão carregado com sucesso!',
          body: `O pagamento da referência GpayGo (${transactionId}) foi confirmado e ${topup.amount} ${topup.currency} foram creditados no seu cartão. Saldo disponível: ${newBalance} ${topup.currency}.`,
          email: topup.user?.email || undefined,
          phone: topup.user?.phone || undefined,
          data: {
            topupId: topup.id,
            cardId: topup.cardId,
            transactionId,
            creditedAmount: topup.amount,
            newBalance,
          },
        });
      }

      await this.auditService.log({
        userId: topup.userId,
        action: 'WALLET_TOPUP_WEBHOOK_CONFIRMED',
        entity: 'CardTopup',
        entityId: topup.id,
        details: { ...webhookMeta, amount: topup.amount, newBalance },
        ipAddress,
      });

      if (this.financialAuditService) {
        await this.financialAuditService.record({
          transactionType: 'card_topup_confirmed',
          entity: 'CardTopup',
          entityId: topup.id,
          actorUserId: topup.userId,
          amount: topup.amount,
          currency: topup.currency || 'AOA',
          status: 'completed',
          ipAddress,
          metadata: { ...webhookMeta, cardId: topup.cardId, newBalance },
        });
      }

      await this.reconciliationService?.markWebhookEventOutcome(webhookLogId, {
        status: 'processed',
      });

      return {
        message:
          'Webhook GpayGo processado: carregamento confirmado e valor creditado no cartão do cliente.',
        type: 'card_topup',
        topup: confirmed?.topup,
        card: confirmed?.updatedCard,
        creditedToClient: topup.amount,
      };
    }

    const failedTopup = await this.repository.markCardTopupFailed(topup.id);
    if (this.notificationsService) {
      await this.notificationsService.notifyUser({
        userId: topup.userId,
        type: 'card_topup_failed',
        title: 'Carregamento de cartão não concluído',
        body: `A referência GpayGo (${transactionId}) para carregamento de ${topup.amount} ${topup.currency} foi marcada como "${rawStatus || 'failed'}".`,
        data: { topupId: topup.id, cardId: topup.cardId, transactionId },
      });
    }

    await this.auditService.log({
      userId: topup.userId,
      action: 'WALLET_TOPUP_WEBHOOK_FAILED',
      entity: 'CardTopup',
      entityId: topup.id,
      details: { ...webhookMeta, status: 'failed' },
      ipAddress,
    });

    await this.reconciliationService?.markWebhookEventOutcome(webhookLogId, {
      status: 'processed',
    });

    return {
      message: 'Webhook GpayGo processado: carregamento de cartão marcado como falhado/cancelado.',
      type: 'card_topup',
      topup: failedTopup,
    };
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
  async getAvailablePaymentMethods(_currentUser: JwtPayload) {
    return {
      methods: [
        {
          code: 'wallet',
          label: 'Saldo Digital do Cartão (Carregamento GpayGo -> Débito Cliente / Crédito Prestador)',
          provider: 'internal_wallet',
          instant: true,
          minimumAmount: 100,
          supportedCurrencies: ['AOA'],
          topupEndpoint: '/payments/wallet/topup-reference',
          payEndpoint: '/payments/wallet/pay',
        },
        {
          code: 'reference',
          label: 'Referência de Pagamento GpayGo (Multicaixa Express / ATM)',
          provider: 'gpaygo',
          instant: false,
          minimumAmount: 100,
          supportedCurrencies: ['AOA'],
          providerGenerateEndpoint: '/payments/provider/generate-reference',
        },
      ],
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

import crypto from 'node:crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { Coupon, Invoice, Payment, Prisma } from '../../generated/prisma/client.js';

export interface FindPaymentsParams {
  skip: number;
  take: number;
  clientId?: string;
  providerId?: string;
  status?: string;
  escrowStatus?: string;
}

export interface CreatePaymentTxData {
  requestId: string;
  clientId: string;
  clientUserId: string;
  providerId: string;
  amount: number;
  currency: string;
  status: string;
  stripePaymentIntentId: string;
  paymentMethod: string;
  gpayTransactionId?: string;
  paidAt: Date | null;
  isUrgent: boolean;
  escrowStatus: string;
  agreedAmount: number;
  requestFee: number;
  serviceFee: number;
  urgentBonus: number;
  providerNet: number;
  platformNet: number;
  debitWallet: boolean;
  cardId?: string;
  couponId?: string;
  couponCode?: string;
  discountAmount?: number;
  gatewayProvider?: string;
  gatewayResponse?: Record<string, unknown>;
  serviceName?: string;
  clientName?: string;
  providerName?: string;
}

@Injectable()
export class PaymentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findRequestById(requestId: string) {
    return this.prisma.request.findUnique({
      where: { id: requestId },
      include: {
        client: true,
        provider: true,
        payments: true,
      },
    });
  }

  async findById(id: string) {
    return this.prisma.payment.findUnique({
      where: { id },
      include: {
        request: true,
        client: { select: { id: true, name: true, userId: true, phone: true } },
        provider: { select: { id: true, name: true, userId: true, workArea: true } },
      },
    });
  }

  async findByRequestId(requestId: string): Promise<Payment | null> {
    return this.prisma.payment.findUnique({
      where: { requestId },
    });
  }

  async findMany(params: FindPaymentsParams) {
    const where: Prisma.PaymentWhereInput = {};
    if (params.clientId) where.clientId = params.clientId;
    if (params.providerId) where.providerId = params.providerId;
    if (params.status) where.status = params.status;
    if (params.escrowStatus) where.escrowStatus = params.escrowStatus;

    const [items, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
        include: {
          request: {
            select: { id: true, serviceName: true, status: true, paymentMethod: true },
          },
          client: { select: { id: true, name: true } },
          provider: { select: { id: true, name: true, workArea: true } },
        },
      }),
      this.prisma.payment.count({ where }),
    ]);

    return { items, total };
  }

  async findProfileByUserId(userId: string) {
    return this.prisma.profile.findUnique({ where: { userId } });
  }

  /**
   * Cria o registo de pagamento, debita a carteira/cartão se aplicável e sincroniza o Request numa única transação atómica
   */
  async createPaymentTransaction(data: CreatePaymentTxData): Promise<Payment> {
    return this.prisma.$transaction(async (tx) => {
      if (data.debitWallet) {
        const card = data.cardId
          ? await tx.card.findFirst({
              where: { id: data.cardId, userId: data.clientUserId, isActive: true },
            })
          : await tx.card.findFirst({
              where: { userId: data.clientUserId, isActive: true },
              orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
            });

        if (!card) {
          throw new BadRequestException(
            'Nenhum cartão ou carteira ativa encontrada. Recarregue ou adicione um cartão antes de pagar.',
          );
        }

        if (card.balance < data.amount) {
          throw new BadRequestException(
            `Saldo insuficiente na carteira/cartão (disponível: ${card.balance} ${card.currency}, necessário: ${data.amount} ${data.currency}).`,
          );
        }

        if (card.blockedByAdmin) {
          throw new BadRequestException(
            'Este cartão virtual encontra-se bloqueado pela administração.',
          );
        }

        if (card.perTransactionLimit && data.amount > card.perTransactionLimit) {
          throw new BadRequestException(
            `Valor excede o limite por transação definido no cartão (${card.perTransactionLimit} ${card.currency}).`,
          );
        }

        if (card.dailySpendLimit || card.monthlySpendLimit) {
          const now = new Date();
          const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
          const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
          const [dailySpend, monthlySpend] = await Promise.all([
            card.dailySpendLimit
              ? tx.cardTransaction.aggregate({
                  where: { cardId: card.id, direction: 'debit', status: 'completed', createdAt: { gte: startOfDay } },
                  _sum: { amount: true },
                })
              : Promise.resolve({ _sum: { amount: 0 } }),
            card.monthlySpendLimit
              ? tx.cardTransaction.aggregate({
                  where: { cardId: card.id, direction: 'debit', status: 'completed', createdAt: { gte: startOfMonth } },
                  _sum: { amount: true },
                })
              : Promise.resolve({ _sum: { amount: 0 } }),
          ]);
          if (card.dailySpendLimit && (dailySpend._sum.amount || 0) + data.amount > card.dailySpendLimit) {
            throw new BadRequestException(
              `Limite diário de utilização do cartão excedido (${card.dailySpendLimit} ${card.currency}).`,
            );
          }
          if (card.monthlySpendLimit && (monthlySpend._sum.amount || 0) + data.amount > card.monthlySpendLimit) {
            throw new BadRequestException(
              `Limite mensal de utilização do cartão excedido (${card.monthlySpendLimit} ${card.currency}).`,
            );
          }
        }

        const updatedCard = await tx.card.update({
          where: { id: card.id },
          data: { balance: { decrement: data.amount } },
        });

        await tx.cardTransaction.create({
          data: {
            cardId: card.id,
            userId: data.clientUserId,
            type: 'payment',
            direction: 'debit',
            amount: data.amount,
            balanceBefore: card.balance,
            balanceAfter: updatedCard.balance,
            currency: data.currency,
            status: 'completed',
            method: data.paymentMethod,
            reference: data.stripePaymentIntentId,
            description: `Pagamento de serviço: ${data.serviceName || data.requestId}`,
          },
        });
      }

      const payment = await tx.payment.create({
        data: {
          requestId: data.requestId,
          clientId: data.clientId,
          providerId: data.providerId,
          amount: data.amount,
          currency: data.currency,
          status: data.status,
          stripePaymentIntentId: data.stripePaymentIntentId,
          paidAt: data.paidAt,
          isUrgent: data.isUrgent,
          escrowStatus: data.escrowStatus,
          agreedAmount: data.agreedAmount,
          requestFee: data.requestFee,
          serviceFee: data.serviceFee,
          urgentBonus: data.urgentBonus,
          providerNet: data.providerNet,
          platformNet: data.platformNet,
          couponId: data.couponId,
          couponCode: data.couponCode,
          discountAmount: data.discountAmount ?? 0,
          gatewayProvider: data.gatewayProvider,
          gatewayResponse: data.gatewayResponse as Prisma.InputJsonValue | undefined,
        },
      });

      if (data.couponId && (data.discountAmount ?? 0) > 0) {
        await tx.couponRedemption.create({
          data: {
            couponId: data.couponId,
            userId: data.clientUserId,
            paymentId: payment.id,
            discountAmount: data.discountAmount!,
          },
        });
        await tx.coupon.update({
          where: { id: data.couponId },
          data: { usedCount: { increment: 1 } },
        });
      }

      // Emissão automática de fatura/recibo quando o pagamento é confirmado imediatamente
      if (data.status === 'succeeded') {
        const year = new Date().getFullYear();
        const invoiceNumber = `INV-${year}-${crypto.randomInt(100000, 999999)}`;
        await tx.invoice.create({
          data: {
            invoiceNumber,
            paymentId: payment.id,
            requestId: data.requestId,
            clientId: data.clientId,
            providerId: data.providerId,
            subtotal: data.agreedAmount,
            discountAmount: data.discountAmount ?? 0,
            urgentBonus: data.urgentBonus,
            platformFee: data.platformNet,
            totalAmount: data.amount,
            providerNet: data.providerNet,
            currency: data.currency,
            status: 'issued',
            items: [
              {
                description: data.serviceName || 'Serviço Profissional',
                quantity: 1,
                unitPrice: data.agreedAmount,
                total: data.agreedAmount,
              },
              ...(data.urgentBonus > 0
                ? [
                    {
                      description: 'Taxa de Urgência / Emergência (15%)',
                      quantity: 1,
                      unitPrice: data.urgentBonus,
                      total: data.urgentBonus,
                    },
                  ]
                : []),
              ...((data.discountAmount ?? 0) > 0
                ? [
                    {
                      description: `Desconto Promocional (${data.couponCode})`,
                      quantity: 1,
                      unitPrice: -(data.discountAmount ?? 0),
                      total: -(data.discountAmount ?? 0),
                    },
                  ]
                : []),
            ],
            metadata: {
              paymentMethod: data.paymentMethod,
              clientName: data.clientName,
              providerName: data.providerName,
            },
          },
        });
      }

      await tx.request.update({
        where: { id: data.requestId },
        data: {
          paymentStatus: data.status === 'succeeded' ? 'paid' : 'processing',
          paymentMethod: data.paymentMethod,
          stripePaymentIntentId: data.stripePaymentIntentId,
          gpayTransactionId: data.gpayTransactionId,
          paidAt: data.paidAt,
          isUrgent: data.isUrgent,
          escrowStatus: data.escrowStatus,
          agreedAmount: data.agreedAmount,
          clientTotal: data.amount,
          requestFee: data.requestFee,
          serviceFee: data.serviceFee,
          urgentBonus: data.urgentBonus,
          providerNet: data.providerNet,
          platformNet: data.platformNet,
        },
      });

      return payment;
    });
  }

  /**
   * Confirma pagamento externo pendente (ex.: Multicaixa Express / Referência GPay)
   */
  async confirmPaymentTransaction(paymentId: string, requestId: string | null): Promise<Payment> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'succeeded',
          paidAt: now,
          escrowStatus: 'held',
        },
      });

      if (requestId) {
        await tx.request.update({
          where: { id: requestId },
          data: {
            paymentStatus: 'paid',
            paidAt: now,
            escrowStatus: 'held',
          },
        });
      }

      // Emissão automática de fatura/recibo ao confirmar pagamento externo
      const existingInvoice = await tx.invoice.findUnique({
        where: { paymentId: payment.id },
      });
      if (!existingInvoice) {
        const req = requestId
          ? await tx.request.findUnique({
              where: { id: requestId },
              select: { serviceName: true, clientName: true, providerName: true, paymentMethod: true },
            })
          : null;
        const year = now.getFullYear();
        const invoiceNumber = `INV-${year}-${crypto.randomInt(100000, 999999)}`;
        await tx.invoice.create({
          data: {
            invoiceNumber,
            paymentId: payment.id,
            requestId: payment.requestId,
            clientId: payment.clientId,
            providerId: payment.providerId,
            subtotal: payment.agreedAmount ?? payment.amount,
            discountAmount: payment.discountAmount ?? 0,
            urgentBonus: payment.urgentBonus ?? 0,
            platformFee: payment.platformNet ?? 0,
            totalAmount: payment.amount,
            providerNet: payment.providerNet ?? 0,
            currency: payment.currency,
            status: 'issued',
            items: [
              {
                description: req?.serviceName || 'Serviço Profissional',
                quantity: 1,
                unitPrice: payment.agreedAmount ?? payment.amount,
                total: payment.agreedAmount ?? payment.amount,
              },
            ],
            metadata: {
              paymentMethod: req?.paymentMethod || 'external_gateway',
              clientName: req?.clientName,
              providerName: req?.providerName,
            },
          },
        });
      }

      return payment;
    });
  }

  /**
   * Liberta o valor retido para o saldo disponível do prestador após conclusão do serviço
   */
  async releasePaymentTransaction(paymentId: string, requestId: string | null): Promise<Payment> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.update({
        where: { id: paymentId },
        data: {
          escrowStatus: 'released',
          releasedAt: now,
        },
      });

      if (requestId) {
        await tx.request.update({
          where: { id: requestId },
          data: {
            escrowStatus: 'released',
            releasedAt: now,
            providerReleasedAmount: payment.providerNet ?? payment.amount,
            providerHeldAmount: 0,
          },
        });
      }

      return payment;
    });
  }

  async findByGpayTransactionId(transactionId: string) {
    const req = await this.prisma.request.findFirst({
      where: { gpayTransactionId: transactionId },
      select: { id: true },
    });
    if (!req) return null;
    return this.prisma.payment.findUnique({
      where: { requestId: req.id },
      include: {
        request: true,
        client: { select: { id: true, name: true, userId: true } },
        provider: { select: { id: true, name: true, userId: true } },
      },
    });
  }

  async markPaymentFailed(paymentId: string, requestId: string | null, status: 'payment_failed' | 'canceled') {
    return this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.update({
        where: { id: paymentId },
        data: { status, escrowStatus: 'refunded' },
      });
      if (requestId) {
        await tx.request.update({
          where: { id: requestId },
          data: { paymentStatus: 'failed' },
        });
      }
      return payment;
    });
  }

  async getUserActiveCards(userId: string) {
    return this.prisma.card.findMany({
      where: { userId, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        brand: true,
        cardType: true,
        lastFour: true,
        balance: true,
        currency: true,
        isDefault: true,
      },
    });
  }

  // --- Cupões Promocionais ---

  async findCouponByCode(code: string): Promise<Coupon | null> {
    return this.prisma.coupon.findUnique({
      where: { code: code.trim().toUpperCase() },
    });
  }

  async findCouponById(id: string): Promise<Coupon | null> {
    return this.prisma.coupon.findUnique({ where: { id } });
  }

  async countCouponRedemptionsByUser(couponId: string, userId: string): Promise<number> {
    return this.prisma.couponRedemption.count({ where: { couponId, userId } });
  }

  async listCoupons(onlyActive?: boolean): Promise<Coupon[]> {
    return this.prisma.coupon.findMany({
      where: onlyActive ? { isActive: true } : undefined,
      orderBy: { createdAt: 'desc' },
    });
  }

  async createCoupon(data: Prisma.CouponCreateInput): Promise<Coupon> {
    return this.prisma.coupon.create({ data });
  }

  async updateCoupon(id: string, data: Prisma.CouponUpdateInput): Promise<Coupon> {
    return this.prisma.coupon.update({ where: { id }, data });
  }

  async deleteCoupon(id: string): Promise<Coupon> {
    return this.prisma.coupon.delete({ where: { id } });
  }

  // --- Faturação Automática (Invoices / Recibos) ---

  async findInvoiceByPaymentId(paymentId: string): Promise<Invoice | null> {
    return this.prisma.invoice.findUnique({
      where: { paymentId },
      include: {
        payment: { select: { id: true, status: true, escrowStatus: true, paidAt: true } },
        client: { select: { id: true, name: true, userId: true } },
        provider: { select: { id: true, name: true, userId: true, workArea: true } },
      },
    });
  }

  async findInvoiceById(id: string) {
    return this.prisma.invoice.findUnique({
      where: { id },
      include: {
        payment: { select: { id: true, status: true, escrowStatus: true, paidAt: true } },
        client: { select: { id: true, name: true, userId: true } },
        provider: { select: { id: true, name: true, userId: true, workArea: true } },
      },
    });
  }

  async findInvoices(params: {
    skip: number;
    take: number;
    clientId?: string;
    providerId?: string;
  }) {
    const where: Prisma.InvoiceWhereInput = {};
    if (params.clientId) where.clientId = params.clientId;
    if (params.providerId) where.providerId = params.providerId;

    const [items, total] = await Promise.all([
      this.prisma.invoice.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { issuedAt: 'desc' },
        include: {
          client: { select: { id: true, name: true } },
          provider: { select: { id: true, name: true, workArea: true } },
        },
      }),
      this.prisma.invoice.count({ where }),
    ]);

    return { items, total };
  }
}

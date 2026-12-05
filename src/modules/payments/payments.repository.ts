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
  requestId?: string | null;
  clientId?: string | null;
  clientUserId?: string | null;
  providerId?: string | null;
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

  async findProfileWithUserByUserId(userId: string) {
    return this.prisma.profile.findUnique({
      where: { userId },
      include: {
        user: {
          select: { id: true, name: true, email: true, phone: true, role: true },
        },
      },
    });
  }

  async findLatestUnpaidRequestForProvider(providerProfileId: string) {
    return this.prisma.request.findFirst({
      where: {
        providerId: providerProfileId,
        status: 'completed',
        paymentStatus: { not: 'paid' },
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        client: {
          include: {
            user: { select: { id: true, email: true, phone: true } },
          },
        },
        provider: {
          include: {
            user: { select: { id: true, email: true, phone: true } },
          },
        },
        payments: true,
      },
    });
  }

  async findLatestUnpaidRequestForClient(clientProfileId: string) {
    return this.prisma.request.findFirst({
      where: {
        clientId: clientProfileId,
        status: { in: ['completed', 'accepted', 'pending', 'quoted'] },
        paymentStatus: { not: 'paid' },
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        client: {
          include: {
            user: { select: { id: true, email: true, phone: true } },
          },
        },
        provider: {
          include: {
            user: { select: { id: true, email: true, phone: true } },
          },
        },
        payments: true,
      },
    });
  }

  async findRequestById(requestId: string) {
    return this.prisma.request.findUnique({
      where: { id: requestId },
      include: {
        client: {
          include: {
            user: {
              select: { id: true, email: true, phone: true },
            },
          },
        },
        provider: {
          include: {
            user: {
              select: { id: true, email: true, phone: true },
            },
          },
        },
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
      if (data.debitWallet && data.clientUserId) {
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
          requestId: data.requestId || null,
          clientId: data.clientId || null,
          providerId: data.providerId || null,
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

      if (data.couponId && (data.discountAmount ?? 0) > 0 && data.clientUserId) {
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
            requestId: data.requestId || null,
            clientId: data.clientId || null,
            providerId: data.providerId || null,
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
            ],
            metadata: {
              paymentMethod: data.paymentMethod,
              clientName: data.clientName,
              providerName: data.providerName,
            },
          },
        });
      }

      if (data.requestId) {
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
      }

      return payment;
    });
  }

  /**
   * Confirma pagamento GpayGo pendente, emite fatura e credita automaticamente
   * a carteira digital do prestador de acordo com o valor pago (providerNet / amount).
   */
  async confirmPaymentTransaction(paymentId: string, requestId: string | null): Promise<Payment> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.payment.findUnique({ where: { id: paymentId } });
      const creditAmount =
        existing?.providerNet && existing.providerNet > 0
          ? existing.providerNet
          : (existing?.amount ?? 0);

      const payment = await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'succeeded',
          paidAt: now,
          escrowStatus: 'released',
          releasedAt: now,
        },
      });

      if (requestId) {
        await tx.request.update({
          where: { id: requestId },
          data: {
            paymentStatus: 'paid',
            paidAt: now,
            escrowStatus: 'released',
            releasedAt: now,
            providerReleasedAmount: creditAmount,
            providerHeldAmount: 0,
          },
        });
      }

      // Credita automaticamente a carteira digital (Card virtual) do prestador
      if (payment.providerId && creditAmount > 0) {
        const providerProfile = await tx.profile.findUnique({
          where: { id: payment.providerId },
          select: { id: true, userId: true, name: true },
        });

        if (providerProfile?.userId) {
          let walletCard = await tx.card.findFirst({
            where: { userId: providerProfile.userId, cardType: 'virtual', isActive: true },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
          });

          if (!walletCard) {
            const lastFour = String(crypto.randomInt(1000, 10000));
            walletCard = await tx.card.create({
              data: {
                userId: providerProfile.userId,
                cardNumber: `5067 **** **** ${lastFour}`,
                lastFour,
                cardholderName: (providerProfile.name || 'PRESTADOR AUTONOMOUS').toUpperCase(),
                expiryMonth: now.getMonth() + 1,
                expiryYear: now.getFullYear() + 4,
                brand: 'Multicaixa',
                cardType: 'virtual',
                balance: 0,
                currency: payment.currency || 'AOA',
                isDefault: true,
                isActive: true,
              },
            });
          }

          const updatedWallet = await tx.card.update({
            where: { id: walletCard.id },
            data: { balance: { increment: creditAmount } },
          });

          await tx.cardTransaction.create({
            data: {
              cardId: walletCard.id,
              userId: providerProfile.userId,
              type: 'service_payment',
              direction: 'credit',
              amount: creditAmount,
              balanceBefore: walletCard.balance,
              balanceAfter: updatedWallet.balance,
              currency: payment.currency || 'AOA',
              status: 'completed',
              method: 'reference',
              reference: payment.stripePaymentIntentId,
              description: `Crédito na carteira por pagamento GpayGo confirmado (${payment.stripePaymentIntentId})`,
            },
          });
        }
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
    const byPayment = await this.prisma.payment.findFirst({
      where: { stripePaymentIntentId: transactionId },
      include: {
        request: true,
        client: { select: { id: true, name: true, userId: true } },
        provider: { select: { id: true, name: true, userId: true } },
      },
    });
    if (byPayment) return byPayment;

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

  async replaceFailedPaymentTransaction(
    paymentId: string,
    data: CreatePaymentTxData,
  ): Promise<Payment> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.payment.update({
        where: { id: paymentId },
        data: {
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
          couponId: data.couponId || null,
          couponCode: data.couponCode || null,
          discountAmount: data.discountAmount ?? 0,
          gatewayProvider: data.gatewayProvider,
          gatewayResponse: (data.gatewayResponse as Prisma.InputJsonValue) || undefined,
        },
      });

      if (data.requestId) {
        await tx.request.update({
          where: { id: data.requestId },
          data: {
            paymentStatus: 'pending',
            paymentMethod: data.paymentMethod,
            gpayTransactionId: data.gpayTransactionId,
            agreedAmount: data.agreedAmount,
            escrowStatus: data.escrowStatus,
          },
        });
      }

      return updated;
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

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

  async findByGpayTransactionId(transactionId?: string | null, referenceNumber?: string | null) {
    const cleanTxId = (transactionId || '').trim();
    const cleanRef = (referenceNumber || '').trim();

    if (cleanTxId) {
      const byPayment = await this.prisma.payment.findFirst({
        where: { stripePaymentIntentId: cleanTxId },
        include: {
          request: true,
          client: { select: { id: true, name: true, userId: true } },
          provider: { select: { id: true, name: true, userId: true } },
        },
      });
      if (byPayment) return byPayment;

      const req = await this.prisma.request.findFirst({
        where: { gpayTransactionId: cleanTxId },
        select: { id: true },
      });
      if (req) {
        const byReq = await this.prisma.payment.findUnique({
          where: { requestId: req.id },
          include: {
            request: true,
            client: { select: { id: true, name: true, userId: true } },
            provider: { select: { id: true, name: true, userId: true } },
          },
        });
        if (byReq) return byReq;
      }
    }

    // Lookup por número da referência GpayGo (tanto em live responseStatus.reference como em instructions/root)
    if (cleanRef) {
      const byRef = await this.prisma.payment.findFirst({
        where: {
          OR: [
            { stripePaymentIntentId: cleanRef },
            { gatewayResponse: { path: ['referenceNumber'], equals: cleanRef } },
            { gatewayResponse: { path: ['instructions', 'referenceNumber'], equals: cleanRef } },
            {
              gatewayResponse: {
                path: ['data', 'responseStatus', 'reference', 'referenceNumber'],
                equals: cleanRef,
              },
            },
          ],
        },
        include: {
          request: true,
          client: { select: { id: true, name: true, userId: true } },
          provider: { select: { id: true, name: true, userId: true } },
        },
      });
      if (byRef) return byRef;
    }

    return null;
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

  // --- Fluxo Completo de Carregamento de Cartão GpayGo & Transferência Carteira -> Prestador ---

  async findProfileById(profileId: string) {
    return this.prisma.profile.findUnique({
      where: { id: profileId },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, role: true } },
      },
    });
  }

  async ensureActiveVirtualCardForUser(
    userId: string,
    cardholderName?: string,
    cardId?: string,
  ) {
    if (cardId) {
      return this.prisma.card.findFirst({
        where: { id: cardId, userId, cardType: 'virtual' },
      });
    }

    const existing = await this.prisma.card.findFirst({
      where: { userId, cardType: 'virtual' },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    if (existing) return existing;

    const now = new Date();
    const lastFour = String(crypto.randomInt(1000, 10000));
    return this.prisma.card.create({
      data: {
        userId,
        cardNumber: `5067 **** **** ${lastFour}`,
        lastFour,
        cardholderName: (cardholderName || 'UTILIZADOR AUTONOMOUS').trim().toUpperCase(),
        expiryMonth: now.getMonth() + 1,
        expiryYear: now.getFullYear() + 4,
        brand: 'Multicaixa',
        cardType: 'virtual',
        balance: 0,
        currency: 'AOA',
        isDefault: true,
        isActive: true,
      },
    });
  }

  async getUserTopupUsageForAml(userId: string) {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const countedStatuses = ['pending', 'completed'];

    const [dailyAgg, monthlyAgg] = await Promise.all([
      this.prisma.cardTopup.aggregate({
        where: {
          userId,
          status: { in: countedStatuses },
          createdAt: { gte: startOfDay },
        },
        _sum: { amount: true },
      }),
      this.prisma.cardTopup.aggregate({
        where: {
          userId,
          status: { in: countedStatuses },
          createdAt: { gte: startOfMonth },
        },
        _sum: { amount: true },
      }),
    ]);

    return {
      dailyToppedUp: dailyAgg._sum.amount || 0,
      monthlyToppedUp: monthlyAgg._sum.amount || 0,
    };
  }

  async createPendingCardTopup(data: {
    cardId: string;
    userId: string;
    amount: number;
    currency: string;
    method: string;
    providerReference: string;
    paymentInstructions: Record<string, unknown>;
  }) {
    return this.prisma.cardTopup.create({
      data: {
        cardId: data.cardId,
        userId: data.userId,
        amount: data.amount,
        currency: data.currency,
        method: data.method,
        status: 'pending',
        providerReference: data.providerReference,
        paymentInstructions: data.paymentInstructions as Prisma.InputJsonValue,
        amlChecked: true,
      },
    });
  }

  async findCardTopupByProviderReference(
    transactionId?: string | null,
    referenceNumber?: string | null,
  ) {
    const cleanTxId = (transactionId || '').trim();
    const cleanRef = (referenceNumber || '').trim();

    if (cleanTxId) {
      const byTx = await this.prisma.cardTopup.findUnique({
        where: { providerReference: cleanTxId },
        include: {
          card: true,
          user: { select: { id: true, name: true, email: true, phone: true } },
        },
      });
      if (byTx) return byTx;
    }

    if (cleanRef) {
      const byRef = await this.prisma.cardTopup.findFirst({
        where: {
          OR: [
            { providerReference: cleanRef },
            { paymentInstructions: { path: ['referenceNumber'], equals: cleanRef } },
            { paymentInstructions: { path: ['reference'], equals: cleanRef } },
          ],
        },
        include: {
          card: true,
          user: { select: { id: true, name: true, email: true, phone: true } },
        },
      });
      if (byRef) return byRef;
    }

    return null;
  }

  async confirmCardTopupTransaction(topupId: string, confirmedBy: string) {
    return this.prisma.$transaction(async (tx) => {
      const topup = await tx.cardTopup.findUnique({ where: { id: topupId } });
      if (!topup) return null;

      if (topup.status === 'completed') {
        const card = await tx.card.findUnique({ where: { id: topup.cardId } });
        return { topup, updatedCard: card, alreadyCompleted: true };
      }

      const card = await tx.card.findUnique({ where: { id: topup.cardId } });
      const balanceBefore = card?.balance ?? 0;

      const updatedCard = await tx.card.update({
        where: { id: topup.cardId },
        data: { balance: { increment: topup.amount } },
      });

      const updatedTopup = await tx.cardTopup.update({
        where: { id: topup.id },
        data: {
          status: 'completed',
          confirmedBy,
          confirmedAt: new Date(),
        },
      });

      await tx.cardTransaction.create({
        data: {
          cardId: topup.cardId,
          userId: topup.userId,
          type: 'topup',
          direction: 'credit',
          amount: topup.amount,
          balanceBefore,
          balanceAfter: updatedCard.balance,
          currency: topup.currency || 'AOA',
          status: 'completed',
          method: topup.method,
          reference: topup.providerReference,
          description: `Carregamento de cartão confirmado via GpayGo (${topup.providerReference})`,
        },
      });

      return { topup: updatedTopup, updatedCard, alreadyCompleted: false };
    });
  }

  async markCardTopupFailed(topupId: string) {
    return this.prisma.cardTopup.update({
      where: { id: topupId },
      data: { status: 'failed' },
    });
  }

  /**
   * Executa atomicamente o pagamento de serviço usando o saldo digital do cartão do cliente:
   * 1. Valida e debita o cartão do cliente (com protecção anti-double-spending via balance >= amount).
   * 2. Regista movimento de débito no razão do cartão do cliente.
   * 3. Credita automaticamente a carteira/cartão virtual do prestador e regista movimento de crédito.
   * 4. Cria Payment (succeeded), emite Fatura (Invoice) e sincroniza o Request (paid).
   */
  async executeWalletToProviderTransferAtomic(data: {
    requestId?: string | null;
    clientId: string;
    clientUserId: string;
    clientName: string;
    providerId: string;
    providerUserId: string;
    providerName: string;
    cardId?: string;
    amount: number;
    currency: string;
    agreedAmount: number;
    serviceFee: number;
    urgentBonus: number;
    providerNet: number;
    platformNet: number;
    isUrgent: boolean;
    transactionRef: string;
    serviceName: string;
  }) {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      // 1. Localizar e validar cartão virtual activo do cliente
      const clientCard = data.cardId
        ? await tx.card.findFirst({
            where: { id: data.cardId, userId: data.clientUserId, isActive: true },
          })
        : await tx.card.findFirst({
            where: { userId: data.clientUserId, cardType: 'virtual', isActive: true },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
          });

      if (!clientCard) {
        throw new BadRequestException(
          'Nenhum cartão virtual activo encontrado para o cliente. Verifique a sua conta ou reactive o cartão.',
        );
      }

      if (clientCard.blockedByAdmin) {
        throw new BadRequestException(
          'O seu cartão virtual encontra-se bloqueado pela administração.',
        );
      }

      if (clientCard.balance < data.amount) {
        throw new BadRequestException(
          `Saldo insuficiente no seu cartão (disponível: ${clientCard.balance} ${clientCard.currency}, necessário: ${data.amount} ${clientCard.currency}). Carregue o seu cartão via referência GpayGo antes de pagar.`,
        );
      }

      if (clientCard.perTransactionLimit && data.amount > clientCard.perTransactionLimit) {
        throw new BadRequestException(
          `Valor excede o limite por transação do cartão (${clientCard.perTransactionLimit} ${clientCard.currency}).`,
        );
      }

      if (clientCard.dailySpendLimit || clientCard.monthlySpendLimit) {
        const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
        const [dailySpend, monthlySpend] = await Promise.all([
          clientCard.dailySpendLimit
            ? tx.cardTransaction.aggregate({
                where: {
                  cardId: clientCard.id,
                  direction: 'debit',
                  status: 'completed',
                  createdAt: { gte: startOfDay },
                },
                _sum: { amount: true },
              })
            : Promise.resolve({ _sum: { amount: 0 } }),
          clientCard.monthlySpendLimit
            ? tx.cardTransaction.aggregate({
                where: {
                  cardId: clientCard.id,
                  direction: 'debit',
                  status: 'completed',
                  createdAt: { gte: startOfMonth },
                },
                _sum: { amount: true },
              })
            : Promise.resolve({ _sum: { amount: 0 } }),
        ]);

        if (
          clientCard.dailySpendLimit &&
          (dailySpend._sum.amount || 0) + data.amount > clientCard.dailySpendLimit
        ) {
          throw new BadRequestException(
            `Limite diário de utilização do cartão excedido (${clientCard.dailySpendLimit} ${clientCard.currency}).`,
          );
        }
        if (
          clientCard.monthlySpendLimit &&
          (monthlySpend._sum.amount || 0) + data.amount > clientCard.monthlySpendLimit
        ) {
          throw new BadRequestException(
            `Limite mensal de utilização do cartão excedido (${clientCard.monthlySpendLimit} ${clientCard.currency}).`,
          );
        }
      }

      // 2. Débito atómico protegido contra corrida (anti-double-spending)
      const debitRes = await tx.card.updateMany({
        where: { id: clientCard.id, balance: { gte: data.amount }, isActive: true },
        data: { balance: { decrement: data.amount } },
      });
      if (debitRes.count === 0) {
        throw new BadRequestException(
          'Saldo insuficiente no seu cartão para concluir a transacção.',
        );
      }

      const updatedClientCard = (await tx.card.findUnique({ where: { id: clientCard.id } }))!;
      const clientBalanceBefore = updatedClientCard.balance + data.amount;

      await tx.cardTransaction.create({
        data: {
          cardId: clientCard.id,
          userId: data.clientUserId,
          type: 'service_payment',
          direction: 'debit',
          amount: data.amount,
          balanceBefore: clientBalanceBefore,
          balanceAfter: updatedClientCard.balance,
          currency: data.currency,
          status: 'completed',
          method: 'wallet',
          reference: data.transactionRef,
          description: `Pagamento de serviço a ${data.providerName} (${data.serviceName})`,
        },
      });

      // 3. Crédito automático na carteira/cartão virtual do prestador
      let providerCard = await tx.card.findFirst({
        where: { userId: data.providerUserId, cardType: 'virtual', isActive: true },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      });

      if (!providerCard) {
        const lastFour = String(crypto.randomInt(1000, 10000));
        providerCard = await tx.card.create({
          data: {
            userId: data.providerUserId,
            cardNumber: `5067 **** **** ${lastFour}`,
            lastFour,
            cardholderName: data.providerName.trim().toUpperCase(),
            expiryMonth: now.getMonth() + 1,
            expiryYear: now.getFullYear() + 4,
            brand: 'Multicaixa',
            cardType: 'virtual',
            balance: 0,
            currency: data.currency,
            isDefault: true,
            isActive: true,
          },
        });
      }

      const providerCreditAmount = data.providerNet > 0 ? data.providerNet : data.amount;
      const providerBalanceBefore = providerCard.balance;
      const updatedProviderCard = await tx.card.update({
        where: { id: providerCard.id },
        data: { balance: { increment: providerCreditAmount } },
      });

      await tx.cardTransaction.create({
        data: {
          cardId: providerCard.id,
          userId: data.providerUserId,
          type: 'service_payment',
          direction: 'credit',
          amount: providerCreditAmount,
          balanceBefore: providerBalanceBefore,
          balanceAfter: updatedProviderCard.balance,
          currency: data.currency,
          status: 'completed',
          method: 'wallet',
          reference: data.transactionRef,
          description: `Recebimento de serviço pago por ${data.clientName} (${data.serviceName})`,
        },
      });

      // 4. Criar Payment já liquidado + Fatura automática + Actualizar Request
      const payment = await tx.payment.create({
        data: {
          requestId: data.requestId || null,
          clientId: data.clientId,
          providerId: data.providerId,
          amount: data.amount,
          currency: data.currency,
          status: 'succeeded',
          stripePaymentIntentId: data.transactionRef,
          paidAt: now,
          isUrgent: data.isUrgent,
          escrowStatus: 'released',
          releasedAt: now,
          agreedAmount: data.agreedAmount,
          requestFee: 0,
          serviceFee: data.serviceFee,
          urgentBonus: data.urgentBonus,
          providerNet: providerCreditAmount,
          platformNet: data.platformNet,
          discountAmount: 0,
          gatewayProvider: 'internal_wallet',
          gatewayResponse: {
            method: 'wallet',
            clientCardId: clientCard.id,
            providerCardId: providerCard.id,
            clientBalanceBefore,
            clientBalanceAfter: updatedClientCard.balance,
            providerBalanceBefore,
            providerBalanceAfter: updatedProviderCard.balance,
          } as Prisma.InputJsonValue,
        },
      });

      const invoiceNumber = `INV-${now.getFullYear()}-${crypto.randomInt(100000, 999999)}`;
      const invoice = await tx.invoice.create({
        data: {
          invoiceNumber,
          paymentId: payment.id,
          requestId: data.requestId || null,
          clientId: data.clientId,
          providerId: data.providerId,
          subtotal: data.agreedAmount,
          discountAmount: 0,
          urgentBonus: data.urgentBonus,
          platformFee: data.platformNet,
          totalAmount: data.amount,
          providerNet: providerCreditAmount,
          currency: data.currency,
          status: 'issued',
          items: [
            {
              description: data.serviceName,
              quantity: 1,
              unitPrice: data.agreedAmount,
              total: data.agreedAmount,
            },
          ],
          metadata: {
            paymentMethod: 'wallet',
            clientName: data.clientName,
            providerName: data.providerName,
          },
        },
      });

      if (data.requestId) {
        await tx.request.update({
          where: { id: data.requestId },
          data: {
            paymentStatus: 'paid',
            paymentMethod: 'wallet',
            stripePaymentIntentId: data.transactionRef,
            paidAt: now,
            isUrgent: data.isUrgent,
            escrowStatus: 'released',
            releasedAt: now,
            agreedAmount: data.agreedAmount,
            clientTotal: data.amount,
            requestFee: 0,
            serviceFee: data.serviceFee,
            urgentBonus: data.urgentBonus,
            providerNet: providerCreditAmount,
            platformNet: data.platformNet,
            providerReleasedAmount: providerCreditAmount,
            providerHeldAmount: 0,
          },
        });
      }

      return {
        payment,
        invoice,
        clientWallet: {
          cardId: updatedClientCard.id,
          balanceBefore: clientBalanceBefore,
          balanceAfter: updatedClientCard.balance,
          debitedAmount: data.amount,
          currency: data.currency,
        },
        providerWallet: {
          cardId: updatedProviderCard.id,
          balanceBefore: providerBalanceBefore,
          balanceAfter: updatedProviderCard.balance,
          creditedAmount: providerCreditAmount,
          currency: data.currency,
        },
      };
    });
  }
}

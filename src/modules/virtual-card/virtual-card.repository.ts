import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { Card, Prisma } from '../../generated/prisma/client.js';

@Injectable()
export class VirtualCardRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByUserId(userId: string): Promise<Card[]> {
    return this.prisma.card.findMany({
      where: { userId, cardType: 'virtual' },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async findByIdAndUserId(id: string, userId: string): Promise<Card | null> {
    return this.prisma.card.findFirst({
      where: { id, userId, cardType: 'virtual' },
    });
  }

  async findById(id: string) {
    return this.prisma.card.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, role: true } },
      },
    });
  }

  async findAllVirtualCardsForAdmin(params: {
    skip: number;
    take: number;
    userId?: string;
    blockedByAdmin?: boolean;
    isActive?: boolean;
  }) {
    const where: Prisma.CardWhereInput = { cardType: 'virtual' };
    if (params.userId) where.userId = params.userId;
    if (params.blockedByAdmin !== undefined) where.blockedByAdmin = params.blockedByAdmin;
    if (params.isActive !== undefined) where.isActive = params.isActive;

    const [items, total] = await Promise.all([
      this.prisma.card.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
        include: {
          user: { select: { id: true, name: true, email: true, phone: true, role: true } },
        },
      }),
      this.prisma.card.count({ where }),
    ]);

    return { items, total };
  }

  async countByUserId(userId: string): Promise<number> {
    return this.prisma.card.count({
      where: { userId, cardType: 'virtual' },
    });
  }

  async createVirtualCard(data: {
    userId: string;
    cardNumber: string;
    lastFour: string;
    cardholderName: string;
    expiryMonth: number;
    expiryYear: number;
    brand: string;
    isDefault: boolean;
  }): Promise<Card> {
    return this.prisma.$transaction(async (tx) => {
      const existingCount = await tx.card.count({
        where: { userId: data.userId },
      });
      const shouldBeDefault = data.isDefault || existingCount === 0;

      if (shouldBeDefault) {
        await tx.card.updateMany({
          where: { userId: data.userId },
          data: { isDefault: false },
        });
      }

      return tx.card.create({
        data: {
          userId: data.userId,
          cardNumber: data.cardNumber,
          lastFour: data.lastFour,
          cardholderName: data.cardholderName,
          expiryMonth: data.expiryMonth,
          expiryYear: data.expiryYear,
          brand: data.brand,
          cardType: 'virtual',
          balance: 0,
          currency: 'AOA',
          isDefault: shouldBeDefault,
          isActive: true,
        },
      });
    });
  }

  async topUp(id: string, amount: number): Promise<Card> {
    return this.prisma.card.update({
      where: { id },
      data: { balance: { increment: amount } },
    });
  }

  async setActiveState(id: string, isActive: boolean): Promise<Card> {
    return this.prisma.card.update({
      where: { id },
      data: { isActive },
    });
  }

  async setAdminBlockState(
    id: string,
    blocked: boolean,
    adminId: string,
    reason?: string,
  ): Promise<Card> {
    return this.prisma.card.update({
      where: { id },
      data: {
        isActive: !blocked,
        blockedByAdmin: blocked,
        blockReason: blocked ? reason || 'Bloqueado pelo administrador' : null,
        blockedAt: blocked ? new Date() : null,
        blockedBy: blocked ? adminId : null,
      },
    });
  }

  async updateLimits(
    id: string,
    data: {
      perTransactionLimit?: number | null;
      dailySpendLimit?: number | null;
      monthlySpendLimit?: number | null;
    },
  ): Promise<Card> {
    return this.prisma.card.update({
      where: { id },
      data: {
        ...(data.perTransactionLimit !== undefined
          ? { perTransactionLimit: data.perTransactionLimit }
          : {}),
        ...(data.dailySpendLimit !== undefined
          ? { dailySpendLimit: data.dailySpendLimit }
          : {}),
        ...(data.monthlySpendLimit !== undefined
          ? { monthlySpendLimit: data.monthlySpendLimit }
          : {}),
      },
    });
  }

  // --- Histórico de Transações do Cartão ---

  async findCardTransactions(params: {
    cardId: string;
    skip: number;
    take: number;
  }) {
    const where: Prisma.CardTransactionWhereInput = { cardId: params.cardId };
    const [items, total] = await Promise.all([
      this.prisma.cardTransaction.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.cardTransaction.count({ where }),
    ]);
    return { items, total };
  }

  async getCardSpendUsage(cardId: string) {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [dailyAgg, monthlyAgg] = await Promise.all([
      this.prisma.cardTransaction.aggregate({
        where: {
          cardId,
          direction: 'debit',
          status: 'completed',
          createdAt: { gte: startOfDay },
        },
        _sum: { amount: true },
      }),
      this.prisma.cardTransaction.aggregate({
        where: {
          cardId,
          direction: 'debit',
          status: 'completed',
          createdAt: { gte: startOfMonth },
        },
        _sum: { amount: true },
      }),
    ]);

    return {
      dailySpent: dailyAgg._sum.amount || 0,
      monthlySpent: monthlyAgg._sum.amount || 0,
    };
  }

  // --- Carregamentos (Top-ups), Webhook & AML ---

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

  async createPendingTopup(data: {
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

  async executeInstantTopupAtomic(data: {
    cardId: string;
    userId: string;
    amount: number;
    currency: string;
    method: string;
    providerReference: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const card = await tx.card.findUnique({ where: { id: data.cardId } });
      const balanceBefore = card?.balance ?? 0;

      const updatedCard = await tx.card.update({
        where: { id: data.cardId },
        data: { balance: { increment: data.amount } },
      });

      const topup = await tx.cardTopup.create({
        data: {
          cardId: data.cardId,
          userId: data.userId,
          amount: data.amount,
          currency: data.currency,
          method: data.method,
          status: 'completed',
          providerReference: data.providerReference,
          amlChecked: true,
          confirmedBy: 'instant',
          confirmedAt: new Date(),
        },
      });

      await tx.cardTransaction.create({
        data: {
          cardId: data.cardId,
          userId: data.userId,
          type: 'topup',
          direction: 'credit',
          amount: data.amount,
          balanceBefore,
          balanceAfter: updatedCard.balance,
          currency: data.currency,
          status: 'completed',
          method: data.method,
          reference: data.providerReference,
          description: `Carregamento de cartão virtual (${data.method})`,
        },
      });

      return { updatedCard, topup };
    });
  }

  async findTopupByReference(providerReference: string) {
    return this.prisma.cardTopup.findUnique({
      where: { providerReference },
      include: {
        card: true,
        user: { select: { id: true, name: true, email: true, phone: true } },
      },
    });
  }

  async findTopupById(id: string) {
    return this.prisma.cardTopup.findUnique({
      where: { id },
      include: {
        card: true,
        user: { select: { id: true, name: true, email: true, phone: true } },
      },
    });
  }

  async confirmPendingTopupAtomic(topupId: string, confirmedBy: string) {
    return this.prisma.$transaction(async (tx) => {
      const topup = await tx.cardTopup.findUnique({
        where: { id: topupId },
        include: { card: true },
      });
      if (!topup) return null;

      const balanceBefore = topup.card.balance;
      const updatedCard = await tx.card.update({
        where: { id: topup.cardId },
        data: { balance: { increment: topup.amount } },
      });

      const updatedTopup = await tx.cardTopup.update({
        where: { id: topupId },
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
          currency: topup.currency,
          status: 'completed',
          method: topup.method,
          reference: topup.providerReference,
          description: `Carregamento confirmado (${topup.method} - ${topup.providerReference})`,
        },
      });

      return { updatedCard, updatedTopup };
    });
  }

  async markTopupFailed(topupId: string) {
    return this.prisma.cardTopup.update({
      where: { id: topupId },
      data: { status: 'failed' },
    });
  }

  async findTopups(params: {
    userId?: string;
    cardId?: string;
    status?: string;
    skip: number;
    take: number;
  }) {
    const where: Prisma.CardTopupWhereInput = {};
    if (params.userId) where.userId = params.userId;
    if (params.cardId) where.cardId = params.cardId;
    if (params.status) where.status = params.status;

    const [items, total] = await Promise.all([
      this.prisma.cardTopup.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.cardTopup.count({ where }),
    ]);

    return { items, total };
  }
}

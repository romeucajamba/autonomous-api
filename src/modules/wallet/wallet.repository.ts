import crypto from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { Card } from '../../generated/prisma/client.js';

@Injectable()
export class WalletRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findProfileByUserId(userId: string) {
    return this.prisma.profile.findUnique({ where: { userId } });
  }

  async getUserCards(userId: string): Promise<Card[]> {
    return this.prisma.card.findMany({
      where: { userId, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
  }

  /**
   * Garante que o utilizador cliente possui sempre uma carteira/cartão virtual vinculada
   */
  async ensureClientWallet(userId: string, holderName?: string): Promise<Card> {
    const existing = await this.prisma.card.findFirst({
      where: { userId, cardType: 'virtual', isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    if (existing) return existing;

    const now = new Date();
    const lastFour = String(crypto.randomInt(1000, 10000));
    const existingAny = await this.prisma.card.count({ where: { userId } });

    return this.prisma.card.create({
      data: {
        userId,
        cardNumber: `5067 **** **** ${lastFour}`,
        lastFour,
        cardholderName: (holderName || 'UTILIZADOR AUTONOMOUS').toUpperCase(),
        expiryMonth: now.getMonth() + 1,
        expiryYear: now.getFullYear() + 4,
        brand: 'Multicaixa',
        cardType: 'virtual',
        balance: 0,
        currency: 'AOA',
        isDefault: existingAny === 0,
        isActive: true,
      },
    });
  }

  async getClientPaymentAggregates(profileId: string) {
    const [paidAgg, heldAgg, refundedAgg] = await Promise.all([
      this.prisma.payment.aggregate({
        where: { clientId: profileId, status: 'succeeded' },
        _sum: { amount: true },
        _count: { id: true },
      }),
      this.prisma.payment.aggregate({
        where: { clientId: profileId, status: 'succeeded', escrowStatus: 'held' },
        _sum: { amount: true },
      }),
      this.prisma.payment.aggregate({
        where: { clientId: profileId, escrowStatus: 'refunded' },
        _sum: { amount: true },
      }),
    ]);

    return {
      totalSpent: paidAgg._sum.amount || 0,
      totalPayments: paidAgg._count.id || 0,
      heldInEscrow: heldAgg._sum.amount || 0,
      totalRefunded: refundedAgg._sum.amount || 0,
    };
  }

  async getProviderEarningsAggregates(profileId: string) {
    const [releasedAgg, heldAgg, withdrawnPaidAgg, withdrawnProcessingAgg] =
      await Promise.all([
        this.prisma.payment.aggregate({
          where: { providerId: profileId, status: 'succeeded', escrowStatus: 'released' },
          _sum: { providerNet: true, amount: true },
          _count: { id: true },
        }),
        this.prisma.payment.aggregate({
          where: { providerId: profileId, status: 'succeeded', escrowStatus: 'held' },
          _sum: { providerNet: true },
          _count: { id: true },
        }),
        this.prisma.withdrawal.aggregate({
          where: { providerId: profileId, status: 'paid' },
          _sum: { amount: true },
        }),
        this.prisma.withdrawal.aggregate({
          where: { providerId: profileId, status: 'processing' },
          _sum: { amount: true },
        }),
      ]);

    const totalReleased = releasedAgg._sum.providerNet || 0;
    const pendingRelease = heldAgg._sum.providerNet || 0;
    const totalWithdrawn = withdrawnPaidAgg._sum.amount || 0;
    const pendingWithdrawals = withdrawnProcessingAgg._sum.amount || 0;
    const availableBalance = Math.max(
      0,
      totalReleased - totalWithdrawn - pendingWithdrawals,
    );

    return {
      availableBalance,
      pendingRelease,
      totalEarned: totalReleased,
      totalWithdrawn,
      pendingWithdrawals,
      completedPaidServices: releasedAgg._count.id || 0,
    };
  }

  /**
   * Credita saldo no cartão/carteira virtual do utilizador (cria carteira virtual caso não exista)
   */
  async creditWalletBalance(
    userId: string,
    amount: number,
    cardId?: string,
    holderName?: string,
  ): Promise<Card> {
    return this.prisma.$transaction(async (tx) => {
      if (cardId) {
        const card = await tx.card.findFirst({
          where: { id: cardId, userId, isActive: true },
        });
        if (!card) {
          throw new NotFoundException('Cartão ou carteira virtual ativa não encontrada.');
        }
        return tx.card.update({
          where: { id: card.id },
          data: { balance: { increment: amount } },
        });
      }

      const defaultCard = await tx.card.findFirst({
        where: { userId, isActive: true },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      });

      if (defaultCard) {
        return tx.card.update({
          where: { id: defaultCard.id },
          data: { balance: { increment: amount } },
        });
      }

      const now = new Date();
      const lastFour = String(crypto.randomInt(1000, 10000));
      return tx.card.create({
        data: {
          userId,
          cardNumber: `5067 **** **** ${lastFour}`,
          lastFour,
          cardholderName: (holderName || 'UTILIZADOR AUTONOMOUS').toUpperCase(),
          expiryMonth: now.getMonth() + 1,
          expiryYear: now.getFullYear() + 4,
          brand: 'Multicaixa',
          cardType: 'virtual',
          balance: amount,
          currency: 'AOA',
          isDefault: true,
          isActive: true,
        },
      });
    });
  }

  async getRecentPaymentsForProfile(profileId: string, isProvider: boolean) {
    return this.prisma.payment.findMany({
      where: isProvider ? { providerId: profileId } : { clientId: profileId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        request: { select: { id: true, serviceName: true } },
      },
    });
  }

  async getRecentWithdrawalsForProvider(profileId: string) {
    return this.prisma.withdrawal.findMany({
      where: { providerId: profileId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async findUserAccountInfo(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        status: true,
        createdAt: true,
        profile: {
          select: {
            id: true,
            name: true,
            workArea: true,
            defaultBankName: true,
            defaultIban: true,
            defaultAccountHolder: true,
            defaultPayoutPhone: true,
            clientReputationScore: true,
            clientReputationTier: true,
          },
        },
      },
    });
  }

  async findRecipientUser(identifier: string) {
    const clean = identifier.trim();
    const byUser = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        status: 'ACTIVE',
        OR: [{ id: clean }, { email: clean.toLowerCase() }, { phone: clean }],
      },
      select: { id: true, name: true, email: true, phone: true },
    });
    if (byUser) return byUser;

    const byProfile = await this.prisma.profile.findUnique({
      where: { id: clean },
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, status: true, deletedAt: true } },
      },
    });
    if (byProfile?.user && !byProfile.user.deletedAt && byProfile.user.status === 'ACTIVE') {
      return byProfile.user;
    }
    return null;
  }

  /**
   * Transferência atómica entre carteiras internas (debita remetente, credita destinatário e regista extrato)
   */
  async executeInternalTransferAtomic(data: {
    senderUserId: string;
    recipientUserId: string;
    recipientName: string;
    amount: number;
    description?: string;
    senderCardId?: string;
    requestId?: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const senderCard = data.senderCardId
        ? await tx.card.findFirst({
            where: { id: data.senderCardId, userId: data.senderUserId, isActive: true },
          })
        : await tx.card.findFirst({
            where: { userId: data.senderUserId, isActive: true },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
          });

      if (!senderCard) {
        throw new BadRequestException(
          'Nenhuma carteira ou cartão ativo encontrado para realizar a transferência.',
        );
      }

      if (senderCard.blockedByAdmin) {
        throw new BadRequestException(
          'Este cartão virtual encontra-se bloqueado pela administração.',
        );
      }

      if (senderCard.perTransactionLimit && data.amount > senderCard.perTransactionLimit) {
        throw new BadRequestException(
          `Valor excede o limite por transação definido no cartão (${senderCard.perTransactionLimit} ${senderCard.currency}).`,
        );
      }

      if (senderCard.balance < data.amount) {
        throw new BadRequestException(
          `Saldo insuficiente para transferência (disponível: ${senderCard.balance} ${senderCard.currency}, necessário: ${data.amount} ${senderCard.currency}).`,
        );
      }

      let recipientCard = await tx.card.findFirst({
        where: { userId: data.recipientUserId, isActive: true },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      });

      if (!recipientCard) {
        const now = new Date();
        const lastFour = String(crypto.randomInt(1000, 10000));
        recipientCard = await tx.card.create({
          data: {
            userId: data.recipientUserId,
            cardNumber: `5067 **** **** ${lastFour}`,
            lastFour,
            cardholderName: data.recipientName.toUpperCase(),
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

      const updatedSenderCard = await tx.card.update({
        where: { id: senderCard.id },
        data: { balance: { decrement: data.amount } },
      });

      const updatedRecipientCard = await tx.card.update({
        where: { id: recipientCard.id },
        data: { balance: { increment: data.amount } },
      });

      const reference = `WTR-${Date.now()}-${crypto.randomInt(1000, 9999)}`;
      const transfer = await tx.walletTransfer.create({
        data: {
          senderUserId: data.senderUserId,
          recipientUserId: data.recipientUserId,
          senderCardId: senderCard.id,
          recipientCardId: recipientCard.id,
          amount: data.amount,
          currency: 'AOA',
          description: data.description?.trim() || 'Transferência interna entre carteiras',
          reference,
          requestId: data.requestId,
          status: 'completed',
        },
      });

      await tx.cardTransaction.createMany({
        data: [
          {
            cardId: senderCard.id,
            userId: data.senderUserId,
            type: 'transfer_out',
            direction: 'debit',
            amount: data.amount,
            balanceBefore: senderCard.balance,
            balanceAfter: updatedSenderCard.balance,
            currency: 'AOA',
            status: 'completed',
            reference,
            description: `Transferência para ${data.recipientName}`,
          },
          {
            cardId: recipientCard.id,
            userId: data.recipientUserId,
            type: 'transfer_in',
            direction: 'credit',
            amount: data.amount,
            balanceBefore: recipientCard.balance,
            balanceAfter: updatedRecipientCard.balance,
            currency: 'AOA',
            status: 'completed',
            reference,
            description: `Transferência recebida (${reference})`,
          },
        ],
      });

      return { transfer, newSenderBalance: updatedSenderCard.balance };
    });
  }

  async getRecentTransfersForUser(userId: string) {
    return this.prisma.walletTransfer.findMany({
      where: {
        OR: [{ senderUserId: userId }, { recipientUserId: userId }],
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        sender: { select: { id: true, name: true } },
        recipient: { select: { id: true, name: true } },
      },
    });
  }
}

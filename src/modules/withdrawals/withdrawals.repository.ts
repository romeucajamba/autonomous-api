import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { Prisma, Withdrawal } from '../../generated/prisma/client.js';

@Injectable()
export class WithdrawalsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findProfileByUserId(userId: string) {
    return this.prisma.profile.findUnique({ where: { userId } });
  }

  async findProfileById(id: string) {
    return this.prisma.profile.findUnique({ where: { id } });
  }

  async findById(id: string) {
    return this.prisma.withdrawal.findUnique({
      where: { id },
      include: {
        provider: {
          select: { id: true, name: true, userId: true, phone: true, workArea: true },
        },
      },
    });
  }

  async findMany(params: {
    skip: number;
    take: number;
    providerId?: string;
    status?: string;
  }) {
    const where: Prisma.WithdrawalWhereInput = {};
    if (params.providerId) where.providerId = params.providerId;
    if (params.status) where.status = params.status;

    const [items, total] = await Promise.all([
      this.prisma.withdrawal.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
        include: {
          provider: {
            select: { id: true, name: true, phone: true, workArea: true },
          },
        },
      }),
      this.prisma.withdrawal.count({ where }),
    ]);

    return { items, total };
  }

  /**
   * Consulta o consumo diário e mensal de saques do prestador
   */
  async getUsageForLimits(providerId: string) {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const activeStatuses = ['pending_approval', 'processing', 'paid'];

    const [dailyAgg, monthlyAgg] = await Promise.all([
      this.prisma.withdrawal.aggregate({
        where: {
          providerId,
          status: { in: activeStatuses },
          requestedAt: { gte: startOfDay },
        },
        _sum: { amount: true },
      }),
      this.prisma.withdrawal.aggregate({
        where: {
          providerId,
          status: { in: activeStatuses },
          requestedAt: { gte: startOfMonth },
        },
        _sum: { amount: true },
      }),
    ]);

    return {
      dailyUsed: dailyAgg._sum.amount || 0,
      monthlyUsed: monthlyAgg._sum.amount || 0,
    };
  }

  /**
   * Valida saldo disponível, limites diário/mensal e cria o pedido de saque de forma atómica
   * com aprovação automática ou manual consoante o valor
   */
  async createWithdrawalAtomic(data: {
    providerId: string;
    amount: number;
    currency: string;
    method: string;
    bankName?: string;
    iban?: string;
    accountHolderName?: string;
    phoneNumber?: string;
    dailyLimit?: number;
    monthlyLimit?: number;
    autoApproveMax?: number;
  }): Promise<Withdrawal> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      const activeStatuses = ['pending_approval', 'processing', 'paid'];

      const [releasedAgg, activeWithdrawalsAgg, dailyAgg, monthlyAgg] =
        await Promise.all([
          tx.payment.aggregate({
            where: {
              providerId: data.providerId,
              status: 'succeeded',
              escrowStatus: 'released',
            },
            _sum: { providerNet: true },
          }),
          tx.withdrawal.aggregate({
            where: {
              providerId: data.providerId,
              status: { in: activeStatuses },
            },
            _sum: { amount: true },
          }),
          tx.withdrawal.aggregate({
            where: {
              providerId: data.providerId,
              status: { in: activeStatuses },
              requestedAt: { gte: startOfDay },
            },
            _sum: { amount: true },
          }),
          tx.withdrawal.aggregate({
            where: {
              providerId: data.providerId,
              status: { in: activeStatuses },
              requestedAt: { gte: startOfMonth },
            },
            _sum: { amount: true },
          }),
        ]);

      const totalReleased = releasedAgg._sum.providerNet || 0;
      const totalUsed = activeWithdrawalsAgg._sum.amount || 0;
      const availableBalance = Math.max(0, totalReleased - totalUsed);

      if (data.amount > availableBalance) {
        throw new BadRequestException(
          `Saldo disponível insuficiente para saque (disponível: ${availableBalance} ${data.currency}, solicitado: ${data.amount} ${data.currency}).`,
        );
      }

      const dailyUsed = dailyAgg._sum.amount || 0;
      if (data.dailyLimit && dailyUsed + data.amount > data.dailyLimit) {
        const remaining = Math.max(0, data.dailyLimit - dailyUsed);
        throw new BadRequestException(
          `Limite diário de saque excedido (limite: ${data.dailyLimit} ${data.currency}, utilizado hoje: ${dailyUsed} ${data.currency}, disponível hoje: ${remaining} ${data.currency}).`,
        );
      }

      const monthlyUsed = monthlyAgg._sum.amount || 0;
      if (data.monthlyLimit && monthlyUsed + data.amount > data.monthlyLimit) {
        const remaining = Math.max(0, data.monthlyLimit - monthlyUsed);
        throw new BadRequestException(
          `Limite mensal de saque excedido (limite: ${data.monthlyLimit} ${data.currency}, utilizado no mês: ${monthlyUsed} ${data.currency}, disponível no mês: ${remaining} ${data.currency}).`,
        );
      }

      const isAutoApproved =
        data.autoApproveMax !== undefined && data.amount <= data.autoApproveMax;

      const estimatedArrival = isAutoApproved
        ? now
        : new Date(
            Date.now() + (data.method === 'bank' ? 48 : 24) * 60 * 60 * 1000,
          );

      return tx.withdrawal.create({
        data: {
          providerId: data.providerId,
          amount: data.amount,
          currency: data.currency,
          method: data.method,
          bankName: data.bankName,
          iban: data.iban,
          accountHolderName: data.accountHolderName,
          phoneNumber: data.phoneNumber,
          approvalMode: isAutoApproved ? 'auto' : 'manual',
          status: isAutoApproved ? 'paid' : 'pending_approval',
          approvedBy: isAutoApproved ? 'system_auto_approval' : null,
          approvedAt: isAutoApproved ? now : null,
          processedAt: isAutoApproved ? now : null,
          paidAt: isAutoApproved ? now : null,
          estimatedArrival,
        },
      });
    });
  }

  async updateStatus(
    id: string,
    status: string,
    paidAt?: Date | null,
    meta?: { approvedBy?: string; rejectionReason?: string },
  ): Promise<Withdrawal> {
    const now = new Date();
    return this.prisma.withdrawal.update({
      where: { id },
      data: {
        status,
        ...(paidAt !== undefined ? { paidAt } : {}),
        ...(status === 'paid'
          ? { approvedAt: now, processedAt: now, approvedBy: meta?.approvedBy }
          : {}),
        ...(status === 'rejected' || status === 'failed'
          ? { processedAt: now, rejectionReason: meta?.rejectionReason }
          : {}),
      },
    });
  }
}

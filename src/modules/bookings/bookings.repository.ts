import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { sanitizePrismaSearchTerm } from '../../common/utils/search-sanitizer.util.js';
import { Request, Profile, Prisma } from '../../generated/prisma/client.js';

export interface FindRequestsParams {
  skip: number;
  take: number;
  clientId?: string;
  providerId?: string;
  status?: string;
}

const CLIENT_PUBLIC_SELECT = {
  id: true,
  name: true,
  avatarUrl: true,
  phone: true,
  userId: true,
  clientReputationScore: true,
  clientCompletedCount: true,
  clientCancellationCount: true,
  clientCancellationRate: true,
  clientReputationTier: true,
} as const;

const PROVIDER_PUBLIC_SELECT = {
  id: true,
  name: true,
  avatarUrl: true,
  phone: true,
  workArea: true,
  userId: true,
  autoAcceptMessage: true,
  availability: true,
  maxConcurrentBookings: true,
} as const;

@Injectable()
export class BookingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Listar solicitações de serviço com paginação, filtros e reputação/histórico do cliente
   */
  async findMany(params: FindRequestsParams) {
    const where: Prisma.RequestWhereInput = {};

    if (params.clientId) {
      where.clientId = params.clientId;
    }

    if (params.providerId) {
      where.providerId = params.providerId;
    }

    if (params.status) {
      where.status = params.status;
    }

    const [items, total] = await Promise.all([
      this.prisma.request.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: [{ isUrgent: 'desc' }, { createdAt: 'desc' }],
        include: {
          client: { select: CLIENT_PUBLIC_SELECT },
          provider: {
            select: {
              id: true,
              name: true,
              avatarUrl: true,
              phone: true,
              workArea: true,
              userId: true,
            },
          },
        },
      }),
      this.prisma.request.count({ where }),
    ]);

    return { items, total };
  }

  /**
   * Buscar detalhes de uma solicitação específica pelo ID (inclui reputação do cliente)
   */
  async findById(id: string) {
    return this.prisma.request.findUnique({
      where: { id },
      include: {
        client: { select: CLIENT_PUBLIC_SELECT },
        provider: { select: PROVIDER_PUBLIC_SELECT },
        scheduleSlot: true,
      },
    });
  }

  /**
   * Criar nova solicitação de serviço
   */
  async create(data: Prisma.RequestCreateInput): Promise<Request> {
    return this.prisma.request.create({
      data,
    });
  }

  /**
   * Atualizar dados ou status de uma solicitação
   */
  async update(id: string, data: Prisma.RequestUpdateInput): Promise<Request> {
    return this.prisma.request.update({
      where: { id },
      data,
    });
  }

  /**
   * Buscar perfil pelo ID do perfil ou ID de utilizador (inclui status da conta)
   */
  async findProfileByIdOrUserId(
    idOrUserId: string,
  ): Promise<(Profile & { user?: { status: string } | null }) | null> {
    const byId = await this.prisma.profile.findUnique({
      where: { id: idOrUserId },
      include: { user: { select: { status: true } } },
    });
    if (byId) return byId;

    return this.prisma.profile.findFirst({
      where: { userId: idOrUserId },
      include: { user: { select: { status: true } } },
    });
  }

  /**
   * Buscar prestadores candidatos para auto-matching inteligente (e modo urgente/emergência)
   */
  async findCandidatesForAutoMatch(
    serviceQuery: string,
    options?: { categoryId?: string; isUrgent?: boolean },
  ) {
    const term = sanitizePrismaSearchTerm(serviceQuery, 80) || '';

    const where: Prisma.ProfileWhereInput = {
      role: 'professional',
      approvalStatus: 'approved',
      user: {
        status: 'ACTIVE',
      },
      OR: [
        { workArea: { contains: term, mode: 'insensitive' } },
        { workDescription: { contains: term, mode: 'insensitive' } },
        {
          catalogItems: {
            some: {
              name: { contains: term, mode: 'insensitive' },
            },
          },
        },
        {
          categories: {
            some: {
              category: {
                OR: [
                  { name: { contains: term, mode: 'insensitive' } },
                  { slug: { contains: term, mode: 'insensitive' } },
                ],
              },
            },
          },
        },
      ],
    };

    if (options?.categoryId) {
      where.categories = {
        some: {
          category: {
            OR: [{ id: options.categoryId }, { slug: options.categoryId }],
            isActive: true,
          },
        },
      };
    }

    return this.prisma.profile.findMany({
      where,
      include: {
        catalogItems: {
          where: {
            name: { contains: term, mode: 'insensitive' },
          },
          take: 3,
        },
        reviewsReceived: {
          where: { moderationStatus: { notIn: ['hidden', 'removed'] } },
          select: {
            rating: true,
            wouldRecommend: true,
          },
        },
        badges: {
          select: { code: true },
        },
        scheduleSlots: {
          where: {
            status: 'active',
            endAt: { gte: new Date() },
          },
          select: { startAt: true, endAt: true, slotType: true },
        },
        user: {
          select: {
            id: true,
            email: true,
            status: true,
          },
        },
      },
    });
  }

  // --- Agendamento & Bloqueio Automático de Horário ---

  async findOverlappingActiveSlots(
    providerId: string,
    startAt: Date,
    endAt: Date,
    excludeRequestId?: string,
  ) {
    return this.prisma.providerScheduleSlot.findMany({
      where: {
        providerId,
        status: 'active',
        startAt: { lt: endAt },
        endAt: { gt: startAt },
        ...(excludeRequestId
          ? { NOT: { requestId: excludeRequestId } }
          : {}),
      },
    });
  }

  async upsertBookingSlot(data: {
    providerId: string;
    requestId: string;
    startAt: Date;
    endAt: Date;
    note?: string;
  }) {
    return this.prisma.providerScheduleSlot.upsert({
      where: { requestId: data.requestId },
      update: {
        startAt: data.startAt,
        endAt: data.endAt,
        status: 'active',
        note: data.note,
      },
      create: {
        providerId: data.providerId,
        requestId: data.requestId,
        startAt: data.startAt,
        endAt: data.endAt,
        slotType: 'booking',
        status: 'active',
        note: data.note,
      },
    });
  }

  async releaseBookingSlotByRequestId(requestId: string) {
    return this.prisma.providerScheduleSlot.updateMany({
      where: { requestId, status: 'active' },
      data: { status: 'released' },
    });
  }

  // --- Algoritmo de Reputação do Cliente (Conclusões vs Cancelamentos) ---

  async recalculateClientReputation(clientProfileId: string) {
    const [completedCount, clientCancelledAll, clientCancelledAfterAccept] =
      await Promise.all([
        this.prisma.request.count({
          where: { clientId: clientProfileId, status: 'completed' },
        }),
        this.prisma.request.count({
          where: {
            clientId: clientProfileId,
            status: 'cancelled',
            cancelledBy: 'client',
          },
        }),
        this.prisma.request.count({
          where: {
            clientId: clientProfileId,
            status: 'cancelled',
            cancelledBy: 'client',
            acceptedAt: { not: null },
          },
        }),
      ]);

    const totalClosed = completedCount + clientCancelledAll;
    const cancellationRate =
      totalClosed > 0
        ? Number(((clientCancelledAll / totalClosed) * 100).toFixed(1))
        : 0;

    // Fórmula algorítmica da plataforma:
    // Base 5.0; cancelamentos antes de aceitação (-0.35), cancelamentos tardios após aceitação (-0.75);
    // Serviços concluídos e fechados sem cancelamento recuperam reputação (+0.20 cada, com teto 5.0)
    const normalCancellations = Math.max(
      0,
      clientCancelledAll - clientCancelledAfterAccept,
    );
    const penalty =
      normalCancellations * 0.35 + clientCancelledAfterAccept * 0.75;
    const recovery = completedCount * 0.2;
    const rawScore = 5.0 - penalty + Math.min(penalty * 0.75, recovery);
    const score = Number(Math.max(0, Math.min(5, rawScore)).toFixed(2));

    let tier = 'EXCELENTE';
    if (score < 2.5 || cancellationRate >= 50) {
      tier = 'RISCO';
    } else if (score < 3.5 || cancellationRate >= 30) {
      tier = 'REGULAR';
    } else if (score < 4.5 || cancellationRate >= 15) {
      tier = 'BOM';
    }

    await this.prisma.profile.update({
      where: { id: clientProfileId },
      data: {
        clientReputationScore: score,
        clientCompletedCount: completedCount,
        clientCancellationCount: clientCancelledAll,
        clientCancellationRate: cancellationRate,
        clientReputationTier: tier,
      },
    });

    return {
      score,
      completedCount,
      cancellationCount: clientCancelledAll,
      cancellationRate,
      tier,
    };
  }
}

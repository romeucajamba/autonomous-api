import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { Review, ClientReview, Prisma } from '../../generated/prisma/client.js';

@Injectable()
export class ReviewsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Buscar dados da solicitação para validação da avaliação
   */
  async findRequestForReview(requestId: string) {
    return this.prisma.request.findUnique({
      where: { id: requestId },
      include: {
        client: true,
        provider: true,
        review: true,
        clientReview: true,
      },
    });
  }

  /**
   * Buscar avaliação já existente pela solicitação
   */
  async findReviewByRequestId(requestId: string): Promise<Review | null> {
    return this.prisma.review.findUnique({
      where: { requestId },
    });
  }

  /**
   * Registar nova avaliação do cliente ao prestador e atualizar reviewedAt na solicitação
   */
  async createReview(data: Prisma.ReviewCreateInput, requestId?: string): Promise<Review> {
    return this.prisma.$transaction(async (tx) => {
      const review = await tx.review.create({
        data,
        include: {
          client: {
            select: { id: true, name: true, avatarUrl: true },
          },
          provider: {
            select: { id: true, name: true, workArea: true },
          },
        },
      });

      const targetRequestId = requestId || review.requestId;
      if (targetRequestId) {
        await tx.request.update({
          where: { id: targetRequestId },
          data: { reviewedAt: new Date() },
        });
      }

      return review;
    });
  }

  /**
   * Registar avaliação do prestador ao cliente e atualizar clientReviewedAt na solicitação
   */
  async createClientReview(
    data: Prisma.ClientReviewCreateInput,
    requestId: string,
  ): Promise<ClientReview> {
    return this.prisma.$transaction(async (tx) => {
      const review = await tx.clientReview.create({
        data,
        include: {
          client: {
            select: { id: true, name: true, avatarUrl: true },
          },
          provider: {
            select: { id: true, name: true, avatarUrl: true, workArea: true },
          },
        },
      });

      await tx.request.update({
        where: { id: requestId },
        data: { clientReviewedAt: new Date() },
      });

      return review;
    });
  }

  /**
   * Listar avaliações recebidas por um cliente (feitas pelos prestadores)
   */
  async findClientReviewsByClientId(clientId: string, skip: number, take: number) {
    const [reviews, total, aggregations] = await Promise.all([
      this.prisma.clientReview.findMany({
        where: { clientId },
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          provider: {
            select: { id: true, name: true, avatarUrl: true, workArea: true },
          },
        },
      }),
      this.prisma.clientReview.count({ where: { clientId } }),
      this.prisma.clientReview.aggregate({
        where: { clientId },
        _avg: { rating: true },
        _count: { id: true },
      }),
    ]);

    const averageRating = aggregations._avg.rating
      ? Number(aggregations._avg.rating.toFixed(1))
      : 5.0;

    return {
      reviews,
      total,
      reputation: {
        averageRating,
        totalReviews: aggregations._count.id,
      },
    };
  }

  /**
   * Listar avaliações públicas recebidas por um prestador (exclui ocultas/removidas pela moderação)
   */
  async findReviewsByProviderId(providerId: string, skip: number, take: number) {
    const where: Prisma.ReviewWhereInput = {
      providerId,
      moderationStatus: { notIn: ['hidden', 'removed'] },
    };

    const [reviews, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          client: {
            select: { id: true, name: true, avatarUrl: true },
          },
        },
      }),
      this.prisma.review.count({ where }),
    ]);

    return { reviews, total };
  }

  /**
   * Calcular reputação agregada do prestador (Média de 0 a 5 estrelas e taxa de recomendação)
   */
  async calculateProviderReputation(providerId: string) {
    const visibleWhere: Prisma.ReviewWhereInput = {
      providerId,
      moderationStatus: { notIn: ['hidden', 'removed'] },
    };

    const aggregations = await this.prisma.review.aggregate({
      where: visibleWhere,
      _avg: { rating: true },
      _count: { id: true },
    });

    const recommendedCount = await this.prisma.review.count({
      where: {
        ...visibleWhere,
        wouldRecommend: true,
      },
    });

    const totalReviews = aggregations._count.id;
    const averageRating = aggregations._avg.rating
      ? Number(aggregations._avg.rating.toFixed(1))
      : 5.0; // Padrão 5.0 inicial para novos prestadores
    const recommendationRate =
      totalReviews > 0
        ? Math.round((recommendedCount / totalReviews) * 100)
        : 100;

    return {
      averageRating,
      totalReviews,
      recommendationRate,
    };
  }

  /**
   * Listar avaliações dadas pelo cliente ou recebidas pelo prestador
   */
  async findReviewsForUser(profileId: string, isProvider: boolean) {
    const where: Prisma.ReviewWhereInput = isProvider
      ? { providerId: profileId }
      : { clientId: profileId };

    return this.prisma.review.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        client: {
          select: { id: true, name: true, avatarUrl: true },
        },
        provider: {
          select: { id: true, name: true, avatarUrl: true, workArea: true },
        },
        request: {
          select: { id: true, serviceName: true, completedAt: true },
        },
      },
    });
  }

  /**
   * Listar todas as avaliações para moderação do Administrador (com filtro de denúncias)
   */
  async findAllReviewsForAdmin(
    skip: number,
    take: number,
    filters?: { onlyReported?: boolean; moderationStatus?: string },
  ) {
    const where: Prisma.ReviewWhereInput = {};
    if (filters?.onlyReported) {
      where.isReported = true;
    }
    if (filters?.moderationStatus) {
      where.moderationStatus = filters.moderationStatus;
    }

    const [reviews, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        skip,
        take,
        orderBy: [{ isReported: 'desc' }, { createdAt: 'desc' }],
        include: {
          client: {
            select: { id: true, name: true, userId: true },
          },
          provider: {
            select: { id: true, name: true, userId: true, workArea: true },
          },
          request: {
            select: { id: true, serviceName: true, status: true },
          },
        },
      }),
      this.prisma.review.count({ where }),
    ]);

    return { reviews, total };
  }

  async findReviewById(id: string) {
    return this.prisma.review.findUnique({
      where: { id },
      include: {
        client: { select: { id: true, name: true, userId: true } },
        provider: { select: { id: true, name: true, userId: true } },
      },
    });
  }

  async reportReview(
    id: string,
    data: { reason: string; reportedBy: string },
  ): Promise<Review> {
    return this.prisma.review.update({
      where: { id },
      data: {
        isReported: true,
        reportReason: data.reason,
        reportedBy: data.reportedBy,
        reportedAt: new Date(),
        moderationStatus: 'pending_review',
      },
    });
  }

  async moderateReview(
    id: string,
    data: {
      decision: 'approved' | 'hidden' | 'removed';
      moderatedBy: string;
      note?: string;
    },
  ): Promise<Review> {
    return this.prisma.review.update({
      where: { id },
      data: {
        moderationStatus: data.decision,
        isReported: data.decision !== 'approved',
        moderatedBy: data.moderatedBy,
        moderatedAt: new Date(),
        moderationNote: data.note,
      },
    });
  }

  async findClientAlgorithmicReputation(clientId: string) {
    const profile = await this.prisma.profile.findFirst({
      where: { OR: [{ id: clientId }, { userId: clientId }] },
      select: {
        id: true,
        name: true,
        clientReputationScore: true,
        clientCompletedCount: true,
        clientCancellationCount: true,
        clientCancellationRate: true,
        clientReputationTier: true,
      },
    });
    return profile;
  }
}

import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';

export interface ProviderStatistics {
  providerId: string;
  totalRequests: number;
  pendingRequests: number;
  acceptedRequests: number;
  completedServices: number;
  rejectedRequests: number;
  cancelledRequests: number;
  acceptanceRate: number;
  completionRate: number;
  averageResponseTimeMinutes: number | null;
  averageRating: number;
  totalReviews: number;
  recommendationRate: number;
  favoritesCount: number;
}

export interface BadgeDefinition {
  code: string;
  label: string;
  description: string;
}

export const BADGE_CATALOG: Record<string, BadgeDefinition> = {
  VERIFIED: {
    code: 'VERIFIED',
    label: 'Verificado',
    description: 'Prestador aprovado e validado pela plataforma Autonomous.',
  },
  IDENTITY_VERIFIED: {
    code: 'IDENTITY_VERIFIED',
    label: 'Identidade Confirmada',
    description: 'Documento de identificação validado com sucesso.',
  },
  BACKGROUND_CHECKED: {
    code: 'BACKGROUND_CHECKED',
    label: 'Antecedentes Verificados',
    description: 'Verificação de antecedentes/registo criminal concluída com aprovação.',
  },
  TOP_PROVIDER: {
    code: 'TOP_PROVIDER',
    label: 'Top Prestador',
    description: 'Média >= 4.7 estrelas, >= 10 serviços concluídos e taxa de aceitação >= 85%.',
  },
  FAST_RESPONDER: {
    code: 'FAST_RESPONDER',
    label: 'Resposta Rápida',
    description: 'Tempo médio de resposta às solicitações igual ou inferior a 15 minutos.',
  },
  EXPERIENCED: {
    code: 'EXPERIENCED',
    label: 'Profissional Experiente',
    description: 'Mais de 3 anos de experiência comprovada na área de atuação.',
  },
  HIGHLY_RECOMMENDED: {
    code: 'HIGHLY_RECOMMENDED',
    label: 'Altamente Recomendado',
    description: 'Mais de 90% dos clientes recomendam este prestador.',
  },
  TRUSTED_FAVORITE: {
    code: 'TRUSTED_FAVORITE',
    label: 'Favorito dos Clientes',
    description: 'Marcado como prestador favorito por 3 ou mais clientes.',
  },
};

@Injectable()
export class ProviderMetricsService {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveProviderProfile(idOrUserId: string) {
    const byId = await this.prisma.profile.findFirst({
      where: { id: idOrUserId, role: 'professional' },
    });
    if (byId) return byId;

    const byUser = await this.prisma.profile.findFirst({
      where: { userId: idOrUserId, role: 'professional' },
    });
    if (!byUser) {
      throw new NotFoundException('Perfil de prestador não encontrado.');
    }
    return byUser;
  }

  /**
   * Calcula estatísticas operacionais e de reputação do prestador em tempo real
   */
  async getProviderStats(idOrUserId: string): Promise<ProviderStatistics> {
    const profile = await this.resolveProviderProfile(idOrUserId);
    const providerId = profile.id;

    const [requests, reviews, favoritesCount] = await Promise.all([
      this.prisma.request.findMany({
        where: { providerId },
        select: {
          status: true,
          createdAt: true,
          acceptedAt: true,
          rejectedAt: true,
        },
      }),
      this.prisma.review.findMany({
        where: { providerId },
        select: { rating: true, wouldRecommend: true },
      }),
      (this.prisma as any).favoriteProvider
        ? (this.prisma as any).favoriteProvider.count({ where: { providerId } })
        : Promise.resolve(0),
    ]);

    const totalRequests = requests.length;
    const pendingRequests = requests.filter((r) => r.status === 'pending').length;
    const acceptedRequests = requests.filter((r) => r.status === 'accepted').length;
    const completedServices = requests.filter((r) => r.status === 'completed').length;
    const rejectedRequests = requests.filter((r) => r.status === 'rejected').length;
    const cancelledRequests = requests.filter((r) => r.status === 'cancelled').length;

    const totalAcceptedOrCompleted = acceptedRequests + completedServices;
    const totalDecided = totalAcceptedOrCompleted + rejectedRequests;
    const acceptanceRate =
      totalDecided > 0
        ? Number(((totalAcceptedOrCompleted / totalDecided) * 100).toFixed(1))
        : 100;

    const completionDenominator = completedServices + acceptedRequests + cancelledRequests;
    const completionRate =
      completionDenominator > 0
        ? Number(((completedServices / completionDenominator) * 100).toFixed(1))
        : 100;

    // Tempo médio de resposta (em minutos) entre criação do pedido e aceitação/rejeição
    const responseDurationsMs: number[] = [];
    for (const r of requests) {
      const respondedAt = r.acceptedAt || r.rejectedAt;
      if (respondedAt) {
        const diffMs = respondedAt.getTime() - r.createdAt.getTime();
        if (diffMs >= 0) {
          responseDurationsMs.push(diffMs);
        }
      }
    }

    const averageResponseTimeMinutes =
      responseDurationsMs.length > 0
        ? Number(
            (
              responseDurationsMs.reduce((sum, ms) => sum + ms, 0) /
              responseDurationsMs.length /
              60_000
            ).toFixed(1),
          )
        : null;

    const totalReviews = reviews.length;
    const averageRating =
      totalReviews > 0
        ? Number(
            (
              reviews.reduce((sum, r) => sum + r.rating, 0) / totalReviews
            ).toFixed(1),
          )
        : 5.0;

    const recommendedCount = reviews.filter((r) => r.wouldRecommend === true).length;
    const recommendationRate =
      totalReviews > 0
        ? Number(((recommendedCount / totalReviews) * 100).toFixed(1))
        : 100;

    return {
      providerId,
      totalRequests,
      pendingRequests,
      acceptedRequests,
      completedServices,
      rejectedRequests,
      cancelledRequests,
      acceptanceRate,
      completionRate,
      averageResponseTimeMinutes,
      averageRating,
      totalReviews,
      recommendationRate,
      favoritesCount: Number(favoritesCount) || 0,
    };
  }

  /**
   * Avalia critérios, sincroniza selos/badges na tabela ProviderBadge e devolve os badges ativos
   */
  async recalculateAndSyncBadges(idOrUserId: string) {
    const profile = await this.resolveProviderProfile(idOrUserId);
    const providerId = profile.id;

    const [stats, verifications] = await Promise.all([
      this.getProviderStats(providerId),
      (this.prisma as any).providerVerification
        ? (this.prisma as any).providerVerification.findMany({
            where: { providerId, status: 'verified' },
            select: { verificationType: true },
          })
        : Promise.resolve([]),
    ]);

    const verifiedTypes = new Set(
      (verifications as Array<{ verificationType: string }>).map(
        (v) => v.verificationType,
      ),
    );

    const earnedCodes: string[] = [];

    if (profile.approvalStatus === 'approved') {
      earnedCodes.push('VERIFIED');
    }
    if (verifiedTypes.has('identity_document')) {
      earnedCodes.push('IDENTITY_VERIFIED');
    }
    if (verifiedTypes.has('criminal_record')) {
      earnedCodes.push('BACKGROUND_CHECKED');
    }
    if (
      stats.completedServices >= 10 &&
      stats.averageRating >= 4.7 &&
      stats.acceptanceRate >= 85
    ) {
      earnedCodes.push('TOP_PROVIDER');
    }
    if (
      stats.averageResponseTimeMinutes !== null &&
      stats.averageResponseTimeMinutes <= 15 &&
      stats.acceptedRequests + stats.completedServices + stats.rejectedRequests >= 3
    ) {
      earnedCodes.push('FAST_RESPONDER');
    }
    if (profile.experienceTime === '3plus') {
      earnedCodes.push('EXPERIENCED');
    }
    if (stats.totalReviews >= 5 && stats.recommendationRate >= 90) {
      earnedCodes.push('HIGHLY_RECOMMENDED');
    }
    if (stats.favoritesCount >= 3) {
      earnedCodes.push('TRUSTED_FAVORITE');
    }

    const badgeModel = (this.prisma as any).providerBadge;
    if (badgeModel) {
      await this.prisma.$transaction(async (tx) => {
        const txBadge = (tx as any).providerBadge;
        await txBadge.deleteMany({
          where: {
            providerId,
            code: { notIn: earnedCodes.length > 0 ? earnedCodes : ['__NONE__'] },
          },
        });

        for (const code of earnedCodes) {
          const def = BADGE_CATALOG[code];
          if (!def) continue;
          await txBadge.upsert({
            where: { providerId_code: { providerId, code } },
            update: { label: def.label, description: def.description },
            create: {
              providerId,
              code: def.code,
              label: def.label,
              description: def.description,
            },
          });
        }
      });

      const persisted = await badgeModel.findMany({
        where: { providerId },
        orderBy: { awardedAt: 'asc' },
      });

      return {
        providerId,
        total: persisted.length,
        badges: persisted,
        stats,
      };
    }

    const computed = earnedCodes
      .map((code) => BADGE_CATALOG[code])
      .filter(Boolean);
    return {
      providerId,
      total: computed.length,
      badges: computed,
      stats,
    };
  }
}

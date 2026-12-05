import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';

@Injectable()
export class FavoritesRepository {
  constructor(private readonly prisma: PrismaService) {}

  private get favoriteModel() {
    return (this.prisma as any).favoriteProvider;
  }

  async findProfileByUserId(userId: string) {
    return this.prisma.profile.findUnique({ where: { userId } });
  }

  async findProviderByIdOrUserId(providerId: string) {
    const byId = await this.prisma.profile.findFirst({
      where: {
        id: providerId,
        role: 'professional',
        approvalStatus: 'approved',
        user: { status: 'ACTIVE' },
      },
    });
    if (byId) return byId;

    return this.prisma.profile.findFirst({
      where: {
        userId: providerId,
        role: 'professional',
        approvalStatus: 'approved',
        user: { status: 'ACTIVE' },
      },
    });
  }

  /**
   * Recolhe interações do cliente (solicitações, salas/mensagens de chat e avaliações)
   * para alimentar o algoritmo de identificação automática de prestadores favoritos.
   */
  async getClientInteractionSignals(clientProfileId: string) {
    const [requests, chatRooms, reviews] = await Promise.all([
      this.prisma.request.findMany({
        where: { clientId: clientProfileId },
        select: {
          providerId: true,
          status: true,
          createdAt: true,
          provider: {
            select: {
              id: true,
              role: true,
              approvalStatus: true,
              user: { select: { status: true } },
            },
          },
        },
      }),
      this.prisma.chatRoom.findMany({
        where: { clientId: clientProfileId },
        select: {
          providerId: true,
          updatedAt: true,
          _count: { select: { messages: true } },
        },
      }),
      this.prisma.review.findMany({
        where: { clientId: clientProfileId },
        orderBy: { createdAt: 'desc' },
        select: {
          providerId: true,
          rating: true,
          wouldRecommend: true,
          inappropriateBehavior: true,
          createdAt: true,
        },
      }),
    ]);

    return { requests, chatRooms, reviews };
  }

  async findExistingFavorites(clientProfileId: string) {
    return this.favoriteModel.findMany({
      where: { clientId: clientProfileId },
      orderBy: [{ isAutoDetected: 'asc' }, { contactCount: 'desc' }, { updatedAt: 'desc' }],
      include: {
        provider: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            workArea: true,
            bio: true,
            phone: true,
            reviewsReceived: { select: { rating: true } },
          },
        },
      },
    });
  }

  async upsertFavorite(params: {
    clientId: string;
    providerId: string;
    isAutoDetected: boolean;
    contactCount: number;
    lastContactAt: Date | null;
  }) {
    const existing = await this.favoriteModel.findUnique({
      where: {
        clientId_providerId: {
          clientId: params.clientId,
          providerId: params.providerId,
        },
      },
    });

    if (existing) {
      // Preserva favoritos marcados manualmente (não sobrescreve isAutoDetected: false com true)
      return this.favoriteModel.update({
        where: { id: existing.id },
        data: {
          contactCount: params.contactCount,
          lastContactAt: params.lastContactAt,
          ...(params.isAutoDetected === false ? { isAutoDetected: false } : {}),
        },
      });
    }

    return this.favoriteModel.create({
      data: {
        clientId: params.clientId,
        providerId: params.providerId,
        isAutoDetected: params.isAutoDetected,
        contactCount: params.contactCount,
        lastContactAt: params.lastContactAt,
      },
    });
  }

  async removeFavorite(clientProfileId: string, providerProfileId: string): Promise<boolean> {
    const existing = await this.favoriteModel.findUnique({
      where: {
        clientId_providerId: {
          clientId: clientProfileId,
          providerId: providerProfileId,
        },
      },
    });
    if (!existing) return false;
    await this.favoriteModel.delete({ where: { id: existing.id } });
    return true;
  }
}

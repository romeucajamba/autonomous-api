import {
  Injectable,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { FavoritesRepository } from './favorites.repository.js';
import { AuditService } from '../audit/audit.service.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

export interface ProviderContactScore {
  providerId: string;
  requestsCount: number;
  completedRequestsCount: number;
  chatRoomsCount: number;
  messagesCount: number;
  positiveReviewsCount: number;
  interactionScore: number;
  contactCount: number;
  lastContactAt: Date | null;
  excludedByNegativeReview: boolean;
  qualifiesAsAutoFavorite: boolean;
}

@Injectable()
export class FavoritesService {
  private readonly logger = new Logger(FavoritesService.name);
  private static readonly AUTO_FAVORITE_MIN_REQUESTS = 2;
  private static readonly AUTO_FAVORITE_MIN_SCORE = 6;

  constructor(
    private readonly repository: FavoritesRepository,
    private readonly auditService: AuditService,
  ) {}

  private async resolveClientProfileId(user: JwtPayload): Promise<string> {
    if (user.profileId) return user.profileId;
    const profile = await this.repository.findProfileByUserId(user.sub);
    if (!profile) {
      throw new NotFoundException('Perfil de cliente não encontrado.');
    }
    return profile.id;
  }

  /**
   * Algoritmo que analisa todos os contactos do cliente (pedidos, serviços concluídos,
   * conversas/mensagens no chat e avaliações) e marca automaticamente como favoritos
   * os prestadores mais contactados com histórico positivo.
   */
  async syncFrequentContactFavorites(
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<{
    analyzedProviders: number;
    autoFavoritedCount: number;
    ranking: ProviderContactScore[];
  }> {
    const clientProfileId = await this.resolveClientProfileId(currentUser);
    const { requests, chatRooms, reviews } =
      await this.repository.getClientInteractionSignals(clientProfileId);

    const statsMap = new Map<
      string,
      {
        providerId: string;
        eligible: boolean;
        requestsCount: number;
        completedRequestsCount: number;
        chatRoomsCount: number;
        messagesCount: number;
        positiveReviewsCount: number;
        recommendBonus: number;
        excludedByNegativeReview: boolean;
        lastContactAt: Date | null;
      }
    >();

    const ensureEntry = (providerId: string) => {
      let entry = statsMap.get(providerId);
      if (!entry) {
        entry = {
          providerId,
          eligible: true,
          requestsCount: 0,
          completedRequestsCount: 0,
          chatRoomsCount: 0,
          messagesCount: 0,
          positiveReviewsCount: 0,
          recommendBonus: 0,
          excludedByNegativeReview: false,
          lastContactAt: null,
        };
        statsMap.set(providerId, entry);
      }
      return entry;
    };

    const bumpLastContact = (entry: { lastContactAt: Date | null }, dt: Date) => {
      if (!entry.lastContactAt || dt > entry.lastContactAt) {
        entry.lastContactAt = dt;
      }
    };

    for (const req of requests) {
      const entry = ensureEntry(req.providerId);
      if (
        req.provider &&
        (req.provider.approvalStatus !== 'approved' ||
          req.provider.user?.status !== 'ACTIVE')
      ) {
        entry.eligible = false;
      }
      entry.requestsCount += 1;
      if (req.status === 'completed') {
        entry.completedRequestsCount += 1;
      }
      bumpLastContact(entry, req.createdAt);
    }

    for (const room of chatRooms) {
      const entry = ensureEntry(room.providerId);
      entry.chatRoomsCount += 1;
      entry.messagesCount += room._count?.messages || 0;
      bumpLastContact(entry, room.updatedAt);
    }

    for (const rev of reviews) {
      const entry = ensureEntry(rev.providerId);
      if (rev.inappropriateBehavior || rev.rating <= 2) {
        entry.excludedByNegativeReview = true;
      } else if (rev.rating >= 4) {
        entry.positiveReviewsCount += 1;
        if (rev.wouldRecommend) {
          entry.recommendBonus += 2;
        }
      }
    }

    const ranking: ProviderContactScore[] = [];
    let autoFavoritedCount = 0;

    for (const entry of statsMap.values()) {
      const messageScore = Math.min(5, Math.floor(entry.messagesCount / 4));
      const interactionScore =
        entry.requestsCount * 3 +
        entry.completedRequestsCount * 2 +
        entry.chatRoomsCount * 1 +
        messageScore +
        entry.positiveReviewsCount * 3 +
        entry.recommendBonus;

      const contactCount = entry.requestsCount + entry.chatRoomsCount;

      const qualifiesAsAutoFavorite =
        entry.eligible &&
        !entry.excludedByNegativeReview &&
        (entry.requestsCount >= FavoritesService.AUTO_FAVORITE_MIN_REQUESTS ||
          interactionScore >= FavoritesService.AUTO_FAVORITE_MIN_SCORE);

      ranking.push({
        providerId: entry.providerId,
        requestsCount: entry.requestsCount,
        completedRequestsCount: entry.completedRequestsCount,
        chatRoomsCount: entry.chatRoomsCount,
        messagesCount: entry.messagesCount,
        positiveReviewsCount: entry.positiveReviewsCount,
        interactionScore,
        contactCount,
        lastContactAt: entry.lastContactAt,
        excludedByNegativeReview: entry.excludedByNegativeReview,
        qualifiesAsAutoFavorite,
      });

      if (qualifiesAsAutoFavorite) {
        await this.repository.upsertFavorite({
          clientId: clientProfileId,
          providerId: entry.providerId,
          isAutoDetected: true,
          contactCount,
          lastContactAt: entry.lastContactAt,
        });
        autoFavoritedCount += 1;
      }
    }

    ranking.sort((a, b) => b.interactionScore - a.interactionScore);

    if (autoFavoritedCount > 0) {
      this.logger.log(
        `[AUTO_FAVORITES_SYNC] Cliente ${clientProfileId}: ${autoFavoritedCount} prestador(es) validado(s) e marcado(s) como favorito(s).`,
      );
      await this.auditService.log({
        userId: currentUser.sub,
        action: 'FAVORITE_PROVIDERS_AUTO_SYNCED',
        entity: 'FavoriteProvider',
        details: { clientProfileId, autoFavoritedCount, analyzed: ranking.length },
        ipAddress,
      });
    }

    return {
      analyzedProviders: ranking.length,
      autoFavoritedCount,
      ranking,
    };
  }

  /**
   * Lista prestadores favoritos do cliente (executa sincronização automática de contactos frequentes antes de devolver)
   */
  async listFavorites(currentUser: JwtPayload) {
    const clientProfileId = await this.resolveClientProfileId(currentUser);
    await this.syncFrequentContactFavorites(currentUser);

    const favorites = await this.repository.findExistingFavorites(clientProfileId);

    const formatted = favorites.map((fav: any) => {
      const reviews = fav.provider?.reviewsReceived || [];
      const averageRating =
        reviews.length > 0
          ? Number(
              (
                reviews.reduce((s: number, r: { rating: number }) => s + r.rating, 0) /
                reviews.length
              ).toFixed(1),
            )
          : 5.0;

      return {
        id: fav.id,
        providerId: fav.providerId,
        isAutoDetected: fav.isAutoDetected,
        contactCount: fav.contactCount,
        lastContactAt: fav.lastContactAt,
        createdAt: fav.createdAt,
        provider: {
          id: fav.provider?.id,
          name: fav.provider?.name,
          avatarUrl: fav.provider?.avatarUrl,
          workArea: fav.provider?.workArea,
          bio: fav.provider?.bio,
          phone: fav.provider?.phone,
          averageRating,
          totalReviews: reviews.length,
        },
      };
    });

    return {
      total: formatted.length,
      data: formatted,
    };
  }

  async addManualFavorite(
    providerId: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const clientProfileId = await this.resolveClientProfileId(currentUser);
    const provider = await this.repository.findProviderByIdOrUserId(providerId);
    if (!provider) {
      throw new NotFoundException('Prestador de serviços aprovado não encontrado.');
    }

    const favorite = await this.repository.upsertFavorite({
      clientId: clientProfileId,
      providerId: provider.id,
      isAutoDetected: false,
      contactCount: 1,
      lastContactAt: new Date(),
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'FAVORITE_PROVIDER_ADDED',
      entity: 'FavoriteProvider',
      entityId: favorite.id,
      details: { providerId: provider.id },
      ipAddress,
    });

    return {
      message: 'Prestador adicionado aos favoritos com sucesso.',
      favorite,
    };
  }

  async removeFavorite(
    providerId: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const clientProfileId = await this.resolveClientProfileId(currentUser);
    const removed = await this.repository.removeFavorite(clientProfileId, providerId);
    if (!removed) {
      throw new NotFoundException('Prestador não encontrado na sua lista de favoritos.');
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'FAVORITE_PROVIDER_REMOVED',
      entity: 'FavoriteProvider',
      details: { providerId },
      ipAddress,
    });

    return {
      message: 'Prestador removido dos favoritos com sucesso.',
    };
  }
}

import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { ReviewsRepository } from './reviews.repository.js';
import { AuditService } from '../audit/audit.service.js';
import { CreateReviewDto } from './dto/create-review.dto.js';
import { CreateClientReviewDto } from './dto/create-client-review.dto.js';
import { QueryReviewsDto } from './dto/query-reviews.dto.js';
import {
  ReportReviewDto,
  ModerateReviewDto,
} from './dto/moderate-review.dto.js';
import { Role } from '../../generated/prisma/client.js';
import { JwtPayload } from '../../common/types/jwt-payload.type.js';

@Injectable()
export class ReviewsService {
  private readonly logger = new Logger(ReviewsService.name);

  constructor(
    private readonly repository: ReviewsRepository,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Avaliar prestador de serviços (0 a 5 estrelas estilo Yango) após a conclusão do serviço
   */
  async createReview(
    dto: CreateReviewDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const request = await this.repository.findRequestForReview(dto.requestId);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    // 1. Validação de participante: Apenas o cliente contratante pode submeter a avaliação
    const isClient =
      request.client.userId === currentUser.sub ||
      request.clientId === currentUser.profileId;

    if (!isClient && currentUser.role !== Role.ADMIN) {
      throw new ForbiddenException(
        'Acesso negado: apenas o cliente solicitante pode avaliar o serviço prestado.',
      );
    }

    // 2. Validação de estado: Só pode avaliar se o serviço estiver concluído
    if (request.status !== 'completed') {
      throw new BadRequestException(
        `Apenas serviços com status "completed" (concluídos) podem receber avaliação (estado atual: ${request.status}).`,
      );
    }

    // 3. Validação de unicidade: Apenas uma avaliação por serviço
    if (request.review) {
      throw new ConflictException(
        'Esta solicitação de serviço já foi avaliada anteriormente.',
      );
    }

    const review = await this.repository.createReview({
      request: { connect: { id: request.id } },
      client: { connect: { id: request.clientId } },
      clientAvatarUrl: request.clientAvatarUrl,
      provider: { connect: { id: request.providerId } },
      rating: dto.rating,
      comment: dto.comment?.trim(),
      wellExecuted: dto.wellExecuted !== undefined ? dto.wellExecuted : true,
      wouldRecommend: dto.wouldRecommend !== undefined ? dto.wouldRecommend : true,
      inappropriateBehavior: dto.inappropriateBehavior || false,
    });

    const reputation = await this.repository.calculateProviderReputation(
      request.providerId,
    );

    this.logger.log(
      `[REVIEW_SUBMITTED] Cliente "${request.clientName}" avaliou o Prestador "${request.providerName}" com ${dto.rating}/5 estrelas | Média atual: ${reputation.averageRating}/5 (${reputation.totalReviews} avaliações) | IP: ${ipAddress || 'unknown'}`,
    );

    if (dto.inappropriateBehavior) {
      this.logger.warn(
        `[SECURITY_ALERT] Comportamento impróprio sinalizado na avaliação ${review.id} referente ao prestador ${request.providerId} pelo cliente ${request.clientId}`,
      );
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REVIEW_SUBMITTED',
      entity: 'Review',
      entityId: review.id,
      details: {
        requestId: request.id,
        providerId: request.providerId,
        rating: dto.rating,
        inappropriateBehavior: dto.inappropriateBehavior || false,
        newAverageRating: reputation.averageRating,
      },
      ipAddress,
    });

    return {
      message: 'Avaliação submetida com sucesso.',
      review,
      providerReputation: reputation,
    };
  }

  /**
   * Obter avaliações e métricas de reputação de um prestador
   */
  async getProviderReviews(providerId: string, query: QueryReviewsDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const [reputation, { reviews, total }] = await Promise.all([
      this.repository.calculateProviderReputation(providerId),
      this.repository.findReviewsByProviderId(providerId, skip, limit),
    ]);

    return {
      providerId,
      reputation,
      data: reviews,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Listar avaliações associadas ao utilizador logado
   */
  async getMyReviews(currentUser: JwtPayload) {
    const isProvider = currentUser.role === Role.PROVIDER;
    const profileId = currentUser.profileId || currentUser.sub;

    const reviews = await this.repository.findReviewsForUser(
      profileId,
      isProvider,
    );

    let reputation = null;
    if (isProvider) {
      reputation = await this.repository.calculateProviderReputation(profileId);
    }

    return {
      reputation,
      data: reviews,
    };
  }

  /**
   * Avaliação bidirecional: Prestador avalia o Cliente após conclusão do serviço
   */
  async createClientReview(
    dto: CreateClientReviewDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const request = await this.repository.findRequestForReview(dto.requestId);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    const isProvider =
      request.provider.userId === currentUser.sub ||
      request.providerId === currentUser.profileId;

    if (!isProvider && currentUser.role !== Role.ADMIN) {
      throw new ForbiddenException(
        'Acesso negado: apenas o prestador que executou o serviço pode avaliar o cliente.',
      );
    }

    if (request.status !== 'completed') {
      throw new BadRequestException(
        `Apenas serviços concluídos podem receber avaliação do cliente (estado atual: ${request.status}).`,
      );
    }

    if (request.clientReview) {
      throw new ConflictException(
        'O cliente desta solicitação já foi avaliado anteriormente.',
      );
    }

    const clientReview = await this.repository.createClientReview(
      {
        request: { connect: { id: request.id } },
        provider: { connect: { id: request.providerId } },
        client: { connect: { id: request.clientId } },
        providerAvatarUrl: request.providerAvatarUrl,
        rating: dto.rating,
        comment: dto.comment?.trim(),
        polite: dto.polite !== undefined ? dto.polite : true,
        changedScope: dto.changedScope || false,
      },
      request.id,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'CLIENT_REVIEW_SUBMITTED',
      entity: 'ClientReview',
      entityId: clientReview.id,
      details: {
        requestId: request.id,
        clientId: request.clientId,
        rating: dto.rating,
      },
      ipAddress,
    });

    return {
      message: 'Avaliação do cliente registada com sucesso.',
      review: clientReview,
    };
  }

  /**
   * Consultar avaliações recebidas por um cliente + reputação algorítmica da plataforma
   */
  async getClientReviews(clientId: string, query: QueryReviewsDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const [{ reviews, total, reputation }, algorithmic] = await Promise.all([
      this.repository.findClientReviewsByClientId(clientId, skip, limit),
      this.repository.findClientAlgorithmicReputation
        ? this.repository.findClientAlgorithmicReputation(clientId)
        : Promise.resolve(null),
    ]);

    return {
      clientId,
      reputation,
      algorithmicReputation: algorithmic
        ? {
            score: algorithmic.clientReputationScore,
            tier: algorithmic.clientReputationTier,
            completedServices: algorithmic.clientCompletedCount,
            cancellationCount: algorithmic.clientCancellationCount,
            cancellationRate: algorithmic.clientCancellationRate,
          }
        : null,
      data: reviews,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Consultar reputação algorítmica detalhada de um cliente (visível a prestadores e admin)
   */
  async getClientAlgorithmicReputation(clientId: string) {
    const profile = await this.repository.findClientAlgorithmicReputation(clientId);
    if (!profile) {
      throw new NotFoundException('Perfil de cliente não encontrado.');
    }

    const { reputation: providerFeedback } =
      await this.repository.findClientReviewsByClientId(profile.id, 0, 1);

    return {
      clientId: profile.id,
      clientName: profile.name,
      algorithmicReputation: {
        score: profile.clientReputationScore,
        tier: profile.clientReputationTier,
        completedServices: profile.clientCompletedCount,
        cancellationCount: profile.clientCancellationCount,
        cancellationRate: profile.clientCancellationRate,
        highCancellationWarning:
          profile.clientCancellationCount >= 3 ||
          profile.clientCancellationRate >= 30,
      },
      providerReviewsSummary: providerFeedback,
    };
  }

  /**
   * Denunciar avaliação abusiva ou falsa para moderação
   */
  async reportReview(
    reviewId: string,
    dto: ReportReviewDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const review = await this.repository.findReviewById(reviewId);
    if (!review) {
      throw new NotFoundException('Avaliação não encontrada.');
    }

    if (review.isReported && review.moderationStatus === 'pending_review') {
      throw new ConflictException(
        'Esta avaliação já foi denunciada e encontra-se em análise pela moderação.',
      );
    }

    const updated = await this.repository.reportReview(reviewId, {
      reason: dto.reason.trim(),
      reportedBy: currentUser.sub,
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REVIEW_REPORTED',
      entity: 'Review',
      entityId: reviewId,
      details: {
        providerId: review.providerId,
        reason: dto.reason.trim(),
      },
      ipAddress,
    });

    return {
      message: 'Avaliação denunciada com sucesso e enviada para revisão da administração.',
      review: updated,
    };
  }

  /**
   * Moderação administrativa de avaliação denunciada (aprovar / ocultar / remover e recalcular média)
   */
  async adminModerateReview(
    reviewId: string,
    dto: ModerateReviewDto,
    adminUser: JwtPayload,
    ipAddress?: string,
  ) {
    const review = await this.repository.findReviewById(reviewId);
    if (!review) {
      throw new NotFoundException('Avaliação não encontrada.');
    }

    const updated = await this.repository.moderateReview(reviewId, {
      decision: dto.decision,
      moderatedBy: adminUser.sub,
      note: dto.note?.trim(),
    });

    const recalculatedReputation =
      await this.repository.calculateProviderReputation(review.providerId);

    await this.auditService.log({
      userId: adminUser.sub,
      action: 'REVIEW_MODERATED',
      entity: 'Review',
      entityId: reviewId,
      details: {
        decision: dto.decision,
        note: dto.note || null,
        providerId: review.providerId,
        recalculatedAverageRating: recalculatedReputation.averageRating,
      },
      ipAddress,
    });

    return {
      message:
        dto.decision === 'approved'
          ? 'Avaliação mantida pública após análise administrativa.'
          : `Avaliação marcada como "${dto.decision}" e média do prestador recalculada.`,
      review: updated,
      providerReputation: recalculatedReputation,
    };
  }

  /**
   * Moderação do Administrador: Consultar todas as avaliações com filtro de denúncias
   */
  async adminListAllReviews(query: QueryReviewsDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const hasFilters =
      query.onlyReported !== undefined || query.moderationStatus !== undefined;

    const { reviews, total } = hasFilters
      ? await this.repository.findAllReviewsForAdmin(skip, limit, {
          onlyReported: query.onlyReported,
          moderationStatus: query.moderationStatus,
        })
      : await this.repository.findAllReviewsForAdmin(skip, limit);

    return {
      data: reviews,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }
}

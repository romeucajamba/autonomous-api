import {
  Injectable,
  Optional,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { BookingsRepository } from './bookings.repository.js';
import { ChatRepository } from '../chat/chat.repository.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AntiFraudService } from '../security/anti-fraud.service.js';
import { ImageUploadService } from '../../infra/upload/image/image-upload.service.js';
import { QueuesService } from '../../infra/queues/queues.service.js';
import { CreateBookingRequestDto } from './dto/create-booking-request.dto.js';
import { AutoMatchBookingDto } from './dto/auto-match-booking.dto.js';
import { QueryBookingRequestsDto } from './dto/query-booking-requests.dto.js';
import { CreateQuoteDto } from './dto/create-quote.dto.js';
import { RescheduleBookingDto } from './dto/reschedule-booking.dto.js';
import { Request, Role } from '../../generated/prisma/client.js';
import { JwtPayload } from '../../common/types/jwt-payload.type.js';

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);
  private static readonly URGENT_BONUS_RATE = 0.15;

  constructor(
    private readonly repository: BookingsRepository,
    private readonly chatRepository: ChatRepository,
    private readonly chatGateway: ChatGateway,
    private readonly auditService: AuditService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly imageUploadService?: ImageUploadService,
    @Optional() private readonly antiFraudService?: AntiFraudService,
    @Optional() private readonly queuesService?: QueuesService,
  ) {}

  /**
   * Calcula a distância geodésica em quilómetros entre duas coordenadas (Fórmula de Haversine)
   */
  private calculateDistanceKm(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const R = 6371; // Raio médio da Terra em km
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Number((R * c).toFixed(2));
  }

  /**
   * Converte serviceDate + serviceTime em intervalo estruturado (scheduledStartAt / scheduledEndAt)
   */
  private parseScheduledWindow(
    serviceDate?: string | null,
    serviceTime?: string | null,
    durationMinutes = 60,
  ): { scheduledStartAt: Date; scheduledEndAt: Date } | null {
    if (!serviceDate || !serviceTime) return null;
    const dateTrim = serviceDate.trim();
    const timeTrim = serviceTime.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateTrim) || !/^\d{2}:\d{2}/.test(timeTrim)) {
      return null;
    }

    const hhmm = timeTrim.slice(0, 5);
    const start = new Date(`${dateTrim}T${hhmm}:00.000Z`);
    if (Number.isNaN(start.getTime())) return null;

    const end = new Date(start.getTime() + Math.max(15, durationMinutes) * 60 * 1000);
    return { scheduledStartAt: start, scheduledEndAt: end };
  }

  /**
   * Valida disponibilidade do prestador e bloqueio automático de horários já reservados
   */
  private async ensureProviderSlotAvailable(
    provider: any,
    startAt: Date,
    endAt: Date,
    excludeRequestId?: string,
  ): Promise<void> {
    const availability = provider?.availability as any;
    const dateKey = startAt.toISOString().slice(0, 10);

    if (availability?.blockedDates?.includes(dateKey)) {
      throw new ConflictException(
        `O prestador marcou a data ${dateKey} como indisponível na sua agenda.`,
      );
    }

    if (!this.repository.findOverlappingActiveSlots) return;

    const overlapping = await this.repository.findOverlappingActiveSlots(
      provider.id,
      startAt,
      endAt,
      excludeRequestId,
    );

    const hasManualBlock = overlapping.some((s) => s.slotType === 'manual_block');
    if (hasManualBlock) {
      throw new ConflictException(
        'Este horário encontra-se bloqueado manualmente na agenda do prestador.',
      );
    }

    const maxConcurrent = provider?.maxConcurrentBookings ?? 1;
    const activeBookingCount = overlapping.filter((s) => s.slotType === 'booking').length;

    if (activeBookingCount >= maxConcurrent) {
      throw new ConflictException(
        'Este horário já se encontra reservado na agenda do prestador. Escolha outro horário ou data.',
      );
    }
  }

  /**
   * Formata o resumo de reputação e histórico de cancelamento do cliente para exibir ao prestador
   */
  private formatClientReputation(client: any) {
    return {
      score: client?.clientReputationScore ?? 5.0,
      tier: client?.clientReputationTier ?? 'EXCELENTE',
      completedServices: client?.clientCompletedCount ?? 0,
      cancellationCount: client?.clientCancellationCount ?? 0,
      cancellationRate: client?.clientCancellationRate ?? 0,
      highCancellationWarning:
        (client?.clientCancellationCount ?? 0) >= 3 ||
        (client?.clientCancellationRate ?? 0) >= 30,
    };
  }

  /**
   * Criar solicitação direta de serviço (Cliente para Prestador selecionado)
   */
  async createRequest(
    dto: CreateBookingRequestDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<Request & { chatRoomId?: string }> {
    let clientProfile = await this.repository.findProfileByIdOrUserId(
      currentUser.profileId || currentUser.sub,
    );
    if (!clientProfile) {
      clientProfile = await this.repository.findProfileByIdOrUserId(currentUser.sub);
    }
    if (!clientProfile) {
      throw new NotFoundException('Perfil de cliente não encontrado.');
    }

    if (this.antiFraudService && currentUser.role !== Role.ADMIN) {
      await this.antiFraudService.assertCanCreateBooking(
        clientProfile.id,
        currentUser.sub,
        ipAddress,
      );
    }

    const providerProfile = await this.repository.findProfileByIdOrUserId(
      dto.providerId,
    );
    if (!providerProfile) {
      throw new NotFoundException('Prestador de serviços não encontrado.');
    }

    if (providerProfile.role && providerProfile.role !== 'professional') {
      throw new BadRequestException(
        'O utilizador selecionado não é um prestador de serviços.',
      );
    }

    if (providerProfile.approvalStatus && providerProfile.approvalStatus !== 'approved') {
      throw new BadRequestException(
        'Este prestador ainda não foi aprovado pela plataforma para receber solicitações.',
      );
    }

    if (providerProfile.user && providerProfile.user.status !== 'ACTIVE') {
      throw new BadRequestException(
        'Este prestador não se encontra ativo no momento.',
      );
    }

    if (
      clientProfile.id === providerProfile.id ||
      (clientProfile.userId && clientProfile.userId === providerProfile.userId)
    ) {
      throw new BadRequestException('Não é permitido solicitar serviços a si próprio.');
    }

    const durationMinutes = dto.durationMinutes || 60;
    const window = this.parseScheduledWindow(
      dto.serviceDate,
      dto.serviceTime,
      durationMinutes,
    );

    if (window) {
      await this.ensureProviderSlotAvailable(
        providerProfile,
        window.scheduledStartAt,
        window.scheduledEndAt,
      );
    }

    const priceAmount = dto.priceAmount !== undefined ? dto.priceAmount : 0;
    const currency = dto.currency || 'AOA';
    const isUrgent = Boolean(dto.isUrgent);
    const urgentBonus =
      isUrgent && priceAmount > 0
        ? Math.round(priceAmount * BookingsService.URGENT_BONUS_RATE)
        : 0;

    const created = await this.repository.create({
      client: { connect: { id: clientProfile.id } },
      clientName: clientProfile.name || currentUser.name || 'Cliente',
      clientAvatarUrl: clientProfile.avatarUrl,
      provider: { connect: { id: providerProfile.id } },
      providerName: providerProfile.name,
      providerAvatarUrl: providerProfile.avatarUrl,
      serviceName: dto.serviceName.trim(),
      description: dto.description.trim(),
      location: dto.location?.trim(),
      serviceDate: dto.serviceDate?.trim(),
      serviceTime: dto.serviceTime?.trim(),
      ...(dto.categoryId ? { categoryId: dto.categoryId } : {}),
      ...(dto.subcategoryId ? { subcategoryId: dto.subcategoryId } : {}),
      ...(dto.photos?.length ? { photos: dto.photos } : {}),
      ...(window
        ? {
            scheduledStartAt: window.scheduledStartAt,
            scheduledEndAt: window.scheduledEndAt,
            durationMinutes,
          }
        : {}),
      status: 'pending',
      priceAmount,
      currency,
      paymentStatus: 'pending',
      escrowStatus: 'none',
      agreedAmount: priceAmount,
      ...(isUrgent ? { isUrgent: true, urgentBonus } : {}),
    });

    // Bloqueio automático de horário já reservado na agenda do prestador
    if (window && this.repository.upsertBookingSlot) {
      await this.repository.upsertBookingSlot({
        providerId: providerProfile.id,
        requestId: created.id,
        startAt: window.scheduledStartAt,
        endAt: window.scheduledEndAt,
        note: `Reserva: ${created.serviceName}`,
      });
    }

    // Cria sala de chat temporária vinculada a esta solicitação
    const room = await this.chatRepository.createRoom({
      requestId: created.id,
      clientId: clientProfile.id,
      providerId: providerProfile.id,
    });

    await this.chatRepository.createMessage({
      chatRoomId: room.id,
      senderId: clientProfile.id,
      senderRole: 'admin',
      content: isUrgent
        ? '🚨 Pedido URGENTE criado! Chat temporário aberto para alinhamento imediato entre cliente e prestador.'
        : 'Chat temporário aberto. Utilizem este canal para alinhar detalhes, localização, orçamento e confirmação do serviço prestado.',
    });

    // Notificar prestador sobre o novo pedido (incluindo reputação do cliente)
    if (this.notificationsService && providerProfile.userId) {
      const clientRep = this.formatClientReputation(clientProfile);
      await this.notificationsService.notifyUser({
        userId: providerProfile.userId,
        type: isUrgent ? 'urgent_request' : 'new_request',
        title: isUrgent
          ? `🚨 Pedido URGENTE: ${created.serviceName}`
          : `Novo pedido de serviço: ${created.serviceName}`,
        body: `${created.clientName} (Reputação: ${clientRep.score}/5 - ${clientRep.tier}) solicitou "${created.serviceName}".`,
        phone: providerProfile.phone || undefined,
        data: {
          requestId: created.id,
          chatRoomId: room.id,
          isUrgent,
          clientReputation: clientRep,
        },
      });
    }

    // Agendar lembretes automáticos antes do serviço
    if (window && this.notificationsService) {
      await this.notificationsService.scheduleBookingReminders({
        requestId: created.id,
        serviceName: created.serviceName,
        scheduledStartAt: window.scheduledStartAt,
        clientUserId: clientProfile.userId,
        providerUserId: providerProfile.userId,
        clientPhone: clientProfile.phone,
        providerPhone: providerProfile.phone,
      });
    }

    this.logger.log(
      `[REQUEST_CREATED] Solicitação ${created.id} criada pelo Cliente ${created.clientName} para o Prestador ${created.providerName} | Urgente: ${isUrgent} | Chat temporário: ${room.id} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REQUEST_CREATED',
      entity: 'Request',
      entityId: created.id,
      details: {
        clientId: clientProfile.id,
        providerId: providerProfile.id,
        serviceName: created.serviceName,
        priceAmount: created.priceAmount,
        isUrgent,
        chatRoomId: room.id,
      },
      ipAddress,
    });

    return {
      ...created,
      chatRoomId: room.id,
    };
  }

  /**
   * Anexar foto do problema a uma solicitação de serviço (Upload direto)
   */
  async uploadRequestPhoto(
    requestId: string,
    file: Express.Multer.File | undefined,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    if (!this.imageUploadService) {
      throw new BadRequestException('Serviço de upload de imagens não disponível.');
    }

    const request = await this.repository.findById(requestId);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    const isClient =
      request.client.userId === currentUser.sub ||
      request.clientId === currentUser.profileId;
    if (!isClient && currentUser.role !== Role.ADMIN) {
      throw new ForbiddenException(
        'Apenas o cliente solicitante pode anexar fotos a este pedido.',
      );
    }

    const uploaded = await this.imageUploadService.saveImage(file, 'requests');
    const existingPhotos = Array.isArray((request as any).photos)
      ? (request as any).photos
      : [];
    const updatedPhotos = [...existingPhotos, uploaded.url];

    const updated = await this.repository.update(requestId, {
      photos: updatedPhotos,
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REQUEST_PHOTO_UPLOADED',
      entity: 'Request',
      entityId: requestId,
      details: { photoUrl: uploaded.url },
      ipAddress,
    });

    return {
      message: 'Foto anexada à solicitação com sucesso.',
      photoUrl: uploaded.url,
      photos: (updated as any).photos || updatedPhotos,
    };
  }

  /**
   * Procura automática e vinculação de prestador (Auto-matching estilo Yango + Modo Urgente/Emergência)
   */
  async autoMatchAndBook(
    dto: AutoMatchBookingDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    let clientProfile = await this.repository.findProfileByIdOrUserId(
      currentUser.profileId || currentUser.sub,
    );
    if (!clientProfile) {
      clientProfile = await this.repository.findProfileByIdOrUserId(currentUser.sub);
    }
    if (!clientProfile) {
      throw new NotFoundException('Perfil de cliente não encontrado.');
    }

    if (this.antiFraudService && currentUser.role !== Role.ADMIN) {
      await this.antiFraudService.assertCanCreateBooking(
        clientProfile.id,
        currentUser.sub,
        ipAddress,
      );
    }

    const isUrgent = Boolean(dto.isUrgent);
    const durationMinutes = dto.durationMinutes || 60;
    const window = this.parseScheduledWindow(
      dto.serviceDate,
      dto.serviceTime,
      durationMinutes,
    );

    const candidates = await this.repository.findCandidatesForAutoMatch(
      dto.serviceQuery,
      { categoryId: dto.categoryId, isUrgent },
    );

    const hasClientCoords =
      typeof dto.latitude === 'number' &&
      Number.isFinite(dto.latitude) &&
      typeof dto.longitude === 'number' &&
      Number.isFinite(dto.longitude);

    // Filtra próprio cliente, indisponíveis no momento (em pedidos imediatos não-urgentes) e conflitos de agenda
    const availableProviders = candidates.filter((p: any) => {
      if (p.id === clientProfile?.id || p.userId === currentUser.sub) return false;
      if (!window && !isUrgent && p.isAvailableNow === false) return false;
      if (window && Array.isArray(p.scheduleSlots)) {
        const overlapping = p.scheduleSlots.filter(
          (s: any) =>
            new Date(s.startAt) < window.scheduledEndAt &&
            new Date(s.endAt) > window.scheduledStartAt,
        );
        if (overlapping.some((s: any) => s.slotType === 'manual_block')) return false;
        const maxConcurrent = p.maxConcurrentBookings ?? 1;
        if (overlapping.length >= maxConcurrent) return false;
      }
      return true;
    });

    if (availableProviders.length === 0) {
      throw new NotFoundException(
        `Nenhum prestador disponível encontrado para o termo "${dto.serviceQuery}". Tente pesquisar por outros termos ou horários.`,
      );
    }

    // Filtra por distância máxima (quando cliente envia GPS + maxDistanceKm) e raio de atendimento do prestador
    const withDistance = availableProviders.map((provider: any) => {
      const hasProviderCoords =
        typeof provider.baseLatitude === 'number' &&
        Number.isFinite(provider.baseLatitude) &&
        typeof provider.baseLongitude === 'number' &&
        Number.isFinite(provider.baseLongitude);

      const distanceKm =
        hasClientCoords && hasProviderCoords
          ? this.calculateDistanceKm(
              dto.latitude!,
              dto.longitude!,
              provider.baseLatitude,
              provider.baseLongitude,
            )
          : null;

      return { provider, distanceKm };
    });

    let eligibleWithDistance = withDistance;
    if (hasClientCoords && dto.maxDistanceKm) {
      eligibleWithDistance = withDistance.filter(
        (item) => item.distanceKm === null || item.distanceKm <= dto.maxDistanceKm!,
      );
    }

    // Se houver prestadores dentro do seu próprio serviceRadiusKm, dá preferência estrita a eles
    if (hasClientCoords) {
      const withinProviderRadius = eligibleWithDistance.filter(
        (item) =>
          item.distanceKm === null ||
          !item.provider.serviceRadiusKm ||
          item.distanceKm <= item.provider.serviceRadiusKm,
      );
      if (withinProviderRadius.length > 0) {
        eligibleWithDistance = withinProviderRadius;
      }
    }

    if (eligibleWithDistance.length === 0) {
      throw new NotFoundException(
        `Nenhum prestador disponível encontrado dentro do raio de ${dto.maxDistanceKm} km para "${dto.serviceQuery}".`,
      );
    }

    const locationLower = (dto.location || '').trim().toLowerCase();

    // Algoritmo de Pontuação e Ranking: prioriza PROXIMIDADE + DISPONIBILIDADE + REPUTAÇÃO
    const scoredProviders = eligibleWithDistance.map(({ provider, distanceKm }) => {
      const reviews = provider.reviewsReceived || [];
      const totalReviews = reviews.length;
      const averageRating =
        totalReviews > 0
          ? reviews.reduce((acc: number, r: any) => acc + r.rating, 0) / totalReviews
          : 5.0;

      const matchedCatalogItem = provider.catalogItems?.[0];
      const estimatedPrice = matchedCatalogItem
        ? matchedCatalogItem.priceAmount
        : dto.maxBudget || 15000;

      let score = averageRating * 15; // 0..75
      if (totalReviews > 0) score += Math.min(15, totalReviews * 1.5);
      if (dto.maxBudget && estimatedPrice <= dto.maxBudget) score += 10;

      // Prioridade máxima para disponibilidade imediata
      if (provider.isAvailableNow !== false) score += 35;

      // Proximidade geográfica (Haversine GPS ou correspondência textual de município/área)
      if (distanceKm !== null) {
        // Até +120 pontos para prestadores muito próximos (decai suavemente com a distância)
        score += Math.max(0, 120 - distanceKm * 4);
      } else if (locationLower) {
        const areaMatches =
          (provider.workArea && locationLower.includes(provider.workArea.toLowerCase())) ||
          (provider.workArea && provider.workArea.toLowerCase().includes(locationLower)) ||
          (provider.serviceProvince &&
            locationLower.includes(provider.serviceProvince.toLowerCase())) ||
          (Array.isArray(provider.serviceMunicipalities) &&
            provider.serviceMunicipalities.some(
              (m: string) => m && locationLower.includes(m.toLowerCase()),
            ));
        if (areaMatches) score += 45;
      }

      // Boost prioritário para pedidos de emergência/urgentes
      if (isUrgent) {
        if (provider.isAvailableNow) score += 40;
        const badgeCodes: string[] = (provider.badges || []).map((b: any) => b.code);
        if (badgeCodes.includes('FAST_RESPONDER')) score += 25;
        if (badgeCodes.includes('VERIFIED')) score += 10;
      }

      return {
        provider,
        distanceKm,
        averageRating: Number(averageRating.toFixed(1)),
        totalReviews,
        matchedCatalogItem,
        estimatedPrice,
        score: Number(score.toFixed(2)),
      };
    });

    scoredProviders.sort((a, b) => b.score - a.score);
    const bestMatch = scoredProviders[0];
    const selectedProvider = bestMatch.provider;

    const priceAmount = bestMatch.estimatedPrice;
    const currency = 'AOA';
    const urgentBonus = isUrgent
      ? Math.round(priceAmount * BookingsService.URGENT_BONUS_RATE)
      : 0;

    const created = await this.repository.create({
      client: { connect: { id: clientProfile.id } },
      clientName: clientProfile.name || currentUser.name || 'Cliente',
      clientAvatarUrl: clientProfile.avatarUrl,
      provider: { connect: { id: selectedProvider.id } },
      providerName: selectedProvider.name,
      providerAvatarUrl: selectedProvider.avatarUrl,
      serviceName: dto.serviceQuery.trim(),
      description: dto.description.trim(),
      location: dto.location.trim(),
      serviceDate: dto.serviceDate?.trim(),
      serviceTime: dto.serviceTime?.trim(),
      ...(dto.categoryId ? { categoryId: dto.categoryId } : {}),
      ...(dto.subcategoryId ? { subcategoryId: dto.subcategoryId } : {}),
      ...(dto.photos?.length ? { photos: dto.photos } : {}),
      ...(window
        ? {
            scheduledStartAt: window.scheduledStartAt,
            scheduledEndAt: window.scheduledEndAt,
            durationMinutes,
          }
        : {}),
      status: 'pending',
      priceAmount,
      currency,
      paymentStatus: 'pending',
      escrowStatus: 'none',
      agreedAmount: priceAmount,
      ...(isUrgent ? { isUrgent: true, urgentBonus } : {}),
    });

    if (window && this.repository.upsertBookingSlot) {
      await this.repository.upsertBookingSlot({
        providerId: selectedProvider.id,
        requestId: created.id,
        startAt: window.scheduledStartAt,
        endAt: window.scheduledEndAt,
        note: `Reserva auto-match: ${created.serviceName}`,
      });
    }

    if (this.queuesService) {
      await this.queuesService
        .enqueueMatchingJob(
          {
            type: isUrgent ? 'urgent_broadcast' : 'matching_escalation',
            requestId: created.id,
            categoryId: dto.categoryId || null,
            clientProfileId: clientProfile.id,
            latitude: dto.latitude ?? null,
            longitude: dto.longitude ?? null,
            maxDistanceKm: dto.maxDistanceKm || 25,
            serviceArea: dto.location.trim(),
            attempt: 1,
          },
          `match-esc-${created.id}`,
          isUrgent ? 120_000 : 600_000,
        )
        .catch(() => {});
    }

    // Cria sala de chat temporária vinculada
    const room = await this.chatRepository.createRoom({
      requestId: created.id,
      clientId: clientProfile.id,
      providerId: selectedProvider.id,
    });

    await this.chatRepository.createMessage({
      chatRoomId: room.id,
      senderId: clientProfile.id,
      senderRole: 'admin',
      content: isUrgent
        ? `🚨 EMERGÊNCIA: Prestador ${selectedProvider.name} (Avaliação: ${bestMatch.averageRating}/5) vinculado com prioridade máxima! Utilizem este chat temporário para atendimento imediato.`
        : `Prestador ${selectedProvider.name} (Avaliação: ${bestMatch.averageRating}/5) vinculado automaticamente. Utilizem este chat temporário para alinhar detalhes e confirmação do serviço.`,
    });

    // Notificar prestadores elegíveis (em modo urgente notifica top 3 para resposta ultra-rápida)
    if (this.notificationsService) {
      const clientRep = this.formatClientReputation(clientProfile);
      const providersToNotify = isUrgent
        ? scoredProviders.slice(0, 3)
        : scoredProviders.slice(0, 1);

      await this.notificationsService.notifyManyUsers(
        providersToNotify
          .filter((item) => Boolean(item.provider.user?.id || item.provider.userId))
          .map((item, idx) => ({
            userId: item.provider.user?.id || item.provider.userId,
            type: isUrgent ? 'urgent_request' : 'new_request',
            title: isUrgent
              ? `🚨 Pedido URGENTE disponível: ${created.serviceName}`
              : `Novo pedido compatível: ${created.serviceName}`,
            body:
              idx === 0
                ? `Foi selecionado para atender ${created.clientName} (Reputação: ${clientRep.score}/5) em ${created.location}.`
                : `Pedido urgente próximo na sua área ("${created.serviceName}") — mantenha-se disponível caso seja reatribuído.`,
            phone: item.provider.phone || undefined,
            data: {
              requestId: created.id,
              chatRoomId: room.id,
              isUrgent,
              isPrimaryMatch: idx === 0,
              clientReputation: clientRep,
            },
          })),
      );

      if (window) {
        await this.notificationsService.scheduleBookingReminders({
          requestId: created.id,
          serviceName: created.serviceName,
          scheduledStartAt: window.scheduledStartAt,
          clientUserId: clientProfile.userId,
          providerUserId: selectedProvider.user?.id || selectedProvider.userId,
          clientPhone: clientProfile.phone,
          providerPhone: selectedProvider.phone,
        });
      }
    }

    this.logger.log(
      `[AUTO_MATCH] Prestador "${selectedProvider.name}" (${selectedProvider.id}) vinculado automaticamente ao Cliente "${clientProfile.name}" para "${dto.serviceQuery}" | Urgente: ${isUrgent} | Score: ${bestMatch.score} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: isUrgent ? 'REQUEST_URGENT_MATCHED' : 'REQUEST_AUTO_MATCHED',
      entity: 'Request',
      entityId: created.id,
      details: {
        providerId: selectedProvider.id,
        serviceQuery: dto.serviceQuery,
        averageRating: bestMatch.averageRating,
        priceAmount,
        isUrgent,
        urgentBonus,
        notifiedEligibleProviders: isUrgent
          ? Math.min(3, scoredProviders.length)
          : 1,
        chatRoomId: room.id,
      },
      ipAddress,
    });

    return {
      message: isUrgent
        ? 'Pedido urgente criado! Prestador prioritário vinculado e prestadores elegíveis notificados.'
        : 'Prestador encontrado e vinculado com sucesso! Chat temporário aberto.',
      request: created,
      matchedProvider: {
        id: selectedProvider.id,
        name: selectedProvider.name,
        avatarUrl: selectedProvider.avatarUrl,
        workArea: selectedProvider.workArea,
        distanceKm: bestMatch.distanceKm,
        isAvailableNow: selectedProvider.isAvailableNow ?? true,
        reputation: {
          averageRating: bestMatch.averageRating,
          totalReviews: bestMatch.totalReviews,
        },
      },
      notifiedProvidersCount: isUrgent
        ? Math.min(3, scoredProviders.length)
        : 1,
      chatRoomId: room.id,
    };
  }

  /**
   * Atalho explícito para criação de serviço de emergência / urgente
   */
  async createUrgentRequest(
    dto: AutoMatchBookingDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    dto.isUrgent = true;
    return this.autoMatchAndBook(dto, currentUser, ipAddress);
  }

  /**
   * Prestador cria e envia um orçamento formal para a solicitação do cliente
   */
  async createQuote(
    id: string,
    dto: CreateQuoteDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const request = await this.repository.findById(id);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const isProvider =
        request.provider.userId === currentUser.sub ||
        request.providerId === currentUser.profileId;
      if (!isProvider) {
        throw new ForbiddenException(
          'Apenas o prestador atribuído pode enviar orçamento para esta solicitação.',
        );
      }
    }

    if (['completed', 'cancelled', 'rejected'].includes(request.status)) {
      throw new BadRequestException(
        `Não é possível enviar orçamento para uma solicitação com estado "${request.status}".`,
      );
    }

    const validUntil = dto.validUntil
      ? new Date(dto.validUntil)
      : new Date(Date.now() + 48 * 60 * 60 * 1000);

    const updated = await this.repository.update(id, {
      status: 'quoted',
      quoteAmount: dto.amount,
      quoteDescription: dto.description.trim(),
      quoteValidUntil: validUntil,
      quoteStatus: 'pending_client',
      quotedAt: new Date(),
    });

    // Regista o resumo do orçamento na sala de chat temporária
    const room = await this.chatRepository.findRoomByRequestId?.(id);
    if (room) {
      const msg = await this.chatRepository.createMessage({
        chatRoomId: room.id,
        senderId: request.providerId,
        senderRole: 'provider',
        content: `📋 Orçamento enviado: ${dto.amount} ${request.currency || 'AOA'} — ${dto.description.trim()}`,
      });
      this.chatGateway.emitNewMessage?.(room.id, msg);
    }

    if (this.notificationsService && request.client.userId) {
      await this.notificationsService.notifyUser({
        userId: request.client.userId,
        type: 'quote_received',
        title: `Novo orçamento recebido (${dto.amount} ${request.currency || 'AOA'})`,
        body: `${request.providerName} enviou um orçamento para "${request.serviceName}". Confirme para avançar.`,
        phone: request.client.phone || undefined,
        data: { requestId: id, quoteAmount: dto.amount },
      });
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REQUEST_QUOTE_CREATED',
      entity: 'Request',
      entityId: id,
      details: {
        quoteAmount: dto.amount,
        validUntil: validUntil.toISOString(),
      },
      ipAddress,
    });

    return {
      message: 'Orçamento enviado com sucesso! Aguardando confirmação do cliente.',
      request: updated,
    };
  }

  /**
   * Cliente confirma o orçamento do prestador e oficializa o serviço
   */
  async confirmQuote(
    id: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const request = await this.repository.findById(id);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const isClient =
        request.client.userId === currentUser.sub ||
        request.clientId === currentUser.profileId;
      if (!isClient) {
        throw new ForbiddenException(
          'Apenas o cliente solicitante pode confirmar o orçamento deste serviço.',
        );
      }
    }

    if ((request as any).quoteStatus !== 'pending_client' || !(request as any).quoteAmount) {
      throw new BadRequestException(
        'Não existe um orçamento pendente de confirmação para esta solicitação.',
      );
    }

    if (
      (request as any).quoteValidUntil &&
      new Date((request as any).quoteValidUntil) < new Date()
    ) {
      throw new BadRequestException(
        'O prazo de validade deste orçamento expirou. Solicite um novo orçamento ao prestador.',
      );
    }

    const quoteAmount = (request as any).quoteAmount as number;
    const urgentBonus = request.isUrgent
      ? Math.round(quoteAmount * BookingsService.URGENT_BONUS_RATE)
      : 0;

    const window =
      (request as any).scheduledStartAt && (request as any).scheduledEndAt
        ? {
            scheduledStartAt: new Date((request as any).scheduledStartAt),
            scheduledEndAt: new Date((request as any).scheduledEndAt),
          }
        : this.parseScheduledWindow(
            request.serviceDate,
            request.serviceTime,
            (request as any).durationMinutes || 60,
          );

    if (window) {
      await this.ensureProviderSlotAvailable(
        request.provider,
        window.scheduledStartAt,
        window.scheduledEndAt,
        request.id,
      );
    }

    const now = new Date();
    const updated = await this.repository.update(id, {
      status: 'accepted',
      quoteStatus: 'confirmed',
      clientConfirmedAt: now,
      acceptedAt: request.acceptedAt || now,
      priceAmount: quoteAmount,
      agreedAmount: quoteAmount,
      urgentBonus,
    });

    if (window && this.repository.upsertBookingSlot) {
      await this.repository.upsertBookingSlot({
        providerId: request.providerId,
        requestId: request.id,
        startAt: window.scheduledStartAt,
        endAt: window.scheduledEndAt,
        note: `Serviço confirmado: ${request.serviceName}`,
      });
    }

    if (this.notificationsService && request.provider.userId) {
      await this.notificationsService.notifyUser({
        userId: request.provider.userId,
        type: 'quote_confirmed',
        title: `Orçamento confirmado pelo cliente!`,
        body: `${request.clientName} aceitou o orçamento de ${quoteAmount} ${request.currency || 'AOA'} para "${request.serviceName}".`,
        phone: request.provider.phone || undefined,
        data: { requestId: id, agreedAmount: quoteAmount },
      });
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REQUEST_QUOTE_CONFIRMED',
      entity: 'Request',
      entityId: id,
      details: { agreedAmount: quoteAmount },
      ipAddress,
    });

    return {
      message: 'Orçamento confirmado e serviço agendado com sucesso!',
      request: updated,
    };
  }

  /**
   * Cliente recusa o orçamento (permite nova proposta do prestador)
   */
  async rejectQuote(
    id: string,
    reason: string | undefined,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const request = await this.repository.findById(id);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const isClient =
        request.client.userId === currentUser.sub ||
        request.clientId === currentUser.profileId;
      if (!isClient) {
        throw new ForbiddenException(
          'Apenas o cliente solicitante pode recusar o orçamento.',
        );
      }
    }

    if ((request as any).quoteStatus !== 'pending_client') {
      throw new BadRequestException('Não existe orçamento pendente para recusar.');
    }

    const updated = await this.repository.update(id, {
      status: 'pending',
      quoteStatus: 'rejected',
    });

    if (this.notificationsService && request.provider.userId) {
      await this.notificationsService.notifyUser({
        userId: request.provider.userId,
        type: 'request_update',
        title: 'Orçamento recusado pelo cliente',
        body: `${request.clientName} recusou o orçamento para "${request.serviceName}"${reason ? `: ${reason}` : '.'}`,
        data: { requestId: id, reason: reason || null },
      });
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REQUEST_QUOTE_REJECTED',
      entity: 'Request',
      entityId: id,
      details: { reason: reason || null },
      ipAddress,
    });

    return {
      message: 'Orçamento recusado. O prestador foi notificado e pode submeter uma nova proposta.',
      request: updated,
    };
  }

  /**
   * Reagendamento de serviço com verificação de disponibilidade e atualização do bloqueio na agenda
   */
  async rescheduleRequest(
    id: string,
    dto: RescheduleBookingDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const request = await this.repository.findById(id);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    const isClient =
      request.client.userId === currentUser.sub ||
      request.clientId === currentUser.profileId;
    const isProvider =
      request.provider.userId === currentUser.sub ||
      request.providerId === currentUser.profileId;

    if (!isClient && !isProvider && currentUser.role !== Role.ADMIN) {
      throw new ForbiddenException(
        'Acesso negado: apenas os participantes do serviço podem reagendá-lo.',
      );
    }

    if (['completed', 'cancelled', 'rejected'].includes(request.status)) {
      throw new BadRequestException(
        `Não é possível reagendar uma solicitação com estado "${request.status}".`,
      );
    }

    const durationMinutes =
      dto.durationMinutes || (request as any).durationMinutes || 60;
    const window = this.parseScheduledWindow(
      dto.serviceDate,
      dto.serviceTime,
      durationMinutes,
    );

    if (!window) {
      throw new BadRequestException(
        'Data ou hora de reagendamento inválida. Utilize YYYY-MM-DD e HH:MM.',
      );
    }

    await this.ensureProviderSlotAvailable(
      request.provider,
      window.scheduledStartAt,
      window.scheduledEndAt,
      request.id,
    );

    const updated = await this.repository.update(id, {
      previousServiceDate: request.serviceDate,
      previousServiceTime: request.serviceTime,
      serviceDate: dto.serviceDate.trim(),
      serviceTime: dto.serviceTime.trim(),
      scheduledStartAt: window.scheduledStartAt,
      scheduledEndAt: window.scheduledEndAt,
      durationMinutes,
      rescheduledAt: new Date(),
      rescheduleCount: ((request as any).rescheduleCount || 0) + 1,
      rescheduleReason: dto.reason?.trim() || null,
    });

    if (this.repository.upsertBookingSlot) {
      await this.repository.upsertBookingSlot({
        providerId: request.providerId,
        requestId: request.id,
        startAt: window.scheduledStartAt,
        endAt: window.scheduledEndAt,
        note: `Reagendado: ${request.serviceName}`,
      });
    }

    // Reagendar lembretes automáticos para a nova data/hora
    if (this.notificationsService) {
      await this.notificationsService.scheduleBookingReminders({
        requestId: request.id,
        serviceName: request.serviceName,
        scheduledStartAt: window.scheduledStartAt,
        clientUserId: request.client.userId,
        providerUserId: request.provider.userId,
        clientPhone: request.client.phone,
        providerPhone: request.provider.phone,
      });

      const targetUserId = isClient
        ? request.provider.userId
        : request.client.userId;
      if (targetUserId) {
        await this.notificationsService.notifyUser({
          userId: targetUserId,
          type: 'request_update',
          title: 'Serviço reagendado',
          body: `O serviço "${request.serviceName}" foi reagendado para ${dto.serviceDate} às ${dto.serviceTime}.`,
          data: {
            requestId: id,
            newServiceDate: dto.serviceDate,
            newServiceTime: dto.serviceTime,
          },
        });
      }
    }

    const room = await this.chatRepository.findRoomByRequestId?.(id);
    if (room) {
      const msg = await this.chatRepository.createMessage({
        chatRoomId: room.id,
        senderId: isProvider ? request.providerId : request.clientId,
        senderRole: isProvider ? 'provider' : 'client',
        content: `📅 Serviço reagendado para ${dto.serviceDate} às ${dto.serviceTime}${dto.reason ? ` (${dto.reason.trim()})` : ''}.`,
      });
      this.chatGateway.emitNewMessage?.(room.id, msg);
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REQUEST_RESCHEDULED',
      entity: 'Request',
      entityId: id,
      details: {
        previousServiceDate: request.serviceDate,
        previousServiceTime: request.serviceTime,
        newServiceDate: dto.serviceDate,
        newServiceTime: dto.serviceTime,
        reason: dto.reason || null,
      },
      ipAddress,
    });

    return {
      message: 'Serviço reagendado com sucesso e agenda atualizada.',
      request: updated,
    };
  }

  /**
   * Listar solicitações de serviços associadas ao utilizador (inclui reputação do cliente)
   */
  async listRequests(
    query: QueryBookingRequestsDto,
    currentUser: JwtPayload,
  ): Promise<{
    data: any[];
    meta: {
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    };
  }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    let clientId: string | undefined;
    let providerId: string | undefined;

    if (currentUser.role === Role.CLIENT) {
      const clientProfile = await this.repository.findProfileByIdOrUserId(
        currentUser.profileId || currentUser.sub,
      );
      clientId = clientProfile?.id || currentUser.profileId;
    } else if (currentUser.role === Role.PROVIDER) {
      const providerProfile = await this.repository.findProfileByIdOrUserId(
        currentUser.profileId || currentUser.sub,
      );
      providerId = providerProfile?.id || currentUser.profileId;
    }

    const { items, total } = await this.repository.findMany({
      skip,
      take: limit,
      clientId,
      providerId,
      status: query.status,
    });

    const data = items.map((item: any) => ({
      ...item,
      clientReputation: this.formatClientReputation(item.client),
    }));

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Obter detalhes de uma solicitação de serviço (com reputação do cliente visível ao prestador)
   */
  async getRequestById(id: string, currentUser: JwtPayload): Promise<any> {
    const request = await this.repository.findById(id);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    if (currentUser.role !== Role.ADMIN && currentUser.role !== Role.FINANCIAL) {
      const isClient =
        request.client.userId === currentUser.sub ||
        request.clientId === currentUser.profileId;
      const isProvider =
        request.provider.userId === currentUser.sub ||
        request.providerId === currentUser.profileId;

      if (!isClient && !isProvider) {
        throw new ForbiddenException(
          'Acesso negado: não tem permissão para visualizar esta solicitação de serviço.',
        );
      }
    }

    return {
      ...request,
      clientReputation: this.formatClientReputation(request.client),
    };
  }

  /**
   * Aceitar solicitação de serviço (Prestador) com validação e bloqueio automático do horário
   */
  async acceptRequest(
    id: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<{ message: string; request: Request }> {
    const request = await this.repository.findById(id);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const isProvider =
        request.provider.userId === currentUser.sub ||
        request.providerId === currentUser.profileId;

      if (!isProvider) {
        throw new ForbiddenException(
          'Acesso negado: apenas o prestador destinatário pode aceitar esta solicitação.',
        );
      }
    }

    if (request.status !== 'pending' && request.status !== 'quoted') {
      throw new BadRequestException(
        `Apenas solicitações pendentes podem ser aceites (estado atual: ${request.status}).`,
      );
    }

    const window =
      (request as any).scheduledStartAt && (request as any).scheduledEndAt
        ? {
            scheduledStartAt: new Date((request as any).scheduledStartAt),
            scheduledEndAt: new Date((request as any).scheduledEndAt),
          }
        : this.parseScheduledWindow(
            request.serviceDate,
            request.serviceTime,
            (request as any).durationMinutes || 60,
          );

    if (window) {
      await this.ensureProviderSlotAvailable(
        request.provider,
        window.scheduledStartAt,
        window.scheduledEndAt,
        request.id,
      );
    }

    const updated = await this.repository.update(id, {
      status: 'accepted',
      acceptedAt: new Date(),
    });

    if (window && this.repository.upsertBookingSlot) {
      await this.repository.upsertBookingSlot({
        providerId: request.providerId,
        requestId: request.id,
        startAt: window.scheduledStartAt,
        endAt: window.scheduledEndAt,
        note: `Aceite: ${request.serviceName}`,
      });
    }

    // Envia mensagem automática do prestador no chat temporário, se configurada
    if (request.provider?.autoAcceptMessage) {
      const room = await this.chatRepository.findRoomByRequestId?.(id);
      if (room) {
        const autoMsg = await this.chatRepository.createMessage({
          chatRoomId: room.id,
          senderId: request.providerId,
          senderRole: 'provider',
          content: request.provider.autoAcceptMessage,
        });
        this.chatGateway.emitNewMessage?.(room.id, autoMsg);
      }
    }

    if (this.notificationsService && request.client.userId) {
      await this.notificationsService.notifyUser({
        userId: request.client.userId,
        type: 'request_update',
        title: 'Solicitação aceite pelo prestador!',
        body: `${request.providerName} aceitou o seu pedido "${request.serviceName}".`,
        phone: request.client.phone || undefined,
        data: { requestId: id },
      });
    }

    this.logger.log(
      `[REQUEST_ACCEPTED] Solicitação ${id} aceite pelo Prestador ${request.providerName} (${currentUser.sub}) | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REQUEST_ACCEPTED',
      entity: 'Request',
      entityId: id,
      details: {
        clientId: request.clientId,
        providerId: request.providerId,
        serviceName: request.serviceName,
      },
      ipAddress,
    });

    return {
      message: 'Solicitação de serviço aceite com sucesso.',
      request: updated,
    };
  }

  /**
   * Rejeitar solicitação de serviço (Prestador) — liberta o horário reservado e encerra chat
   */
  async rejectRequest(
    id: string,
    reason: string | undefined,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<{ message: string; request: Request }> {
    const request = await this.repository.findById(id);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const isProvider =
        request.provider.userId === currentUser.sub ||
        request.providerId === currentUser.profileId;

      if (!isProvider) {
        throw new ForbiddenException(
          'Acesso negado: apenas o prestador destinatário pode rejeitar esta solicitação.',
        );
      }
    }

    if (request.status !== 'pending' && request.status !== 'quoted') {
      throw new BadRequestException(
        `Apenas solicitações pendentes podem ser rejeitadas (estado atual: ${request.status}).`,
      );
    }

    const updated = await this.repository.update(id, {
      status: 'rejected',
      rejectedAt: new Date(),
      cancelReason: reason || 'Rejeitado pelo prestador',
      cancelledBy: 'provider',
    });

    if (this.repository.releaseBookingSlotByRequestId) {
      await this.repository.releaseBookingSlotByRequestId(id);
    }

    const closedRoom = await this.chatRepository.softDeleteRoomByRequestId(id);
    if (closedRoom) {
      this.chatGateway.notifyRoomClosed(
        closedRoom.id,
        reason || 'Solicitação rejeitada pelo prestador.',
      );
    }

    if (this.notificationsService && request.client.userId) {
      await this.notificationsService.notifyUser({
        userId: request.client.userId,
        type: 'request_update',
        title: 'Solicitação recusada pelo prestador',
        body: `${request.providerName} recusou "${request.serviceName}"${reason ? `: ${reason}` : '.'}`,
        data: { requestId: id, reason: reason || null },
      });
    }

    this.logger.log(
      `[REQUEST_REJECTED] Solicitação ${id} rejeitada pelo Prestador ${request.providerName} (${currentUser.sub}) | Motivo: ${reason || 'N/A'} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REQUEST_REJECTED',
      entity: 'Request',
      entityId: id,
      details: {
        reason: reason || 'N/A',
        rejectedBy: currentUser.sub,
      },
      ipAddress,
    });

    return {
      message: 'Solicitação de serviço rejeitada.',
      request: updated,
    };
  }

  /**
   * Cancelar solicitação de serviço (Cliente ou Admin)
   * Atualiza automaticamente o histórico de cancelamento e reputação algorítmica do cliente
   */
  async cancelRequest(
    id: string,
    reason: string | undefined,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<{ message: string; request: Request; clientReputation?: any }> {
    const request = await this.repository.findById(id);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const isClient =
        request.client.userId === currentUser.sub ||
        request.clientId === currentUser.profileId;

      if (!isClient) {
        throw new ForbiddenException(
          'Acesso negado: apenas o cliente solicitante pode cancelar este pedido.',
        );
      }
    }

    if (request.status === 'completed' || request.status === 'cancelled') {
      throw new BadRequestException(
        `Esta solicitação não pode ser cancelada (estado atual: ${request.status}).`,
      );
    }

    const updated = await this.repository.update(id, {
      status: 'cancelled',
      cancelledAt: new Date(),
      cancelReason: reason || 'Cancelado pelo cliente',
      cancelledBy: 'client',
    });

    if (this.repository.releaseBookingSlotByRequestId) {
      await this.repository.releaseBookingSlotByRequestId(id);
    }

    // Algoritmo da plataforma marca o histórico de cancelamento e recalcula a reputação do cliente
    const clientReputation = this.repository.recalculateClientReputation
      ? await this.repository.recalculateClientReputation(request.clientId)
      : undefined;

    // Deteção de padrão de cancelamentos abusivos (aplica cooldown temporário se excedido)
    const cancellationAbuse =
      this.antiFraudService && currentUser.role !== Role.ADMIN
        ? await this.antiFraudService.evaluateCancellationAbuse(
            request.clientId,
            currentUser.sub,
            ipAddress,
          )
        : undefined;

    const closedRoom = await this.chatRepository.softDeleteRoomByRequestId(id);
    if (closedRoom) {
      this.chatGateway.notifyRoomClosed(
        closedRoom.id,
        reason || 'Solicitação cancelada.',
      );
    }

    if (this.notificationsService && request.provider.userId) {
      await this.notificationsService.notifyUser({
        userId: request.provider.userId,
        type: 'request_update',
        title: 'Solicitação cancelada pelo cliente',
        body: `${request.clientName} cancelou "${request.serviceName}". O seu horário foi libertado na agenda.`,
        data: { requestId: id, clientReputation },
      });
    }

    this.logger.log(
      `[REQUEST_CANCELLED] Solicitação ${id} cancelada pelo Cliente (${currentUser.sub}) | Nova reputação: ${clientReputation?.score ?? 'N/A'} | Motivo: ${reason || 'N/A'} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REQUEST_CANCELLED',
      entity: 'Request',
      entityId: id,
      details: {
        reason: reason || 'N/A',
        cancelledBy: currentUser.sub,
        clientReputation,
      },
      ipAddress,
    });

    return {
      message: 'Solicitação de serviço cancelada com sucesso.',
      request: updated,
      ...(clientReputation ? { clientReputation } : {}),
      ...(cancellationAbuse?.abuseDetected
        ? { abuseCooldownUntil: cancellationAbuse.cooldownAppliedUntil }
        : {}),
    };
  }

  /**
   * Concluir serviço (Prestador ou Admin), aplicar Soft-Delete ao Chat Temporário
   * e executar a avaliação algorítmica positiva do cliente por serviço fechado sem cancelamento
   */
  async completeRequest(
    id: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<{
    message: string;
    request: Request;
    chatClosed: boolean;
    clientReputation?: any;
  }> {
    const request = await this.repository.findById(id);
    if (!request) {
      throw new NotFoundException('Solicitação de serviço não encontrada.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const isProvider =
        request.provider.userId === currentUser.sub ||
        request.providerId === currentUser.profileId;

      if (!isProvider) {
        throw new ForbiddenException(
          'Acesso negado: apenas o prestador associado pode concluir este serviço.',
        );
      }
    }

    if (request.status !== 'accepted') {
      throw new BadRequestException(
        `Apenas solicitações com estado "accepted" podem ser concluídas (estado atual: ${request.status}).`,
      );
    }

    const updated = await this.repository.update(id, {
      status: 'completed',
      completedAt: new Date(),
    });

    if (this.repository.releaseBookingSlotByRequestId) {
      await this.repository.releaseBookingSlotByRequestId(id);
    }

    // Algoritmo da plataforma avalia positivamente o cliente por serviço feito e fechado sem cancelamento
    const clientReputation = this.repository.recalculateClientReputation
      ? await this.repository.recalculateClientReputation(request.clientId)
      : undefined;

    const closedRoom = await this.chatRepository.softDeleteRoomByRequestId(id);
    if (closedRoom) {
      this.chatGateway.notifyRoomClosed(
        closedRoom.id,
        'Serviço concluído com sucesso. Chat arquivado.',
      );
    }

    if (this.notificationsService && request.client.userId) {
      await this.notificationsService.notifyUser({
        userId: request.client.userId,
        type: 'request_update',
        title: 'Serviço concluído com sucesso!',
        body: `${request.providerName} marcou "${request.serviceName}" como concluído. Já pode avaliar o prestador.`,
        data: { requestId: id },
      });
    }

    this.logger.log(
      `[REQUEST_COMPLETED] Serviço ${id} concluído pelo Prestador ${request.providerName} (${currentUser.sub}) | Reputação algorítmica do cliente atualizada: ${clientReputation?.score ?? 'N/A'} | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'REQUEST_COMPLETED',
      entity: 'Request',
      entityId: id,
      details: {
        clientId: request.clientId,
        providerId: request.providerId,
        chatClosedWithSoftDelete: true,
        clientReputation,
      },
      ipAddress,
    });

    return {
      message:
        'Serviço concluído com sucesso. O chat temporário foi arquivado e o cliente já pode submeter a sua avaliação.',
      request: updated,
      chatClosed: true,
      ...(clientReputation ? { clientReputation } : {}),
    };
  }
}

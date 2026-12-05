import {
  Injectable,
  Optional,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { ProvidersRepository } from './providers.repository.js';
import { ProviderMetricsService } from './provider-metrics.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CryptoUtils } from '../../common/utils/crypto.utils.js';
import { ImageUploadService } from '../../infra/upload/image/image-upload.service.js';
import { DocumentUploadService } from '../../infra/upload/doc/document-upload.service.js';
import { BackgroundCheckService } from '../../infra/verification/background-check.service.js';
import { CreateCatalogItemDto } from './dto/create-catalog-item.dto.js';
import { UpdateCatalogItemDto } from './dto/update-catalog-item.dto.js';
import { QueryCatalogDto } from './dto/query-catalog.dto.js';
import { QueryProvidersDto } from './dto/query-providers.dto.js';
import { ProviderOnboardingDto } from './dto/provider-onboarding.dto.js';
import { UpdateProviderProfileDto } from './dto/update-provider-profile.dto.js';
import { UpdateProviderCategoriesDto } from './dto/update-provider-categories.dto.js';
import { UpdateServiceAreaDto } from './dto/update-service-area.dto.js';
import { UpdateAvailabilityDto } from './dto/update-availability.dto.js';
import { BlockCalendarSlotDto } from './dto/block-calendar-slot.dto.js';
import { SubmitVerificationDto } from './dto/submit-verification.dto.js';
import { CreateProviderPostDto } from './dto/create-provider-post.dto.js';
import { CreateProviderCertificateDto } from './dto/create-provider-certificate.dto.js';
import {
  Role,
  ProviderCatalog,
  ProviderPost,
  ProviderCertificate,
  Profile,
  Prisma,
} from '../../generated/prisma/client.js';
import { JwtPayload } from '../../common/types/jwt-payload.type.js';

@Injectable()
export class ProvidersService {
  private readonly logger = new Logger(ProvidersService.name);

  constructor(
    private readonly repository: ProvidersRepository,
    private readonly auditService: AuditService,
    @Optional() private readonly metricsService?: ProviderMetricsService,
    @Optional() private readonly imageUploadService?: ImageUploadService,
    @Optional() private readonly documentUploadService?: DocumentUploadService,
    @Optional() private readonly backgroundCheckService?: BackgroundCheckService,
  ) {}

  /**
   * Listar todos os serviços de catálogo com filtros de busca e preço (Acessível a Clientes e Admins)
   */
  async listCatalog(query: QueryCatalogDto): Promise<{
    data: (ProviderCatalog & {
      provider: Pick<Profile, 'id' | 'name' | 'avatarUrl' | 'workArea' | 'phone'>;
    })[];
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

    let providerId = query.providerId;
    if (providerId) {
      const p = await this.repository.findProviderById(providerId);
      if (p) providerId = p.id;
    }

    const { items, total } = await this.repository.findCatalogItems({
      skip,
      take: limit,
      providerId,
      search: query.search,
      minPrice: query.minPrice,
      maxPrice: query.maxPrice,
    });

    return {
      data: items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Obter detalhes de um item específico do catálogo
   */
  async getCatalogItemById(id: string): Promise<
    ProviderCatalog & {
      provider: Pick<Profile, 'id' | 'name' | 'avatarUrl' | 'workArea' | 'phone' | 'bio'>;
    }
  > {
    const item = await this.repository.findCatalogItemById(id);
    if (!item) {
      throw new NotFoundException('Serviço de catálogo não encontrado.');
    }
    return item;
  }

  /**
   * Criar serviço de catálogo (Prestador cria para si; Admin cria e vincula a um prestador)
   */
  async createCatalogItem(
    dto: CreateCatalogItemDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<ProviderCatalog> {
    let targetProviderProfileId: string;

    if (currentUser.role === Role.ADMIN) {
      if (!dto.providerId) {
        throw new BadRequestException(
          'O administrador deve especificar o ID do prestador (providerId) a quem vincular este serviço.',
        );
      }
      const provider = await this.repository.findProviderById(dto.providerId);
      if (!provider) {
        throw new NotFoundException('Prestador de serviços indicado não foi encontrado.');
      }
      targetProviderProfileId = provider.id;
    } else if (currentUser.role === Role.PROVIDER) {
      let profileId = currentUser.profileId;
      if (!profileId) {
        const profile = await this.repository.findProfileByUserId(currentUser.sub);
        profileId = profile?.id;
      }
      if (!profileId) {
        throw tropicalProviderNotFound();
      }
      targetProviderProfileId = profileId;
    } else {
      throw new ForbiddenException(
        'Apenas prestadores de serviços e administradores têm permissão para adicionar serviços ao catálogo.',
      );
    }

    const created = await this.repository.createCatalogItem({
      providerId: targetProviderProfileId,
      name: dto.name.trim(),
      description: dto.description?.trim(),
      priceAmount: dto.priceAmount,
      currency: dto.currency || 'AOA',
      imageUrl: dto.imageUrl,
    });

    this.logger.log(
      `[SERVICE_CREATED] Serviço "${created.name}" (${created.priceAmount} AOA) criado e vinculado ao Prestador ${targetProviderProfileId} por ${currentUser.sub} (${currentUser.role}) | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'SERVICE_CATALOG_CREATED',
      entity: 'ProviderCatalog',
      entityId: created.id,
      details: {
        name: created.name,
        priceAmount: created.priceAmount,
        currency: created.currency,
        providerId: targetProviderProfileId,
        creatorRole: currentUser.role,
      },
      ipAddress,
    });

    return created;
  }

  /**
   * Atualizar serviço de catálogo (Prestador dono ou Admin)
   */
  async updateCatalogItem(
    id: string,
    dto: UpdateCatalogItemDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<ProviderCatalog> {
    const item = await this.repository.findCatalogItemById(id);
    if (!item) {
      throw new NotFoundException('Serviço de catálogo não encontrado.');
    }

    // Validação de posse: prestador só pode editar o seu próprio serviço; Admin pode editar qualquer um
    if (currentUser.role !== Role.ADMIN) {
      const isOwner =
        item.provider.userId === currentUser.sub ||
        item.providerId === currentUser.profileId;

      if (!isOwner) {
        throw new ForbiddenException(
          'Acesso negado: não tem permissão para modificar serviços de outro prestador.',
        );
      }
    }

    const updated = await this.repository.updateCatalogItem(id, {
      name: dto.name !== undefined ? dto.name.trim() : undefined,
      description: dto.description !== undefined ? dto.description.trim() : undefined,
      priceAmount: dto.priceAmount !== undefined ? dto.priceAmount : undefined,
      currency: dto.currency !== undefined ? dto.currency : undefined,
      imageUrl: dto.imageUrl !== undefined ? dto.imageUrl : undefined,
    });

    this.logger.log(
      `[SERVICE_UPDATED] Serviço ${id} ("${updated.name}") atualizado por ${currentUser.sub} (${currentUser.role}) | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'SERVICE_CATALOG_UPDATED',
      entity: 'ProviderCatalog',
      entityId: id,
      details: {
        previousName: item.name,
        newName: updated.name,
        priceAmount: updated.priceAmount,
        providerId: item.providerId,
      },
      ipAddress,
    });

    return updated;
  }

  /**
   * Eliminar serviço de catálogo (Prestador dono ou Admin)
   */
  async deleteCatalogItem(
    id: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<{ message: string }> {
    const item = await this.repository.findCatalogItemById(id);
    if (!item) {
      throw new NotFoundException('Serviço de catálogo não encontrado.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const isOwner =
        item.provider.userId === currentUser.sub ||
        item.providerId === currentUser.profileId;

      if (!isOwner) {
        throw new ForbiddenException(
          'Acesso negado: não tem permissão para eliminar serviços de outro prestador.',
        );
      }
    }

    await this.repository.deleteCatalogItem(id);

    this.logger.log(
      `[SERVICE_DELETED] Serviço ${id} ("${item.name}") eliminado por ${currentUser.sub} (${currentUser.role}) | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'SERVICE_CATALOG_DELETED',
      entity: 'ProviderCatalog',
      entityId: id,
      details: {
        name: item.name,
        providerId: item.providerId,
      },
      ipAddress,
    });

    return {
      message: 'Serviço removido do catálogo com sucesso.',
    };
  }

  /**
   * Listar catálogo do prestador autenticado
   */
  async getMyCatalog(currentUser: JwtPayload): Promise<ProviderCatalog[]> {
    let profileId = currentUser.profileId;
    if (!profileId) {
      const profile = await this.repository.findProfileByUserId(currentUser.sub);
      profileId = profile?.id;
    }
    if (!profileId) {
      throw tropicalProviderNotFound();
    }

    const { items } = await this.repository.findCatalogItems({
      skip: 0,
      take: 100,
      providerId: profileId,
    });

    return items;
  }

  /**
   * Descoberta de prestadores de serviços (Clientes e Admin)
   */
  async listProviders(query: QueryProvidersDto): Promise<{
    data: (Profile & { catalogItems: ProviderCatalog[] })[];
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

    const { providers, total } = await this.repository.findProviders({
      skip,
      take: limit,
      search: query.search,
      workArea: query.workArea,
      category: query.category,
      province: query.province,
      municipality: query.municipality,
      badge: query.badge,
      onlyAvailableNow: query.onlyAvailableNow,
      minRating: query.minRating,
      minPrice: query.minPrice,
      maxPrice: query.maxPrice,
      sortBy: query.sortBy,
    });

    return {
      data: providers,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Obter perfil completo de prestador e catálogo (respeita visibilidade pública para não-admins)
   */
  async getProviderById(
    id: string,
    currentUser?: JwtPayload,
  ): Promise<Profile & { catalogItems: ProviderCatalog[] }> {
    const onlyApproved = currentUser?.role !== Role.ADMIN;
    const provider = await this.repository.findProviderById(id, onlyApproved);
    if (!provider) {
      throw new NotFoundException('Prestador de serviços não encontrado.');
    }
    return provider;
  }

  private async resolveProviderProfileId(currentUser: JwtPayload): Promise<string> {
    if (currentUser.role !== Role.PROVIDER) {
      throw new ForbiddenException('Esta operação é exclusiva para prestadores de serviços.');
    }
    let profileId = currentUser.profileId;
    if (!profileId) {
      const profile = await this.repository.findProfileByUserId(currentUser.sub);
      profileId = profile?.id;
    }
    if (!profileId) {
      throw tropicalProviderNotFound();
    }
    return profileId;
  }

  /**
   * Completar onboarding do prestador e submeter perfil para aprovação administrativa
   */
  async completeOnboarding(
    dto: ProviderOnboardingDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<{ message: string; profile: Profile }> {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const existing = await this.repository.findProfileByUserId(currentUser.sub);

    const updated = await this.repository.completeOnboarding(profileId, {
      workArea: dto.workArea.trim(),
      workDescription: dto.workDescription.trim(),
      experienceTime: dto.experienceTime,
      bio: dto.bio !== undefined ? dto.bio.trim() : undefined,
      availability:
        dto.availability !== undefined
          ? (dto.availability as Prisma.InputJsonValue)
          : undefined,
      avatarUrl: dto.avatarUrl,
      autoAcceptMessage: dto.autoAcceptMessage?.trim(),
      onboardingCompleted: true,
      approvalStatus: existing?.approvalStatus === 'approved' ? 'approved' : 'pending',
      approvalRequestedAt: existing?.approvalStatus === 'approved' ? existing.approvalRequestedAt : new Date(),
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_ONBOARDING_COMPLETED',
      entity: 'Profile',
      entityId: profileId,
      details: { workArea: updated.workArea, approvalStatus: updated.approvalStatus },
      ipAddress,
    });

    return {
      message:
        updated.approvalStatus === 'approved'
          ? 'Perfil profissional atualizado com sucesso.'
          : 'Onboarding concluído! O seu perfil foi submetido para aprovação da administração.',
      profile: updated,
    };
  }

  // --- Portfólio (Posts) ---

  async listMyPosts(currentUser: JwtPayload): Promise<ProviderPost[]> {
    const profileId = await this.resolveProviderProfileId(currentUser);
    return this.repository.findPostsByProvider(profileId);
  }

  async addPost(
    dto: CreateProviderPostDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<ProviderPost> {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const post = await this.repository.createPost({
      providerId: profileId,
      imageUrl: dto.imageUrl,
      caption: dto.caption,
      highlightTitle: dto.highlightTitle,
      postType: dto.postType,
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_POST_CREATED',
      entity: 'ProviderPost',
      entityId: post.id,
      ipAddress,
    });

    return post;
  }

  async deletePost(
    postId: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<{ message: string }> {
    const post = await this.repository.findPostById(postId);
    if (!post) {
      throw new NotFoundException('Publicação de portfólio não encontrada.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const profileId = await this.resolveProviderProfileId(currentUser);
      if (post.providerId !== profileId) {
        throw new ForbiddenException('Não tem permissão para remover esta publicação.');
      }
    }

    await this.repository.deletePost(postId);

    if (post.imageUrl && this.imageUploadService) {
      await this.imageUploadService.deleteImageByUrl(post.imageUrl);
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_POST_DELETED',
      entity: 'ProviderPost',
      entityId: postId,
      ipAddress,
    });

    return { message: 'Publicação removida do portfólio com sucesso.' };
  }

  // --- Certificados ---

  async listMyCertificates(currentUser: JwtPayload): Promise<ProviderCertificate[]> {
    const profileId = await this.resolveProviderProfileId(currentUser);
    return this.repository.findCertificatesByProvider(profileId);
  }

  async addCertificate(
    dto: CreateProviderCertificateDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<ProviderCertificate> {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const cert = await this.repository.createCertificate({
      providerId: profileId,
      name: dto.name,
      fileUrl: dto.fileUrl,
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_CERTIFICATE_ADDED',
      entity: 'ProviderCertificate',
      entityId: cert.id,
      ipAddress,
    });

    return cert;
  }

  async deleteCertificate(
    certId: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ): Promise<{ message: string }> {
    const cert = await this.repository.findCertificateById(certId);
    if (!cert) {
      throw new NotFoundException('Certificado não encontrado.');
    }

    if (currentUser.role !== Role.ADMIN) {
      const profileId = await this.resolveProviderProfileId(currentUser);
      if (cert.providerId !== profileId) {
        throw new ForbiddenException('Não tem permissão para remover este certificado.');
      }
    }

    await this.repository.deleteCertificate(certId);

    if (cert.fileUrl && this.documentUploadService) {
      await this.documentUploadService.deleteDocumentByUrl(cert.fileUrl);
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_CERTIFICATE_DELETED',
      entity: 'ProviderCertificate',
      entityId: certId,
      ipAddress,
    });

    return { message: 'Certificado removido com sucesso.' };
  }

  // --- Atualização de Perfil Profissional (Especialidades, Descrição, Zona) ---

  async updateProviderProfile(
    dto: UpdateProviderProfileDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const updatePayload: Record<string, unknown> = {};

    if (dto.workArea !== undefined) updatePayload.workArea = dto.workArea.trim();
    if (dto.specialties !== undefined) {
      updatePayload.specialties = dto.specialties
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (dto.bio !== undefined) updatePayload.bio = dto.bio.trim();
    if (dto.workDescription !== undefined) {
      updatePayload.workDescription = dto.workDescription.trim();
    }
    if (dto.experienceTime !== undefined) updatePayload.experienceTime = dto.experienceTime;
    if (dto.serviceProvince !== undefined) {
      updatePayload.serviceProvince = dto.serviceProvince.trim();
    }
    if (dto.serviceMunicipalities !== undefined) {
      updatePayload.serviceMunicipalities = dto.serviceMunicipalities
        .map((m) => m.trim())
        .filter(Boolean);
    }
    if (dto.autoAcceptMessage !== undefined) {
      updatePayload.autoAcceptMessage = dto.autoAcceptMessage.trim();
    }

    const updated = await this.repository.updateProviderProfileFields(
      profileId,
      updatePayload,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_PROFILE_UPDATED',
      entity: 'Profile',
      entityId: profileId,
      details: { updatedFields: Object.keys(updatePayload) },
      ipAddress,
    });

    return {
      message: 'Perfil profissional atualizado com sucesso.',
      profile: updated,
    };
  }

  // --- Categorias N:N do Prestador ---

  async getMyCategories(currentUser: JwtPayload) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const links = await this.repository.findProviderCategories(profileId);
    return {
      providerId: profileId,
      total: links.length,
      categories: links.map((l: any) => l.category),
    };
  }

  async setMyCategories(
    dto: UpdateProviderCategoriesDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const uniqueInputs = Array.from(new Set(dto.categoryIds.map((c) => c.trim()))).filter(
      Boolean,
    );

    const foundCategories =
      await this.repository.findActiveCategoriesByIdsOrSlugs(uniqueInputs);

    if (foundCategories.length === 0) {
      throw new BadRequestException(
        'Nenhuma das categorias selecionadas foi encontrada ou encontra-se ativa.',
      );
    }

    const resolvedIds = foundCategories.map((c) => c.id);
    const links = await this.repository.replaceProviderCategories(
      profileId,
      resolvedIds,
    );

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_CATEGORIES_UPDATED',
      entity: 'Profile',
      entityId: profileId,
      details: { categoryIds: resolvedIds },
      ipAddress,
    });

    return {
      message: 'Categorias de serviço do prestador atualizadas com sucesso.',
      categories: links.map((l: any) => l.category),
    };
  }

  // --- Área Geográfica de Atuação ---

  async updateServiceArea(
    dto: UpdateServiceAreaDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const municipalities = Array.from(
      new Set(dto.serviceMunicipalities.map((m) => m.trim()).filter(Boolean)),
    );

    const updated = await this.repository.updateProviderProfileFields(profileId, {
      serviceProvince: dto.serviceProvince.trim(),
      serviceMunicipalities: municipalities,
      ...(dto.serviceRadiusKm !== undefined
        ? { serviceRadiusKm: dto.serviceRadiusKm }
        : {}),
      ...(dto.baseLatitude !== undefined ? { baseLatitude: dto.baseLatitude } : {}),
      ...(dto.baseLongitude !== undefined ? { baseLongitude: dto.baseLongitude } : {}),
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_SERVICE_AREA_UPDATED',
      entity: 'Profile',
      entityId: profileId,
      details: {
        serviceProvince: dto.serviceProvince,
        serviceMunicipalities: municipalities,
        serviceRadiusKm: dto.serviceRadiusKm ?? null,
      },
      ipAddress,
    });

    return {
      message: 'Área geográfica de atuação atualizada com sucesso.',
      serviceArea: {
        serviceProvince: (updated as any).serviceProvince,
        serviceMunicipalities: (updated as any).serviceMunicipalities,
        serviceRadiusKm: (updated as any).serviceRadiusKm,
        baseLatitude: (updated as any).baseLatitude,
        baseLongitude: (updated as any).baseLongitude,
      },
    };
  }

  // --- Disponibilidade / Horário de Trabalho ---

  async updateAvailability(
    dto: UpdateAvailabilityDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    if (dto.start >= dto.end) {
      throw new BadRequestException(
        'A hora de início (start) deve ser anterior à hora de término (end).',
      );
    }

    const profileId = await this.resolveProviderProfileId(currentUser);
    const availabilityPayload = {
      days: Array.from(new Set(dto.days)).sort((a, b) => a - b),
      start: dto.start,
      end: dto.end,
      timezone: dto.timezone || 'Africa/Luanda',
      blockedDates: dto.blockedDates || [],
    };

    const updated = await this.repository.updateProviderProfileFields(profileId, {
      availability: availabilityPayload,
      isAvailableNow: dto.isAvailableNow !== undefined ? dto.isAvailableNow : true,
      ...(dto.maxConcurrentBookings !== undefined
        ? { maxConcurrentBookings: dto.maxConcurrentBookings }
        : {}),
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_AVAILABILITY_UPDATED',
      entity: 'Profile',
      entityId: profileId,
      details: {
        days: availabilityPayload.days,
        start: availabilityPayload.start,
        end: availabilityPayload.end,
        isAvailableNow: (updated as any).isAvailableNow,
        maxConcurrentBookings: (updated as any).maxConcurrentBookings ?? 1,
      },
      ipAddress,
    });

    return {
      message: 'Horário de trabalho e disponibilidade atualizados com sucesso.',
      availability: updated.availability,
      isAvailableNow: (updated as any).isAvailableNow,
      maxConcurrentBookings: (updated as any).maxConcurrentBookings ?? 1,
    };
  }

  async getProviderAvailability(idOrUserId: string) {
    const provider = await this.repository.findProviderById(idOrUserId, false);
    if (!provider) {
      throw new NotFoundException('Prestador de serviços não encontrado.');
    }

    return {
      providerId: provider.id,
      name: provider.name,
      availability: provider.availability || null,
      isAvailableNow: (provider as any).isAvailableNow ?? true,
      maxConcurrentBookings: (provider as any).maxConcurrentBookings ?? 1,
    };
  }

  /**
   * Calendário de disponibilidade do prestador (horário semanal + datas bloqueadas + slots ocupados)
   */
  async getProviderCalendar(idOrUserId: string, fromStr?: string, toStr?: string) {
    const provider = await this.repository.findProviderById(idOrUserId, false);
    if (!provider) {
      throw new NotFoundException('Prestador de serviços não encontrado.');
    }

    const from = fromStr ? new Date(fromStr) : new Date();
    if (Number.isNaN(from.getTime())) {
      throw new BadRequestException('Parâmetro "from" inválido. Use formato YYYY-MM-DD ou ISO 8601.');
    }
    from.setHours(0, 0, 0, 0);

    const to = toStr
      ? new Date(toStr)
      : new Date(from.getTime() + 14 * 24 * 60 * 60 * 1000);
    if (Number.isNaN(to.getTime()) || to <= from) {
      throw new BadRequestException('Parâmetro "to" inválido ou anterior a "from".');
    }

    const slots = await this.repository.findScheduleSlots(provider.id, from, to);
    const availability = (provider.availability as any) || {
      days: [1, 2, 3, 4, 5, 6],
      start: '08:00',
      end: '18:00',
      timezone: 'Africa/Luanda',
      blockedDates: [],
    };
    const blockedDatesSet = new Set<string>(availability.blockedDates || []);
    const maxConcurrent = (provider as any).maxConcurrentBookings ?? 1;

    const days: Array<{
      date: string;
      dayOfWeek: number;
      isWorkingDay: boolean;
      isBlockedDate: boolean;
      workingHours: { start: string; end: string } | null;
      reservedSlots: Array<{
        id: string;
        startAt: Date;
        endAt: Date;
        slotType: string;
        note: string | null;
      }>;
    }> = [];

    const cursor = new Date(from);
    let safety = 0;
    while (cursor <= to && safety < 62) {
      safety += 1;
      const dateKey = cursor.toISOString().slice(0, 10);
      const jsDay = cursor.getUTCDay();
      const isoDay = jsDay === 0 ? 7 : jsDay;
      const isWorkingDay = Array.isArray(availability.days)
        ? availability.days.includes(isoDay)
        : true;
      const isBlockedDate = blockedDatesSet.has(dateKey);

      const dayStart = new Date(`${dateKey}T00:00:00.000Z`);
      const dayEnd = new Date(`${dateKey}T23:59:59.999Z`);

      const daySlots = slots
        .filter((s) => s.startAt <= dayEnd && s.endAt >= dayStart)
        .map((s) => ({
          id: s.id,
          startAt: s.startAt,
          endAt: s.endAt,
          slotType: s.slotType,
          note: s.note,
        }));

      days.push({
        date: dateKey,
        dayOfWeek: isoDay,
        isWorkingDay,
        isBlockedDate,
        workingHours:
          isWorkingDay && !isBlockedDate
            ? { start: availability.start || '08:00', end: availability.end || '18:00' }
            : null,
        reservedSlots: daySlots,
      });

      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    return {
      providerId: provider.id,
      name: provider.name,
      timezone: availability.timezone || 'Africa/Luanda',
      isAvailableNow: (provider as any).isAvailableNow ?? true,
      maxConcurrentBookings: maxConcurrent,
      range: { from: from.toISOString(), to: to.toISOString() },
      days,
    };
  }

  /**
   * Bloquear manualmente um intervalo de horário na agenda do prestador
   */
  async blockCalendarSlot(
    dto: BlockCalendarSlotDto,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const startAt = new Date(dto.startAt);
    const endAt = new Date(dto.endAt);

    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || endAt <= startAt) {
      throw new BadRequestException(
        'Intervalo de horário inválido: endAt deve ser posterior a startAt.',
      );
    }

    const slot = await this.repository.createManualBlockSlot({
      providerId: profileId,
      startAt,
      endAt,
      note: dto.note,
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_CALENDAR_BLOCKED',
      entity: 'ProviderScheduleSlot',
      entityId: slot.id,
      details: { startAt: startAt.toISOString(), endAt: endAt.toISOString(), note: dto.note },
      ipAddress,
    });

    return {
      message: 'Horário bloqueado na agenda com sucesso.',
      slot,
    };
  }

  /**
   * Remover bloqueio manual da agenda
   */
  async unblockCalendarSlot(
    slotId: string,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const slot = await this.repository.findScheduleSlotById(slotId);
    if (!slot || slot.status !== 'active') {
      throw new NotFoundException('Bloqueio de agenda não encontrado.');
    }
    if (slot.providerId !== profileId && currentUser.role !== Role.ADMIN) {
      throw new ForbiddenException('Não tem permissão para remover este bloqueio.');
    }
    if (slot.slotType !== 'manual_block') {
      throw new BadRequestException(
        'Apenas bloqueios manuais podem ser removidos diretamente. Para reservas, utilize cancelamento ou reagendamento.',
      );
    }

    await this.repository.releaseScheduleSlot(slotId);

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_CALENDAR_UNBLOCKED',
      entity: 'ProviderScheduleSlot',
      entityId: slotId,
      ipAddress,
    });

    return { message: 'Bloqueio removido e horário novamente disponível.' };
  }

  /**
   * Sincronização de agenda do prestador (múltiplos pedidos simultâneos + capacidade + conflitos)
   */
  async getMyAgenda(currentUser: JwtPayload, fromStr?: string, toStr?: string) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const provider = await this.repository.findProviderById(profileId, false);
    const maxConcurrent = (provider as any)?.maxConcurrentBookings ?? 1;

    const from = fromStr ? new Date(fromStr) : new Date();
    const to = toStr
      ? new Date(toStr)
      : new Date(from.getTime() + 30 * 24 * 60 * 60 * 1000);

    const [slots, bookings] = await Promise.all([
      this.repository.findScheduleSlots(profileId, from, to),
      this.repository.findUpcomingAgendaBookings(profileId, from, to),
    ]);

    // Detectar sobreposições entre slots ativos para visibilidade de pedidos simultâneos
    const overlappingPairs: Array<{ slotA: string; slotB: string; startAt: Date; endAt: Date }> = [];
    for (let i = 0; i < slots.length; i++) {
      for (let j = i + 1; j < slots.length; j++) {
        if (slots[i].startAt < slots[j].endAt && slots[i].endAt > slots[j].startAt) {
          overlappingPairs.push({
            slotA: slots[i].id,
            slotB: slots[j].id,
            startAt: new Date(Math.max(slots[i].startAt.getTime(), slots[j].startAt.getTime())),
            endAt: new Date(Math.min(slots[i].endAt.getTime(), slots[j].endAt.getTime())),
          });
        }
      }
    }

    return {
      providerId: profileId,
      maxConcurrentBookings: maxConcurrent,
      range: { from: from.toISOString(), to: to.toISOString() },
      summary: {
        totalActiveBookings: bookings.length,
        totalBlockedSlots: slots.filter((s) => s.slotType === 'manual_block').length,
        totalReservedSlots: slots.filter((s) => s.slotType === 'booking').length,
        simultaneousOverlaps: overlappingPairs.length,
      },
      bookings,
      slots,
      overlappingPairs,
    };
  }

  // --- Upload real de Portfólio (multipart/form-data) ---

  async uploadPortfolioImage(
    file: Express.Multer.File | undefined,
    meta: { caption?: string; highlightTitle?: string; postType?: string },
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    if (!this.imageUploadService) {
      throw new BadRequestException('Serviço de upload de imagens não disponível.');
    }

    const profileId = await this.resolveProviderProfileId(currentUser);
    const uploaded = await this.imageUploadService.saveImage(file, 'portfolio');

    const post = await this.repository.createPost({
      providerId: profileId,
      imageUrl: uploaded.url,
      caption: meta.caption,
      highlightTitle: meta.highlightTitle,
      postType: meta.postType === 'story' ? 'story' : 'post',
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_PORTFOLIO_UPLOADED',
      entity: 'ProviderPost',
      entityId: post.id,
      details: { imageUrl: uploaded.url, size: uploaded.size },
      ipAddress,
    });

    return {
      message: 'Foto adicionada ao portfólio com sucesso.',
      post,
    };
  }

  // --- Upload real de Documentos & Certificações (multipart/form-data) ---

  async uploadCertificateDocument(
    file: Express.Multer.File | undefined,
    meta: { name?: string; documentType?: string },
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    if (!this.documentUploadService) {
      throw new BadRequestException('Serviço de upload de documentos não disponível.');
    }

    const profileId = await this.resolveProviderProfileId(currentUser);
    const uploaded = await this.documentUploadService.saveDocument(file, 'certificates');

    const cert = await this.repository.createCertificate({
      providerId: profileId,
      name: meta.name || file?.originalname || 'Documento Profissional',
      documentType: meta.documentType || 'certificate',
      fileUrl: uploaded.url,
    });

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_DOCUMENT_UPLOADED',
      entity: 'ProviderCertificate',
      entityId: cert.id,
      details: { fileUrl: uploaded.url, documentType: meta.documentType || 'certificate' },
      ipAddress,
    });

    return {
      message: 'Documento/certificação carregado com sucesso.',
      certificate: cert,
    };
  }

  // --- Verificação de Documentos & Antecedentes (Adapter Externo + Revisão Admin) ---

  async submitVerification(
    dto: SubmitVerificationDto,
    file: Express.Multer.File | undefined,
    currentUser: JwtPayload,
    ipAddress?: string,
  ) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const profile = await this.repository.findProfileByUserId(currentUser.sub);

    let documentUrl = dto.documentUrl;
    if (file && this.documentUploadService) {
      const uploaded = await this.documentUploadService.saveDocument(
        file,
        'verifications',
      );
      documentUrl = uploaded.url;
    }

    if (!documentUrl) {
      throw new BadRequestException(
        'Envie o ficheiro do documento no campo "file" ou informe um "documentUrl" válido.',
      );
    }

    const externalCheck = this.backgroundCheckService
      ? await this.backgroundCheckService.submitVerification({
          providerId: profileId,
          providerName: profile?.name || currentUser.name || 'Prestador',
          verificationType: dto.verificationType,
          documentNumber: dto.documentNumber,
          documentUrl,
        })
      : {
          externalProvider: 'manual_review',
          externalRef: `MAN-${Date.now()}`,
          status: 'in_review' as const,
          rawResponse: { mode: 'manual_review' },
        };

    const encryptedDocNumber = dto.documentNumber?.trim()
      ? CryptoUtils.encryptSensitive(dto.documentNumber.trim())
      : undefined;

    const verification = await this.repository.createVerification({
      providerId: profileId,
      verificationType: dto.verificationType,
      documentNumber: encryptedDocNumber,
      documentUrl,
      status: externalCheck.status,
      externalProvider: externalCheck.externalProvider,
      externalRef: externalCheck.externalRef,
      externalResult: externalCheck.rawResponse,
      verifiedAt: externalCheck.status === 'verified' ? new Date() : null,
    });

    if (externalCheck.status === 'verified' && this.metricsService) {
      await this.metricsService.recalculateAndSyncBadges(profileId);
    }

    await this.auditService.log({
      userId: currentUser.sub,
      action: 'PROVIDER_VERIFICATION_SUBMITTED',
      entity: 'ProviderVerification',
      entityId: verification.id,
      details: {
        verificationType: dto.verificationType,
        externalProvider: externalCheck.externalProvider,
        externalRef: externalCheck.externalRef,
        status: externalCheck.status,
      },
      ipAddress,
    });

    return {
      message:
        externalCheck.status === 'verified'
          ? 'Documento verificado automaticamente com sucesso!'
          : 'Documento submetido com sucesso para verificação documental/antecedentes.',
      verification,
    };
  }

  async listMyVerifications(currentUser: JwtPayload) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    const items = await this.repository.findVerificationsByProvider(profileId);
    return items.map((v: any) => ({
      ...v,
      documentNumber: v.documentNumber
        ? CryptoUtils.maskSensitive(v.documentNumber, 3, 3)
        : null,
    }));
  }

  // --- Estatísticas e Selos (Badges) ---

  async getMyStats(currentUser: JwtPayload) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    return this.getProviderStats(profileId);
  }

  async getProviderStats(idOrUserId: string) {
    if (!this.metricsService) {
      throw new BadRequestException('Serviço de métricas não disponível.');
    }
    return this.metricsService.getProviderStats(idOrUserId);
  }

  async getProviderBadges(idOrUserId: string) {
    if (!this.metricsService) {
      throw new BadRequestException('Serviço de selos/badges não disponível.');
    }
    return this.metricsService.recalculateAndSyncBadges(idOrUserId);
  }

  async recalculateMyBadges(currentUser: JwtPayload) {
    const profileId = await this.resolveProviderProfileId(currentUser);
    return this.getProviderBadges(profileId);
  }
}

function tropicalProviderNotFound(): NotFoundException {
  return new NotFoundException(
    'Perfil de prestador não encontrado. Certifique-se de que a sua conta de prestador está ativa.',
  );
}

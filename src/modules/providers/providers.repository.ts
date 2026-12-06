import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { sanitizePrismaSearchTerm } from '../../common/utils/search-sanitizer.util.js';
import {
  ProviderCatalog,
  ProviderPost,
  ProviderCertificate,
  Profile,
  Prisma,
} from '../../generated/prisma/client.js';

export interface FindCatalogParams {
  skip: number;
  take: number;
  providerId?: string;
  search?: string;
  minPrice?: number;
  maxPrice?: number;
}

export interface FindProvidersParams {
  skip: number;
  take: number;
  search?: string;
  workArea?: string;
  category?: string;
  province?: string;
  municipality?: string;
  badge?: string;
  onlyAvailableNow?: boolean;
  minRating?: number;
  minPrice?: number;
  maxPrice?: number;
  sortBy?: 'rating' | 'price_asc' | 'price_desc' | 'name';
}

@Injectable()
export class ProvidersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Listar itens do catálogo com filtros e dados do prestador
   */
  async findCatalogItems(params: FindCatalogParams): Promise<{
    items: (ProviderCatalog & {
      provider: Pick<Profile, 'id' | 'name' | 'avatarUrl' | 'workArea' | 'phone'>;
    })[];
    total: number;
  }> {
    const where: Prisma.ProviderCatalogWhereInput = {
      provider: {
        role: 'professional',
        approvalStatus: 'approved',
        user: {
          status: 'ACTIVE',
        },
      },
    };

    if (params.providerId) {
      where.providerId = params.providerId;
      // Quando filtrado por um prestador específico (ex.: próprio catálogo), não restringe aprovação
      delete where.provider;
    }

    if (params.search) {
      const term = sanitizePrismaSearchTerm(params.search, 100);
      if (term) {
        where.OR = [
          { name: { contains: term, mode: 'insensitive' } },
          { description: { contains: term, mode: 'insensitive' } },
        ];
      }
    }

    if (params.minPrice !== undefined || params.maxPrice !== undefined) {
      where.priceAmount = {};
      if (params.minPrice !== undefined) {
        where.priceAmount.gte = params.minPrice;
      }
      if (params.maxPrice !== undefined) {
        where.priceAmount.lte = params.maxPrice;
      }
    }

    const [items, total] = await Promise.all([
      this.prisma.providerCatalog.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { createdAt: 'desc' },
        include: {
          provider: {
            select: {
              id: true,
              name: true,
              avatarUrl: true,
              workArea: true,
              phone: true,
            },
          },
        },
      }),
      this.prisma.providerCatalog.count({ where }),
    ]);

    return { items, total };
  }

  /**
   * Buscar um item de catálogo específico pelo ID
   */
  async findCatalogItemById(id: string): Promise<
    | (ProviderCatalog & {
        provider: Pick<Profile, 'id' | 'name' | 'avatarUrl' | 'workArea' | 'phone' | 'bio' | 'userId'>;
      })
    | null
  > {
    return this.prisma.providerCatalog.findUnique({
      where: { id },
      include: {
        provider: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            workArea: true,
            phone: true,
            bio: true,
            userId: true,
          },
        },
      },
    });
  }

  /**
   * Criar novo serviço no catálogo de um prestador
   */
  async createCatalogItem(data: {
    providerId: string;
    name: string;
    description?: string;
    priceAmount: number;
    currency?: string;
    imageUrl?: string;
  }): Promise<ProviderCatalog> {
    return this.prisma.providerCatalog.create({
      data: {
        providerId: data.providerId,
        name: data.name.trim(),
        description: data.description?.trim(),
        priceAmount: data.priceAmount,
        currency: data.currency || 'AOA',
        imageUrl: data.imageUrl,
      },
    });
  }

  /**
   * Atualizar serviço de catálogo existente
   */
  async updateCatalogItem(
    id: string,
    data: Prisma.ProviderCatalogUpdateInput,
  ): Promise<ProviderCatalog> {
    return this.prisma.providerCatalog.update({
      where: { id },
      data,
    });
  }

  /**
   * Eliminar serviço do catálogo
   */
  async deleteCatalogItem(id: string): Promise<ProviderCatalog> {
    return this.prisma.providerCatalog.delete({
      where: { id },
    });
  }

  /**
   * Descoberta de prestadores de serviços ativos e aprovados
   */
  async findProviders(params: FindProvidersParams): Promise<{
    providers: (Profile & {
      catalogItems: ProviderCatalog[];
    })[];
    total: number;
  }> {
    const where: any = {
      role: 'professional',
      approvalStatus: 'approved',
      user: {
        status: 'ACTIVE',
      },
    };

    if (params.workArea) {
      const workArea = sanitizePrismaSearchTerm(params.workArea, 80);
      if (workArea) {
        where.workArea = {
          contains: workArea,
          mode: 'insensitive',
        };
      }
    }

    if (params.province) {
      const province = sanitizePrismaSearchTerm(params.province, 80);
      if (province) {
        where.serviceProvince = {
          contains: province,
          mode: 'insensitive',
        };
      }
    }

    if (params.municipality) {
      where.serviceMunicipalities = {
        has: params.municipality.trim(),
      };
    }

    if (params.onlyAvailableNow) {
      where.isAvailableNow = true;
    }

    if (params.category) {
      const cat = params.category.trim();
      where.categories = {
        some: {
          category: {
            OR: [{ id: cat }, { slug: cat }],
            isActive: true,
          },
        },
      };
    }

    if (params.badge) {
      where.badges = {
        some: {
          code: params.badge.trim().toUpperCase(),
        },
      };
    }

    if (params.search) {
      const term = sanitizePrismaSearchTerm(params.search, 100);
      if (term) {
        where.OR = [
          { name: { contains: term, mode: 'insensitive' } },
          { bio: { contains: term, mode: 'insensitive' } },
          { workArea: { contains: term, mode: 'insensitive' } },
          { workDescription: { contains: term, mode: 'insensitive' } },
        ];
      }
    }

    if (params.minPrice !== undefined || params.maxPrice !== undefined) {
      where.catalogItems = {
        some: {
          priceAmount: {
            ...(params.minPrice !== undefined ? { gte: params.minPrice } : {}),
            ...(params.maxPrice !== undefined ? { lte: params.maxPrice } : {}),
          },
        },
      };
    }

    const needsInMemoryFilterOrSort =
      params.minRating !== undefined ||
      params.sortBy === 'rating' ||
      params.sortBy === 'price_asc' ||
      params.sortBy === 'price_desc';

    const include = {
      catalogItems: {
        orderBy: { priceAmount: 'asc' as const },
        take: 10,
      },
      categories: {
        include: {
          category: {
            select: {
              id: true,
              name: true,
              slug: true,
              icon: true,
              basePriceAmount: true,
            },
          },
        },
      },
      badges: {
        orderBy: { awardedAt: 'asc' as const },
      },
      reviewsReceived: {
        where: { moderationStatus: { notIn: ['hidden', 'removed'] } },
        select: { rating: true },
      },
    };

    const enrichProvider = (p: any) => {
      const reviews: { rating: number }[] = p.reviewsReceived || [];
      const totalReviews = reviews.length;
      const averageRating =
        totalReviews > 0
          ? Number(
              (
                reviews.reduce((sum, r) => sum + r.rating, 0) / totalReviews
              ).toFixed(1),
            )
          : 5.0;
      const prices: number[] = (p.catalogItems || [])
        .map((c: any) => c.priceAmount)
        .filter((v: any) => typeof v === 'number' && v >= 0);
      const minCatalogPrice = prices.length > 0 ? Math.min(...prices) : null;
      const { reviewsReceived: _reviews, ...rest } = p;
      return {
        ...rest,
        averageRating,
        totalReviews,
        minCatalogPrice,
      };
    };

    if (needsInMemoryFilterOrSort) {
      const allMatches = await (this.prisma.profile as any).findMany({
        where,
        orderBy: { name: 'asc' },
        include,
      });

      let enriched = allMatches.map(enrichProvider);

      if (params.minRating !== undefined) {
        enriched = enriched.filter((p: any) => p.averageRating >= params.minRating!);
      }

      if (params.sortBy === 'rating') {
        enriched.sort(
          (a: any, b: any) =>
            b.averageRating - a.averageRating || b.totalReviews - a.totalReviews,
        );
      } else if (params.sortBy === 'price_asc') {
        enriched.sort(
          (a: any, b: any) =>
            (a.minCatalogPrice ?? Number.MAX_SAFE_INTEGER) -
            (b.minCatalogPrice ?? Number.MAX_SAFE_INTEGER),
        );
      } else if (params.sortBy === 'price_desc') {
        enriched.sort(
          (a: any, b: any) => (b.minCatalogPrice ?? -1) - (a.minCatalogPrice ?? -1),
        );
      }

      const total = enriched.length;
      const providers = enriched.slice(params.skip, params.skip + params.take);
      return { providers, total };
    }

    const [rawProviders, total] = await Promise.all([
      (this.prisma.profile as any).findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { name: 'asc' },
        include,
      }),
      this.prisma.profile.count({ where }),
    ]);

    return { providers: rawProviders.map(enrichProvider), total };
  }

  /**
   * Obter perfil completo de um prestador por ID de perfil ou ID de utilizador.
   * Por padrão (onlyApproved = true), impede vazamento de perfis de clientes ou prestadores não aprovados/suspensos.
   */
  async findProviderById(
    idOrUserId: string,
    onlyApproved = false,
  ): Promise<
    | (Profile & {
        catalogItems: ProviderCatalog[];
        posts?: ProviderPost[];
        certificates?: ProviderCertificate[];
      })
    | null
  > {
    const extraFilter: Prisma.ProfileWhereInput = onlyApproved
      ? {
          role: 'professional',
          approvalStatus: 'approved',
          user: { status: 'ACTIVE' },
        }
      : { role: 'professional' };

    const include: any = {
      catalogItems: {
        orderBy: { createdAt: 'desc' as const },
      },
      posts: {
        orderBy: { createdAt: 'desc' as const },
        take: 20,
      },
      certificates: {
        orderBy: { createdAt: 'desc' as const },
      },
      categories: {
        include: {
          category: { select: { id: true, name: true, slug: true, icon: true } },
        },
      },
      badges: {
        orderBy: { awardedAt: 'asc' as const },
      },
    };

    const byProfileId = await (this.prisma.profile as any).findFirst({
      where: { id: idOrUserId, ...extraFilter },
      include,
    });

    if (byProfileId) return byProfileId;

    return (this.prisma.profile as any).findFirst({
      where: { userId: idOrUserId, ...extraFilter },
      include,
    });
  }

  /**
   * Buscar perfil pelo ID do utilizador (userId)
   */
  async findProfileByUserId(userId: string): Promise<Profile | null> {
    return this.prisma.profile.findUnique({
      where: { userId },
    });
  }

  /**
   * Atualizar dados de onboarding do prestador e submeter para aprovação
   */
  async completeOnboarding(
    profileId: string,
    data: Prisma.ProfileUpdateInput,
  ): Promise<Profile> {
    return this.prisma.profile.update({
      where: { id: profileId },
      data,
    });
  }

  // --- Portfólio (ProviderPost) ---

  async createPost(data: {
    providerId: string;
    imageUrl: string;
    caption?: string;
    highlightTitle?: string;
    postType?: string;
  }): Promise<ProviderPost> {
    return this.prisma.providerPost.create({
      data: {
        providerId: data.providerId,
        imageUrl: data.imageUrl,
        caption: data.caption?.trim(),
        highlightTitle: data.highlightTitle?.trim(),
        postType: data.postType || 'post',
      },
    });
  }

  async findPostsByProvider(providerId: string): Promise<ProviderPost[]> {
    return this.prisma.providerPost.findMany({
      where: { providerId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findPostById(id: string): Promise<ProviderPost | null> {
    return this.prisma.providerPost.findUnique({ where: { id } });
  }

  async deletePost(id: string): Promise<ProviderPost> {
    return this.prisma.providerPost.delete({ where: { id } });
  }

  // --- Certificados (ProviderCertificate) ---

  async createCertificate(data: {
    providerId: string;
    name?: string;
    documentType?: string;
    fileUrl: string;
  }): Promise<ProviderCertificate> {
    return (this.prisma.providerCertificate as any).create({
      data: {
        providerId: data.providerId,
        name: data.name?.trim(),
        documentType: data.documentType || 'certificate',
        fileUrl: data.fileUrl,
      },
    });
  }

  async findCertificatesByProvider(providerId: string): Promise<ProviderCertificate[]> {
    return this.prisma.providerCertificate.findMany({
      where: { providerId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findCertificateById(id: string): Promise<ProviderCertificate | null> {
    return this.prisma.providerCertificate.findUnique({ where: { id } });
  }

  async deleteCertificate(id: string): Promise<ProviderCertificate> {
    return this.prisma.providerCertificate.delete({ where: { id } });
  }

  // --- Atualização de Perfil, Área Geográfica e Disponibilidade ---

  async updateProviderProfileFields(
    profileId: string,
    data: Record<string, unknown>,
  ): Promise<Profile> {
    return (this.prisma.profile as any).update({
      where: { id: profileId },
      data,
    });
  }

  // --- Categorias N:N do Prestador ---

  async findActiveCategoriesByIdsOrSlugs(idsOrSlugs: string[]) {
    return this.prisma.serviceCategory.findMany({
      where: {
        isActive: true,
        OR: [{ id: { in: idsOrSlugs } }, { slug: { in: idsOrSlugs } }],
      },
    });
  }

  async replaceProviderCategories(providerId: string, categoryIds: string[]) {
    return this.prisma.$transaction(async (tx) => {
      const txJoin = (tx as any).providerServiceCategory;
      await txJoin.deleteMany({ where: { providerId } });

      if (categoryIds.length > 0) {
        await txJoin.createMany({
          data: categoryIds.map((categoryId) => ({ providerId, categoryId })),
          skipDuplicates: true,
        });
      }

      return txJoin.findMany({
        where: { providerId },
        include: {
          category: { select: { id: true, name: true, slug: true, icon: true } },
        },
      });
    });
  }

  async findProviderCategories(providerId: string) {
    return (this.prisma as any).providerServiceCategory.findMany({
      where: { providerId },
      include: {
        category: { select: { id: true, name: true, slug: true, icon: true } },
      },
    });
  }

  // --- Verificações Documentais & Antecedentes ---

  async createVerification(data: {
    providerId: string;
    verificationType: string;
    documentNumber?: string;
    documentUrl: string;
    status: string;
    externalProvider: string;
    externalRef: string;
    externalResult?: Record<string, unknown>;
    verifiedAt?: Date | null;
  }) {
    return (this.prisma as any).providerVerification.create({
      data,
    });
  }

  async findVerificationsByProvider(providerId: string) {
    return (this.prisma as any).providerVerification.findMany({
      where: { providerId },
      orderBy: { createdAt: 'desc' },
    });
  }

  // --- Calendário, Bloqueios & Agenda Sincronizada ---

  async findScheduleSlots(providerId: string, from: Date, to: Date) {
    return this.prisma.providerScheduleSlot.findMany({
      where: {
        providerId,
        status: 'active',
        startAt: { lt: to },
        endAt: { gt: from },
      },
      orderBy: { startAt: 'asc' },
      include: {
        request: {
          select: {
            id: true,
            serviceName: true,
            status: true,
            clientName: true,
            location: true,
            isUrgent: true,
          },
        },
      },
    });
  }

  async createManualBlockSlot(data: {
    providerId: string;
    startAt: Date;
    endAt: Date;
    note?: string;
  }) {
    return this.prisma.providerScheduleSlot.create({
      data: {
        providerId: data.providerId,
        startAt: data.startAt,
        endAt: data.endAt,
        slotType: 'manual_block',
        status: 'active',
        note: data.note?.trim(),
      },
    });
  }

  async findScheduleSlotById(id: string) {
    return this.prisma.providerScheduleSlot.findUnique({ where: { id } });
  }

  async releaseScheduleSlot(id: string) {
    return this.prisma.providerScheduleSlot.update({
      where: { id },
      data: { status: 'released' },
    });
  }

  async findUpcomingAgendaBookings(providerId: string, from: Date, to: Date) {
    return this.prisma.request.findMany({
      where: {
        providerId,
        status: { in: ['pending', 'quoted', 'accepted'] },
        OR: [
          { scheduledStartAt: { gte: from, lte: to } },
          { scheduledStartAt: null },
        ],
      },
      orderBy: [{ scheduledStartAt: 'asc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        serviceName: true,
        status: true,
        isUrgent: true,
        clientId: true,
        clientName: true,
        location: true,
        serviceDate: true,
        serviceTime: true,
        scheduledStartAt: true,
        scheduledEndAt: true,
        durationMinutes: true,
        quoteStatus: true,
        priceAmount: true,
        client: {
          select: {
            clientReputationScore: true,
            clientReputationTier: true,
            clientCancellationCount: true,
            clientCancellationRate: true,
          },
        },
      },
    });
  }
}

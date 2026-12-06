import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { sanitizePrismaSearchTerm } from '../../common/utils/search-sanitizer.util.js';
import {
  ServiceCategory,
  ServiceSubcategory,
  Prisma,
} from '../../generated/prisma/client.js';

export interface FindCategoriesParams {
  skip: number;
  take: number;
  search?: string;
  isActive?: boolean;
  minPrice?: number;
  maxPrice?: number;
  includeSubcategories?: boolean;
}

@Injectable()
export class ServiceCategoryRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findMany(params: FindCategoriesParams): Promise<{
    items: (ServiceCategory & { subcategories?: ServiceSubcategory[] })[];
    total: number;
  }> {
    const where: Prisma.ServiceCategoryWhereInput = {};

    if (params.isActive !== undefined) {
      where.isActive = params.isActive;
    }

    if (params.minPrice !== undefined || params.maxPrice !== undefined) {
      where.basePriceAmount = {};
      if (params.minPrice !== undefined) {
        where.basePriceAmount.gte = params.minPrice;
      }
      if (params.maxPrice !== undefined) {
        where.basePriceAmount.lte = params.maxPrice;
      }
    }

    if (params.search) {
      const term = sanitizePrismaSearchTerm(params.search, 100);
      if (term) {
        where.OR = [
          { name: { contains: term, mode: 'insensitive' } },
          { description: { contains: term, mode: 'insensitive' } },
          { slug: { contains: term, mode: 'insensitive' } },
          {
            subcategories: {
              some: {
                OR: [
                  { name: { contains: term, mode: 'insensitive' } },
                  { description: { contains: term, mode: 'insensitive' } },
                ],
              },
            },
          },
        ];
      }
    }

    const includeSubcategories = params.includeSubcategories !== false;

    const [items, total] = await Promise.all([
      this.prisma.serviceCategory.findMany({
        where,
        skip: params.skip,
        take: params.take,
        orderBy: { name: 'asc' },
        ...(includeSubcategories
          ? {
              include: {
                subcategories: {
                  where: params.isActive !== undefined ? { isActive: params.isActive } : undefined,
                  orderBy: { name: 'asc' },
                },
              },
            }
          : {}),
      }),
      this.prisma.serviceCategory.count({ where }),
    ]);

    return { items, total };
  }

  async findById(id: string): Promise<(ServiceCategory & { subcategories?: ServiceSubcategory[] }) | null> {
    return this.prisma.serviceCategory.findUnique({
      where: { id },
      include: {
        subcategories: {
          orderBy: { name: 'asc' },
        },
      },
    });
  }

  async findBySlug(slug: string): Promise<(ServiceCategory & { subcategories?: ServiceSubcategory[] }) | null> {
    return this.prisma.serviceCategory.findUnique({
      where: { slug },
      include: {
        subcategories: {
          orderBy: { name: 'asc' },
        },
      },
    });
  }

  async findByIdOrSlug(idOrSlug: string): Promise<(ServiceCategory & { subcategories?: ServiceSubcategory[] }) | null> {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        idOrSlug,
      );

    if (isUuid) {
      const byId = await this.findById(idOrSlug);
      if (byId) return byId;
    }

    return this.findBySlug(idOrSlug);
  }

  async create(data: Prisma.ServiceCategoryCreateInput): Promise<ServiceCategory> {
    return this.prisma.serviceCategory.create({
      data,
    });
  }

  async update(
    id: string,
    data: Prisma.ServiceCategoryUpdateInput,
  ): Promise<ServiceCategory> {
    return this.prisma.serviceCategory.update({
      where: { id },
      data,
    });
  }

  async delete(id: string): Promise<ServiceCategory> {
    return this.prisma.serviceCategory.delete({
      where: { id },
    });
  }

  // --- Subcategorias / Serviços Específicos ---

  async findSubcategoriesByCategory(params: {
    categoryId: string;
    isActive?: boolean;
    search?: string;
  }): Promise<ServiceSubcategory[]> {
    const where: Prisma.ServiceSubcategoryWhereInput = {
      categoryId: params.categoryId,
    };

    if (params.isActive !== undefined) {
      where.isActive = params.isActive;
    }

    if (params.search) {
      const term = sanitizePrismaSearchTerm(params.search, 100);
      if (term) {
        where.OR = [
          { name: { contains: term, mode: 'insensitive' } },
          { description: { contains: term, mode: 'insensitive' } },
          { slug: { contains: term, mode: 'insensitive' } },
        ];
      }
    }

    return this.prisma.serviceSubcategory.findMany({
      where,
      orderBy: { name: 'asc' },
    });
  }

  async findSubcategoryById(id: string): Promise<ServiceSubcategory | null> {
    return this.prisma.serviceSubcategory.findUnique({
      where: { id },
    });
  }

  async findSubcategoryBySlug(slug: string): Promise<ServiceSubcategory | null> {
    return this.prisma.serviceSubcategory.findUnique({
      where: { slug },
    });
  }

  async createSubcategory(
    data: Prisma.ServiceSubcategoryCreateInput,
  ): Promise<ServiceSubcategory> {
    return this.prisma.serviceSubcategory.create({ data });
  }

  async updateSubcategory(
    id: string,
    data: Prisma.ServiceSubcategoryUpdateInput,
  ): Promise<ServiceSubcategory> {
    return this.prisma.serviceSubcategory.update({
      where: { id },
      data,
    });
  }

  async deleteSubcategory(id: string): Promise<ServiceSubcategory> {
    return this.prisma.serviceSubcategory.delete({ where: { id } });
  }
}

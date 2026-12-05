import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';

export interface UserAddressRecord {
  id: string;
  userId: string;
  label: string;
  customLabel: string | null;
  street: string;
  neighborhood: string | null;
  city: string;
  province: string | null;
  reference: string | null;
  latitude: number | null;
  longitude: number | null;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class UserAddressesRepository {
  constructor(private readonly prisma: PrismaService) {}

  private get addressModel() {
    return (this.prisma as any).userAddress;
  }

  private formatSummary(addr: {
    street: string;
    neighborhood?: string | null;
    city?: string | null;
  }): string {
    return [addr.street, addr.neighborhood, addr.city].filter(Boolean).join(', ');
  }

  async findByUserId(userId: string): Promise<UserAddressRecord[]> {
    return this.addressModel.findMany({
      where: { userId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async findByIdAndUserId(id: string, userId: string): Promise<UserAddressRecord | null> {
    return this.addressModel.findFirst({
      where: { id, userId },
    });
  }

  async create(
    userId: string,
    data: {
      label: string;
      customLabel?: string;
      street: string;
      neighborhood?: string;
      city: string;
      province?: string;
      reference?: string;
      latitude?: number;
      longitude?: number;
      isDefault?: boolean;
    },
  ): Promise<UserAddressRecord> {
    return this.prisma.$transaction(async (tx) => {
      const addressTx = (tx as any).userAddress;
      const count = await addressTx.count({ where: { userId } });
      const shouldBeDefault = data.isDefault ?? count === 0;

      if (shouldBeDefault) {
        await addressTx.updateMany({
          where: { userId },
          data: { isDefault: false },
        });
      }

      const created: UserAddressRecord = await addressTx.create({
        data: {
          userId,
          label: data.label,
          customLabel: data.customLabel?.trim() || null,
          street: data.street.trim(),
          neighborhood: data.neighborhood?.trim() || null,
          city: data.city.trim(),
          province: data.province?.trim() || null,
          reference: data.reference?.trim() || null,
          latitude: data.latitude ?? null,
          longitude: data.longitude ?? null,
          isDefault: shouldBeDefault,
        },
      });

      if (shouldBeDefault) {
        await (tx.profile as any).updateMany({
          where: { userId },
          data: { address: this.formatSummary(created) },
        });
      }

      return created;
    });
  }

  async update(
    id: string,
    userId: string,
    data: Partial<{
      label: string;
      customLabel: string | null;
      street: string;
      neighborhood: string | null;
      city: string;
      province: string | null;
      reference: string | null;
      latitude: number | null;
      longitude: number | null;
      isDefault: boolean;
    }>,
  ): Promise<UserAddressRecord> {
    return this.prisma.$transaction(async (tx) => {
      const addressTx = (tx as any).userAddress;

      if (data.isDefault === true) {
        await addressTx.updateMany({
          where: { userId, id: { not: id } },
          data: { isDefault: false },
        });
      }

      const updated: UserAddressRecord = await addressTx.update({
        where: { id },
        data,
      });

      if (updated.isDefault) {
        await (tx.profile as any).updateMany({
          where: { userId },
          data: { address: this.formatSummary(updated) },
        });
      }

      return updated;
    });
  }

  async setDefault(id: string, userId: string): Promise<UserAddressRecord> {
    return this.update(id, userId, { isDefault: true });
  }

  async delete(id: string, userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const addressTx = (tx as any).userAddress;
      const deleted: UserAddressRecord = await addressTx.delete({ where: { id } });

      if (deleted.isDefault) {
        const next: UserAddressRecord | null = await addressTx.findFirst({
          where: { userId },
          orderBy: { createdAt: 'desc' },
        });

        if (next) {
          await addressTx.update({
            where: { id: next.id },
            data: { isDefault: true },
          });
          await (tx.profile as any).updateMany({
            where: { userId },
            data: { address: this.formatSummary(next) },
          });
        } else {
          await (tx.profile as any).updateMany({
            where: { userId },
            data: { address: null },
          });
        }
      }
    });
  }
}

import { Injectable, NotFoundException } from '@nestjs/common';
import { UserAddressesRepository } from './user-addresses.repository.js';
import { AuditService } from '../audit/audit.service.js';
import { CreateAddressDto } from './dtos/create-address.dto.js';
import { UpdateAddressDto } from './dtos/update-address.dto.js';

@Injectable()
export class UserAddressesService {
  constructor(
    private readonly repository: UserAddressesRepository,
    private readonly auditService: AuditService,
  ) {}

  async listAddresses(userId: string) {
    return this.repository.findByUserId(userId);
  }

  async createAddress(userId: string, dto: CreateAddressDto, ipAddress?: string) {
    const created = await this.repository.create(userId, {
      label: dto.label,
      customLabel: dto.customLabel,
      street: dto.street,
      neighborhood: dto.neighborhood,
      city: dto.city || 'Luanda',
      province: dto.province,
      reference: dto.reference,
      latitude: dto.latitude,
      longitude: dto.longitude,
      isDefault: dto.isDefault,
    });

    await this.auditService.log({
      userId,
      action: 'USER_ADDRESS_CREATED',
      entity: 'UserAddress',
      entityId: created.id,
      details: { label: created.label, city: created.city, isDefault: created.isDefault },
      ipAddress,
    });

    return created;
  }

  async updateAddress(
    id: string,
    userId: string,
    dto: UpdateAddressDto,
    ipAddress?: string,
  ) {
    const existing = await this.repository.findByIdAndUserId(id, userId);
    if (!existing) {
      throw new NotFoundException('Morada não encontrada.');
    }

    const updated = await this.repository.update(id, userId, {
      ...(dto.label !== undefined ? { label: dto.label } : {}),
      ...(dto.customLabel !== undefined ? { customLabel: dto.customLabel.trim() } : {}),
      ...(dto.street !== undefined ? { street: dto.street.trim() } : {}),
      ...(dto.neighborhood !== undefined ? { neighborhood: dto.neighborhood.trim() } : {}),
      ...(dto.city !== undefined ? { city: dto.city.trim() } : {}),
      ...(dto.province !== undefined ? { province: dto.province.trim() } : {}),
      ...(dto.reference !== undefined ? { reference: dto.reference.trim() } : {}),
      ...(dto.latitude !== undefined ? { latitude: dto.latitude } : {}),
      ...(dto.longitude !== undefined ? { longitude: dto.longitude } : {}),
      ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
    });

    await this.auditService.log({
      userId,
      action: 'USER_ADDRESS_UPDATED',
      entity: 'UserAddress',
      entityId: id,
      ipAddress,
    });

    return updated;
  }

  async setDefaultAddress(id: string, userId: string, ipAddress?: string) {
    const existing = await this.repository.findByIdAndUserId(id, userId);
    if (!existing) {
      throw new NotFoundException('Morada não encontrada.');
    }

    const updated = await this.repository.setDefault(id, userId);

    await this.auditService.log({
      userId,
      action: 'USER_ADDRESS_SET_DEFAULT',
      entity: 'UserAddress',
      entityId: id,
      ipAddress,
    });

    return updated;
  }

  async deleteAddress(id: string, userId: string, ipAddress?: string) {
    const existing = await this.repository.findByIdAndUserId(id, userId);
    if (!existing) {
      throw new NotFoundException('Morada não encontrada.');
    }

    await this.repository.delete(id, userId);

    await this.auditService.log({
      userId,
      action: 'USER_ADDRESS_DELETED',
      entity: 'UserAddress',
      entityId: id,
      ipAddress,
    });

    return { message: 'Morada removida com sucesso.' };
  }
}

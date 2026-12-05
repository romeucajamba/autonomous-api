import {
  Injectable,
  Optional,
  NotFoundException,
  UnauthorizedException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import {
  UsersRepository,
  CreateUserData,
  UserWithProfileAndWallet,
} from './users.repository.js';
import { User, Profile, Prisma, Role, UserStatus } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { RedisService } from '../../infra/redis/redis.service.js';
import { ImageUploadService } from '../../infra/upload/image/image-upload.service.js';
import { CryptoUtils } from '../../common/utils/crypto.utils.js';
import { ChangePasswordDto } from './dtos/change-password.dto.js';
import { UpdateProfileDto } from './dtos/update-profile.dto.js';
import { DeactivateAccountDto } from './dtos/deactivate-account.dto.js';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly auditService: AuditService,
    private readonly redisService: RedisService,
    @Optional() private readonly imageUploadService?: ImageUploadService,
  ) {}

  async findByEmail(email: string): Promise<UserWithProfileAndWallet | null> {
    return this.usersRepository.findByEmail(email);
  }

  async findByPhone(phone: string): Promise<(User & { profile: Profile | null }) | null> {
    return this.usersRepository.findByPhone(phone);
  }

  async findByPhoneOrEmail(identifier: string): Promise<(User & { profile: Profile | null }) | null> {
    return this.usersRepository.findByPhoneOrEmail(identifier);
  }

  async findByGoogleId(googleId: string): Promise<UserWithProfileAndWallet | null> {
    return this.usersRepository.findByGoogleId(googleId);
  }

  async linkGoogleAccount(userId: string, googleId: string): Promise<void> {
    return this.usersRepository.linkGoogleAccount(userId, googleId);
  }

  async updateTwoFactor(
    userId: string,
    data: {
      twoFactorEnabled: boolean;
      twoFactorMethod: string | null;
      twoFactorSecret: string | null;
    },
  ): Promise<void> {
    return this.usersRepository.updateTwoFactor(userId, data);
  }

  async activateUser(userId: string): Promise<User> {
    return this.usersRepository.updateStatus(userId, 'ACTIVE' as any);
  }

  async findById(id: string): Promise<UserWithProfileAndWallet> {
    const user = await this.usersRepository.findById(id);
    if (!user) {
      throw new NotFoundException('Utilizador não encontrado.');
    }
    return user;
  }

  async create(data: CreateUserData): Promise<UserWithProfileAndWallet> {
    return this.usersRepository.createUserWithProfile(data);
  }

  async getProfile(userId: string): Promise<Profile> {
    const user = await this.findById(userId);
    if (!user.profile) {
      throw new NotFoundException('Perfil de utilizador não encontrado.');
    }
    return user.profile;
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    return this.usersRepository.updatePassword(userId, passwordHash);
  }

  async updateProfile(
    userId: string,
    data: UpdateProfileDto | Prisma.ProfileUpdateInput,
    ipAddress?: string,
  ): Promise<Profile> {
    const user = await this.findById(userId);
    if (!user.profile) {
      throw new NotFoundException('Perfil de utilizador não encontrado.');
    }

    const dto = data as UpdateProfileDto;

    // Validação de unicidade do número de telefone ao atualizar
    if (typeof dto.phone === 'string' && dto.phone.trim() !== '') {
      const existingByPhone = await this.usersRepository.findByPhone(dto.phone);
      if (existingByPhone && existingByPhone.id !== userId) {
        throw new ConflictException(
          'Este número de telemóvel já está associado a outra conta.',
        );
      }
    }

    // Monta payload sanitizado conforme papel do utilizador
    const profileUpdate: Prisma.ProfileUpdateInput & { address?: string } = {};
    if (dto.name !== undefined) profileUpdate.name = dto.name.trim();
    if (dto.phone !== undefined) profileUpdate.phone = dto.phone.trim();
    if (dto.address !== undefined) profileUpdate.address = dto.address.trim();
    if (dto.avatarUrl !== undefined) profileUpdate.avatarUrl = dto.avatarUrl;
    if (dto.gender !== undefined) profileUpdate.gender = dto.gender;
    if (dto.birthDate !== undefined) profileUpdate.birthDate = new Date(dto.birthDate);
    if (dto.bio !== undefined) profileUpdate.bio = dto.bio.trim();

    // Campos exclusivos de prestadores / admin
    if (user.role === Role.PROVIDER || user.role === Role.ADMIN) {
      if (dto.workArea !== undefined) profileUpdate.workArea = dto.workArea.trim();
      if (dto.workDescription !== undefined) {
        profileUpdate.workDescription = dto.workDescription.trim();
      }
      if (dto.experienceTime !== undefined) profileUpdate.experienceTime = dto.experienceTime;
      if (dto.availability !== undefined) {
        profileUpdate.availability = dto.availability as Prisma.InputJsonValue;
      }
      if (dto.autoAcceptMessage !== undefined) {
        profileUpdate.autoAcceptMessage = dto.autoAcceptMessage.trim();
      }
    }

    const updatedProfile = await this.usersRepository.updateProfile(userId, profileUpdate);

    const changedFields = Object.keys(profileUpdate);

    this.logger.log(
      `[USER_UPDATE] Utilizador ${userId} atualizou o perfil. Campos: [${changedFields.join(', ')}] | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId,
      action: 'USER_PROFILE_UPDATED',
      entity: 'Profile',
      entityId: updatedProfile.id,
      details: {
        updatedFields: changedFields,
      },
      ipAddress,
    });

    return updatedProfile;
  }

  async updateMe(
    userId: string,
    data: UpdateProfileDto | Prisma.ProfileUpdateInput,
    ipAddress?: string,
  ): Promise<
    Omit<User, 'passwordHash' | 'twoFactorSecret' | 'identityDocEncrypted' | 'identityDocHash'> & {
      profile: Profile | null;
    }
  > {
    await this.updateProfile(userId, data, ipAddress);
    const updatedUser = await this.findById(userId);
    const {
      passwordHash: _,
      twoFactorSecret: __,
      identityDocEncrypted: ___,
      identityDocHash: ____,
      ...safeUser
    } = updatedUser;
    return safeUser;
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
    ipAddress?: string,
  ): Promise<{ message: string }> {
    const user = await this.findById(userId);

    const isMatch = await CryptoUtils.comparePassword(dto.currentPassword, user.passwordHash);
    if (!isMatch) {
      this.logger.warn(
        `[SECURITY] Tentativa inválida de alteração de senha para o utilizador ${userId} | IP: ${ipAddress || 'unknown'}`,
      );

      await this.auditService.log({
        userId,
        action: 'USER_PASSWORD_CHANGE_FAILED',
        entity: 'User',
        entityId: userId,
        details: { reason: 'Senha atual incorreta' },
        ipAddress,
      });
      throw new UnauthorizedException('A palavra-passe atual está incorreta.');
    }

    const newHash = await CryptoUtils.hashPassword(dto.newPassword);
    await this.usersRepository.updatePassword(userId, newHash);

    // Revoga o refresh token e os access tokens anteriores no Redis
    const revokedAtSeconds = Math.floor(Date.now() / 1000);
    await Promise.all([
      this.redisService.del(`auth:refresh:${userId}`),
      this.redisService.set(`auth:revoked_at:${userId}`, revokedAtSeconds, 3600),
    ]);

    this.logger.log(
      `[SECURITY] Palavra-passe alterada com sucesso para o utilizador ${userId} | Sessões anteriores revogadas | IP: ${ipAddress || 'unknown'}`,
    );

    await this.auditService.log({
      userId,
      action: 'USER_PASSWORD_CHANGED',
      entity: 'User',
      entityId: userId,
      details: { sessionsRevoked: true },
      ipAddress,
    });

    return {
      message: 'Palavra-passe alterada com sucesso.',
    };
  }

  /**
   * Upload de fotografia de perfil (multipart/form-data -> JPEG/PNG/WEBP até 5MB)
   */
  async uploadAvatar(
    userId: string,
    file: Express.Multer.File | undefined,
    ipAddress?: string,
  ): Promise<{ message: string; avatarUrl: string; profile: Profile }> {
    if (!this.imageUploadService) {
      throw new BadRequestException('Serviço de upload de imagens não está disponível.');
    }

    const user = await this.findById(userId);
    if (!user.profile) {
      throw new NotFoundException('Perfil de utilizador não encontrado.');
    }

    const previousAvatar = user.profile.avatarUrl;
    const uploaded = await this.imageUploadService.saveImage(file, 'avatars');
    const updatedProfile = await this.usersRepository.updateProfile(userId, {
      avatarUrl: uploaded.url,
    });

    if (previousAvatar && previousAvatar !== uploaded.url) {
      await this.imageUploadService.deleteLocalFileByUrl(previousAvatar);
    }

    await this.auditService.log({
      userId,
      action: 'USER_AVATAR_UPLOADED',
      entity: 'Profile',
      entityId: updatedProfile.id,
      details: { avatarUrl: uploaded.url, size: uploaded.size, mimeType: uploaded.mimeType },
      ipAddress,
    });

    return {
      message: 'Fotografia de perfil atualizada com sucesso.',
      avatarUrl: uploaded.url,
      profile: updatedProfile,
    };
  }

  /**
   * Desativação voluntária temporária da conta (soft deactivate)
   */
  async deactivateOwnAccount(
    userId: string,
    dto: DeactivateAccountDto,
    ipAddress?: string,
  ): Promise<{ message: string }> {
    const user = await this.findById(userId);
    const valid = await CryptoUtils.comparePassword(dto.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('A palavra-passe atual está incorreta.');
    }

    await this.usersRepository.updateStatus(userId, UserStatus.INACTIVE);

    const revokedAtSeconds = Math.floor(Date.now() / 1000);
    await Promise.all([
      this.redisService.del(`auth:refresh:${userId}`),
      this.redisService.set(`auth:revoked_at:${userId}`, revokedAtSeconds, 3600),
    ]);

    await this.auditService.log({
      userId,
      action: 'USER_SELF_DEACTIVATED',
      entity: 'User',
      entityId: userId,
      details: { reason: dto.reason || null },
      ipAddress,
    });

    return {
      message:
        'A sua conta foi desativada com sucesso e todas as sessões foram encerradas.',
    };
  }

  /**
   * Eliminação de conta GDPR-like (Soft Delete + anonimização de dados pessoais)
   */
  async softDeleteOwnAccountGdpr(
    userId: string,
    dto: DeactivateAccountDto,
    ipAddress?: string,
  ): Promise<{ message: string }> {
    const user = await this.findById(userId);
    const valid = await CryptoUtils.comparePassword(dto.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('A palavra-passe atual está incorreta.');
    }

    if (user.profile) {
      const hasOpenPaid = await this.usersRepository.hasActivePaidRequests(user.profile.id);
      if (hasOpenPaid) {
        throw new BadRequestException(
          'Não é possível eliminar a conta enquanto existirem serviços ativos com pagamento em retenção. Conclua ou cancele primeiro.',
        );
      }
    }

    if (user.profile?.avatarUrl && this.imageUploadService) {
      await this.imageUploadService.deleteLocalFileByUrl(user.profile.avatarUrl);
    }

    await this.usersRepository.softDeleteGdpr(userId);

    const revokedAtSeconds = Math.floor(Date.now() / 1000);
    await Promise.all([
      this.redisService.del(`auth:refresh:${userId}`),
      this.redisService.set(`auth:revoked_at:${userId}`, revokedAtSeconds, 3600),
    ]);

    await this.auditService.log({
      userId,
      action: 'USER_GDPR_SOFT_DELETED',
      entity: 'User',
      entityId: userId,
      details: { reason: dto.reason || null, anonymized: true },
      ipAddress,
    });

    return {
      message:
        'A sua conta foi eliminada e os seus dados pessoais foram anonimizados em conformidade com privacidade/GDPR.',
    };
  }
}

import crypto from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import {
  User,
  Profile,
  Card,
  Role,
  UserStatus,
  Prisma,
} from '../../generated/prisma/client.js';

export type UserWithProfileAndWallet = User & {
  profile: Profile | null;
  cards?: Card[];
  card?: Card | null;
  wallet?: Card | null;
};

export interface CreateUserData {
  email: string;
  passwordHash: string;
  name: string;
  phone?: string;
  role?: Role;
  status?: UserStatus;
  profileRole?: string;
  workArea?: string;
  bio?: string;
  avatarUrl?: string;
  googleId?: string;
  accountType?: string;
  identityDocType?: string | null;
  identityDocEncrypted?: string | null;
  identityDocHash?: string | null;
  identityDocMasked?: string | null;
}

@Injectable()
export class UsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByEmail(email: string): Promise<UserWithProfileAndWallet | null> {
    const user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() },
      include: {
        profile: true,
        cards: {
          where: { isActive: true },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
        },
      },
    });
    if (!user) return null;
    const wallet =
      user.cards.find((c) => c.cardType === 'virtual') || user.cards[0] || null;
    return { ...user, wallet };
  }

  async findByPhone(phone: string): Promise<(User & { profile: Profile | null }) | null> {
    const raw = phone.trim();
    const digitsOnly = raw.replace(/\D/g, '');
    const local9Digits = digitsOnly.startsWith('244') ? digitsOnly.slice(3) : digitsOnly;
    const candidates = Array.from(
      new Set([raw, local9Digits, `+244${local9Digits}`, `244${local9Digits}`]),
    ).filter(Boolean);

    return this.prisma.user.findFirst({
      where: {
        phone: {
          in: candidates,
        },
      },
      include: { profile: true },
    });
  }

  async findByPhoneOrEmail(identifier: string): Promise<(User & { profile: Profile | null }) | null> {
    const clean = identifier.trim();
    if (clean.includes('@')) {
      return this.findByEmail(clean);
    }
    return this.findByPhone(clean);
  }

  async findByGoogleId(googleId: string): Promise<UserWithProfileAndWallet | null> {
    const user = await (this.prisma.user as any).findUnique({
      where: { googleId },
      include: {
        profile: true,
        cards: {
          where: { isActive: true },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
        },
      },
    });
    if (!user) return null;
    const wallet =
      user.cards.find((c: Card) => c.cardType === 'virtual') || user.cards[0] || null;
    return { ...user, wallet };
  }

  async linkGoogleAccount(userId: string, googleId: string): Promise<void> {
    await (this.prisma.user as any).update({
      where: { id: userId },
      data: { googleId },
    });
  }

  async updateTwoFactor(
    userId: string,
    data: {
      twoFactorEnabled: boolean;
      twoFactorMethod: string | null;
      twoFactorSecret: string | null;
    },
  ): Promise<void> {
    await (this.prisma.user as any).update({
      where: { id: userId },
      data,
    });
  }

  async findById(id: string): Promise<UserWithProfileAndWallet | null> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        profile: true,
        cards: {
          where: { isActive: true },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
        },
      },
    });
    if (!user) return null;
    const wallet =
      user.cards.find((c) => c.cardType === 'virtual') || user.cards[0] || null;
    return { ...user, wallet };
  }

  async createUserWithProfile(data: CreateUserData): Promise<UserWithProfileAndWallet> {
    const role = data.role || Role.CLIENT;
    const profileRole = data.profileRole || (role === Role.PROVIDER ? 'professional' : 'client');
    const isProvider = role === Role.PROVIDER;

    return this.prisma.$transaction(async (tx) => {
      const user = await (tx.user as any).create({
        data: {
          email: data.email.toLowerCase().trim(),
          passwordHash: data.passwordHash,
          name: data.name.trim(),
          phone: data.phone?.trim(),
          role,
          status: data.status || UserStatus.ACTIVE,
          ...(data.googleId ? { googleId: data.googleId } : {}),
          ...(data.accountType ? { accountType: data.accountType } : {}),
          ...(data.identityDocType ? { identityDocType: data.identityDocType } : {}),
          ...(data.identityDocEncrypted
            ? { identityDocEncrypted: data.identityDocEncrypted }
            : {}),
          ...(data.identityDocHash ? { identityDocHash: data.identityDocHash } : {}),
          ...(data.identityDocMasked
            ? { identityDocMasked: data.identityDocMasked }
            : {}),
        },
      });

      const profile = await tx.profile.create({
        data: {
          userId: user.id,
          role: profileRole,
          name: data.name.trim(),
          phone: data.phone?.trim(),
          avatarUrl: data.avatarUrl,
          workArea: data.workArea,
          bio: data.bio,
          approvalStatus: isProvider ? 'pending' : 'approved',
          onboardingCompleted: !isProvider,
        },
      });

      let card: Card | null = null;
      // Criação e vinculação automática de cartão virtual para clientes e prestadores ao criar conta
      if (role === Role.CLIENT || role === Role.PROVIDER) {
        const now = new Date();
        const lastFour = String(crypto.randomInt(1000, 10000));
        card = await tx.card.create({
          data: {
            userId: user.id,
            cardNumber: `5067 **** **** ${lastFour}`,
            lastFour,
            cardholderName: data.name.trim().toUpperCase(),
            expiryMonth: now.getMonth() + 1,
            expiryYear: now.getFullYear() + 4,
            brand: 'Multicaixa',
            cardType: 'virtual',
            balance: 0,
            currency: 'AOA',
            isDefault: true,
            isActive: true,
          },
        });
      }

      return { ...user, profile, card, wallet: card, cards: card ? [card] : [] };
    });
  }

  async updateProfile(
    userId: string,
    data: Prisma.ProfileUpdateInput,
  ): Promise<Profile> {
    return this.prisma.$transaction(async (tx) => {
      // Sincroniza campos comuns na tabela users caso tenham sido fornecidos
      const userUpdateData: Prisma.UserUpdateInput = {};
      if (typeof data.name === 'string') {
        userUpdateData.name = data.name.trim();
      }
      if (typeof data.phone === 'string' || data.phone === null) {
        userUpdateData.phone = typeof data.phone === 'string' ? data.phone.trim() : null;
      }

      if (Object.keys(userUpdateData).length > 0) {
        await tx.user.update({
          where: { id: userId },
          data: userUpdateData,
        });
      }

      return tx.profile.update({
        where: { userId },
        data,
      });
    });
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });
  }

  async updateStatus(userId: string, status: UserStatus): Promise<User> {
    return this.prisma.user.update({
      where: { id: userId },
      data: { status },
    });
  }

  async hasActivePaidRequests(profileId: string): Promise<boolean> {
    const count = await this.prisma.request.count({
      where: {
        OR: [{ clientId: profileId }, { providerId: profileId }],
        status: 'accepted',
        escrowStatus: 'held',
      },
    });
    return count > 0;
  }

  /**
   * Soft Delete com anonimização GDPR (preserva integridade fiscal/auditoria sem reter PII)
   */
  async softDeleteGdpr(userId: string): Promise<void> {
    const anonymizedEmail = `deleted_${userId}@anonymized.autonomous.local`;
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await (tx.user as any).update({
        where: { id: userId },
        data: {
          email: anonymizedEmail,
          name: 'Utilizador Removido',
          phone: null,
          status: UserStatus.INACTIVE,
          googleId: null,
          twoFactorEnabled: false,
          twoFactorMethod: null,
          twoFactorSecret: null,
          deletedAt: now,
        },
      });

      await (tx.profile as any).updateMany({
        where: { userId },
        data: {
          name: 'Utilizador Removido',
          phone: null,
          address: null,
          avatarUrl: null,
          bio: null,
          workDescription: null,
          autoAcceptMessage: null,
          approvalStatus: 'rejected',
        },
      });

      if ((tx as any).userAddress) {
        await (tx as any).userAddress.deleteMany({ where: { userId } });
      }
    });
  }
}


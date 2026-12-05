import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { env } from '../../config/env.config.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@Injectable()
export class DataRetentionService {
  private readonly logger = new Logger(DataRetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Política pública de retenção e eliminação de dados (conformidade Lei n.º 22/11 de Angola & RGPD)
   */
  getLegalRetentionPolicy() {
    return {
      version: '2026.1',
      legalFramework: [
        'Lei n.º 22/11 (Lei da Protecção de Dados Pessoais — Angola)',
        'Boas Práticas RGPD / Direito ao Esquecimento e Portabilidade',
        'Código Geral Tributário (conservação contabilística de 5 anos)',
      ],
      retentionWindows: {
        temporaryChatRoomsDays: env.DATA_RETENTION_CHAT_DAYS ?? 90,
        readNotificationsDays: env.DATA_RETENTION_NOTIFICATIONS_DAYS ?? 180,
        deviceSessionSignalsDays: env.DATA_RETENTION_SIGNALS_DAYS ?? 365,
        financialAndTaxRecordsYears: env.DATA_RETENTION_FINANCIAL_YEARS ?? 5,
      },
      erasurePolicy: {
        personalDataAnonymizedOnRequest: true,
        activeEscrowOrDisputeBlocksImmediateErasure: true,
        financialLedgerRetainedAnonymizedForLegalCompliance: true,
      },
    };
  }

  /**
   * Portabilidade de dados: exporta todos os dados pessoais do utilizador autenticado
   */
  async exportUserPersonalData(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        phone: true,
        role: true,
        status: true,
        accountType: true,
        identityDocType: true,
        identityDocMasked: true,
        createdAt: true,
        profile: true,
        addresses: true,
        cards: {
          select: {
            id: true,
            cardNumber: true,
            brand: true,
            cardType: true,
            expiryMonth: true,
            expiryYear: true,
            balance: true,
            currency: true,
            isActive: true,
          },
        },
        notifications: { take: 100, orderBy: { createdAt: 'desc' } },
      },
    });

    if (!user) {
      throw new NotFoundException('Utilizador não encontrado.');
    }

    return {
      exportedAt: new Date().toISOString(),
      policy: this.getLegalRetentionPolicy(),
      personalData: user,
    };
  }

  /**
   * Solicitação do titular para eliminação/anonimização dos dados (Direito ao Esquecimento)
   */
  async requestDataDeletion(
    userId: string,
    reason: string | undefined,
    ipAddress?: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profile: { select: { id: true } } },
    });
    if (!user) {
      throw new NotFoundException('Utilizador não encontrado.');
    }

    if (user.profile) {
      const [heldPayments, openDisputes] = await Promise.all([
        this.prisma.payment.count({
          where: {
            OR: [{ clientId: user.profile.id }, { providerId: user.profile.id }],
            status: 'succeeded',
            escrowStatus: 'held',
          },
        }),
        this.prisma.dispute.count({
          where: {
            OR: [{ clientId: user.profile.id }, { providerId: user.profile.id }],
            status: { in: ['open', 'in_review', 'escalated'] },
          },
        }),
      ]);

      if (heldPayments > 0 || openDisputes > 0) {
        throw new BadRequestException(
          'Não é possível eliminar os dados enquanto existirem pagamentos retidos em escrow ou disputas em aberto.',
        );
      }
    }

    const request = await this.prisma.dataDeletionRequest.create({
      data: {
        userId,
        status: 'pending',
        reason: reason?.trim() || 'Pedido de eliminação de dados pelo titular.',
      },
    });

    await this.auditService.log({
      userId,
      action: 'DATA_DELETION_REQUESTED',
      entity: 'DataDeletionRequest',
      entityId: request.id,
      details: { reason: request.reason },
      ipAddress,
    });

    return {
      message:
        'Pedido de eliminação/anonimização de dados registado com sucesso. Registos financeiros serão mantidos anonimizados pelo prazo legal fiscal.',
      deletionRequest: request,
    };
  }

  async listDeletionRequests(status?: string) {
    return this.prisma.dataDeletionRequest.findMany({
      where: status ? { status } : undefined,
      orderBy: { requestedAt: 'desc' },
      include: {
        user: { select: { id: true, name: true, email: true, role: true, status: true } },
      },
    });
  }

  /**
   * Executa anonimização legal (preserva integridade contabilística/fiscal de 5 anos, remove PII)
   */
  async executeDeletionRequest(
    deletionRequestId: string,
    admin: JwtPayload,
    ipAddress?: string,
  ) {
    const req = await this.prisma.dataDeletionRequest.findUnique({
      where: { id: deletionRequestId },
      include: { user: { include: { profile: true } } },
    });
    if (!req) {
      throw new NotFoundException('Pedido de eliminação de dados não encontrado.');
    }
    if (req.status === 'completed') {
      return { message: 'Este pedido já foi concluído anteriormente.', deletionRequest: req };
    }

    const anonymizedEmail = `anon_${req.userId.slice(0, 8)}_${Date.now()}@deleted.autonomous.ao`;
    const now = new Date();

    const summary = await this.prisma.$transaction(async (tx) => {
      const deletedAddresses = await tx.userAddress.deleteMany({
        where: { userId: req.userId },
      });
      const deletedTokens = await tx.deviceToken.deleteMany({
        where: { userId: req.userId },
      });
      const deletedNotifs = await tx.notification.deleteMany({
        where: { userId: req.userId },
      });
      const deletedSignals = await tx.deviceSessionSignal.deleteMany({
        where: { userId: req.userId },
      });

      await tx.user.update({
        where: { id: req.userId },
        data: {
          email: anonymizedEmail,
          name: 'Utilizador Anonimizado',
          phone: null,
          googleId: null,
          twoFactorSecret: null,
          twoFactorEnabled: false,
          identityDocEncrypted: null,
          identityDocHash: null,
          identityDocMasked: null,
          status: 'INACTIVE',
          deletedAt: now,
        },
      });

      if (req.user.profile) {
        await tx.profile.update({
          where: { id: req.user.profile.id },
          data: {
            name: 'Utilizador Anonimizado',
            phone: null,
            address: null,
            avatarUrl: null,
            bio: null,
            defaultBankName: null,
            defaultIban: null,
            defaultAccountHolder: null,
            defaultPayoutPhone: null,
            isAvailableNow: false,
          },
        });
      }

      return {
        anonymizedEmail,
        deletedAddresses: deletedAddresses.count,
        deletedDeviceTokens: deletedTokens.count,
        deletedNotifications: deletedNotifs.count,
        deletedDeviceSignals: deletedSignals.count,
        financialRecordsPreservedForLegalCompliance: true,
      };
    });

    const completed = await this.prisma.dataDeletionRequest.update({
      where: { id: deletionRequestId },
      data: {
        status: 'completed',
        processedBy: admin.sub,
        completedAt: now,
        anonymizedSummary: summary,
      },
    });

    await this.auditService.log({
      userId: admin.sub,
      action: 'DATA_DELETION_EXECUTED',
      entity: 'DataDeletionRequest',
      entityId: deletionRequestId,
      details: { targetUserId: req.userId, summary },
      ipAddress,
    });

    return {
      message: 'Dados pessoais anonimizados com sucesso em conformidade legal.',
      deletionRequest: completed,
    };
  }

  /**
   * Executa rotina de purga de dados expirados conforme a política de retenção legal
   */
  async runRetentionPurge(
    admin: JwtPayload,
    dryRun = true,
    ipAddress?: string,
  ) {
    const now = Date.now();
    const chatCutoff = new Date(
      now - (env.DATA_RETENTION_CHAT_DAYS ?? 90) * 24 * 60 * 60 * 1000,
    );
    const notifCutoff = new Date(
      now - (env.DATA_RETENTION_NOTIFICATIONS_DAYS ?? 180) * 24 * 60 * 60 * 1000,
    );
    const signalCutoff = new Date(
      now - (env.DATA_RETENTION_SIGNALS_DAYS ?? 365) * 24 * 60 * 60 * 1000,
    );

    const chatWhere = {
      deletedAt: { not: null, lt: chatCutoff },
      request: {
        disputes: {
          none: { status: { in: ['open', 'in_review', 'escalated'] } },
        },
      },
    };
    const notifWhere = { isRead: true, createdAt: { lt: notifCutoff } };
    const signalWhere = { createdAt: { lt: signalCutoff } };

    if (dryRun) {
      const [eligibleChatRooms, eligibleNotifications, eligibleDeviceSignals] =
        await Promise.all([
          this.prisma.chatRoom.count({ where: chatWhere }),
          this.prisma.notification.count({ where: notifWhere }),
          this.prisma.deviceSessionSignal.count({ where: signalWhere }),
        ]);

      return {
        dryRun: true,
        cutoffs: {
          chatCutoff: chatCutoff.toISOString(),
          notifCutoff: notifCutoff.toISOString(),
          signalCutoff: signalCutoff.toISOString(),
        },
        eligibleForPurge: {
          expiredSoftDeletedChatRooms: eligibleChatRooms,
          expiredReadNotifications: eligibleNotifications,
          expiredDeviceSignals: eligibleDeviceSignals,
        },
      };
    }

    const [purgedChats, purgedNotifications, purgedSignals] = await Promise.all([
      this.prisma.chatRoom.deleteMany({ where: chatWhere }),
      this.prisma.notification.deleteMany({ where: notifWhere }),
      this.prisma.deviceSessionSignal.deleteMany({ where: signalWhere }),
    ]);

    const result = {
      dryRun: false,
      executedAt: new Date().toISOString(),
      purged: {
        expiredSoftDeletedChatRooms: purgedChats.count,
        expiredReadNotifications: purgedNotifications.count,
        expiredDeviceSignals: purgedSignals.count,
      },
    };

    this.logger.log(
      `[DATA_RETENTION_PURGE] Purga executada por ${admin.sub}: ${JSON.stringify(result.purged)}`,
    );

    await this.auditService.log({
      userId: admin.sub,
      action: 'DATA_RETENTION_PURGE_EXECUTED',
      entity: 'System',
      details: result.purged,
      ipAddress,
    });

    return result;
  }
}

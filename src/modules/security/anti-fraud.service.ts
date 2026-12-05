import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RedisService } from '../../infra/redis/redis.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CryptoUtils } from '../../common/utils/crypto.utils.js';
import { env } from '../../config/env.config.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

// Bilhete de Identidade angolano: 9 dígitos + 2 letras maiúsculas + 3 dígitos (ex.: 001234567LA042)
const ANGOLA_BI_REGEX = /^\d{9}[A-Z]{2}\d{3}$/;
// NIF angolano de empresa ou singular numérico: 10 dígitos (empresas geralmente começam por 5)
const ANGOLA_NUMERIC_NIF_REGEX = /^\d{10}$/;

export interface IdentityValidationInput {
  email: string;
  phone?: string;
  accountType?: 'individual' | 'company';
  nif?: string;
  biNumber?: string;
  requireDocument?: boolean;
}

export interface ValidatedIdentityData {
  accountType: 'individual' | 'company';
  canonicalEmail: string;
  normalizedPhone: string | null;
  identityDocType: 'BI' | 'NIF' | null;
  identityDocEncrypted: string | null;
  identityDocHash: string | null;
  identityDocMasked: string | null;
}

@Injectable()
export class AntiFraudService {
  private readonly logger = new Logger(AntiFraudService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  /**
   * Normaliza email detetando aliases (+tag e pontos no Gmail) para evitar contas falsas/duplicadas
   */
  normalizeCanonicalEmail(email: string): string {
    const clean = email.trim().toLowerCase();
    const [localPart, domain] = clean.split('@');
    if (!localPart || !domain) return clean;

    const withoutPlus = localPart.split('+')[0];
    if (domain === 'gmail.com' || domain === 'googlemail.com') {
      return `${withoutPlus.replace(/\./g, '')}@gmail.com`;
    }
    return `${withoutPlus}@${domain}`;
  }

  /**
   * Valida formato de BI / NIF conforme tipo de conta (particular vs empresa) e prepara cifra + hash cego
   */
  validateAndPrepareIdentity(
    input: IdentityValidationInput,
  ): ValidatedIdentityData {
    const accountType: 'individual' | 'company' =
      input.accountType === 'company' ? 'company' : 'individual';
    const rawNif = input.nif?.trim().toUpperCase().replace(/[\s-]+/g, '') || '';
    const rawBi = input.biNumber?.trim().toUpperCase().replace(/[\s-]+/g, '') || '';

    const mustRequireDoc =
      input.requireDocument ?? Boolean(env.REQUIRE_IDENTITY_DOC_ON_REGISTER);

    let docType: 'BI' | 'NIF' | null = null;
    let normalizedDoc: string | null = null;

    if (accountType === 'company') {
      if (!rawNif) {
        if (mustRequireDoc || rawBi) {
          throw new BadRequestException(
            'Para contas de empresa é obrigatório informar um NIF empresarial válido (10 dígitos).',
          );
        }
      } else {
        if (!ANGOLA_NUMERIC_NIF_REGEX.test(rawNif)) {
          throw new BadRequestException(
            'NIF empresarial inválido. Utilize exatamente 10 dígitos numéricos (ex.: 5000123456).',
          );
        }
        docType = 'NIF';
        normalizedDoc = rawNif;
      }
    } else {
      // Clientes e prestadores particulares: NIF OU número do Bilhete de Identidade (BI)
      if (rawBi) {
        if (!ANGOLA_BI_REGEX.test(rawBi)) {
          throw new BadRequestException(
            'Número do Bilhete de Identidade (BI) inválido. Formato angolano esperado: 9 dígitos, 2 letras e 3 dígitos (ex.: 001234567LA042).',
          );
        }
        docType = 'BI';
        normalizedDoc = rawBi;
      } else if (rawNif) {
        const validIndividualNif =
          ANGOLA_NUMERIC_NIF_REGEX.test(rawNif) || ANGOLA_BI_REGEX.test(rawNif);
        if (!validIndividualNif) {
          throw new BadRequestException(
            'NIF inválido. Informe 10 dígitos numéricos ou o número do BI (ex.: 001234567LA042).',
          );
        }
        docType = 'NIF';
        normalizedDoc = rawNif;
      } else if (mustRequireDoc) {
        throw new BadRequestException(
          'É obrigatório informar o NIF ou o número do Bilhete de Identidade (BI) no registo para prevenção de contas duplicadas/falsas.',
        );
      }
    }

    const normalizedPhone = input.phone
      ? input.phone.replace(/[\s()-]/g, '').trim()
      : null;

    return {
      accountType,
      canonicalEmail: this.normalizeCanonicalEmail(input.email),
      normalizedPhone,
      identityDocType: docType,
      identityDocEncrypted: normalizedDoc
        ? CryptoUtils.encryptSensitive(normalizedDoc)
        : null,
      identityDocHash: normalizedDoc
        ? CryptoUtils.hashForLookup(normalizedDoc)
        : null,
      identityDocMasked: normalizedDoc
        ? CryptoUtils.maskSensitive(normalizedDoc, 4, 3)
        : null,
    };
  }

  /**
   * Compara identidade (BI/NIF hash, email canónico, telefone) na BD para impedir contas duplicadas/falsas
   */
  async assertNoDuplicateIdentity(params: {
    validated: ValidatedIdentityData;
    rawEmail: string;
    ipAddress?: string;
    deviceFingerprint?: string;
  }): Promise<void> {
    const { validated, rawEmail, ipAddress, deviceFingerprint } = params;

    if (validated.identityDocHash) {
      const existingByDoc = await this.prisma.user.findUnique({
        where: { identityDocHash: validated.identityDocHash },
        select: { id: true, email: true },
      });

      if (existingByDoc) {
        await this.createFraudAlert({
          userId: existingByDoc.id,
          alertType: 'duplicate_identity',
          severity: 'high',
          ipAddress,
          deviceFingerprint,
          relatedUserIds: [existingByDoc.id],
          description: `Tentativa de registo duplicado com o mesmo documento (${validated.identityDocType}: ${validated.identityDocMasked}).`,
          metadata: { attemptedEmail: rawEmail, docType: validated.identityDocType },
        });
        throw new ConflictException(
          `Já existe uma conta registada com este ${validated.identityDocType === 'BI' ? 'Bilhete de Identidade' : 'NIF'}. Contas duplicadas não são permitidas.`,
        );
      }
    }

    // Verificar aliases suspeitos de email (ex.: joao+1@gmail.com quando joao@gmail.com já existe)
    const domain = rawEmail.trim().toLowerCase().split('@')[1];
    if (domain && rawEmail.includes('+')) {
      const candidates = await this.prisma.user.findMany({
        where: { email: { endsWith: `@${domain}` } },
        select: { id: true, email: true },
        take: 100,
      });
      const aliasMatch = candidates.find(
        (u) => this.normalizeCanonicalEmail(u.email) === validated.canonicalEmail,
      );
      if (aliasMatch) {
        await this.createFraudAlert({
          userId: aliasMatch.id,
          alertType: 'duplicate_identity',
          severity: 'medium',
          ipAddress,
          deviceFingerprint,
          relatedUserIds: [aliasMatch.id],
          description: `Tentativa de registo com alias de email duplicado (${rawEmail} coincide com ${aliasMatch.email}).`,
        });
        throw new ConflictException(
          'Já existe uma conta associada a este endereço de email (incluindo aliases).',
        );
      }
    }
  }

  /**
   * Regista sinal de dispositivo/IP e deteta múltiplas contas suspeitas no mesmo dispositivo ou IP
   */
  async recordAndAnalyzeDeviceSignal(params: {
    userId: string;
    ipAddress?: string;
    deviceFingerprint?: string;
    userAgent?: string;
    eventType: 'register' | 'login' | 'request';
  }): Promise<{ suspicious: boolean; alertsCreated: number }> {
    const ip = (params.ipAddress || 'unknown').trim();
    const fingerprint = params.deviceFingerprint?.trim() || null;

    try {
      await this.prisma.deviceSessionSignal.create({
        data: {
          userId: params.userId,
          ipAddress: ip,
          deviceFingerprint: fingerprint,
          userAgent: params.userAgent?.slice(0, 300) || null,
          eventType: params.eventType,
        },
      });
    } catch (err) {
      this.logger.warn(
        `[SIGNAL_RECORD_SKIP] Não foi possível gravar sinal de dispositivo: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { suspicious: false, alertsCreated: 0 };
    }

    let alertsCreated = 0;
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    // 1. Deteção por mesmo Device Fingerprint (múltiplas contas no mesmo dispositivo)
    if (fingerprint) {
      const sameDeviceUsers = await this.prisma.deviceSessionSignal.findMany({
        where: {
          deviceFingerprint: fingerprint,
          createdAt: { gte: since30d },
        },
        distinct: ['userId'],
        select: { userId: true },
      });
      const distinctIds = sameDeviceUsers.map((u) => u.userId);

      if (distinctIds.length >= 2) {
        const severity = distinctIds.length >= 4 ? 'critical' : 'high';
        await this.createFraudAlert({
          userId: params.userId,
          alertType: 'multi_account_device',
          severity,
          ipAddress: ip,
          deviceFingerprint: fingerprint,
          relatedUserIds: distinctIds,
          description: `Detetadas ${distinctIds.length} contas distintas a operar a partir do mesmo dispositivo (${fingerprint.slice(0, 16)}...).`,
          metadata: { eventType: params.eventType, accountsCount: distinctIds.length },
        });
        alertsCreated += 1;
      }
    }

    // 2. Deteção por mesmo endereço IP (múltiplas contas nas últimas 24h)
    if (ip && ip !== 'unknown' && ip !== '127.0.0.1' && ip !== '::1') {
      const sameIpUsers = await this.prisma.deviceSessionSignal.findMany({
        where: {
          ipAddress: ip,
          createdAt: { gte: since24h },
        },
        distinct: ['userId'],
        select: { userId: true },
      });
      const distinctIpIds = sameIpUsers.map((u) => u.userId);

      if (distinctIpIds.length >= 3) {
        const severity = distinctIpIds.length >= 5 ? 'critical' : 'high';
        await this.createFraudAlert({
          userId: params.userId,
          alertType: 'multi_account_ip',
          severity,
          ipAddress: ip,
          deviceFingerprint: fingerprint || undefined,
          relatedUserIds: distinctIpIds,
          description: `Detetadas ${distinctIpIds.length} contas distintas a partir do mesmo IP (${ip}) nas últimas 24h.`,
          metadata: { eventType: params.eventType, accountsCount: distinctIpIds.length },
        });
        alertsCreated += 1;
      }
    }

    return { suspicious: alertsCreated > 0, alertsCreated };
  }

  /**
   * Limitação de criação abusiva de pedidos de serviço + verificação de cooldown por cancelamentos abusivos
   */
  async assertCanCreateBooking(
    clientProfileId: string,
    userId: string,
    ipAddress?: string,
  ): Promise<void> {
    // 1. Verificar se o cliente está em cooldown por cancelamentos abusivos
    if (this.redisService) {
      const cooldownUntil = await this.redisService.get<string>(
        `antifraud:cancel_cooldown:${userId}`,
      );
      if (cooldownUntil) {
        throw new HttpException(
          `A sua conta encontra-se temporariamente limitada para criar novos pedidos devido a cancelamentos consecutivos abusivos (disponível após ${cooldownUntil}).`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const now = Date.now();
    const oneHourAgo = new Date(now - 60 * 60 * 1000);
    const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000);
    const maxPerHour = env.MAX_REQUESTS_PER_HOUR ?? 5;
    const maxPerDay = env.MAX_REQUESTS_PER_DAY ?? 15;

    const [createdLastHour, createdLastDay, openPendingCount] = await Promise.all([
      this.prisma.request.count({
        where: { clientId: clientProfileId, createdAt: { gte: oneHourAgo } },
      }),
      this.prisma.request.count({
        where: { clientId: clientProfileId, createdAt: { gte: oneDayAgo } },
      }),
      this.prisma.request.count({
        where: { clientId: clientProfileId, status: { in: ['pending', 'quoted'] } },
      }),
    ]);

    if (createdLastHour >= maxPerHour) {
      await this.createFraudAlert({
        userId,
        alertType: 'abusive_request_rate',
        severity: 'high',
        ipAddress,
        relatedUserIds: [userId],
        description: `Cliente atingiu o limite de ${maxPerHour} pedidos numa única hora (${createdLastHour} tentativas).`,
      });
      throw new HttpException(
        `Limite de segurança atingido: máximo de ${maxPerHour} solicitações por hora. Aguarde antes de criar um novo pedido.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (createdLastDay >= maxPerDay) {
      await this.createFraudAlert({
        userId,
        alertType: 'abusive_request_rate',
        severity: 'high',
        ipAddress,
        relatedUserIds: [userId],
        description: `Cliente atingiu o limite diário de ${maxPerDay} solicitações em 24 horas.`,
      });
      throw new HttpException(
        `Limite diário de segurança atingido (${maxPerDay} pedidos em 24 horas).`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (openPendingCount >= 5) {
      throw new BadRequestException(
        'Tem demasiadas solicitações pendentes em aberto (máximo: 5 simultâneas). Conclua ou cancele uma antes de criar nova solicitação.',
      );
    }
  }

  /**
   * Avalia padrão de cancelamentos abusivos e aplica cooldown temporário + alerta antifraude
   */
  async evaluateCancellationAbuse(
    clientProfileId: string,
    userId: string,
    ipAddress?: string,
  ): Promise<{ abuseDetected: boolean; cooldownAppliedUntil?: string }> {
    const now = Date.now();
    const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000);
    const sevenDaysAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);
    const maxCancel24h = env.MAX_CANCELLATIONS_24H ?? 3;
    const maxCancel7d = env.MAX_CANCELLATIONS_7D ?? 5;

    const [cancelled24h, cancelled7d] = await Promise.all([
      this.prisma.request.count({
        where: {
          clientId: clientProfileId,
          status: 'cancelled',
          cancelledBy: 'client',
          cancelledAt: { gte: oneDayAgo },
        },
      }),
      this.prisma.request.count({
        where: {
          clientId: clientProfileId,
          status: 'cancelled',
          cancelledBy: 'client',
          cancelledAt: { gte: sevenDaysAgo },
        },
      }),
    ]);

    if (cancelled24h >= maxCancel24h || cancelled7d >= maxCancel7d) {
      const cooldownUntil = new Date(now + 24 * 60 * 60 * 1000).toISOString();
      if (this.redisService) {
        await this.redisService.set(
          `antifraud:cancel_cooldown:${userId}`,
          cooldownUntil,
          24 * 60 * 60,
        );
      }

      await this.createFraudAlert({
        userId,
        alertType: 'abusive_cancellations',
        severity: cancelled24h >= maxCancel24h + 2 ? 'critical' : 'high',
        ipAddress,
        relatedUserIds: [userId],
        description: `Padrão de cancelamentos abusivos detetado (${cancelled24h} em 24h / ${cancelled7d} em 7 dias). Cooldown de 24h aplicado.`,
        metadata: { cancelled24h, cancelled7d, cooldownUntil },
      });

      return { abuseDetected: true, cooldownAppliedUntil: cooldownUntil };
    }

    return { abuseDetected: false };
  }

  async createFraudAlert(data: {
    userId?: string | null;
    alertType: string;
    severity: 'low' | 'medium' | 'high' | 'critical';
    ipAddress?: string;
    deviceFingerprint?: string;
    relatedUserIds?: string[];
    description: string;
    metadata?: Record<string, unknown>;
  }) {
    try {
      const alert = await this.prisma.fraudAlert.create({
        data: {
          userId: data.userId || null,
          alertType: data.alertType,
          severity: data.severity,
          status: 'open',
          ipAddress: data.ipAddress || null,
          deviceFingerprint: data.deviceFingerprint || null,
          relatedUserIds: data.relatedUserIds || [],
          description: data.description,
          metadata: data.metadata as Prisma.InputJsonValue | undefined,
        },
      });

      this.logger.warn(
        `[FRAUD_ALERT] [${data.severity.toUpperCase()}] ${data.alertType}: ${data.description}`,
      );

      await this.auditService.log({
        userId: data.userId || null,
        action: `FRAUD_ALERT_${data.alertType.toUpperCase()}`,
        entity: 'FraudAlert',
        entityId: alert.id,
        details: {
          severity: data.severity,
          relatedUserIds: data.relatedUserIds || [],
          description: data.description,
        },
        ipAddress: data.ipAddress,
      });

      return alert;
    } catch (err) {
      this.logger.error(
        `[FRAUD_ALERT_ERROR] Falha ao persistir alerta antifraude: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  async listFraudAlerts(params: {
    status?: string;
    severity?: string;
    alertType?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.FraudAlertWhereInput = {};
    if (params.status) where.status = params.status;
    if (params.severity) where.severity = params.severity;
    if (params.alertType) where.alertType = params.alertType;

    const [items, total] = await Promise.all([
      this.prisma.fraudAlert.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        include: {
          user: { select: { id: true, name: true, email: true, role: true, status: true } },
        },
      }),
      this.prisma.fraudAlert.count({ where }),
    ]);

    return {
      data: items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  async reviewFraudAlert(
    id: string,
    status: 'investigating' | 'resolved' | 'dismissed',
    note: string | undefined,
    admin: JwtPayload,
    ipAddress?: string,
  ) {
    const alert = await this.prisma.fraudAlert.findUnique({ where: { id } });
    if (!alert) {
      throw new NotFoundException('Alerta antifraude não encontrado.');
    }

    const updated = await this.prisma.fraudAlert.update({
      where: { id },
      data: {
        status,
        reviewedBy: admin.sub,
        reviewNote: note?.trim() || null,
        reviewedAt: new Date(),
      },
    });

    await this.auditService.log({
      userId: admin.sub,
      action: 'FRAUD_ALERT_REVIEWED',
      entity: 'FraudAlert',
      entityId: id,
      details: { status, note: note || null },
      ipAddress,
    });

    return {
      message: `Alerta antifraude atualizado para "${status}".`,
      alert: updated,
    };
  }
}

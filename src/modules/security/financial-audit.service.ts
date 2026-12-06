import crypto from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';

export interface FinancialAuditEntryInput {
  transactionType:
    | 'payment_created'
    | 'payment_confirmed'
    | 'payment_released'
    | 'payment_failed'
    | 'refund_requested'
    | 'refund_processed'
    | 'refund_rejected'
    | 'withdrawal_requested'
    | 'withdrawal_auto_approved'
    | 'withdrawal_paid'
    | 'withdrawal_rejected'
    | 'withdrawal_cancelled'
    | 'wallet_topup'
    | 'wallet_transfer'
    | 'payment_wallet_settlement'
    | 'card_topup_initiated'
    | 'card_topup_confirmed'
    | 'reconciliation_adjustment';
  entity: string;
  entityId: string;
  actorUserId?: string | null;
  targetUserId?: string | null;
  amount: number;
  currency?: string;
  platformFee?: number;
  status: string;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}

const GENESIS_HASH = '0'.repeat(64);

@Injectable()
export class FinancialAuditService {
  private readonly logger = new Logger(FinancialAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  computeEntryHash(payload: {
    previousHash: string;
    transactionType: string;
    entity: string;
    entityId: string;
    actorUserId: string | null;
    amount: number;
    currency: string;
    platformFee: number;
    status: string;
  }): string {
    const canonical = [
      payload.previousHash,
      payload.transactionType,
      payload.entity,
      payload.entityId,
      payload.actorUserId || '',
      String(payload.amount),
      payload.currency,
      String(payload.platformFee),
      payload.status,
    ].join('|');

    return crypto.createHash('sha256').update(canonical).digest('hex');
  }

  /**
   * Regista uma transação financeira na trilha imutável encadeada por SHA-256
   */
  async record(input: FinancialAuditEntryInput): Promise<string | void> {
    try {
      const latest = await this.prisma.financialAuditLog.findFirst({
        orderBy: { createdAt: 'desc' },
        select: { entryHash: true },
      });

      const previousHash = latest?.entryHash || GENESIS_HASH;
      const currency = input.currency || 'AOA';
      const platformFee = input.platformFee ?? 0;
      const actorUserId = input.actorUserId || null;

      const entryHash = this.computeEntryHash({
        previousHash,
        transactionType: input.transactionType,
        entity: input.entity,
        entityId: input.entityId,
        actorUserId,
        amount: input.amount,
        currency,
        platformFee,
        status: input.status,
      });

      const created = await this.prisma.financialAuditLog.create({
        data: {
          transactionType: input.transactionType,
          entity: input.entity,
          entityId: input.entityId,
          actorUserId,
          targetUserId: input.targetUserId || null,
          amount: input.amount,
          currency,
          platformFee,
          status: input.status,
          ipAddress: input.ipAddress || null,
          metadata: input.metadata as Prisma.InputJsonValue | undefined,
          previousHash,
          entryHash,
        },
      });
      return created?.id;
    } catch (err) {
      this.logger.error(
        `[FINANCIAL_AUDIT_ERROR] Falha ao gravar auditoria financeira (${input.transactionType} ${input.entity}:${input.entityId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async listLogs(params: {
    transactionType?: string;
    actorUserId?: string;
    entity?: string;
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 30));
    const skip = (page - 1) * limit;

    const where: Prisma.FinancialAuditLogWhereInput = {};
    if (params.transactionType) where.transactionType = params.transactionType;
    if (params.actorUserId) where.actorUserId = params.actorUserId;
    if (params.entity) where.entity = params.entity;
    if (params.startDate || params.endDate) {
      where.createdAt = {
        ...(params.startDate ? { gte: new Date(params.startDate) } : {}),
        ...(params.endDate
          ? {
              lte: new Date(
                params.endDate.length <= 10
                  ? `${params.endDate}T23:59:59.999Z`
                  : params.endDate,
              ),
            }
          : {}),
      };
    }

    const [items, total] = await Promise.all([
      this.prisma.financialAuditLog.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.financialAuditLog.count({ where }),
    ]);

    return {
      data: items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  /**
   * Verifica a integridade criptográfica (tamper-evidence) da cadeia de auditoria financeira
   */
  async verifyChainIntegrity(maxEntries = 1000) {
    const entries = await this.prisma.financialAuditLog.findMany({
      orderBy: { createdAt: 'asc' },
      take: maxEntries,
    });

    const brokenEntries: Array<{ id: string; reason: string }> = [];
    let expectedPrev = GENESIS_HASH;

    for (const entry of entries) {
      if (entry.previousHash !== expectedPrev) {
        brokenEntries.push({
          id: entry.id,
          reason: 'previousHash não coincide com o hash do registo anterior',
        });
      }

      const recomputed = this.computeEntryHash({
        previousHash: entry.previousHash,
        transactionType: entry.transactionType,
        entity: entry.entity,
        entityId: entry.entityId,
        actorUserId: entry.actorUserId,
        amount: entry.amount,
        currency: entry.currency,
        platformFee: entry.platformFee,
        status: entry.status,
      });

      if (recomputed !== entry.entryHash) {
        brokenEntries.push({
          id: entry.id,
          reason: 'entryHash adulterado (não corresponde ao conteúdo registado)',
        });
      }

      expectedPrev = entry.entryHash;
    }

    return {
      valid: brokenEntries.length === 0,
      checkedEntries: entries.length,
      brokenCount: brokenEntries.length,
      brokenEntries,
    };
  }
}

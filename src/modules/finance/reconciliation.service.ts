import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FinancialAuditService } from '../security/financial-audit.service.js';
import { EmailService } from '../../infra/email/email.service.js';
import { env } from '../../config/env.config.js';
import type {
  ApplyReconciliationAdjustmentDto,
  GatewayStatementEntryDto,
  QueryDiscrepanciesDto,
  QueryWebhookEventsDto,
  TriggerReconciliationRunDto,
} from './dto/reconciliation.dto.js';

export type DiscrepancyCategory =
  | 'gateway_status_mismatch'
  | 'gateway_amount_mismatch'
  | 'missing_in_gateway'
  | 'missing_in_internal'
  | 'wallet_balance_mismatch'
  | 'split_mismatch'
  | 'escrow_mismatch'
  | 'unconfirmed_webhook'
  | 'stale_pending_payment';

export type DiscrepancySeverity = 'low' | 'medium' | 'high' | 'critical';

interface DiscrepancyDraft {
  category: DiscrepancyCategory;
  severity: DiscrepancySeverity;
  entityType: 'Payment' | 'Card' | 'WebhookEventLog';
  entityId: string;
  transactionId?: string | null;
  expectedAmount?: number | null;
  actualAmount?: number | null;
  deltaAmount: number;
  description: string;
  evidence?: Record<string, unknown>;
}

export function normalizeExternalStatus(raw?: string | null): 'succeeded' | 'failed' | 'canceled' | 'pending' {
  const clean = (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
  if (
    ['paid', 'succeeded', 'success', 'sucess', 'sucesso', 'concluido', 'completed', 'approved', 'confirmed'].includes(
      clean,
    )
  ) {
    return 'succeeded';
  }
  if (['canceled', 'cancelled', 'cancelado'].includes(clean)) return 'canceled';
  if (['failed', 'falhado', 'error', 'expired', 'expirado', 'rejected'].includes(clean)) {
    return 'failed';
  }
  return 'pending';
}

@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    @Optional() private readonly financialAuditService?: FinancialAuditService,
    @Optional() private readonly emailService?: EmailService,
  ) {}

  // ============================================================================
  // 1. Registo & Reprocessamento de Webhooks (Reconciliação de Eventos Perdidos)
  // ============================================================================

  async recordIncomingWebhook(input: {
    provider?: string;
    eventType: string;
    transactionId?: string | null;
    externalEventId?: string | null;
    payload: Record<string, unknown>;
    signatureValid: boolean;
    ipAddress?: string;
  }) {
    try {
      return await this.prisma.webhookEventLog.create({
        data: {
          provider: input.provider || 'gpaygo',
          eventType: input.eventType,
          transactionId: input.transactionId || null,
          externalEventId: input.externalEventId || null,
          payload: JSON.parse(JSON.stringify(input.payload)),
          signatureValid: input.signatureValid,
          status: input.signatureValid ? 'received' : 'failed',
          lastError: input.signatureValid ? null : 'Assinatura/chave secreta inválida',
          ipAddress: input.ipAddress || null,
        },
      });
    } catch (err) {
      this.logger.warn(
        `[WEBHOOK_LOG_WARN] Falha ao persistir WebhookEventLog: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  async markWebhookEventOutcome(
    eventId: string | null | undefined,
    outcome: { status: 'processed' | 'failed' | 'replayed' | 'ignored'; paymentId?: string | null; error?: string | null },
  ): Promise<void> {
    if (!eventId) return;
    await this.prisma.webhookEventLog
      .update({
        where: { id: eventId },
        data: {
          status: outcome.status,
          paymentId: outcome.paymentId ?? undefined,
          lastError: outcome.error ?? null,
          processedAt:
            outcome.status === 'processed' || outcome.status === 'replayed'
              ? new Date()
              : undefined,
        },
      })
      .catch(() => {});
  }

  /**
   * Reprocessa eventos de webhook válidos que falharam ou ficaram sem confirmação (idempotente)
   */
  async replayPendingWebhooks(options?: {
    eventId?: string;
    limit?: number;
    actorUserId?: string;
  }): Promise<{
    checked: number;
    replayed: number;
    failed: number;
    results: Array<{ eventId: string; transactionId: string | null; status: string; note: string }>;
  }> {
    const limit = Math.min(Math.max(1, options?.limit ?? 25), 100);
    const events = options?.eventId
      ? await this.prisma.webhookEventLog.findMany({
          where: { id: options.eventId },
          take: 1,
        })
      : await this.prisma.webhookEventLog.findMany({
          where: {
            signatureValid: true,
            status: { in: ['received', 'failed'] },
            attempts: { lt: 5 },
          },
          orderBy: { createdAt: 'asc' },
          take: limit,
        });

    let replayed = 0;
    let failed = 0;
    const results: Array<{ eventId: string; transactionId: string | null; status: string; note: string }> = [];

    for (const evt of events) {
      if (!evt.signatureValid) {
        failed++;
        results.push({
          eventId: evt.id,
          transactionId: evt.transactionId,
          status: 'rejected',
          note: 'Evento com assinatura inválida não pode ser reprocessado.',
        });
        continue;
      }

      const payload = (evt.payload || {}) as Record<string, any>;
      const txId = String(evt.transactionId || payload?.data?.transaction_id || payload?.transactionId || '').trim();
      const rawStatus = String(payload?.data?.status || payload?.status || '');
      const normalized = normalizeExternalStatus(rawStatus);

      try {
        if (!txId) {
          throw new Error('transaction_id ausente no payload do webhook.');
        }

        const payment = await this.prisma.payment.findFirst({
          where: { stripePaymentIntentId: txId },
          include: {
            provider: { select: { userId: true } },
            request: { select: { id: true, paymentStatus: true, escrowStatus: true } },
          },
        });

        if (!payment) {
          throw new Error(`Pagamento interno não encontrado para transaction_id="${txId}".`);
        }

        if (normalized === 'succeeded') {
          if (payment.status !== 'succeeded') {
            await this.applyIdempotentPaymentSettlement(payment.id, payment.requestId, payment.provider?.userId || null, payment.providerNet ?? payment.amount, txId);
          }
          await this.prisma.webhookEventLog.update({
            where: { id: evt.id },
            data: {
              status: 'replayed',
              attempts: { increment: 1 },
              paymentId: payment.id,
              lastError: null,
              processedAt: new Date(),
            },
          });
          replayed++;
          results.push({
            eventId: evt.id,
            transactionId: txId,
            status: 'replayed',
            note:
              payment.status === 'succeeded'
                ? 'Pagamento já estava liquidado; evento reconciliado com idempotência.'
                : 'Pagamento liquidado e carteira do prestador creditada via replay.',
          });
        } else if (normalized === 'failed' || normalized === 'canceled') {
          if (payment.status === 'pending') {
            await this.prisma.payment.update({
              where: { id: payment.id },
              data: { status: normalized === 'canceled' ? 'canceled' : 'payment_failed' },
            });
          }
          await this.prisma.webhookEventLog.update({
            where: { id: evt.id },
            data: {
              status: 'replayed',
              attempts: { increment: 1 },
              paymentId: payment.id,
              lastError: null,
              processedAt: new Date(),
            },
          });
          replayed++;
          results.push({
            eventId: evt.id,
            transactionId: txId,
            status: 'replayed',
            note: `Estado "${normalized}" sincronizado via replay.`,
          });
        } else {
          await this.prisma.webhookEventLog.update({
            where: { id: evt.id },
            data: { attempts: { increment: 1 }, status: 'ignored', processedAt: new Date() },
          });
          results.push({
            eventId: evt.id,
            transactionId: txId,
            status: 'ignored',
            note: 'Evento ainda em estado pending.',
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failed++;
        await this.prisma.webhookEventLog
          .update({
            where: { id: evt.id },
            data: {
              status: 'failed',
              attempts: { increment: 1 },
              lastError: message.slice(0, 500),
            },
          })
          .catch(() => {});
        results.push({
          eventId: evt.id,
          transactionId: txId || null,
          status: 'failed',
          note: message,
        });
      }
    }

    await this.auditService.log({
      userId: options?.actorUserId,
      action: 'RECONCILIATION_WEBHOOKS_REPLAYED',
      entity: 'WebhookEventLog',
      details: { checked: events.length, replayed, failed },
    });

    return { checked: events.length, replayed, failed, results };
  }

  /**
   * Liquida um pagamento pendente e credita a carteira do prestador de forma atómica e idempotente
   */
  private async applyIdempotentPaymentSettlement(
    paymentId: string,
    requestId: string | null,
    providerUserId: string | null,
    creditAmount: number,
    transactionId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const fresh = await tx.payment.findUnique({ where: { id: paymentId } });
      if (!fresh || fresh.status === 'succeeded') return;

      await tx.payment.update({
        where: { id: paymentId },
        data: { status: 'succeeded', paidAt: new Date() },
      });

      if (requestId) {
        await tx.request.updateMany({
          where: { id: requestId },
          data: { paymentStatus: 'succeeded', paidAt: new Date() },
        });
      }

      if (providerUserId && creditAmount > 0) {
        const card = await tx.card.findFirst({
          where: { userId: providerUserId, isActive: true },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        });
        if (card) {
          const alreadyCredited = await tx.cardTransaction.findFirst({
            where: {
              cardId: card.id,
              reference: transactionId,
              direction: 'credit',
            },
          });
          if (!alreadyCredited) {
            const before = card.balance;
            const after = before + creditAmount;
            await tx.card.update({
              where: { id: card.id },
              data: { balance: after },
            });
            await tx.cardTransaction.create({
              data: {
                cardId: card.id,
                userId: providerUserId,
                type: 'payment',
                direction: 'credit',
                amount: creditAmount,
                balanceBefore: before,
                balanceAfter: after,
                currency: fresh.currency || 'AOA',
                status: 'completed',
                method: 'gpay_reference',
                reference: transactionId,
                description: `Crédito via reconciliação de webhook GpayGo (${transactionId})`,
              },
            });
          }
        }
      }
    });
  }

  // ============================================================================
  // 2. Motor Principal de Reconciliação (Gateway + Carteiras + Webhooks)
  // ============================================================================

  /**
   * Executa um ciclo completo (ou segmentado) de reconciliação financeira:
   * - Transações internas vs extrato do gateway GpayGo
   * - Saldos das carteiras (soma algébrica dos movimentos + continuidade do razão vs Card.balance)
   * - Reconciliação e reprocessamento automático de webhooks perdidos/falhados
   * - Deteção, persistência e sinalização automática de discrepâncias para revisão manual
   */
  async runReconciliation(
    dto: TriggerReconciliationRunDto = {},
    triggeredBy = 'scheduler',
  ) {
    const scope = dto.scope || 'full';
    const lookbackHours = dto.lookbackHours || Number(process.env.RECONCILIATION_LOOKBACK_HOURS || env.RECONCILIATION_LOOKBACK_HOURS || 24);
    const staleHours = Number(
      process.env.RECONCILIATION_STALE_PAYMENT_HOURS ||
        env.RECONCILIATION_STALE_PAYMENT_HOURS ||
        24,
    );
    const since = new Date(Date.now() - lookbackHours * 60 * 60 * 1000);
    const staleCutoff = new Date(Date.now() - staleHours * 60 * 60 * 1000);

    const run = await this.prisma.reconciliationRun.create({
      data: {
        triggeredBy,
        scope,
        lookbackHours,
        status: 'running',
      },
    });

    const drafts: DiscrepancyDraft[] = [];
    let paymentsChecked = 0;
    let gatewayMatched = 0;
    let walletsChecked = 0;
    let webhooksReprocessed = 0;

    try {
      // --- Fase A: Reconciliação de Webhooks Perdidos / Não Confirmados ---
      if (scope === 'full' || scope === 'webhooks') {
        const replay = await this.replayPendingWebhooks({
          limit: 50,
          actorUserId: triggeredBy !== 'scheduler' ? triggeredBy : undefined,
        });
        webhooksReprocessed = replay.replayed;

        for (const item of replay.results.filter((r) => r.status === 'failed')) {
          drafts.push({
            category: 'unconfirmed_webhook',
            severity: 'high',
            entityType: 'WebhookEventLog',
            entityId: item.eventId,
            transactionId: item.transactionId,
            deltaAmount: 0,
            description: `Falha ao reprocessar evento de webhook (${item.transactionId || 'sem txId'}): ${item.note}`,
            evidence: { eventId: item.eventId, note: item.note },
          });
        }
      }

      // --- Fase B: Reconciliação Transações Internas vs Extrato do Gateway ---
      if (scope === 'full' || scope === 'gateway') {
        const payments = await this.prisma.payment.findMany({
          where: { createdAt: { gte: since } },
          include: {
            request: {
              select: { id: true, status: true, escrowStatus: true, paymentStatus: true },
            },
          },
        });
        paymentsChecked = payments.length;

        const internalByTxId = new Map<string, (typeof payments)[number]>();
        for (const p of payments) {
          if (p.stripePaymentIntentId) {
            internalByTxId.set(p.stripePaymentIntentId, p);
          }

          // Invariante 1: Split financeiro interno (platformNet + providerNet === amount)
          if (p.status === 'succeeded' && p.platformNet !== null && p.providerNet !== null) {
            const sum = p.platformNet + p.providerNet;
            if (sum !== p.amount) {
              drafts.push({
                category: 'split_mismatch',
                severity: 'critical',
                entityType: 'Payment',
                entityId: p.id,
                transactionId: p.stripePaymentIntentId,
                expectedAmount: p.amount,
                actualAmount: sum,
                deltaAmount: p.amount - sum,
                description: `Divergência de split financeiro: platformNet(${p.platformNet}) + providerNet(${p.providerNet}) = ${sum} !== amount(${p.amount}).`,
                evidence: { platformNet: p.platformNet, providerNet: p.providerNet, amount: p.amount },
              });
            }
          }

          // Invariante 2: Consistência Escrow Payment vs Request
          if (p.status === 'succeeded' && p.request && p.request.escrowStatus !== p.escrowStatus) {
            drafts.push({
              category: 'escrow_mismatch',
              severity: 'high',
              entityType: 'Payment',
              entityId: p.id,
              transactionId: p.stripePaymentIntentId,
              expectedAmount: p.amount,
              actualAmount: p.amount,
              deltaAmount: 0,
              description: `Divergência de estado escrow: Payment(${p.escrowStatus}) !== Request(${p.request.escrowStatus}).`,
              evidence: { requestId: p.requestId, paymentEscrow: p.escrowStatus, requestEscrow: p.request.escrowStatus },
            });
          }

          // Invariante 3: Pagamento pendente órfão acima da janela máxima
          if (p.status === 'pending' && p.createdAt < staleCutoff) {
            drafts.push({
              category: 'stale_pending_payment',
              severity: 'medium',
              entityType: 'Payment',
              entityId: p.id,
              transactionId: p.stripePaymentIntentId,
              expectedAmount: p.amount,
              actualAmount: 0,
              deltaAmount: p.amount,
              description: `Pagamento pendente há mais de ${staleHours}h sem confirmação do gateway GpayGo.`,
              evidence: { createdAt: p.createdAt.toISOString(), amount: p.amount },
            });
          }
        }

        // Cruzamento direto com extrato do gateway (quando fornecido ou carregado)
        const statement: GatewayStatementEntryDto[] = dto.gatewayStatement || [];
        const seenGatewayTxIds = new Set<string>();

        for (const ext of statement) {
          const txId = ext.transactionId.trim();
          seenGatewayTxIds.add(txId);
          const extStatus = normalizeExternalStatus(ext.status);
          // Na GpayGo, `original_amount` é o valor original do pagamento (sem desconto de taxas GpayGo em `amount`)
          const extAmount = Math.round(
            Number(ext.original_amount ?? ext.gross_amount ?? ext.amount),
          );
          const internal = internalByTxId.get(txId);

          if (!internal) {
            drafts.push({
              category: 'missing_in_internal',
              severity: 'critical',
              entityType: 'Payment',
              entityId: txId,
              transactionId: txId,
              expectedAmount: extAmount,
              actualAmount: 0,
              deltaAmount: extAmount,
              description: `Transação "${txId}" presente no extrato GpayGo (${extStatus}, ${extAmount} AOA) mas ausente na base interna.`,
              evidence: { gatewayEntry: ext },
            });
            continue;
          }

          const internalNormalized = normalizeExternalStatus(internal.status);
          let entryMatched = true;

          if (extStatus !== internalNormalized) {
            entryMatched = false;
            drafts.push({
              category: 'gateway_status_mismatch',
              severity: extStatus === 'succeeded' ? 'critical' : 'high',
              entityType: 'Payment',
              entityId: internal.id,
              transactionId: txId,
              expectedAmount: extAmount,
              actualAmount: internal.amount,
              deltaAmount: extStatus === 'succeeded' ? extAmount : 0,
              description: `Divergência de estado para "${txId}": Gateway=${extStatus} vs Interno=${internal.status}.`,
              evidence: { gatewayStatus: ext.status, internalStatus: internal.status },
            });
          }

          if (extAmount !== internal.amount) {
            entryMatched = false;
            drafts.push({
              category: 'gateway_amount_mismatch',
              severity: 'critical',
              entityType: 'Payment',
              entityId: internal.id,
              transactionId: txId,
              expectedAmount: extAmount,
              actualAmount: internal.amount,
              deltaAmount: extAmount - internal.amount,
              description: `Divergência de montante para "${txId}": Gateway=${extAmount} AOA vs Interno=${internal.amount} AOA.`,
              evidence: { gatewayAmount: extAmount, internalAmount: internal.amount },
            });
          }

          if (entryMatched) {
            gatewayMatched++;
          }
        }

        // Se foi enviado extrato completo, verifica pagamentos internos liquidados ausentes no extrato do gateway
        if (statement.length > 0) {
          for (const p of payments) {
            if (
              p.status === 'succeeded' &&
              p.stripePaymentIntentId &&
              !seenGatewayTxIds.has(p.stripePaymentIntentId)
            ) {
              drafts.push({
                category: 'missing_in_gateway',
                severity: 'high',
                entityType: 'Payment',
                entityId: p.id,
                transactionId: p.stripePaymentIntentId,
                expectedAmount: p.amount,
                actualAmount: 0,
                deltaAmount: p.amount,
                description: `Pagamento interno liquidado (${p.stripePaymentIntentId}, ${p.amount} AOA) não consta no extrato do gateway GpayGo.`,
                evidence: { paymentId: p.id, amount: p.amount },
              });
            }
          }
        }
      }

      // --- Fase C: Reconciliação de Saldos das Carteiras (Soma de Movimentos vs Saldo Registado) ---
      if (scope === 'full' || scope === 'wallets') {
        const cards = await this.prisma.card.findMany({
          where: { isActive: true },
          include: {
            transactions: {
              where: { status: 'completed' },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            },
          },
        });
        walletsChecked = cards.length;

        for (const card of cards) {
          const txs = card.transactions || [];
          let totalCredits = 0;
          let totalDebits = 0;
          const chainBreaks: Array<{ txId: string; expectedBefore: number; actualBefore: number }> =
            [];

          const openingBalance = txs.length > 0 ? txs[0].balanceBefore : 0;
          let running = openingBalance;

          for (const tx of txs) {
            if (tx.balanceBefore !== running) {
              chainBreaks.push({
                txId: tx.id,
                expectedBefore: running,
                actualBefore: tx.balanceBefore,
              });
            }

            if (tx.direction === 'credit') {
              totalCredits += tx.amount;
              running += tx.amount;
            } else {
              totalDebits += tx.amount;
              running -= tx.amount;
            }
          }

          const computedBalance = openingBalance + totalCredits - totalDebits;
          const delta = card.balance - computedBalance;

          if (delta !== 0 || chainBreaks.length > 0) {
            drafts.push({
              category: 'wallet_balance_mismatch',
              severity: delta !== 0 ? 'critical' : 'high',
              entityType: 'Card',
              entityId: card.id,
              expectedAmount: computedBalance,
              actualAmount: card.balance,
              deltaAmount: delta,
              description:
                delta !== 0
                  ? `Saldo da carteira (${card.id}) divergente: registado=${card.balance} AOA vs calculado pelos movimentos=${computedBalance} AOA (delta=${delta} AOA).`
                  : `Quebra de continuidade na cadeia de movimentos da carteira (${card.id}): ${chainBreaks.length} inconsistência(s) detetada(s).`,
              evidence: {
                userId: card.userId,
                openingBalance,
                totalCredits,
                totalDebits,
                transactionsCount: txs.length,
                computedBalance,
                recordedBalance: card.balance,
                delta,
                chainBreaks: chainBreaks.slice(0, 10),
              },
            });
          }
        }
      }

      // --- Fase D: Persistência Deduplicada de Discrepâncias & Sinalização Automática ---
      const createdDiscrepancies: Array<{ id: string; category: string; severity: string; deltaAmount: number; description: string }> = [];

      for (const draft of drafts) {
        const existingOpen = await this.prisma.reconciliationDiscrepancy.findFirst({
          where: {
            category: draft.category,
            entityType: draft.entityType,
            entityId: draft.entityId,
            status: { in: ['open', 'investigating'] },
          },
        });

        if (existingOpen) {
          const updated = await this.prisma.reconciliationDiscrepancy.update({
            where: { id: existingOpen.id },
            data: {
              runId: run.id,
              severity: draft.severity,
              expectedAmount: draft.expectedAmount ?? null,
              actualAmount: draft.actualAmount ?? null,
              deltaAmount: draft.deltaAmount,
              description: draft.description,
              evidence: draft.evidence ? JSON.parse(JSON.stringify(draft.evidence)) : undefined,
            },
          });
          createdDiscrepancies.push(updated);
        } else {
          const created = await this.prisma.reconciliationDiscrepancy.create({
            data: {
              runId: run.id,
              category: draft.category,
              severity: draft.severity,
              entityType: draft.entityType,
              entityId: draft.entityId,
              transactionId: draft.transactionId ?? null,
              expectedAmount: draft.expectedAmount ?? null,
              actualAmount: draft.actualAmount ?? null,
              deltaAmount: draft.deltaAmount,
              description: draft.description,
              evidence: draft.evidence ? JSON.parse(JSON.stringify(draft.evidence)) : undefined,
            },
          });
          createdDiscrepancies.push(created);
        }
      }

      const totalDiscrepancyAmount = drafts.reduce(
        (sum, d) => sum + Math.abs(d.deltaAmount || 0),
        0,
      );

      const finalStatus =
        drafts.length > 0 ? 'completed_with_discrepancies' : 'completed';

      const completedRun = await this.prisma.reconciliationRun.update({
        where: { id: run.id },
        data: {
          status: finalStatus,
          paymentsChecked,
          gatewayMatched,
          walletsChecked,
          webhooksReprocessed,
          discrepanciesFound: drafts.length,
          totalDiscrepancyAmount,
          summary: {
            byCategory: drafts.reduce<Record<string, number>>((acc, d) => {
              acc[d.category] = (acc[d.category] || 0) + 1;
              return acc;
            }, {}),
            bySeverity: drafts.reduce<Record<string, number>>((acc, d) => {
              acc[d.severity] = (acc[d.severity] || 0) + 1;
              return acc;
            }, {}),
          },
          completedAt: new Date(),
        },
      });

      await this.auditService.log({
        userId: triggeredBy !== 'scheduler' ? triggeredBy : undefined,
        action: 'FINANCE_RECONCILIATION_RUN_COMPLETED',
        entity: 'ReconciliationRun',
        entityId: run.id,
        details: {
          scope,
          lookbackHours,
          paymentsChecked,
          gatewayMatched,
          walletsChecked,
          webhooksReprocessed,
          discrepanciesFound: drafts.length,
          totalDiscrepancyAmount,
        },
      });

      // Sinalização automática para a equipa financeira quando existirem discrepâncias graves
      const criticalOrHigh = drafts.filter(
        (d) => d.severity === 'critical' || d.severity === 'high',
      );
      if (criticalOrHigh.length > 0) {
        this.logger.warn(
          `[RECONCILIATION_ALERT] Run ${run.id} detetou ${criticalOrHigh.length} discrepância(s) crítica(s)/alta(s) (exposição: ${totalDiscrepancyAmount} AOA).`,
        );

        const alertEmail = (process.env.ALERT_EMAIL_TO || env.ALERT_EMAIL_TO || '').trim();
        if (alertEmail && this.emailService) {
          const lines = criticalOrHigh
            .slice(0, 10)
            .map((d) => `• [${d.severity.toUpperCase()}][${d.category}] ${d.description}`)
            .join('\n');
          await this.emailService
            .sendNotificationEmail(
              alertEmail,
              `[RECONCILIAÇÃO] ${criticalOrHigh.length} discrepância(s) financeira(s) para revisão manual`,
              `Run ${run.id} (${scope}) identificou divergências com exposição total de ${totalDiscrepancyAmount} AOA:\n\n${lines}`,
              'Equipa Financeira',
            )
            .catch(() => {});
        }
      }

      return {
        run: completedRun,
        discrepancies: createdDiscrepancies,
      };
    } catch (error) {
      await this.prisma.reconciliationRun
        .update({
          where: { id: run.id },
          data: {
            status: 'failed',
            summary: { error: error instanceof Error ? error.message : String(error) },
            completedAt: new Date(),
          },
        })
        .catch(() => {});
      throw error;
    }
  }

  // ============================================================================
  // 3. Revisão Manual, Ajustes Auditados & Relatório para Equipa Financeira
  // ============================================================================

  async listDiscrepancies(query: QueryDiscrepanciesDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const where = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.category ? { category: query.category } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.reconciliationDiscrepancy.findMany({
        where,
        include: {
          adjustments: { orderBy: { createdAt: 'desc' } },
        },
        orderBy: [{ createdAt: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.reconciliationDiscrepancy.count({ where }),
    ]);

    return {
      data: items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  async listWebhookEvents(query: QueryWebhookEventsDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const where = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.transactionId ? { transactionId: query.transactionId } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.webhookEventLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.webhookEventLog.count({ where }),
    ]);

    return {
      data: items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  /**
   * Aplica ajuste contabilístico/operacional atómico sobre uma discrepância,
   * gravando histórico permanente em ReconciliationAdjustment e FinancialAuditLog.
   */
  async applyAdjustment(
    discrepancyId: string,
    dto: ApplyReconciliationAdjustmentDto,
    actorUserId: string,
    ipAddress?: string,
  ) {
    const discrepancy = await this.prisma.reconciliationDiscrepancy.findUnique({
      where: { id: discrepancyId },
    });
    if (!discrepancy) {
      throw new NotFoundException('Discrepância de reconciliação não encontrada.');
    }

    if (
      (dto.adjustmentType === 'wallet_credit' || dto.adjustmentType === 'wallet_debit') &&
      (!dto.amount || dto.amount <= 0)
    ) {
      throw new BadRequestException(
        'Informe um montante positivo em "amount" para ajustes de crédito ou débito na carteira.',
      );
    }

    let amountDelta = 0;
    let previousState: Record<string, unknown> = {};
    let newState: Record<string, unknown> = {};

    const result = await this.prisma.$transaction(async (tx) => {
      if (dto.adjustmentType === 'wallet_credit' || dto.adjustmentType === 'wallet_debit') {
        const card = await tx.card.findUnique({ where: { id: discrepancy.entityId } });
        if (!card) {
          throw new NotFoundException(`Carteira (${discrepancy.entityId}) não encontrada para ajuste.`);
        }

        const isCredit = dto.adjustmentType === 'wallet_credit';
        const delta = isCredit ? dto.amount! : -dto.amount!;
        const after = card.balance + delta;
        if (after < 0) {
          throw new BadRequestException(
            `Débito de ${dto.amount} AOA resultaria em saldo negativo na carteira (${card.balance} AOA).`,
          );
        }

        previousState = { balance: card.balance };
        newState = { balance: after };
        amountDelta = delta;

        await tx.card.update({
          where: { id: card.id },
          data: { balance: after },
        });

        await tx.cardTransaction.create({
          data: {
            cardId: card.id,
            userId: card.userId,
            type: 'reconciliation_adjustment',
            direction: isCredit ? 'credit' : 'debit',
            amount: dto.amount!,
            balanceBefore: card.balance,
            balanceAfter: after,
            currency: card.currency || 'AOA',
            status: 'completed',
            method: 'reconciliation_manual',
            reference: `RECON-ADJ-${discrepancy.id.slice(0, 8).toUpperCase()}`,
            description: `Ajuste de reconciliação: ${dto.reason}`,
            metadata: { discrepancyId: discrepancy.id, performedBy: actorUserId },
          },
        });
      } else if (dto.adjustmentType === 'payment_status_sync') {
        const payment = await tx.payment.findUnique({ where: { id: discrepancy.entityId } });
        if (!payment) {
          throw new NotFoundException(`Pagamento (${discrepancy.entityId}) não encontrado.`);
        }
        const targetStatus = dto.targetPaymentStatus || 'succeeded';
        previousState = { status: payment.status };
        newState = { status: targetStatus };
        amountDelta = targetStatus === 'succeeded' ? payment.amount : 0;

        await tx.payment.update({
          where: { id: payment.id },
          data: {
            status: targetStatus,
            ...(targetStatus === 'succeeded' ? { paidAt: new Date() } : {}),
          },
        });
      } else {
        previousState = { status: discrepancy.status };
        newState = { status: dto.resolutionStatus || 'resolved' };
      }

      const finalStatus =
        dto.resolutionStatus ||
        (dto.adjustmentType === 'note_only' ? 'investigating' : 'adjusted');

      const adjustment = await tx.reconciliationAdjustment.create({
        data: {
          discrepancyId: discrepancy.id,
          adjustmentType: dto.adjustmentType,
          entityType: discrepancy.entityType,
          entityId: discrepancy.entityId,
          amountDelta,
          currency: discrepancy.currency,
          previousState: previousState as any,
          newState: newState as any,
          reason: dto.reason,
          performedByUserId: actorUserId,
        },
      });

      const updatedDiscrepancy = await tx.reconciliationDiscrepancy.update({
        where: { id: discrepancy.id },
        data: {
          status: finalStatus,
          reviewedBy: actorUserId,
          reviewedAt: new Date(),
          resolutionNote: dto.reason,
        },
      });

      return { adjustment, discrepancy: updatedDiscrepancy };
    });

    // Encadeia o ajuste no ledger financeiro imutável (hash SHA-256)
    if (this.financialAuditService) {
      const auditEntryId = await this.financialAuditService
        .record({
          transactionType: 'reconciliation_adjustment',
          entity: discrepancy.entityType,
          entityId: discrepancy.entityId,
          actorUserId,
          amount: Math.abs(amountDelta),
          currency: discrepancy.currency,
          status: dto.adjustmentType,
          ipAddress,
          metadata: {
            discrepancyId: discrepancy.id,
            adjustmentId: result.adjustment.id,
            amountDelta,
            reason: dto.reason,
            previousState,
            newState,
          },
        })
        .catch(() => null);

      if (typeof auditEntryId === 'string' && auditEntryId) {
        await this.prisma.reconciliationAdjustment
          .update({
            where: { id: result.adjustment.id },
            data: { financialAuditLogId: auditEntryId },
          })
          .catch(() => {});
      }
    }

    await this.auditService.log({
      userId: actorUserId,
      action: 'FINANCE_RECONCILIATION_ADJUSTMENT_APPLIED',
      entity: 'ReconciliationAdjustment',
      entityId: result.adjustment.id,
      details: {
        discrepancyId: discrepancy.id,
        adjustmentType: dto.adjustmentType,
        amountDelta,
        reason: dto.reason,
      },
      ipAddress,
    });

    return {
      message: 'Ajuste de reconciliação aplicado e registado na trilha de auditoria com sucesso.',
      ...result,
    };
  }

  /**
   * Relatório executivo de reconciliação para a equipa financeira com histórico completo de ajustes
   */
  async getFinanceReconciliationReport(limit = 20) {
    const safeLimit = Math.min(Math.max(1, limit), 100);

    const [
      recentRuns,
      openDiscrepancies,
      discrepancyCountsByStatus,
      discrepancyCountsByCategory,
      recentAdjustments,
      webhookStats,
    ] = await Promise.all([
      this.prisma.reconciliationRun.findMany({
        orderBy: { startedAt: 'desc' },
        take: safeLimit,
      }),
      this.prisma.reconciliationDiscrepancy.findMany({
        where: { status: { in: ['open', 'investigating'] } },
        orderBy: [{ createdAt: 'desc' }],
        take: 50,
      }),
      this.prisma.reconciliationDiscrepancy.groupBy({
        by: ['status'],
        _count: { _all: true },
        _sum: { deltaAmount: true },
      }),
      this.prisma.reconciliationDiscrepancy.groupBy({
        by: ['category'],
        where: { status: { in: ['open', 'investigating'] } },
        _count: { _all: true },
      }),
      this.prisma.reconciliationAdjustment.findMany({
        include: {
          discrepancy: {
            select: { id: true, category: true, severity: true, transactionId: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
      }),
      this.prisma.webhookEventLog.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
    ]);

    const openExposureAoa = openDiscrepancies.reduce(
      (sum, d) => sum + Math.abs(d.deltaAmount || 0),
      0,
    );

    const totalAdjustmentsDeltaAoa = recentAdjustments.reduce(
      (sum, a) => sum + (a.amountDelta || 0),
      0,
    );

    const webhookSummary: Record<string, number> = {};
    for (const row of webhookStats) {
      webhookSummary[row.status] = row._count._all;
    }

    return {
      generatedAt: new Date().toISOString(),
      currency: 'AOA',
      overview: {
        lastRun: recentRuns[0] || null,
        openDiscrepanciesCount: openDiscrepancies.length,
        openExposureAoa,
        totalAdjustmentsRecorded: recentAdjustments.length,
        recentAdjustmentsNetDeltaAoa: totalAdjustmentsDeltaAoa,
        discrepanciesByStatus: discrepancyCountsByStatus.map((r) => ({
          status: r.status,
          count: r._count._all,
          netDeltaAoa: r._sum.deltaAmount || 0,
        })),
        openByCategory: discrepancyCountsByCategory.map((r) => ({
          category: r.category,
          count: r._count._all,
        })),
        webhooks: webhookSummary,
      },
      recentRuns,
      openDiscrepancies,
      adjustmentHistory: recentAdjustments,
    };
  }
}

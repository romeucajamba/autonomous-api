import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  QUEUE_NAMES,
  PaymentReconciliationJobPayload,
} from '../../infra/queues/queues.constants.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';

@Processor(QUEUE_NAMES.PAYMENT_RECONCILIATION, { concurrency: 1 })
export class PaymentReconciliationWorker extends WorkerHost {
  private readonly logger = new Logger(PaymentReconciliationWorker.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {
    super();
  }

  async process(job: Job<PaymentReconciliationJobPayload>) {
    const lookbackHours = job.data?.lookbackHours || 24;
    const since = new Date(Date.now() - lookbackHours * 60 * 60 * 1000);

    this.logger.log(
      `[WORKER_RECONCILIATION] Iniciando reconciliação (job: ${job.id}, janela: últimas ${lookbackHours}h)`,
    );

    const payments = await this.prisma.payment.findMany({
      where: {
        createdAt: { gte: since },
        status: 'succeeded',
      },
      include: {
        request: {
          select: { id: true, status: true, escrowStatus: true, paymentStatus: true },
        },
      },
    });

    const issues: Array<{ paymentId: string; requestId: string | null; reason: string }> = [];

    for (const p of payments) {
      if (p.platformNet !== null && p.providerNet !== null) {
        if (p.platformNet + p.providerNet !== p.amount) {
          issues.push({
            paymentId: p.id,
            requestId: p.requestId,
            reason: `Split mismatch: platformNet(${p.platformNet}) + providerNet(${p.providerNet}) !== amount(${p.amount})`,
          });
        }
      }

      if (p.request && p.request.escrowStatus !== p.escrowStatus) {
        issues.push({
          paymentId: p.id,
          requestId: p.requestId,
          reason: `Escrow mismatch: payment(${p.escrowStatus}) !== request(${p.request.escrowStatus})`,
        });
      }
    }

    await this.auditService.log({
      action: 'FINANCE_RECONCILIATION_COMPLETED',
      entity: 'Payment',
      details: {
        jobId: job.id,
        triggeredBy: job.data?.triggeredBy || 'scheduler',
        checkedCount: payments.length,
        issuesCount: issues.length,
        issues: issues.slice(0, 20),
      },
    });

    if (issues.length > 0) {
      this.logger.warn(
        `[WORKER_RECONCILIATION] Concluída com ${issues.length} divergência(s) em ${payments.length} pagamentos.`,
      );
    } else {
      this.logger.log(
        `[WORKER_RECONCILIATION] Concluída sem divergências (${payments.length} pagamentos auditados).`,
      );
    }

    return { checkedCount: payments.length, issuesCount: issues.length };
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<PaymentReconciliationJobPayload> | undefined, error: Error) {
    this.logger.error(
      `[WORKER_RECONCILIATION_FAILED] Job ${job?.id || 'unknown'} falhou: ${error.message}`,
      error.stack,
    );
  }
}

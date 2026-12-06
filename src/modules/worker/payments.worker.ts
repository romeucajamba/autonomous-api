import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Logger, Optional } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  QUEUE_NAMES,
  type PaymentJobPayload,
} from '../../infra/queues/queues.constants.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { EmailService } from '../../infra/email/email.service.js';
import { AuditService } from '../audit/audit.service.js';

@Processor(QUEUE_NAMES.PAYMENTS, { concurrency: 5 })
export class PaymentsWorker extends WorkerHost {
  private readonly logger = new Logger(PaymentsWorker.name);

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly emailService?: EmailService,
    @Optional() private readonly auditService?: AuditService,
  ) {
    super();
  }

  async process(job: Job<PaymentJobPayload>): Promise<{ processed: boolean; action: string }> {
    const data = job.data;
    this.logger.log(
      `[WORKER_PAYMENTS] Processando job ${job.id} (tipo: ${data.type}, paymentId: ${data.paymentId})`,
    );

    if (data.type === 'payment_reference_expiry_check') {
      if (!this.prisma) return { processed: false, action: 'prisma_unavailable' };

      const payment = await this.prisma.payment.findUnique({
        where: { id: data.paymentId },
        select: { id: true, status: true, requestId: true, stripePaymentIntentId: true },
      });

      if (!payment || payment.status !== 'pending') {
        return { processed: true, action: 'already_settled' };
      }

      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'failed' },
      });

      if (payment.requestId) {
        await this.prisma.request
          .updateMany({
            where: { id: payment.requestId, paymentStatus: 'pending' },
            data: { paymentStatus: 'failed' },
          })
          .catch(() => {});
      }

      await this.auditService?.log({
        action: 'PAYMENT_REFERENCE_EXPIRED_ASYNC',
        entity: 'Payment',
        entityId: payment.id,
        details: {
          jobId: job.id,
          transactionId: payment.stripePaymentIntentId,
          requestId: payment.requestId,
        },
      });

      this.logger.warn(
        `[WORKER_PAYMENTS] Referência GpayGo expirada marcada como failed (paymentId: ${payment.id})`,
      );
      return { processed: true, action: 'expired_marked_failed' };
    }

    if (data.type === 'payment_receipt_email' || data.type === 'payment_post_settlement') {
      if (this.emailService) {
        const serviceTitle = data.serviceTitle || 'Serviço Autonomous';
        const amount = Number(data.amount ?? 0);
        const transactionId = data.transactionId || data.paymentId;

        if (data.clientEmail) {
          await this.emailService.sendPaymentConfirmedEmail(data.clientEmail, {
            name: data.clientName || undefined,
            recipientRole: 'client',
            serviceTitle,
            amount,
            transactionId,
            referenceNumber: data.referenceNumber,
            invoiceNumber: data.invoiceNumber,
          });
        }

        if (data.providerEmail) {
          await this.emailService.sendPaymentConfirmedEmail(data.providerEmail, {
            name: data.providerName || undefined,
            recipientRole: 'provider',
            serviceTitle,
            amount,
            creditedAmount: data.creditedAmount ?? amount,
            transactionId,
            referenceNumber: data.referenceNumber,
            invoiceNumber: data.invoiceNumber,
          });
        }
      }

      await this.auditService?.log({
        action: 'PAYMENT_ASYNC_POST_SETTLEMENT_DONE',
        entity: 'Payment',
        entityId: data.paymentId,
        details: {
          jobId: job.id,
          transactionId: data.transactionId,
          clientNotified: Boolean(data.clientEmail),
          providerNotified: Boolean(data.providerEmail),
        },
      });

      return { processed: true, action: 'receipts_dispatched' };
    }

    return { processed: false, action: 'unknown_payment_job_type' };
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<PaymentJobPayload> | undefined, error: Error) {
    this.logger.error(
      `[WORKER_PAYMENTS_FAILED] Job ${job?.id || 'unknown'} falhou: ${error.message}`,
      error.stack,
    );
  }
}

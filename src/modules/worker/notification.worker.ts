import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Logger, Optional } from '@nestjs/common';
import axios from 'axios';
import type { Job } from 'bullmq';
import {
  QUEUE_NAMES,
  NotificationJobPayload,
} from '../../infra/queues/queues.constants.js';
import { SmsService } from '../../infra/sms/sms.service.js';
import { EmailService } from '../../infra/email/email.service.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { env } from '../../config/env.config.js';

@Processor(QUEUE_NAMES.NOTIFICATIONS, { concurrency: 5 })
export class NotificationWorker extends WorkerHost {
  private readonly logger = new Logger(NotificationWorker.name);

  constructor(
    private readonly smsService: SmsService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly emailService?: EmailService,
  ) {
    super();
  }

  async process(job: Job<NotificationJobPayload>): Promise<{ delivered: boolean }> {
      const {
      type,
      phone,
      phones,
      email,
      html,
      code,
      name,
      subject,
      message,
      userId,
      title,
      body,
      data,
      notificationType,
      requestId,
      deviceTokens,
    } = job.data;

    this.logger.log(
      `[WORKER_NOTIFICATION] Processando job ${job.id} (tipo: ${type}, tentativa: ${job.attemptsMade + 1})`,
    );

    if (type === 'sms_activation' && phone && code) {
      const ok = await this.smsService.sendActivationCode(phone, code, name);
      if (!ok) {
        throw new Error(`Falha ao entregar SMS de ativação para ${phone}`);
      }
      return { delivered: true };
    }

    if (type === 'sms_password_reset' && phone && code) {
      const ok = await this.smsService.sendPasswordResetCode(phone, code, name);
      if (!ok) {
        throw new Error(`Falha ao entregar SMS de recuperação para ${phone}`);
      }
      return { delivered: true };
    }

    if (type === 'sms' && phone && message) {
      const ok = await this.smsService.sendSms(phone, message);
      if (!ok) {
        throw new Error(`Falha ao entregar SMS para ${phone}`);
      }
      return { delivered: true };
    }

    if (type === 'sms_bulk' && phones?.length && subject && message) {
      const res = await this.smsService.sendBulkSms(subject, message, phones);
      return { delivered: res.successful > 0 };
    }

    if (type === 'email' && email && (subject || title) && (message || body)) {
      if (!this.emailService) {
        this.logger.warn(`[WORKER_EMAIL_UNAVAILABLE] EmailService não injetado para job ${job.id}`);
        return { delivered: false };
      }

      const resolvedTitle = subject || title || 'Notificação';
      const resolvedMessage = message || body || '';
      const notifType = (notificationType || '').toLowerCase();
      const meta = (data || {}) as Record<string, any>;

      // Encaminha automaticamente cada fluxo de notificação para o seu template HTML dedicado
      let ok: boolean;
      if (html) {
        ok = await this.emailService.sendNotificationEmail(
          email,
          resolvedTitle,
          resolvedMessage,
          name,
          html,
        );
      } else if (notifType.includes('gpay_reference') || notifType.includes('payment_reference')) {
        ok = await this.emailService.sendPaymentReferenceEmail(email, {
          name,
          serviceTitle: String(meta.serviceTitle || resolvedTitle),
          amount: Number(meta.amount ?? 0),
          entity: String(meta.entity || 'GpayGo'),
          referenceNumber: String(meta.referenceNumber || ''),
          dueDate: meta.dueDate ? String(meta.dueDate) : undefined,
          transactionId: String(meta.transactionId || meta.paymentId || ''),
          providerName: meta.providerName ? String(meta.providerName) : undefined,
        });
      } else if (notifType.includes('payment_confirmed') || notifType.includes('payment_succeeded') || notifType.includes('wallet_credited')) {
        ok = await this.emailService.sendPaymentConfirmedEmail(email, {
          name,
          recipientRole:
            meta.recipientRole === 'provider' || notifType.includes('wallet_credited')
              ? 'provider'
              : 'client',
          serviceTitle: String(meta.serviceTitle || resolvedTitle),
          amount: Number(meta.amount ?? 0),
          creditedAmount:
            meta.creditedAmount !== undefined ? Number(meta.creditedAmount) : undefined,
          transactionId: String(meta.transactionId || meta.paymentId || ''),
          referenceNumber: meta.referenceNumber ? String(meta.referenceNumber) : undefined,
          invoiceNumber: meta.invoiceNumber ? String(meta.invoiceNumber) : undefined,
        });
      } else if (notifType.includes('withdrawal') || notifType.includes('refund')) {
        ok = await this.emailService.sendFinancialTransactionEmail(email, {
          name,
          kind: notifType.includes('refund') ? 'refund' : 'withdrawal',
          title: resolvedTitle,
          message: resolvedMessage,
          amount: meta.amount !== undefined ? Number(meta.amount) : undefined,
          statusLabel: meta.status ? String(meta.status) : undefined,
          referenceId: meta.withdrawalId || meta.refundId || meta.paymentId,
        });
      } else if (notifType.includes('dispute')) {
        ok = await this.emailService.sendDisputeUpdateEmail(email, {
          name,
          title: resolvedTitle,
          message: resolvedMessage,
          disputeId: meta.disputeId ? String(meta.disputeId) : undefined,
          statusLabel: meta.status ? String(meta.status) : undefined,
          decisionSummary: meta.decision ? String(meta.decision) : undefined,
        });
      } else if (notifType.includes('verification') || notifType.includes('provider_approved') || notifType.includes('provider_rejected')) {
        ok = await this.emailService.sendProviderVerificationEmail(email, {
          name,
          approved: !notifType.includes('reject') && meta.approved !== false,
          reason: meta.reason ? String(meta.reason) : undefined,
        });
      } else if (notifType.includes('booking') || notifType.includes('request') || requestId) {
        ok = await this.emailService.sendBookingStatusEmail(email, {
          name,
          title: resolvedTitle,
          message: resolvedMessage,
          statusLabel: meta.status ? String(meta.status) : undefined,
          serviceTitle: meta.serviceTitle ? String(meta.serviceTitle) : undefined,
          requestId: requestId || (meta.requestId ? String(meta.requestId) : undefined),
          counterpartyName: meta.counterpartyName ? String(meta.counterpartyName) : undefined,
          scheduledAt: meta.scheduledAt ? String(meta.scheduledAt) : undefined,
          address: meta.address ? String(meta.address) : undefined,
        });
      } else {
        ok = await this.emailService.sendNotificationEmail(
          email,
          resolvedTitle,
          resolvedMessage,
          name,
        );
      }

      return { delivered: ok };
    }

    if (type === 'booking_reminder' && userId && title && body) {
      // Verifica se o agendamento ainda está ativo antes de enviar lembrete
      if (this.prisma && requestId) {
        const req = await this.prisma.request.findUnique({
          where: { id: requestId },
          select: { status: true },
        });
        if (!req || req.status === 'cancelled' || req.status === 'rejected' || req.status === 'completed') {
          this.logger.log(
            `[WORKER_REMINDER_SKIPPED] Lembrete ignorado pois Request ${requestId} tem estado "${req?.status || 'inexistente'}"`,
          );
          return { delivered: false };
        }

        await this.prisma.notification.create({
          data: {
            userId,
            type: notificationType || 'booking_reminder',
            title,
            body,
            data: data as any,
            channel: 'push',
          },
        });

        await this.prisma.request.update({
          where: { id: requestId },
          data: { reminderSentAt: new Date() },
        });
      }

      if (phone) {
        await this.smsService.sendSms(phone, `${title}: ${body}`).catch(() => {});
      }

      await this.dispatchExternalPush(userId, title, body, data, deviceTokens);
      return { delivered: true };
    }

    if (type === 'push' && userId && title && body) {
      await this.dispatchExternalPush(userId, title, body, data, deviceTokens);
      return { delivered: true };
    }

    this.logger.warn(
      `[WORKER_NOTIFICATION] Payload ignorado ou incompleto no job ${job.id} (tipo: ${type})`,
    );
    return { delivered: false };
  }

  private async dispatchExternalPush(
    userId: string,
    title: string,
    body: string,
    data?: Record<string, unknown>,
    deviceTokens?: string[],
  ) {
    const tokens = deviceTokens?.length ? deviceTokens : [];
    if (env.PUSH_PROVIDER_URL && env.PUSH_PROVIDER_API_KEY && tokens.length > 0) {
      try {
        await axios.post(
          env.PUSH_PROVIDER_URL,
          {
            tokens,
            notification: { title, body },
            data: data || {},
          },
          {
            headers: {
              Authorization: `Bearer ${env.PUSH_PROVIDER_API_KEY}`,
              'Content-Type': 'application/json',
            },
            timeout: 5000,
          },
        );
        this.logger.log(
          `[PUSH_DELIVERED] Push enviado para user ${userId} (${tokens.length} dispositivos): "${title}"`,
        );
      } catch (err) {
        this.logger.warn(
          `[PUSH_EXTERNAL_ERROR] Falha no gateway push externo para user ${userId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return;
    }

    this.logger.log(
      `[PUSH_LOG_MODE] Push registado para user ${userId} (${tokens.length} tokens ativos): "${title}" — ${body}`,
    );
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<NotificationJobPayload> | undefined, error: Error) {
    this.logger.error(
      `[WORKER_NOTIFICATION_FAILED] Job ${job?.id || 'unknown'} falhou: ${error.message}`,
      error.stack,
    );
  }
}

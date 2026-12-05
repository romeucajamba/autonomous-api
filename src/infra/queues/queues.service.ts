import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import {
  QUEUE_NAMES,
  NotificationJobPayload,
  PaymentReconciliationJobPayload,
} from './queues.constants.js';

@Injectable()
export class QueuesService {
  private readonly logger = new Logger(QueuesService.name);

  constructor(
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue<NotificationJobPayload>,
    @InjectQueue(QUEUE_NAMES.PAYMENT_RECONCILIATION)
    private readonly reconciliationQueue: Queue<PaymentReconciliationJobPayload>,
  ) {}

  /**
   * Enfileira notificação assíncrona com chave de idempotência e atraso opcional (para lembretes agendados)
   */
  async enqueueNotification(
    payload: NotificationJobPayload,
    idempotencyKey?: string,
    delayMs?: number,
  ) {
    const job = await this.notificationsQueue.add(payload.type, payload, {
      ...(idempotencyKey ? { jobId: idempotencyKey } : {}),
      ...(delayMs && delayMs > 0 ? { delay: delayMs } : {}),
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 3600, count: 500 },
      removeOnFail: { age: 86400, count: 1000 },
    });

    this.logger.log(
      `[QUEUE_ENQUEUED] Job ${job.id} adicionado à fila "${QUEUE_NAMES.NOTIFICATIONS}" (tipo: ${payload.type}${delayMs ? `, delay: ${delayMs}ms` : ''})`,
    );

    return job;
  }

  /**
   * Enfileira tarefa de reconciliação financeira de forma idempotente
   */
  async enqueuePaymentReconciliation(
    payload: PaymentReconciliationJobPayload = {},
    idempotencyKey?: string,
  ) {
    const job = await this.reconciliationQueue.add('reconcile-payments', payload, {
      ...(idempotencyKey ? { jobId: idempotencyKey } : {}),
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { age: 86400, count: 200 },
      removeOnFail: { age: 604800, count: 500 },
    });

    this.logger.log(
      `[QUEUE_ENQUEUED] Job ${job.id} adicionado à fila "${QUEUE_NAMES.PAYMENT_RECONCILIATION}"`,
    );

    return job;
  }

  /**
   * Verifica saúde e contadores das filas BullMQ para readiness / observabilidade
   */
  async getQueuesStatus() {
    try {
      const [notifCounts, reconCounts] = await Promise.race([
        Promise.all([
          this.notificationsQueue.getJobCounts('waiting', 'active', 'failed', 'delayed'),
          this.reconciliationQueue.getJobCounts('waiting', 'active', 'failed', 'delayed'),
        ]),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('BullMQ status timeout (2000ms)')), 2000),
        ),
      ]);

      return {
        status: 'up' as const,
        queues: {
          [QUEUE_NAMES.NOTIFICATIONS]: notifCounts,
          [QUEUE_NAMES.PAYMENT_RECONCILIATION]: reconCounts,
        },
      };
    } catch (error) {
      this.logger.warn(
        `[QUEUE_HEALTH_WARN] Filas BullMQ indisponíveis: ${error instanceof Error ? error.message : String(error)}`,
      );
      return {
        status: 'down' as const,
        queues: {},
      };
    }
  }
}

import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { env } from '../../config/env.config.js';
import {
  QUEUE_NAMES,
  type MatchingJobPayload,
  type NotificationJobPayload,
  type PaymentJobPayload,
  type PaymentReconciliationJobPayload,
  type QueueHealthSnapshot,
  type QueueName,
} from './queues.constants.js';

@Injectable()
export class QueuesService implements OnModuleInit {
  private readonly logger = new Logger(QueuesService.name);

  constructor(
    @InjectQueue(QUEUE_NAMES.NOTIFICATIONS)
    private readonly notificationsQueue: Queue<NotificationJobPayload>,
    @InjectQueue(QUEUE_NAMES.PAYMENTS)
    private readonly paymentsQueue: Queue<PaymentJobPayload>,
    @InjectQueue(QUEUE_NAMES.MATCHING)
    private readonly matchingQueue: Queue<MatchingJobPayload>,
    @InjectQueue(QUEUE_NAMES.PAYMENT_RECONCILIATION)
    private readonly reconciliationQueue: Queue<PaymentReconciliationJobPayload>,
  ) {}

  onModuleInit(): void {
    const nodeEnv = process.env.NODE_ENV || env.NODE_ENV;
    if (nodeEnv === 'test') return;

    // Regista o agendamento periódico de reconciliação financeira (não-bloqueante no arranque)
    void this.schedulePeriodicReconciliation().catch((err) => {
      this.logger.warn(
        `[QUEUE_SCHEDULE_WARN] Não foi possível registar cron de reconciliação no arranque: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  /**
   * Garante agendamento recorrente (BullMQ repeatable job) da reconciliação financeira periódica
   */
  async schedulePeriodicReconciliation(): Promise<void> {
    const pattern = (
      process.env.RECONCILIATION_CRON_PATTERN ||
      env.RECONCILIATION_CRON_PATTERN ||
      '0 * * * *'
    ).trim();
    const lookbackHours = Number(
      process.env.RECONCILIATION_LOOKBACK_HOURS || env.RECONCILIATION_LOOKBACK_HOURS || 24,
    );

    await Promise.race([
      this.reconciliationQueue.upsertJobScheduler(
        'periodic-financial-reconciliation',
        { pattern },
        {
          name: 'periodic-reconciliation',
          data: { triggeredBy: 'scheduler', lookbackHours },
          opts: {
            attempts: 3,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: { age: 86400, count: 100 },
            removeOnFail: { age: 604800, count: 200 },
          },
        },
      ),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('BullMQ repeat schedule timeout (2000ms)')), 2000),
      ),
    ]);

    this.logger.log(
      `[QUEUE_SCHEDULED] Reconciliação financeira periódica agendada (cron: "${pattern}", janela: ${lookbackHours}h).`,
    );
  }

  private getQueueMap(): Record<QueueName, Queue<any>> {
    return {
      [QUEUE_NAMES.NOTIFICATIONS]: this.notificationsQueue,
      [QUEUE_NAMES.PAYMENTS]: this.paymentsQueue,
      [QUEUE_NAMES.MATCHING]: this.matchingQueue,
      [QUEUE_NAMES.PAYMENT_RECONCILIATION]: this.reconciliationQueue,
    };
  }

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
   * Enfileira processamento assíncrono de pagamentos (pós-liquidação, recibos Brevo, expiração de referência GpayGo)
   */
  async enqueuePaymentJob(
    payload: PaymentJobPayload,
    idempotencyKey?: string,
    delayMs?: number,
  ) {
    const job = await this.paymentsQueue.add(payload.type, payload, {
      ...(idempotencyKey ? { jobId: idempotencyKey } : {}),
      ...(delayMs && delayMs > 0 ? { delay: delayMs } : {}),
      attempts: 5,
      backoff: { type: 'exponential', delay: 3000 },
      removeOnComplete: { age: 86400, count: 1000 },
      removeOnFail: { age: 604800, count: 1000 },
    });

    this.logger.log(
      `[QUEUE_ENQUEUED] Job ${job.id} adicionado à fila "${QUEUE_NAMES.PAYMENTS}" (tipo: ${payload.type}, paymentId: ${payload.paymentId})`,
    );

    return job;
  }

  /**
   * Enfileira despacho ou escalonamento assíncrono de matching de prestadores por proximidade e disponibilidade
   */
  async enqueueMatchingJob(
    payload: MatchingJobPayload,
    idempotencyKey?: string,
    delayMs?: number,
  ) {
    const job = await this.matchingQueue.add(payload.type, payload, {
      ...(idempotencyKey ? { jobId: idempotencyKey } : {}),
      ...(delayMs && delayMs > 0 ? { delay: delayMs } : {}),
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 7200, count: 500 },
      removeOnFail: { age: 86400, count: 500 },
    });

    this.logger.log(
      `[QUEUE_ENQUEUED] Job ${job.id} adicionado à fila "${QUEUE_NAMES.MATCHING}" (tipo: ${payload.type}, requestId: ${payload.requestId})`,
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
   * Obtém saúde detalhada de todas as filas BullMQ, incluindo idade do job mais antigo em espera e deteção de atraso
   */
  async getDetailedQueuesHealth(): Promise<{
    status: 'up' | 'down';
    queues: QueueHealthSnapshot[];
    totals: {
      waiting: number;
      active: number;
      failed: number;
      delayed: number;
      backlog: number;
    };
    hasDelayedQueues: boolean;
  }> {
    const backlogThreshold = Number(process.env.ALERT_QUEUE_BACKLOG_THRESHOLD || 50);
    const maxWaitMs = Number(process.env.ALERT_QUEUE_MAX_WAIT_MS || 60000);
    const queueMap = this.getQueueMap();
    const entries = Object.entries(queueMap) as Array<[QueueName, Queue<any>]>;

    try {
      const snapshots = await Promise.race([
        Promise.all(
          entries.map(async ([name, queue]) => {
            const counts = await queue.getJobCounts(
              'waiting',
              'active',
              'completed',
              'failed',
              'delayed',
            );
            const isPaused = typeof queue.isPaused === 'function' ? await queue.isPaused() : false;

            let oldestWaitingAgeMs = 0;
            if ((counts.waiting || 0) > 0 && typeof queue.getWaiting === 'function') {
              const waitingJobs = await queue.getWaiting(0, 0);
              const oldest = waitingJobs[0];
              if (oldest?.timestamp) {
                oldestWaitingAgeMs = Math.max(0, Date.now() - oldest.timestamp);
              }
            }

            const waiting = counts.waiting || 0;
            const delayed = counts.delayed || 0;
            const backlog = waiting + delayed;
            const delayedAlert = backlog >= backlogThreshold || oldestWaitingAgeMs >= maxWaitMs;

            return {
              name,
              waiting,
              active: counts.active || 0,
              completed: counts.completed || 0,
              failed: counts.failed || 0,
              delayed,
              paused: isPaused ? 1 : 0,
              backlog,
              oldestWaitingAgeMs,
              delayedAlert,
            } satisfies QueueHealthSnapshot;
          }),
        ),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('BullMQ status timeout (2000ms)')), 2000),
        ),
      ]);

      const totals = snapshots.reduce(
        (acc, q) => ({
          waiting: acc.waiting + q.waiting,
          active: acc.active + q.active,
          failed: acc.failed + q.failed,
          delayed: acc.delayed + q.delayed,
          backlog: acc.backlog + q.backlog,
        }),
        { waiting: 0, active: 0, failed: 0, delayed: 0, backlog: 0 },
      );

      return {
        status: 'up',
        queues: snapshots,
        totals,
        hasDelayedQueues: snapshots.some((q) => q.delayedAlert),
      };
    } catch (error) {
      this.logger.warn(
        `[QUEUE_HEALTH_WARN] Filas BullMQ indisponíveis (${env.REDIS_KEY_PREFIX}): ${error instanceof Error ? error.message : String(error)}`,
      );
      return {
        status: 'down',
        queues: [],
        totals: { waiting: 0, active: 0, failed: 0, delayed: 0, backlog: 0 },
        hasDelayedQueues: false,
      };
    }
  }

  /**
   * Reenfileira jobs falhados de uma fila específica (recuperação operacional)
   */
  async retryFailedJobs(queueName: string, limit = 50): Promise<{ queue: QueueName; retried: number }> {
    const queueMap = this.getQueueMap();
    const queue = queueMap[queueName as QueueName];
    if (!queue) {
      throw new BadRequestException(
        `Fila "${queueName}" inválida. Filas disponíveis: ${Object.values(QUEUE_NAMES).join(', ')}.`,
      );
    }

    const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 200);
    const failedJobs = await queue.getFailed(0, safeLimit - 1);
    let retried = 0;

    for (const job of failedJobs) {
      try {
        await job.retry();
        retried++;
      } catch (err) {
        this.logger.warn(
          `[QUEUE_RETRY_WARN] Não foi possível reenfileirar job ${job.id} em "${queueName}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.logger.log(`[QUEUE_RETRY] ${retried} job(s) falhados reenfileirados na fila "${queueName}".`);
    return { queue: queueName as QueueName, retried };
  }

  /**
   * Verifica saúde e contadores das filas BullMQ para readiness / observabilidade
   */
  async getQueuesStatus() {
    const detailed = await this.getDetailedQueuesHealth();
    if (detailed.status === 'down') {
      return {
        status: 'down' as const,
        queues: {},
      };
    }

    const queuesRecord: Record<string, { waiting: number; active: number; failed: number; delayed: number }> = {};
    for (const q of detailed.queues) {
      queuesRecord[q.name] = {
        waiting: q.waiting,
        active: q.active,
        failed: q.failed,
        delayed: q.delayed,
      };
    }

    return {
      status: 'up' as const,
      queues: queuesRecord,
    };
  }
}

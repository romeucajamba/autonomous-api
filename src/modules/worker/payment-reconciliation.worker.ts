import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Logger, Optional } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  QUEUE_NAMES,
  type PaymentReconciliationJobPayload,
} from '../../infra/queues/queues.constants.js';
import { ReconciliationService } from '../finance/reconciliation.service.js';

@Processor(QUEUE_NAMES.PAYMENT_RECONCILIATION, { concurrency: 1 })
export class PaymentReconciliationWorker extends WorkerHost {
  private readonly logger = new Logger(PaymentReconciliationWorker.name);

  constructor(
    @Optional() private readonly reconciliationService?: ReconciliationService,
  ) {
    super();
  }

  async process(job: Job<PaymentReconciliationJobPayload>) {
    const lookbackHours = job.data?.lookbackHours || 24;
    const triggeredBy = job.data?.triggeredBy || 'scheduler';

    this.logger.log(
      `[WORKER_RECONCILIATION] Iniciando ciclo completo de reconciliação (job: ${job.id}, janela: últimas ${lookbackHours}h, origem: ${triggeredBy})`,
    );

    if (!this.reconciliationService) {
      this.logger.warn('[WORKER_RECONCILIATION] ReconciliationService não disponível.');
      return { checkedCount: 0, issuesCount: 0 };
    }

    const result = await this.reconciliationService.runReconciliation(
      { scope: 'full', lookbackHours },
      triggeredBy,
    );

    this.logger.log(
      `[WORKER_RECONCILIATION] Ciclo ${result.run.id} concluído (${result.run.status}) | pagamentos=${result.run.paymentsChecked}, carteiras=${result.run.walletsChecked}, webhooks=${result.run.webhooksReprocessed}, discrepâncias=${result.run.discrepanciesFound}`,
    );

    return {
      runId: result.run.id,
      checkedCount: result.run.paymentsChecked,
      walletsChecked: result.run.walletsChecked,
      webhooksReprocessed: result.run.webhooksReprocessed,
      issuesCount: result.run.discrepanciesFound,
    };
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<PaymentReconciliationJobPayload> | undefined, error: Error) {
    this.logger.error(
      `[WORKER_RECONCILIATION_FAILED] Job ${job?.id || 'unknown'} falhou: ${error.message}`,
      error.stack,
    );
  }
}

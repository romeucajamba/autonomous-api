import { Module } from '@nestjs/common';
import { NotificationWorker } from './notification.worker.js';
import { PaymentsWorker } from './payments.worker.js';
import { MatchingWorker } from './matching.worker.js';
import { PaymentReconciliationWorker } from './payment-reconciliation.worker.js';

@Module({
  providers: [
    NotificationWorker,
    PaymentsWorker,
    MatchingWorker,
    PaymentReconciliationWorker,
  ],
})
export class WorkersModule {}

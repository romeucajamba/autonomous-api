import { Module } from '@nestjs/common';
import { NotificationWorker } from './notification.worker.js';
import { PaymentReconciliationWorker } from './payment-reconciliation.worker.js';

@Module({
  providers: [NotificationWorker, PaymentReconciliationWorker],
})
export class WorkersModule {}

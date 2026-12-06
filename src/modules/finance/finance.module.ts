import { Global, Module } from '@nestjs/common';
import { FinanceController } from './finance.controller.js';
import { FinanceService } from './finance.service.js';
import { FinanceRepository } from './finance.repository.js';
import { FinanceExportService } from './finance-export.service.js';
import { IdempotencyService } from './idempotency.service.js';
import { ReconciliationService } from './reconciliation.service.js';
import { AuthModule } from '../auth/auth.module.js';

@Global()
@Module({
  imports: [AuthModule],
  controllers: [FinanceController],
  providers: [
    FinanceService,
    FinanceRepository,
    FinanceExportService,
    IdempotencyService,
    ReconciliationService,
  ],
  exports: [
    FinanceService,
    FinanceRepository,
    FinanceExportService,
    IdempotencyService,
    ReconciliationService,
  ],
})
export class FinanceModule {}

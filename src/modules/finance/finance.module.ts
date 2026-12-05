import { Module } from '@nestjs/common';
import { FinanceController } from './finance.controller.js';
import { FinanceService } from './finance.service.js';
import { FinanceRepository } from './finance.repository.js';
import { FinanceExportService } from './finance-export.service.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [AuthModule],
  controllers: [FinanceController],
  providers: [FinanceService, FinanceRepository, FinanceExportService],
  exports: [FinanceService, FinanceRepository, FinanceExportService],
})
export class FinanceModule {}

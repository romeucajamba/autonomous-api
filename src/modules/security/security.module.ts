import { Global, Module } from '@nestjs/common';
import { SecurityController } from './security.controller.js';
import { AntiFraudService } from './anti-fraud.service.js';
import { FinancialAuditService } from './financial-audit.service.js';
import { DataRetentionService } from './data-retention.service.js';

@Global()
@Module({
  controllers: [SecurityController],
  providers: [AntiFraudService, FinancialAuditService, DataRetentionService],
  exports: [AntiFraudService, FinancialAuditService, DataRetentionService],
})
export class SecurityModule {}

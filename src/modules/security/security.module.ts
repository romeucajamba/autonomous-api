import { Global, Module } from '@nestjs/common';
import { SecurityController } from './security.controller.js';
import { AntiFraudService } from './anti-fraud.service.js';
import { FinancialAuditService } from './financial-audit.service.js';
import { DataRetentionService } from './data-retention.service.js';
import { SecretsManagerService } from './secrets-manager.service.js';
import { WebhookSignatureService } from './webhook-signature.service.js';

@Global()
@Module({
  controllers: [SecurityController],
  providers: [
    AntiFraudService,
    FinancialAuditService,
    DataRetentionService,
    SecretsManagerService,
    WebhookSignatureService,
  ],
  exports: [
    AntiFraudService,
    FinancialAuditService,
    DataRetentionService,
    SecretsManagerService,
    WebhookSignatureService,
  ],
})
export class SecurityModule {}

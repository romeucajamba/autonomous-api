import { Module } from '@nestjs/common';
import { DisputesController } from './disputes.controller.js';
import { DisputesService } from './disputes.service.js';
import { DisputesRepository } from './disputes.repository.js';
import { AuthModule } from '../auth/auth.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import { PaymentsModule } from '../payments/payments.module.js';

@Module({
  imports: [AuthModule, RefundsModule, PaymentsModule],
  controllers: [DisputesController],
  providers: [DisputesService, DisputesRepository],
  exports: [DisputesService, DisputesRepository],
})
export class DisputesModule {}

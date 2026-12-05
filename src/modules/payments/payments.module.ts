import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { PaymentsRepository } from './payments.repository.js';
import { PaymentGatewayService } from './payment-gateway.service.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [AuthModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, PaymentsRepository, PaymentGatewayService],
  exports: [PaymentsService, PaymentsRepository, PaymentGatewayService],
})
export class PaymentsModule {}

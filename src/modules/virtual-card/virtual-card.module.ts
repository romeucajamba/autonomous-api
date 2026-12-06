import { Module } from '@nestjs/common';
import { VirtualCardController } from './virtual-card.controller.js';
import { VirtualCardService } from './virtual-card.service.js';
import { VirtualCardRepository } from './virtual-card.repository.js';
import { AuthModule } from '../auth/auth.module.js';
import { PaymentsModule } from '../payments/payments.module.js';

@Module({
  imports: [AuthModule, PaymentsModule],
  controllers: [VirtualCardController],
  providers: [VirtualCardService, VirtualCardRepository],
  exports: [VirtualCardService, VirtualCardRepository],
})
export class VirtualCardModule {}

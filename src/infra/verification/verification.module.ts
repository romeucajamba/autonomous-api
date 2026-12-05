import { Global, Module } from '@nestjs/common';
import { BackgroundCheckService } from './background-check.service.js';

@Global()
@Module({
  providers: [BackgroundCheckService],
  exports: [BackgroundCheckService],
})
export class VerificationModule {}

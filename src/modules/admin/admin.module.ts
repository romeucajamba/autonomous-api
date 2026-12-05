import { Module } from '@nestjs/common';
import { AdminUsersController } from './admin-users.controller.js';
import { AdminUsersService } from './admin-users.service.js';
import { AdminUsersRepository } from './admin-users.repository.js';
import { AdminProvidersController } from './admin-providers.controller.js';
import { AdminProvidersService } from './admin-providers.service.js';
import { AdminProvidersRepository } from './admin-providers.repository.js';
import { AuthModule } from '../auth/auth.module.js';
import { ProvidersModule } from '../providers/providers.module.js';

@Module({
  imports: [AuthModule, ProvidersModule],
  controllers: [AdminUsersController, AdminProvidersController],
  providers: [
    AdminUsersService,
    AdminUsersRepository,
    AdminProvidersService,
    AdminProvidersRepository,
  ],
  exports: [
    AdminUsersService,
    AdminUsersRepository,
    AdminProvidersService,
    AdminProvidersRepository,
  ],
})
export class AdminModule {}

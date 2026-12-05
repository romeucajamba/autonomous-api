import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { UsersRepository } from './users.repository.js';
import { UsersService } from './users.service.js';
import { UsersController } from './users.controller.js';
import { UserAddressesRepository } from './user-addresses.repository.js';
import { UserAddressesService } from './user-addresses.service.js';
import { FavoritesRepository } from './favorites.repository.js';
import { FavoritesService } from './favorites.service.js';

@Module({
  imports: [JwtModule.register({})],
  controllers: [UsersController],
  providers: [
    UsersRepository,
    UsersService,
    UserAddressesRepository,
    UserAddressesService,
    FavoritesRepository,
    FavoritesService,
  ],
  exports: [
    UsersService,
    UsersRepository,
    UserAddressesService,
    FavoritesService,
  ],
})
export class UsersModule {}

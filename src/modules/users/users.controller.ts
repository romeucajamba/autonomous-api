import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Ip,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiConsumes,
  ApiBody,
  ApiParam,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UsersService } from './users.service.js';
import { UserAddressesService } from './user-addresses.service.js';
import { FavoritesService } from './favorites.service.js';
import { UpdateProfileDto } from './dtos/update-profile.dto.js';
import { ChangePasswordDto } from './dtos/change-password.dto.js';
import { CreateAddressDto } from './dtos/create-address.dto.js';
import { UpdateAddressDto } from './dtos/update-address.dto.js';
import { DeactivateAccountDto } from './dtos/deactivate-account.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Utilizadores & Perfis')
@ApiBearerAuth('JWT-auth')
@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly addressesService: UserAddressesService,
    private readonly favoritesService: FavoritesService,
  ) {}

  @Get('me')
  @ApiOperation({
    summary: 'Consultar dados, perfil e carteira virtual do utilizador autenticado',
  })
  async getMe(@CurrentUser() currentUser: JwtPayload) {
    const user = await this.usersService.findById(currentUser.sub);
    const {
      passwordHash: _,
      twoFactorSecret: __,
      identityDocEncrypted: ___,
      identityDocHash: ____,
      ...safeUser
    } = user as any;
    return safeUser;
  }

  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Patch('me')
  @ApiOperation({
    summary: 'Atualizar dados cadastrais e perfil (nome, contacto, morada, bio, etc.)',
  })
  async updateMe(
    @CurrentUser('sub') userId: string,
    @Body() dto: UpdateProfileDto,
    @Ip() ip: string,
  ) {
    return this.usersService.updateMe(userId, dto, ip);
  }

  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Patch('me/profile')
  @ApiOperation({
    summary: 'Atualizar dados específicos do perfil',
  })
  async updateProfile(
    @CurrentUser('sub') userId: string,
    @Body() dto: UpdateProfileDto,
    @Ip() ip: string,
  ) {
    return this.usersService.updateProfile(userId, dto, ip);
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('me/avatar')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
      },
      required: ['file'],
    },
  })
  @ApiOperation({
    summary: 'Upload de fotografia de perfil (JPEG, PNG ou WEBP até 5 MB)',
  })
  @ApiResponse({ status: 200, description: 'Foto de perfil atualizada com sucesso.' })
  async uploadAvatar(
    @CurrentUser('sub') userId: string,
    @UploadedFile() file: Express.Multer.File,
    @Ip() ip: string,
  ) {
    return this.usersService.uploadAvatar(userId, file, ip);
  }

  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @Patch('me/password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Alterar palavra-passe da conta',
  })
  async changePassword(
    @CurrentUser('sub') userId: string,
    @Body() dto: ChangePasswordDto,
    @Ip() ip: string,
  ) {
    return this.usersService.changePassword(userId, dto, ip);
  }

  // --- Desativação & Soft Delete GDPR ---

  @Throttle({ default: { limit: 3, ttl: 300000 } })
  @Post('me/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Desativar temporariamente a própria conta',
  })
  async deactivateOwnAccount(
    @CurrentUser('sub') userId: string,
    @Body() dto: DeactivateAccountDto,
    @Ip() ip: string,
  ) {
    return this.usersService.deactivateOwnAccount(userId, dto, ip);
  }

  @Throttle({ default: { limit: 3, ttl: 300000 } })
  @Delete('me')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Eliminar a própria conta (Soft Delete + Anonimização GDPR)',
    description:
      'Anonimiza os dados pessoais (email, nome, telefone, morada, avatar), marca deletedAt e revoga imediatamente todas as sessões ativas.',
  })
  async deleteOwnAccountGdpr(
    @CurrentUser('sub') userId: string,
    @Body() dto: DeactivateAccountDto,
    @Ip() ip: string,
  ) {
    return this.usersService.softDeleteOwnAccountGdpr(userId, dto, ip);
  }

  // --- Gestão de Moradas (Casa, Trabalho, Outras) ---

  @Get('me/addresses')
  @ApiOperation({ summary: 'Listar moradas guardadas do utilizador (casa, trabalho, outras)' })
  async listAddresses(@CurrentUser('sub') userId: string) {
    return this.addressesService.listAddresses(userId);
  }

  @Post('me/addresses')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Adicionar nova morada (casa, trabalho ou outra)' })
  async createAddress(
    @CurrentUser('sub') userId: string,
    @Body() dto: CreateAddressDto,
    @Ip() ip: string,
  ) {
    return this.addressesService.createAddress(userId, dto, ip);
  }

  @Patch('me/addresses/:id')
  @ApiOperation({ summary: 'Atualizar uma morada guardada' })
  @ApiParam({ name: 'id', description: 'UUID da morada' })
  async updateAddress(
    @CurrentUser('sub') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateAddressDto,
    @Ip() ip: string,
  ) {
    return this.addressesService.updateAddress(id, userId, dto, ip);
  }

  @Patch('me/addresses/:id/default')
  @ApiOperation({ summary: 'Definir morada como principal (sincroniza com o perfil)' })
  @ApiParam({ name: 'id', description: 'UUID da morada' })
  async setDefaultAddress(
    @CurrentUser('sub') userId: string,
    @Param('id') id: string,
    @Ip() ip: string,
  ) {
    return this.addressesService.setDefaultAddress(id, userId, ip);
  }

  @Delete('me/addresses/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remover uma morada guardada' })
  @ApiParam({ name: 'id', description: 'UUID da morada' })
  async deleteAddress(
    @CurrentUser('sub') userId: string,
    @Param('id') id: string,
    @Ip() ip: string,
  ) {
    return this.addressesService.deleteAddress(id, userId, ip);
  }

  // --- Prestadores Favoritos (Manuais & Algoritmo de Contactos Frequentes) ---

  @Get('me/favorites')
  @ApiOperation({
    summary: 'Listar prestadores favoritos (inclui deteção automática dos mais contactados)',
    description:
      'Executa o algoritmo que avalia os prestadores mais contactados pelo cliente (pedidos, chats e avaliações positivas) e devolve os favoritos ordenados.',
  })
  async listFavorites(@CurrentUser() user: JwtPayload) {
    return this.favoritesService.listFavorites(user);
  }

  @Post('me/favorites/sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Executar algoritmo de deteção automática de prestadores mais contactados',
  })
  async syncFavorites(@CurrentUser() user: JwtPayload, @Ip() ip: string) {
    return this.favoritesService.syncFrequentContactFavorites(user, ip);
  }

  @Post('me/favorites/:providerId')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Marcar prestador manualmente como favorito' })
  @ApiParam({ name: 'providerId', description: 'UUID do perfil do prestador' })
  async addFavorite(
    @Param('providerId') providerId: string,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.favoritesService.addManualFavorite(providerId, user, ip);
  }

  @Delete('me/favorites/:providerId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remover prestador dos favoritos' })
  @ApiParam({ name: 'providerId', description: 'UUID do perfil do prestador' })
  async removeFavorite(
    @Param('providerId') providerId: string,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.favoritesService.removeFavorite(providerId, user, ip);
  }
}

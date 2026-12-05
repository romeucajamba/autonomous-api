import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { NotificationsService } from './notifications.service.js';
import { QueryNotificationsDto } from './dto/query-notifications.dto.js';
import { RegisterDeviceTokenDto } from './dto/register-device-token.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Notificações & Push')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  @ApiOperation({
    summary: 'Listar notificações do utilizador autenticado',
    description:
      'Retorna notificações de novos pedidos, orçamentos, lembretes de agendamento, novas mensagens no chat e atualizações de saques.',
  })
  @ApiResponse({ status: 200, description: 'Notificações listadas com sucesso.' })
  async listMyNotifications(
    @Query() query: QueryNotificationsDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.notificationsService.listMyNotifications(query, user);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Consultar número de notificações não lidas na central in-app' })
  async getUnreadCount(@CurrentUser() user: JwtPayload) {
    return this.notificationsService.getUnreadCount(user);
  }

  @Patch('read-all')
  @ApiOperation({ summary: 'Marcar todas as notificações como lidas' })
  async markAllAsRead(@CurrentUser() user: JwtPayload) {
    return this.notificationsService.markAllAsRead(user);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Marcar notificação como lida' })
  @ApiParam({ name: 'id', description: 'UUID da notificação' })
  async markAsRead(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.notificationsService.markAsRead(id, user);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Remover notificação da central in-app' })
  @ApiParam({ name: 'id', description: 'UUID da notificação' })
  async deleteNotification(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.notificationsService.deleteNotification(id, user);
  }

  @Post('device-tokens')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Registar token de dispositivo para notificações push' })
  async registerDeviceToken(
    @Body() dto: RegisterDeviceTokenDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.notificationsService.registerDeviceToken(dto, user);
  }

  @Delete('device-tokens/:token')
  @ApiOperation({ summary: 'Desativar token de dispositivo para notificações push' })
  async unregisterDeviceToken(
    @Param('token') token: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.notificationsService.unregisterDeviceToken(token, user);
  }
}

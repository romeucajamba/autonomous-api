import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Headers,
  UseGuards,
  Ip,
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
import { Throttle } from '@nestjs/throttler';
import { VirtualCardService } from './virtual-card.service.js';
import { IssueVirtualCardDto } from './dto/issue-virtual-card.dto.js';
import { VirtualCardTopupDto } from './dto/virtual-card-topup.dto.js';
import {
  UpdateCardLimitsDto,
  AdminBlockCardDto,
  TopupWebhookDto,
} from './dto/virtual-card-controls.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { RequirePermission } from '../../common/decorators/require-permission.decorator.js';
import { Permission } from '../../common/types/permission.enum.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Cartão Virtual & Carregamentos')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('virtual-cards')
export class VirtualCardController {
  constructor(private readonly virtualCardService: VirtualCardService) {}

  // --- Rotas Estáticas & Webhooks (declaradas antes de :id) ---

  @Public()
  @Post('topups/webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Webhook de confirmação automática de carregamento (Provedor / Multicaixa / GPAY)',
  })
  async handleTopupWebhook(
    @Body() dto: TopupWebhookDto,
    @Headers('x-topup-signature') signature: string | undefined,
    @Ip() ip: string,
  ) {
    return this.virtualCardService.handleTopupWebhook(dto, signature, ip);
  }

  @Get('topups/limits')
  @ApiOperation({
    summary: 'Consultar limites anti-lavagem de dinheiro (AML) de carregamento da conta',
  })
  async getTopupLimits(@CurrentUser('sub') userId: string) {
    return this.virtualCardService.getTopupAmlLimits(userId);
  }

  @Get('topups/history')
  @ApiOperation({
    summary: 'Histórico completo de carregamentos de cartão virtual do utilizador',
  })
  async getMyTopupHistory(
    @CurrentUser('sub') userId: string,
    @Query('status') status?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.virtualCardService.listTopupHistory({ userId, status, page, limit });
  }

  @Post('topups/:topupId/confirm')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.FINANCIAL)
  @RequirePermission(Permission.VIEW_FINANCE)
  @ApiOperation({
    summary: 'Confirmar manualmente carregamento pendente (ex.: transferência bancária verificada)',
  })
  async confirmTopupManually(
    @Param('topupId') topupId: string,
    @CurrentUser() staff: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.virtualCardService.confirmTopupManually(topupId, staff, ip);
  }

  @Get('admin/all')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.SUPPORT, Role.FINANCIAL)
  @RequirePermission(Permission.MANAGE_VIRTUAL_CARDS)
  @ApiOperation({
    summary: 'Listar todos os cartões virtuais dos clientes (Admin / Suporte)',
  })
  async adminListVirtualCards(
    @Query('userId') userId?: string,
    @Query('blockedByAdmin') blockedByAdmin?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.virtualCardService.adminListVirtualCards({
      userId,
      blockedByAdmin:
        blockedByAdmin === 'true'
          ? true
          : blockedByAdmin === 'false'
            ? false
            : undefined,
      page,
      limit,
    });
  }

  @Patch('admin/:id/block')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.SUPPORT)
  @RequirePermission(Permission.MANAGE_VIRTUAL_CARDS)
  @ApiOperation({
    summary: 'Bloquear cartão virtual de um cliente pelo Administrador',
  })
  @ApiParam({ name: 'id', description: 'UUID do cartão virtual' })
  async adminBlockVirtualCard(
    @Param('id') id: string,
    @Body() dto: AdminBlockCardDto,
    @CurrentUser() admin: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.virtualCardService.adminBlockVirtualCard(id, dto, admin, ip);
  }

  @Patch('admin/:id/unblock')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.SUPPORT)
  @RequirePermission(Permission.MANAGE_VIRTUAL_CARDS)
  @ApiOperation({
    summary: 'Desbloquear cartão virtual de um cliente pelo Administrador',
  })
  @ApiParam({ name: 'id', description: 'UUID do cartão virtual' })
  async adminUnblockVirtualCard(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.virtualCardService.adminUnblockVirtualCard(id, admin, ip);
  }

  // --- Rotas do Utilizador ---

  @Get()
  @ApiOperation({ summary: 'Listar cartões virtuais do utilizador autenticado (número mascarado, validade e estado)' })
  async listMyVirtualCards(@CurrentUser('sub') userId: string) {
    return this.virtualCardService.listMyVirtualCards(userId);
  }

  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('issue')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Emitir novo cartão virtual (Multicaixa, Visa ou Mastercard)',
  })
  @ApiResponse({ status: 201, description: 'Cartão virtual emitido com sucesso.' })
  async issueVirtualCard(
    @Body() dto: IssueVirtualCardDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.virtualCardService.issueVirtualCard(dto, user, ip);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Consultar detalhes, validade, estado, limites e saldo de um cartão virtual' })
  @ApiParam({ name: 'id', description: 'UUID do cartão virtual' })
  async getVirtualCard(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
  ) {
    return this.virtualCardService.getVirtualCard(id, userId);
  }

  @Patch(':id/limits')
  @ApiOperation({
    summary: 'Definir limites de utilização do cartão virtual (por transação, diário e mensal)',
  })
  @ApiParam({ name: 'id', description: 'UUID do cartão virtual' })
  async updateCardLimits(
    @Param('id') id: string,
    @Body() dto: UpdateCardLimitsDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.virtualCardService.updateCardLimits(id, dto, user, ip);
  }

  @Get(':id/transactions')
  @ApiOperation({ summary: 'Consultar histórico de transações de um cartão virtual' })
  @ApiParam({ name: 'id', description: 'UUID do cartão virtual' })
  async getCardTransactions(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.virtualCardService.getCardTransactions(id, userId, page, limit);
  }

  @Get(':id/topups')
  @ApiOperation({ summary: 'Consultar histórico de carregamentos de um cartão virtual específico' })
  @ApiParam({ name: 'id', description: 'UUID do cartão virtual' })
  async getCardTopups(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @Query('status') status?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.virtualCardService.listTopupHistory({
      userId,
      cardId: id,
      status,
      page,
      limit,
    });
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post(':id/topup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Carregar saldo no cartão virtual (Transferência bancária, Referência Multicaixa, GPAY ou Instantâneo com validação AML)',
  })
  @ApiParam({ name: 'id', description: 'UUID do cartão virtual' })
  async topUpVirtualCard(
    @Param('id') id: string,
    @Body() dto: VirtualCardTopupDto,
    @CurrentUser('sub') userId: string,
    @Ip() ip: string,
  ) {
    return this.virtualCardService.topUpVirtualCard(id, dto, userId, ip);
  }

  @Patch(':id/freeze')
  @ApiOperation({ summary: 'Congelar (bloquear temporariamente) cartão virtual' })
  @ApiParam({ name: 'id', description: 'UUID do cartão virtual' })
  async freezeVirtualCard(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @Ip() ip: string,
  ) {
    return this.virtualCardService.freezeVirtualCard(id, userId, ip);
  }

  @Patch(':id/unfreeze')
  @ApiOperation({ summary: 'Descongelar (reativar) cartão virtual' })
  @ApiParam({ name: 'id', description: 'UUID do cartão virtual' })
  async unfreezeVirtualCard(
    @Param('id') id: string,
    @CurrentUser('sub') userId: string,
    @Ip() ip: string,
  ) {
    return this.virtualCardService.unfreezeVirtualCard(id, userId, ip);
  }
}

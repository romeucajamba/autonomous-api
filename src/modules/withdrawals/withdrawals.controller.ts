import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Headers,
  Optional,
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
  ApiHeader,
  ApiParam,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { WithdrawalsService } from './withdrawals.service.js';
import { IdempotencyService } from '../finance/idempotency.service.js';
import { CreateWithdrawalDto } from './dto/create-withdrawal.dto.js';
import { ProcessWithdrawalDto } from './dto/process-withdrawal.dto.js';
import { QueryWithdrawalsDto } from './dto/query-withdrawals.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Saques (Withdrawals)')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('withdrawals')
export class WithdrawalsController {
  constructor(
    private readonly withdrawalsService: WithdrawalsService,
    @Optional() private readonly idempotencyService?: IdempotencyService,
  ) {}

  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Solicitar saque do saldo disponível (Prestador)',
    description:
      'Valida o saldo libertado disponível do prestador e regista pedido de transferência via FlexPay ou Banco.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Chave única (8-128 chars) para garantir idempotência e evitar saques duplicados',
  })
  @ApiResponse({ status: 201, description: 'Pedido de saque criado com sucesso.' })
  async requestWithdrawal(
    @Body() dto: CreateWithdrawalDto,
    @CurrentUser() user: JwtPayload,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ip: string,
  ) {
    if (this.idempotencyService && idempotencyKey) {
      return this.idempotencyService.execute(
        {
          idempotencyKey,
          scope: 'withdrawal_create',
          userId: user.sub,
          payload: dto,
          statusCode: HttpStatus.CREATED,
        },
        () => this.withdrawalsService.requestWithdrawal(dto, user, ip),
      );
    }
    return this.withdrawalsService.requestWithdrawal(dto, user, ip);
  }

  @Get()
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER, Role.ADMIN, Role.FINANCIAL)
  @ApiOperation({
    summary: 'Listar pedidos de saque (próprios para Prestador; todos para Admin/Financeiro)',
  })
  async listWithdrawals(
    @Query() query: QueryWithdrawalsDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.withdrawalsService.listWithdrawals(query, user);
  }

  @Get('limits')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER)
  @ApiOperation({
    summary: 'Consultar limites diário/mensal de saque e patamar de aprovação automática (Prestador)',
  })
  async getLimits(@CurrentUser() user: JwtPayload) {
    return this.withdrawalsService.getLimits(user);
  }

  @Get(':id')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER, Role.ADMIN, Role.FINANCIAL)
  @ApiOperation({ summary: 'Consultar detalhes de um pedido de saque' })
  @ApiParam({ name: 'id', description: 'UUID do pedido de saque' })
  async getWithdrawalById(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.withdrawalsService.getWithdrawalById(id, user);
  }

  @Patch(':id/cancel')
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER, Role.ADMIN)
  @ApiOperation({ summary: 'Cancelar pedido de saque enquanto em processamento' })
  @ApiParam({ name: 'id', description: 'UUID do pedido de saque' })
  async cancelWithdrawal(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.withdrawalsService.cancelWithdrawal(id, user, ip);
  }

  @Patch(':id/process')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.FINANCIAL)
  @ApiOperation({
    summary: 'Liquidar ou falhar pedido de saque (Admin / Financeiro)',
  })
  @ApiParam({ name: 'id', description: 'UUID do pedido de saque' })
  async processWithdrawal(
    @Param('id') id: string,
    @Body() dto: ProcessWithdrawalDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.withdrawalsService.processWithdrawal(id, dto, user, ip);
  }
}

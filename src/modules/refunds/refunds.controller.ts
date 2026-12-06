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
import { RefundsService } from './refunds.service.js';
import { IdempotencyService } from '../finance/idempotency.service.js';
import { CreateRefundDto } from './dto/create-refund.dto.js';
import { ReviewRefundDto } from './dto/review-refund.dto.js';
import { QueryRefundsDto } from './dto/query-refunds.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { RequirePermission } from '../../common/decorators/require-permission.decorator.js';
import { Permission } from '../../common/types/permission.enum.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Reembolsos (Refunds)')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('refunds')
export class RefundsController {
  constructor(
    private readonly refundsService: RefundsService,
    @Optional() private readonly idempotencyService?: IdempotencyService,
  ) {}

  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(Role.CLIENT, Role.ADMIN, Role.FINANCIAL)
  @ApiOperation({
    summary: 'Solicitar ou processar reembolso (total ou parcial)',
    description:
      'Aprovação automática para casos simples em escrow; aprovação manual para casos de disputa. Reverte proporcionalmente a comissão da plataforma.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Chave única (8-128 chars) para garantir idempotência e evitar reembolsos duplicados',
  })
  @ApiResponse({ status: 200, description: 'Reembolso registado ou processado com sucesso.' })
  async createRefund(
    @Body() dto: CreateRefundDto,
    @CurrentUser() user: JwtPayload,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ip: string,
  ) {
    if (this.idempotencyService && idempotencyKey) {
      return this.idempotencyService.execute(
        {
          idempotencyKey,
          scope: 'refund_create',
          userId: user.sub,
          payload: dto,
          statusCode: HttpStatus.OK,
        },
        () => this.refundsService.createRefund(dto, user, ip),
      );
    }
    return this.refundsService.createRefund(dto, user, ip);
  }

  @Patch(':id/review')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.FINANCIAL)
  @RequirePermission(Permission.MANAGE_REFUNDS)
  @ApiOperation({
    summary: 'Aprovar ou rejeitar solicitação de reembolso manual (Admin / Financeiro)',
  })
  @ApiParam({ name: 'id', description: 'UUID do pedido de reembolso' })
  async reviewRefund(
    @Param('id') id: string,
    @Body() dto: ReviewRefundDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.refundsService.reviewRefund(id, dto, user, ip);
  }

  @Get()
  @ApiOperation({
    summary: 'Histórico de reembolsos (próprios para cliente/prestador; todos para Admin/Financeiro)',
  })
  async listRefunds(
    @Query() query: QueryRefundsDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.refundsService.listRefunds(query, user);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Consultar detalhes de um reembolso específico' })
  @ApiParam({ name: 'id', description: 'UUID do reembolso' })
  async getRefundById(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.refundsService.getRefundById(id, user);
  }
}

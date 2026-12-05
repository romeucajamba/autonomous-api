import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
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
import { PaymentsService } from './payments.service.js';
import { CreatePaymentDto } from './dto/create-payment.dto.js';
import { QueryPaymentsDto } from './dto/query-payments.dto.js';
import {
  CreateCouponDto,
  UpdateCouponDto,
  ValidateCouponDto,
  GpayWebhookDto,
} from './dto/coupon.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Pagamentos, Cupões & Faturação')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get('methods')
  @ApiOperation({
    summary: 'Listar métodos de pagamento suportados e cartões/carteira salvos do utilizador',
  })
  async getAvailableMethods(@CurrentUser() user: JwtPayload) {
    return this.paymentsService.getAvailablePaymentMethods(user);
  }

  @Public()
  @Post('webhooks/gpay')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Webhook do gateway GPAY (confirmação automática de pagamentos externos)',
  })
  async handleGpayWebhook(
    @Body() dto: GpayWebhookDto,
    @Headers('x-gpay-signature') signature: string | undefined,
    @Ip() ip: string,
  ) {
    return this.paymentsService.handleGpayWebhook(dto, signature, ip);
  }

  // --- Cupões Promocionais ---

  @Post('coupons/validate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Validar código de cupão e simular desconto promocional' })
  async validateCoupon(
    @Body() dto: ValidateCouponDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.paymentsService.validateCoupon(dto, user);
  }

  @Get('coupons')
  @ApiOperation({ summary: 'Listar cupões promocionais (ativos para clientes; todos para Admin)' })
  async listCoupons(@CurrentUser() user: JwtPayload) {
    return this.paymentsService.listCoupons(user.role !== Role.ADMIN);
  }

  @Post('coupons')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Criar cupão/desconto promocional (Admin)' })
  async createCoupon(
    @Body() dto: CreateCouponDto,
    @CurrentUser('sub') adminId: string,
    @Ip() ip: string,
  ) {
    return this.paymentsService.createCoupon(dto, adminId, ip);
  }

  @Patch('coupons/:id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Atualizar cupão promocional (Admin)' })
  async updateCoupon(
    @Param('id') id: string,
    @Body() dto: UpdateCouponDto,
    @CurrentUser('sub') adminId: string,
    @Ip() ip: string,
  ) {
    return this.paymentsService.updateCoupon(id, dto, adminId, ip);
  }

  @Delete('coupons/:id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Eliminar cupão promocional (Admin)' })
  async deleteCoupon(
    @Param('id') id: string,
    @CurrentUser('sub') adminId: string,
    @Ip() ip: string,
  ) {
    return this.paymentsService.deleteCoupon(id, adminId, ip);
  }

  // --- Faturação Automática (Recibos & Faturas) ---

  @Get('invoices')
  @ApiOperation({ summary: 'Listar faturas e recibos emitidos automaticamente' })
  async listInvoices(
    @Query() query: QueryPaymentsDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.paymentsService.listInvoices(query, user);
  }

  @Get('invoices/:invoiceId')
  @ApiOperation({ summary: 'Consultar detalhes de uma fatura/recibo por ID' })
  @ApiParam({ name: 'invoiceId', description: 'UUID da fatura' })
  async getInvoiceById(
    @Param('invoiceId') invoiceId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.paymentsService.getInvoiceById(invoiceId, user);
  }

  // --- Pagamentos Core ---

  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.CLIENT, Role.ADMIN)
  @ApiOperation({
    summary: 'Efetuar pagamento de uma solicitação de serviço',
    description:
      'Processa pagamento (carteira, cartão, transferência bancária ou GPAY), aplica cupão promocional opcional, calcula comissão, retém em escrow e emite fatura automática.',
  })
  @ApiResponse({ status: 201, description: 'Pagamento criado/processado com sucesso.' })
  async createPayment(
    @Body() dto: CreatePaymentDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.paymentsService.createPayment(dto, user, ip);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.FINANCIAL)
  @ApiOperation({
    summary: 'Confirmar pagamento externo pendente e emitir fatura (Admin / Financeiro)',
  })
  @ApiParam({ name: 'id', description: 'UUID do pagamento' })
  async confirmPayment(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.paymentsService.confirmPayment(id, user, ip);
  }

  @Post(':id/release')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(Role.CLIENT, Role.ADMIN, Role.FINANCIAL)
  @ApiOperation({
    summary: 'Libertar pagamento ao prestador após conclusão do serviço',
    description:
      'Transfere o valor líquido (providerNet) do pagamento retido para o saldo disponível para saque do prestador.',
  })
  @ApiParam({ name: 'id', description: 'UUID do pagamento' })
  async releasePayment(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.paymentsService.releasePayment(id, user, ip);
  }

  @Get(':id/invoice')
  @ApiOperation({ summary: 'Obter fatura/recibo automático de um pagamento' })
  @ApiParam({ name: 'id', description: 'UUID do pagamento' })
  async getInvoiceByPaymentId(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.paymentsService.getInvoiceByPaymentId(id, user);
  }

  @Get()
  @ApiOperation({
    summary: 'Listar histórico de pagamentos do cliente ou recebimentos do prestador',
  })
  async listPayments(
    @Query() query: QueryPaymentsDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.paymentsService.listPayments(query, user);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Consultar detalhes de um pagamento' })
  @ApiParam({ name: 'id', description: 'UUID do pagamento' })
  async getPaymentById(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.paymentsService.getPaymentById(id, user);
  }
}

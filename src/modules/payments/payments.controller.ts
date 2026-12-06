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
  Req,
  UseGuards,
  Optional,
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
import { PaymentsService } from './payments.service.js';
import { IdempotencyService } from '../finance/idempotency.service.js';
import {
  CreatePaymentDto,
  CreateWalletTopupReferenceDto,
  GenerateProviderReferenceDto,
  PayWithWalletDto,
  ProviderGenerateReferenceDto,
} from './dto/create-payment.dto.js';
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
import type { Request } from 'express';
import { Role } from '../../generated/prisma/client.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Pagamentos, Cupões & Faturação')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    @Optional() private readonly idempotencyService?: IdempotencyService,
  ) {}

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
  @ApiHeader({
    name: 'webhook-secret-key',
    required: true,
    description: 'Chave secreta do webhook GpayGo (GPAY_WEBHOOK_SECRET_KEY do painel)',
  })
  @ApiOperation({
    summary: 'Webhook oficial da GpayGo (confirmação ou falha automática de pagamentos por referência)',
    description:
      'Recebe eventos `transaction.updated` da GpayGo autenticados via cabeçalho `webhook-secret-key` (validado contra `GPAY_WEBHOOK_SECRET_KEY` no .env). Quando o status muda para Sucess/Concluído/Sucesso/Paid, confirma o pagamento, emite fatura e credita automaticamente a carteira digital do prestador.',
  })
  async handleGpayWebhook(
    @Body() dto: GpayWebhookDto,
    @Headers('webhook-secret-key') webhookSecretKey: string | undefined,
    @Headers('x-gpay-signature') gpaySignature: string | undefined,
    @Headers('x-webhook-signature') webhookSignature: string | undefined,
    @Headers('x-webhook-timestamp') webhookTimestamp: string | undefined,
    @Req() req: Request & { rawBody?: Buffer },
    @Ip() ip: string,
  ) {
    return this.paymentsService.handleGpayWebhook(dto, webhookSecretKey, ip, {
      rawBody: req?.rawBody ?? JSON.stringify(dto),
      signatureHeader: gpaySignature || webhookSignature,
      timestampHeader: webhookTimestamp,
    });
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

  // --- Método 1: Carregamento de Cartão via GpayGo + Pagamento com Saldo Digital ---

  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Post('wallet/topup-reference')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.CLIENT, Role.PROVIDER, Role.ADMIN)
  @ApiOperation({
    summary: 'Método 1A — Gerar referência GpayGo (>= 100 AOA) para carregar o cartão virtual',
    description:
      'Regista o carregamento na base de dados com status "pending", envia o pedido à GpayGo para gerar Entidade + Referência (Multicaixa Express / ATM) e, quando a GpayGo notificar sucesso no webhook /payments/webhooks/gpay, credita automaticamente o saldo no cartão do cliente.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Chave única (8-128 chars) para evitar duplicação da referência de carregamento',
  })
  @ApiResponse({
    status: 201,
    description: 'Referência GpayGo de carregamento gerada e guardada com estado pendente.',
  })
  async createWalletTopupReference(
    @Body() dto: CreateWalletTopupReferenceDto,
    @CurrentUser() user: JwtPayload,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ip: string,
  ) {
    if (this.idempotencyService && idempotencyKey) {
      return this.idempotencyService.execute(
        {
          idempotencyKey,
          scope: 'wallet_topup_reference',
          userId: user.sub,
          payload: dto,
          statusCode: HttpStatus.CREATED,
        },
        () => this.paymentsService.createWalletTopupReference(dto, user, ip),
      );
    }
    return this.paymentsService.createWalletTopupReference(dto, user, ip);
  }

  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Post('wallet/pay')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.CLIENT, Role.ADMIN)
  @ApiOperation({
    summary: 'Método 1B — Pagar serviço usando saldo digital do cartão (Débito Cliente -> Crédito Prestador)',
    description:
      'Debita automaticamente o valor do cartão virtual do cliente e credita imediatamente a carteira digital do prestador numa única transacção atómica, emitindo fatura/recibo.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Chave única (8-128 chars) para garantir idempotência na transferência de saldo',
  })
  @ApiResponse({
    status: 201,
    description: 'Pagamento concluído: cartão do cliente debitado e carteira do prestador creditada.',
  })
  async payServiceWithWallet(
    @Body() dto: PayWithWalletDto,
    @CurrentUser() user: JwtPayload,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ip: string,
  ) {
    if (this.idempotencyService && idempotencyKey) {
      return this.idempotencyService.execute(
        {
          idempotencyKey,
          scope: 'wallet_service_payment',
          userId: user.sub,
          payload: dto,
          statusCode: HttpStatus.CREATED,
        },
        () => this.paymentsService.payServiceWithWallet(dto, user, ip),
      );
    }
    return this.paymentsService.payServiceWithWallet(dto, user, ip);
  }

  // --- Método 2: Prestador gera Referência GpayGo (por si ou por solicitação) ---

  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Post('provider/generate-reference')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER, Role.ADMIN)
  @ApiOperation({
    summary: 'Método 2 — Prestador gera referência GpayGo (>= 100 AOA) para entregar ao cliente pagar no Multicaixa Express/ATM',
    description:
      'O prestador gera uma referência GpayGo (com ou sem requestId) com o montante pretendido e entrega ao cliente. Quando o cliente pagar no Multicaixa Express ou ATM e a GpayGo notificar via webhook /payments/webhooks/gpay, a carteira do prestador é creditada automaticamente.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Chave única (8-128 chars) para evitar emissão duplicada da referência',
  })
  @ApiResponse({
    status: 201,
    description: 'Referência GpayGo gerada pelo prestador com sucesso.',
  })
  async generateDirectProviderReference(
    @Body() dto: ProviderGenerateReferenceDto,
    @CurrentUser() user: JwtPayload,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ip: string,
  ) {
    if (this.idempotencyService && idempotencyKey) {
      return this.idempotencyService.execute(
        {
          idempotencyKey,
          scope: 'provider_direct_reference',
          userId: user.sub,
          payload: dto,
          statusCode: HttpStatus.CREATED,
        },
        () => this.paymentsService.generateDirectProviderReference(dto, user, ip),
      );
    }
    return this.paymentsService.generateDirectProviderReference(dto, user, ip);
  }

  // --- Referência de Pagamento GpayGo emitida pelo Prestador após Conclusão ---

  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Post('requests/:requestId/gpay-reference')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.PROVIDER, Role.ADMIN)
  @ApiOperation({
    summary: 'Gerar referência de pagamento GpayGo para o cliente após concluir o serviço (Prestador)',
    description:
      'Depois de marcar o serviço como concluído (`completed`), o prestador cria uma referência GpayGo (Entidade + Referência + Validade) que é enviada automaticamente ao cliente para efetuar o pagamento.',
  })
  @ApiParam({ name: 'requestId', description: 'UUID da solicitação de serviço concluída' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Chave única (8-128 chars) para evitar duplicação da referência em retentativas de rede',
  })
  @ApiResponse({
    status: 201,
    description: 'Referência GpayGo gerada com sucesso e enviada ao cliente.',
  })
  async generateProviderPaymentReference(
    @Param('requestId') requestId: string,
    @Body() dto: GenerateProviderReferenceDto,
    @CurrentUser() user: JwtPayload,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ip: string,
  ) {
    if (this.idempotencyService && idempotencyKey) {
      return this.idempotencyService.execute(
        {
          idempotencyKey,
          scope: 'payment_reference',
          userId: user.sub,
          payload: {
            requestId,
            amount: dto.amount,
            payment_method: dto.payment_method,
          },
          statusCode: HttpStatus.CREATED,
        },
        () => this.paymentsService.generateProviderPaymentReference(requestId, dto, user, ip),
      );
    }
    return this.paymentsService.generateProviderPaymentReference(requestId, dto, user, ip);
  }

  @Get('requests/:requestId/reference')
  @ApiOperation({
    summary: 'Consultar a referência de pagamento GpayGo gerada para uma solicitação (Cliente / Prestador)',
    description:
      'Retorna Entidade, Número de Referência, Valor em AOA, Data de Validade e estado do pagamento para o cliente pagar.',
  })
  @ApiParam({ name: 'requestId', description: 'UUID da solicitação de serviço' })
  async getPaymentReferenceForRequest(
    @Param('requestId') requestId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.paymentsService.getPaymentReferenceForRequest(requestId, user);
  }

  // --- Pagamentos Core ---

  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RolesGuard)
  @Roles(Role.CLIENT, Role.PROVIDER, Role.ADMIN)
  @ApiOperation({
    summary: 'Criar pagamento por referência GpayGo (envie apenas amount e payment_method)',
    description:
      'O frontend envia exclusivamente `amount` e `payment_method` ("reference"). Os dados do cliente/prestador e da solicitação concluída são resolvidos automaticamente pelo utilizador autenticado; o backend gera `transaction_id` único (prefixo `AUT0N0M0S...`), regista o pagamento e devolve Entidade + Referência + Validade da GpayGo.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Chave única (8-128 chars) para garantir idempotência na criação do pagamento',
  })
  @ApiResponse({ status: 201, description: 'Referência de pagamento GpayGo criada e registada com sucesso.' })
  async createPayment(
    @Body() dto: CreatePaymentDto,
    @CurrentUser() user: JwtPayload,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ip: string,
  ) {
    if (this.idempotencyService && idempotencyKey) {
      return this.idempotencyService.execute(
        {
          idempotencyKey,
          scope: 'payment_create',
          userId: user.sub,
          payload: dto,
          statusCode: HttpStatus.CREATED,
        },
        () => this.paymentsService.createPayment(dto, user, ip),
      );
    }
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

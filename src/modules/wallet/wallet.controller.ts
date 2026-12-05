import {
  Controller,
  Get,
  Post,
  Body,
  Query,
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
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { WalletService } from './wallet.service.js';
import { TopupWalletDto } from './dto/topup-wallet.dto.js';
import { QueryWalletTransactionsDto } from './dto/query-wallet-transactions.dto.js';
import { TransferWalletDto } from './dto/transfer-wallet.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

@ApiTags('Carteira Digital (Wallet)')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('wallet')
export class WalletController {
  constructor(private readonly walletService: WalletService) {}

  @Get('balance')
  @ApiOperation({
    summary: 'Consultar saldo e resumo financeiro da carteira',
    description:
      'Para clientes: saldo disponível na carteira/cartões, valores em retenção, gastos e reembolsos. Para prestadores: saldo disponível para saque, ganhos pendentes, total faturado e sacado.',
  })
  @ApiResponse({ status: 200, description: 'Resumo financeiro retornado com sucesso.' })
  async getBalance(@CurrentUser() user: JwtPayload) {
    return this.walletService.getBalance(user);
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('topup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Carregar saldo na carteira virtual (Depósito)',
    description:
      'Credita o valor especificado em Kwanzas (AOA) no cartão/carteira virtual padrão do utilizador.',
  })
  @ApiResponse({ status: 200, description: 'Saldo carregado com sucesso.' })
  async topUp(
    @Body() dto: TopupWalletDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.walletService.topUp(dto, user, ip);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Consulta de dados da conta e resumo financeiro pessoal completo',
    description:
      'Retorna perfil financeiro, saldo, retenções em escrow, balanço mensal (créditos/débitos), cartões ativos e últimos movimentos.',
  })
  async getSummary(@CurrentUser() user: JwtPayload) {
    return this.walletService.getFinancialSummary(user);
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('transfer')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Transferência interna entre carteiras (ex.: pagamento direto)',
    description:
      'Transfere saldo de forma atómica e instantânea entre carteiras digitais de utilizadores ativos na plataforma.',
  })
  async transferInternal(
    @Body() dto: TransferWalletDto,
    @CurrentUser() user: JwtPayload,
    @Ip() ip: string,
  ) {
    return this.walletService.transferInternal(dto, user, ip);
  }

  @Get('transactions')
  @ApiOperation({
    summary: 'Extrato de movimentações financeiras da carteira',
  })
  @ApiResponse({ status: 200, description: 'Extrato retornado com sucesso.' })
  async getTransactions(
    @Query() query: QueryWalletTransactionsDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.walletService.getTransactions(query, user);
  }
}

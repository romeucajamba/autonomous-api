import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { FinanceService } from './finance.service.js';
import { ReconciliationService } from './reconciliation.service.js';
import { QueryFinanceReportDto } from './dto/query-finance-report.dto.js';
import {
  ApplyReconciliationAdjustmentDto,
  QueryDiscrepanciesDto,
  QueryWebhookEventsDto,
  ReplayWebhooksDto,
  TriggerReconciliationRunDto,
} from './dto/reconciliation.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { RequirePermission } from '../../common/decorators/require-permission.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Permission } from '../../common/types/permission.enum.js';
import { HeavyOperation } from '../../common/decorators/heavy-operation.decorator.js';
import { Role } from '../../generated/prisma/client.js';

@ApiTags('Contabilidade & Finanças')
@ApiBearerAuth('JWT-auth')
@Controller('finance')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.FINANCIAL)
@RequirePermission(Permission.VIEW_FINANCE)
export class FinanceController {
  constructor(
    private readonly financeService: FinanceService,
    private readonly reconciliationService: ReconciliationService,
  ) {}

  @Get('dashboard/realtime')
  @ApiOperation({
    summary: 'Dashboard financeiro em tempo real (receita hoje, 24h, escrow, filas de saques/reembolsos e disputas)',
  })
  async getRealtimeDashboard() {
    return this.financeService.getRealtimeDashboard();
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Balancete e receita total da plataforma (comissões, GMV, escrow, reembolsos e passivos)',
  })
  async getSummary(@Query() query: QueryFinanceReportDto) {
    return this.financeService.getSummary(query);
  }

  @Get('volume-by-period')
  @ApiOperation({
    summary: 'Relatório de volume transacionado por período (dia, semana ou mês)',
  })
  async getVolumeByPeriod(@Query() query: QueryFinanceReportDto) {
    return this.financeService.getVolumeByPeriod(query);
  }

  @Get('withdrawals-report')
  @ApiOperation({
    summary: 'Relatório detalhado de saques pendentes e processados por período',
  })
  async getWithdrawalsReport(@Query() query: QueryFinanceReportDto) {
    return this.financeService.getWithdrawalsReport(query);
  }

  @Get('refunds-report')
  @ApiOperation({
    summary: 'Relatório de reembolsos por período (parciais, totais e reversões de comissão)',
  })
  async getRefundsReport(@Query() query: QueryFinanceReportDto) {
    return this.financeService.getRefundsReport(query);
  }

  @Get('analytics')
  @ApiOperation({
    summary: 'Análise e projeção financeira (receita por categoria, por região e projeção 30d/90d)',
  })
  async getAnalytics(@Query() query: QueryFinanceReportDto) {
    return this.financeService.getAnalyticsAndProjections(query);
  }

  @Get('ledger')
  @ApiOperation({
    summary: 'Livro razão / Diário de transações contabilísticas',
  })
  async getLedger(@Query() query: QueryFinanceReportDto) {
    return this.financeService.getLedger(query);
  }

  @Get('reconciliation')
  @ApiOperation({
    summary: 'Conciliação financeira (cruzar pagamentos recebidos vs. repassados e deteção de divergências)',
  })
  async getReconciliation(@Query() query: QueryFinanceReportDto) {
    return this.financeService.getReconciliation(query);
  }

  // --- Secção 26: Reconciliação Avançada, Discrepâncias, Webhooks & Histórico de Ajustes ---

  @Get('reconciliation/report')
  @HeavyOperation({ key: 'reconciliation-report', maxConcurrent: 4, maxPerActor: 1, timeoutMs: 25_000 })
  @ApiOperation({
    summary: 'Relatório executivo de reconciliação para a equipa financeira (com histórico de ajustes)',
    description:
      'Consolida execuções periódicas, discrepâncias abertas/resolvidas, exposição financeira em AOA, saúde das carteiras, estatísticas de webhooks e histórico completo de ajustes auditados.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Limite de registos recentes (padrão: 20)' })
  async getReconciliationReport(@Query('limit') limit?: string) {
    return this.reconciliationService.getFinanceReconciliationReport(
      limit ? Number(limit) : 20,
    );
  }

  @Post('reconciliation/run')
  @HeavyOperation({ key: 'reconciliation-run', maxConcurrent: 1, maxPerActor: 1, timeoutMs: 45_000 })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Executar ciclo de reconciliação (Gateway GpayGo, saldos de carteiras e webhooks)',
    description:
      'Cruza transações internas com extrato do gateway GpayGo, valida soma algébrica/continuidade de movimentos vs saldo de todas as carteiras e reprocessa webhooks perdidos/falhados.',
  })
  async triggerReconciliationRun(
    @Body() dto: TriggerReconciliationRunDto,
    @CurrentUser('sub') userId: string,
  ) {
    return this.reconciliationService.runReconciliation(dto, userId);
  }

  @Get('reconciliation/discrepancies')
  @ApiOperation({
    summary: 'Listar discrepâncias financeiras sinalizadas para revisão manual',
  })
  async listReconciliationDiscrepancies(@Query() query: QueryDiscrepanciesDto) {
    return this.reconciliationService.listDiscrepancies(query);
  }

  @Post('reconciliation/discrepancies/:id/adjust')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Aplicar ajuste contabilístico auditado ou resolver discrepância de reconciliação',
    description:
      'Executa ajuste atómico (crédito/débito de carteira com movimento no razão, sincronização de estado de pagamento ou baixa manual) e grava histórico imutável em ReconciliationAdjustment e FinancialAuditLog.',
  })
  @ApiParam({ name: 'id', description: 'UUID da discrepância de reconciliação' })
  async applyReconciliationAdjustment(
    @Param('id') id: string,
    @Body() dto: ApplyReconciliationAdjustmentDto,
    @CurrentUser('sub') userId: string,
    @Ip() ip: string,
  ) {
    return this.reconciliationService.applyAdjustment(id, dto, userId, ip);
  }

  @Get('reconciliation/webhooks')
  @ApiOperation({
    summary: 'Consultar registo de eventos de webhooks recebidos, falhados e reprocessados',
  })
  async listWebhookEvents(@Query() query: QueryWebhookEventsDto) {
    return this.reconciliationService.listWebhookEvents(query);
  }

  @Post('reconciliation/webhooks/replay')
  @HeavyOperation({ key: 'webhooks-replay', maxConcurrent: 2, maxPerActor: 1, timeoutMs: 30_000 })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reprocessar eventos de webhook perdidos ou falhados de forma idempotente',
  })
  async replayWebhookEvents(
    @Body() dto: ReplayWebhooksDto,
    @CurrentUser('sub') userId: string,
  ) {
    return this.reconciliationService.replayPendingWebhooks({
      eventId: dto.eventId,
      limit: dto.limit,
      actorUserId: userId,
    });
  }

  @Get('providers-payouts')
  @ApiOperation({
    summary: 'Relatório de repasses e saldos a pagar por prestador',
  })
  async getProvidersPayouts(@Query() query: QueryFinanceReportDto) {
    return this.financeService.getProvidersPayouts(query);
  }

  @Get('export')
  @HeavyOperation({ key: 'finance-export', maxConcurrent: 3, maxPerActor: 1, timeoutMs: 30_000 })
  @RequirePermission(Permission.EXPORT_FINANCE)
  @ApiOperation({
    summary: 'Exportar relatórios financeiros em CSV, Excel (.xls) ou PDF',
  })
  async exportReport(
    @Query() query: QueryFinanceReportDto,
    @Res() res: Response,
  ) {
    const { buffer, contentType, filename } =
      await this.financeService.exportReport(query);

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  }
}

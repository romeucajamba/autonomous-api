import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { FinanceService } from './finance.service.js';
import { QueryFinanceReportDto } from './dto/query-finance-report.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/rbac.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { RequirePermission } from '../../common/decorators/require-permission.decorator.js';
import { Permission } from '../../common/types/permission.enum.js';
import { Role } from '../../generated/prisma/client.js';

@ApiTags('Contabilidade & Finanças')
@ApiBearerAuth('JWT-auth')
@Controller('finance')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.FINANCIAL)
@RequirePermission(Permission.VIEW_FINANCE)
export class FinanceController {
  constructor(private readonly financeService: FinanceService) {}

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

  @Get('providers-payouts')
  @ApiOperation({
    summary: 'Relatório de repasses e saldos a pagar por prestador',
  })
  async getProvidersPayouts(@Query() query: QueryFinanceReportDto) {
    return this.financeService.getProvidersPayouts(query);
  }

  @Get('export')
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

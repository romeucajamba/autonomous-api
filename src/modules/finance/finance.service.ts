import { Injectable, Optional } from '@nestjs/common';
import { FinanceRepository } from './finance.repository.js';
import {
  FinanceExportService,
  type ExportCell,
} from './finance-export.service.js';
import { QueryFinanceReportDto } from './dto/query-finance-report.dto.js';

@Injectable()
export class FinanceService {
  constructor(
    private readonly repository: FinanceRepository,
    @Optional() private readonly exportService?: FinanceExportService,
  ) {}

  private parseRange(query: QueryFinanceReportDto) {
    const startDate = query.startDate ? new Date(query.startDate) : undefined;
    let endDate = query.endDate ? new Date(query.endDate) : undefined;
    if (endDate && query.endDate && query.endDate.length <= 10) {
      endDate = new Date(`${query.endDate}T23:59:59.999Z`);
    }
    return { startDate, endDate };
  }

  private getPeriodBucket(date: Date, granularity: 'day' | 'week' | 'month'): string {
    const iso = date.toISOString();
    if (granularity === 'day') return iso.slice(0, 10);
    if (granularity === 'month') return iso.slice(0, 7);

    // Semana ISO aproximada (Segunda-feira da semana)
    const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const day = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() - day + 1);
    return `W-${d.toISOString().slice(0, 10)}`;
  }

  async getSummary(query: QueryFinanceReportDto) {
    const range = this.parseRange(query);
    const summary = await this.repository.getFinancialSummary(range);
    return {
      period: {
        startDate: range.startDate?.toISOString() || null,
        endDate: range.endDate?.toISOString() || null,
      },
      summary,
    };
  }

  async getLedger(query: QueryFinanceReportDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;
    const range = this.parseRange(query);

    const { payments, total } = await this.repository.getLedgerEntries({
      ...range,
      skip,
      take: limit,
    });

    return {
      data: payments,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async getReconciliation(query: QueryFinanceReportDto) {
    const range = this.parseRange(query);
    return this.repository.getReconciliationData(range);
  }

  async getProvidersPayouts(query: QueryFinanceReportDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const { rows, total } = await this.repository.getProviderPayoutsReport(skip, limit);

    return {
      data: rows,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Relatório de volume transacionado por período (dia, semana ou mês)
   */
  async getVolumeByPeriod(query: QueryFinanceReportDto) {
    const range = this.parseRange(query);
    const granularity = query.granularity || 'month';
    const payments = await this.repository.getSucceededPaymentsForAnalytics(range);

    const buckets = new Map<
      string,
      {
        period: string;
        transactionsCount: number;
        grossVolume: number;
        platformCommissions: number;
        providerNet: number;
      }
    >();

    for (const p of payments) {
      const key = this.getPeriodBucket(p.createdAt, granularity);
      const current = buckets.get(key) || {
        period: key,
        transactionsCount: 0,
        grossVolume: 0,
        platformCommissions: 0,
        providerNet: 0,
      };
      current.transactionsCount += 1;
      current.grossVolume += p.amount;
      current.platformCommissions += p.platformNet || 0;
      current.providerNet += p.providerNet || 0;
      buckets.set(key, current);
    }

    const series = Array.from(buckets.values()).map((b) => ({
      ...b,
      averageTicket:
        b.transactionsCount > 0 ? Math.round(b.grossVolume / b.transactionsCount) : 0,
    }));

    return {
      granularity,
      currency: 'AOA',
      period: {
        startDate: range.startDate?.toISOString() || null,
        endDate: range.endDate?.toISOString() || null,
      },
      totals: {
        transactionsCount: payments.length,
        grossVolume: series.reduce((s, b) => s + b.grossVolume, 0),
        platformCommissions: series.reduce((s, b) => s + b.platformCommissions, 0),
        providerNet: series.reduce((s, b) => s + b.providerNet, 0),
      },
      series,
    };
  }

  /**
   * Relatório de saques pendentes e processados
   */
  async getWithdrawalsReport(query: QueryFinanceReportDto) {
    const range = this.parseRange(query);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const { summary, items, total } = await this.repository.getWithdrawalsReport({
      ...range,
      status: query.status,
      skip,
      take: limit,
    });

    return {
      currency: 'AOA',
      period: {
        startDate: range.startDate?.toISOString() || null,
        endDate: range.endDate?.toISOString() || null,
      },
      summary,
      data: items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Relatório de reembolsos por período (totais, parciais e reversão de comissões)
   */
  async getRefundsReport(query: QueryFinanceReportDto) {
    const range = this.parseRange(query);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const { summary, items, total } = await this.repository.getRefundsReport({
      ...range,
      status: query.status,
      refundType: query.refundType,
      skip,
      take: limit,
    });

    return {
      currency: 'AOA',
      period: {
        startDate: range.startDate?.toISOString() || null,
        endDate: range.endDate?.toISOString() || null,
      },
      summary,
      data: items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Projeção e análise financeira (receita por categoria, por região e projeção 30d/90d)
   */
  async getAnalyticsAndProjections(query: QueryFinanceReportDto) {
    const range = this.parseRange(query);
    const [payments, categoryMap] = await Promise.all([
      this.repository.getSucceededPaymentsForAnalytics(range),
      this.repository.getCategoryNamesMap(),
    ]);

    const byCategoryMap = new Map<
      string,
      { category: string; transactions: number; grossVolume: number; platformRevenue: number }
    >();
    const byRegionMap = new Map<
      string,
      { region: string; transactions: number; grossVolume: number; platformRevenue: number }
    >();

    let totalGmv = 0;
    let totalRevenue = 0;
    let pendingEscrowRevenue = 0;

    for (const p of payments) {
      totalGmv += p.amount;
      totalRevenue += p.platformNet || 0;
      if (p.escrowStatus === 'held') {
        pendingEscrowRevenue += p.platformNet || 0;
      }

      const categoryLabel =
        (p.request?.categoryId && categoryMap[p.request.categoryId]) ||
        p.provider?.workArea ||
        'Outros Serviços';
      const catEntry = byCategoryMap.get(categoryLabel) || {
        category: categoryLabel,
        transactions: 0,
        grossVolume: 0,
        platformRevenue: 0,
      };
      catEntry.transactions += 1;
      catEntry.grossVolume += p.amount;
      catEntry.platformRevenue += p.platformNet || 0;
      byCategoryMap.set(categoryLabel, catEntry);

      const regionLabel =
        p.provider?.serviceProvince?.trim() ||
        p.request?.location?.split(',').pop()?.trim() ||
        'Não especificado';
      const regEntry = byRegionMap.get(regionLabel) || {
        region: regionLabel,
        transactions: 0,
        grossVolume: 0,
        platformRevenue: 0,
      };
      regEntry.transactions += 1;
      regEntry.grossVolume += p.amount;
      regEntry.platformRevenue += p.platformNet || 0;
      byRegionMap.set(regionLabel, regEntry);
    }

    // Cálculo de dias observados para projeção financeira linear (30 e 90 dias)
    const firstDate =
      range.startDate || (payments.length > 0 ? payments[0].createdAt : new Date());
    const lastDate = range.endDate || new Date();
    const observedDays = Math.max(
      1,
      Math.ceil((lastDate.getTime() - firstDate.getTime()) / (24 * 60 * 60 * 1000)),
    );

    const avgDailyGmv = totalGmv / observedDays;
    const avgDailyRevenue = totalRevenue / observedDays;

    return {
      currency: 'AOA',
      period: {
        startDate: range.startDate?.toISOString() || null,
        endDate: range.endDate?.toISOString() || null,
        observedDays,
      },
      byCategory: Array.from(byCategoryMap.values()).sort(
        (a, b) => b.grossVolume - a.grossVolume,
      ),
      byRegion: Array.from(byRegionMap.values()).sort(
        (a, b) => b.grossVolume - a.grossVolume,
      ),
      projections: {
        averageDailyGmv: Math.round(avgDailyGmv),
        averageDailyPlatformRevenue: Math.round(avgDailyRevenue),
        pendingEscrowRevenue,
        next30Days: {
          projectedGmv: Math.round(avgDailyGmv * 30),
          projectedPlatformRevenue: Math.round(avgDailyRevenue * 30),
        },
        next90Days: {
          projectedGmv: Math.round(avgDailyGmv * 90),
          projectedPlatformRevenue: Math.round(avgDailyRevenue * 90),
        },
      },
    };
  }

  /**
   * Dashboard financeiro em tempo real
   */
  async getRealtimeDashboard() {
    return this.repository.getRealtimeDashboardSnapshot();
  }

  /**
   * Exportação de relatórios financeiros em CSV, Excel (.xls) ou PDF
   */
  async exportReport(query: QueryFinanceReportDto): Promise<{
    buffer: Buffer;
    contentType: string;
    filename: string;
  }> {
    const exporter = this.exportService || new FinanceExportService();
    const reportType = query.report || 'summary';
    const format = query.format || 'csv';
    const timestamp = new Date().toISOString().slice(0, 10);

    let title = 'Relatorio Financeiro Autonomous';
    let headers: string[] = [];
    let rows: ExportCell[][] = [];

    if (reportType === 'ledger') {
      title = 'Livro Razao de Pagamentos';
      const ledger = await this.getLedger({ ...query, page: 1, limit: 100 });
      headers = ['ID', 'Data', 'Servico', 'Cliente', 'Prestador', 'Valor (AOA)', 'Comissao (AOA)', 'Liquido Prestador', 'Estado', 'Escrow'];
      rows = ledger.data.map((p: any) => [
        p.id,
        new Date(p.createdAt).toISOString().slice(0, 19),
        p.request?.serviceName || '',
        p.client?.name || '',
        p.provider?.name || '',
        p.amount,
        p.platformNet ?? 0,
        p.providerNet ?? 0,
        p.status,
        p.escrowStatus,
      ]);
    } else if (reportType === 'withdrawals') {
      title = 'Relatorio de Saques';
      const report = await this.getWithdrawalsReport({ ...query, page: 1, limit: 100 });
      headers = ['ID', 'Data', 'Prestador', 'Valor (AOA)', 'Metodo', 'Aprovacao', 'Estado'];
      rows = report.data.map((w: any) => [
        w.id,
        new Date(w.createdAt).toISOString().slice(0, 19),
        w.provider?.name || w.providerId,
        w.amount,
        w.method || '',
        w.approvalMode || '',
        w.status,
      ]);
    } else if (reportType === 'refunds') {
      title = 'Relatorio de Reembolsos';
      const report = await this.getRefundsReport({ ...query, page: 1, limit: 100 });
      headers = ['ID', 'Data', 'Pagamento', 'Tipo', 'Valor Reembolsado', 'Comissao Revertida', 'Aprovacao', 'Estado'];
      rows = report.data.map((r: any) => [
        r.id,
        new Date(r.createdAt).toISOString().slice(0, 19),
        r.paymentId,
        r.refundType,
        r.amount,
        r.platformFeeReversed,
        r.approvalMode,
        r.status,
      ]);
    } else if (reportType === 'payouts') {
      title = 'Repasses por Prestador';
      const report = await this.getProvidersPayouts({ ...query, page: 1, limit: 100 });
      headers = ['Prestador', 'Area', 'Faturado Bruto', 'Comissoes', 'Libertado', 'Retido', 'Sacado', 'Saldo a Pagar'];
      rows = report.data.map((r: any) => [
        r.providerName,
        r.workArea || '',
        r.grossBilled,
        r.platformFees,
        r.releasedNet,
        r.heldNet,
        r.withdrawnPaid,
        r.payableBalance,
      ]);
    } else {
      title = 'Balancete Financeiro Geral';
      const { summary } = await this.getSummary(query);
      headers = ['Indicador', 'Valor (AOA)'];
      rows = [
        ['Volume Bruto Transacionado (GMV)', summary.grossMerchandiseVolume],
        ['Comissoes da Plataforma (Receita)', summary.platformCommissions],
        ['Total Liquido Prestadores', summary.providerNetTotal],
        ['Escrow Retido (Held)', summary.escrow?.heldAmount ?? 0],
        ['Escrow Libertado (Released)', summary.escrow?.releasedAmount ?? 0],
        ['Total Reembolsado', summary.refunds?.totalRefunded ?? 0],
        ['Saques Pagos', summary.withdrawals?.totalPaid ?? 0],
        ['Saques em Processamento', summary.withdrawals?.totalProcessing ?? 0],
        ['Passivo Carteiras Clientes', summary.liabilities?.clientWalletsFloat ?? 0],
        ['Saldo a Pagar a Prestadores', summary.liabilities?.providerPayableBalance ?? 0],
      ];
    }

    const subtitle = `Periodo: ${query.startDate || 'Inicio'} ate ${query.endDate || 'Hoje'} | Gerado em ${timestamp}`;

    if (format === 'excel') {
      return {
        buffer: exporter.toExcel(reportType, headers, rows),
        contentType: 'application/vnd.ms-excel; charset=utf-8',
        filename: `autonomous-${reportType}-${timestamp}.xls`,
      };
    }

    if (format === 'pdf') {
      return {
        buffer: exporter.toPdf(title, subtitle, headers, rows),
        contentType: 'application/pdf',
        filename: `autonomous-${reportType}-${timestamp}.pdf`,
      };
    }

    return {
      buffer: exporter.toCsv(headers, rows),
      contentType: 'text/csv; charset=utf-8',
      filename: `autonomous-${reportType}-${timestamp}.csv`,
    };
  }
}

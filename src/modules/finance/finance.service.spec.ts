import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FinanceService } from './finance.service.js';

describe('FinanceService', () => {
  let service: FinanceService;
  let mockRepo: any;

  beforeEach(() => {
    mockRepo = {
      getFinancialSummary: vi.fn().mockResolvedValue({
        currency: 'AOA',
        grossMerchandiseVolume: 100000,
        platformCommissions: 10000,
        providerNetTotal: 90000,
      }),
      getLedgerEntries: vi.fn().mockResolvedValue({ payments: [], total: 0 }),
      getReconciliationData: vi.fn().mockResolvedValue({
        isHealthy: true,
        discrepanciesCount: 0,
      }),
      getProviderPayoutsReport: vi.fn().mockResolvedValue({ rows: [], total: 0 }),
    };
    service = new FinanceService(mockRepo);
  });

  it('deve retornar resumo financeiro com período formatado', async () => {
    const res = await service.getSummary({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    });

    expect(res.summary.grossMerchandiseVolume).toBe(100000);
    expect(res.summary.platformCommissions).toBe(10000);
    expect(res.period.startDate).toContain('2026-01-01');
  });

  it('deve executar relatório de reconciliação', async () => {
    const res = await service.getReconciliation({});
    expect(res.isHealthy).toBe(true);
  });

  it('deve agrupar volume por período e calcular análise por categoria/região com projeção', async () => {
    mockRepo.getSucceededPaymentsForAnalytics = vi.fn().mockResolvedValue([
      {
        id: 'p-1',
        amount: 20000,
        platformNet: 2000,
        providerNet: 18000,
        escrowStatus: 'released',
        createdAt: new Date('2026-10-10T10:00:00Z'),
        request: { categoryId: 'cat-1', location: 'Maianga, Luanda' },
        provider: { workArea: 'Canalização', serviceProvince: 'Luanda' },
      },
      {
        id: 'p-2',
        amount: 30000,
        platformNet: 3000,
        providerNet: 27000,
        escrowStatus: 'held',
        createdAt: new Date('2026-10-15T10:00:00Z'),
        request: { categoryId: 'cat-2', location: 'Lobito, Benguela' },
        provider: { workArea: 'Eletricidade', serviceProvince: 'Benguela' },
      },
    ]);
    mockRepo.getCategoryNamesMap = vi.fn().mockResolvedValue({
      'cat-1': 'Canalização',
      'cat-2': 'Eletricidade',
    });

    const vol = await service.getVolumeByPeriod({
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      granularity: 'month',
    });
    expect(vol.totals.grossVolume).toBe(50000);
    expect(vol.series).toHaveLength(1);

    const analytics = await service.getAnalyticsAndProjections({
      startDate: '2026-10-01',
      endDate: '2026-10-31',
    });
    expect(analytics.byCategory).toHaveLength(2);
    expect(analytics.byRegion).toHaveLength(2);
    expect(analytics.projections.next30Days.projectedGmv).toBeGreaterThan(0);
  });

  it('deve exportar relatórios financeiros em CSV, Excel (.xls) e PDF binário', async () => {
    const csv = await service.exportReport({ report: 'summary', format: 'csv' });
    expect(csv.contentType).toContain('text/csv');
    expect(csv.buffer.toString('utf8')).toContain('Volume Bruto Transacionado');

    const excel = await service.exportReport({ report: 'summary', format: 'excel' });
    expect(excel.contentType).toContain('vnd.ms-excel');
    expect(excel.buffer.toString('utf8')).toContain('<Workbook');

    const pdf = await service.exportReport({ report: 'summary', format: 'pdf' });
    expect(pdf.contentType).toBe('application/pdf');
    expect(pdf.buffer.toString('latin1').startsWith('%PDF-1.4')).toBe(true);
  });
});

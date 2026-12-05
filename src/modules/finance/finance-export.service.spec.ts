import { describe, it, expect } from 'vitest';
import { FinanceExportService } from './finance-export.service.js';

describe('FinanceExportService', () => {
  const service = new FinanceExportService();

  it('deve gerar CSV UTF-8 com BOM e escapar corretamente vírgulas e aspas', () => {
    const buffer = service.toCsv(
      ['ID', 'Descrição', 'Valor'],
      [
        ['pay-1', 'Canalização, "urgente"', 25000],
        ['pay-2', null, 10000],
      ],
    );

    const text = buffer.toString('utf8');
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text).toContain('ID,Descrição,Valor');
    expect(text).toContain('pay-1,"Canalização, ""urgente""",25000');
    expect(text).toContain('pay-2,,10000');
  });

  it('deve gerar ficheiro Excel SpreadsheetML (.xls) com tipos Number/String e escape XML', () => {
    const buffer = service.toExcel(
      'Receitas & Comissões 2026',
      ['Serviço', 'Comissão'],
      [['Elétrica & <Luz>', 1500]],
    );

    const xml = buffer.toString('utf8');
    expect(xml).toContain('<?mso-application progid="Excel.Sheet"?>');
    expect(xml).toContain('Receitas &amp; Comissões 2026');
    expect(xml).toContain('Elétrica &amp; &lt;Luz&gt;');
    expect(xml).toContain('<Data ss:Type="Number">1500</Data>');
  });

  it('deve gerar PDF 1.4 binário estruturalmente válido com cabeçalho, xref e %%EOF', () => {
    const buffer = service.toPdf(
      'Relatório Financeiro Autonomous',
      'Período: 2026-01 a 2026-12',
      ['Pagamento', 'Valor (AOA)'],
      [['pay-1', 20000]],
    );

    const raw = buffer.toString('latin1');
    expect(raw.startsWith('%PDF-1.4')).toBe(true);
    expect(raw).toContain('Relatorio Financeiro Autonomous');
    expect(raw).toContain('xref');
    expect(raw).toContain('trailer');
    expect(raw.trim().endsWith('%%EOF')).toBe(true);
  });
});

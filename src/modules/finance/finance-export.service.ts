import { Injectable } from '@nestjs/common';

export type ExportCell = string | number | boolean | null | undefined;

@Injectable()
export class FinanceExportService {
  /**
   * Exporta tabela contabilística em CSV UTF-8 com BOM (compatível com Excel/Google Sheets)
   */
  toCsv(headers: string[], rows: ExportCell[][]): Buffer {
    const escape = (val: ExportCell): string => {
      if (val === null || val === undefined) return '';
      const str = String(val);
      if (/[",\n\r;]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const lines = [
      headers.map(escape).join(','),
      ...rows.map((row) => row.map(escape).join(',')),
    ];
    return Buffer.from(`\uFEFF${lines.join('\r\n')}`, 'utf8');
  }

  /**
   * Exporta tabela em formato Excel SpreadsheetML (.xls nativo para Microsoft Excel / LibreOffice)
   */
  toExcel(sheetName: string, headers: string[], rows: ExportCell[][]): Buffer {
    const escapeXml = (val: string) =>
      val
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');

    const safeSheet = escapeXml(sheetName.slice(0, 31) || 'Relatorio');

    const headerCells = headers
      .map(
        (h) =>
          `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`,
      )
      .join('');

    const bodyRows = rows
      .map((row) => {
        const cells = row
          .map((cell) => {
            if (typeof cell === 'number' && Number.isFinite(cell)) {
              return `<Cell><Data ss:Type="Number">${cell}</Data></Cell>`;
            }
            return `<Cell><Data ss:Type="String">${escapeXml(cell === null || cell === undefined ? '' : String(cell))}</Data></Cell>`;
          })
          .join('');
        return `<Row>${cells}</Row>`;
      })
      .join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Header">
      <Font ss:Bold="1"/>
      <Interior ss:Color="#E8EEF5" ss:Pattern="Solid"/>
    </Style>
  </Styles>
  <Worksheet ss:Name="${safeSheet}">
    <Table>
      <Row>${headerCells}</Row>
      ${bodyRows}
    </Table>
  </Worksheet>
</Workbook>`;

    return Buffer.from(xml, 'utf8');
  }

  /**
   * Gera um ficheiro PDF 1.4 binário válido com cabeçalho, subtítulo e linhas tabulares
   */
  toPdf(
    title: string,
    subtitle: string,
    headers: string[],
    rows: ExportCell[][],
  ): Buffer {
    const sanitize = (input: string) =>
      input
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\x20-\x7E]/g, ' ')
        .replace(/\\/g, '\\\\')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)');

    const lines: string[] = [
      title,
      subtitle,
      '-'.repeat(85),
      headers.join(' | '),
      '-'.repeat(85),
      ...rows.slice(0, 45).map((r) =>
        r
          .map((c) => (c === null || c === undefined ? '' : String(c)))
          .join(' | ')
          .slice(0, 105),
      ),
    ];

    if (rows.length > 45) {
      lines.push(`... (${rows.length - 45} registos adicionais omitidos na pagina 1)`);
    }

    const textOps = [
      'BT',
      '/F1 10 Tf',
      '40 790 Td',
      '14 TL',
      ...lines.map((line, i) =>
        i === 0
          ? `(${sanitize(line)}) Tj`
          : `T* (${sanitize(line)}) Tj`,
      ),
      'ET',
    ].join('\n');

    const streamBytes = Buffer.from(textOps, 'latin1');
    const objects: string[] = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
      '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
      `5 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n${textOps}\nendstream\nendobj\n`,
    ];

    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [0];
    for (const obj of objects) {
      offsets.push(Buffer.byteLength(pdf, 'latin1'));
      pdf += obj;
    }

    const xrefStart = Buffer.byteLength(pdf, 'latin1');
    pdf += `xref\n0 ${objects.length + 1}\n`;
    pdf += '0000000000 65535 f \n';
    for (let i = 1; i < offsets.length; i++) {
      pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

    return Buffer.from(pdf, 'latin1');
  }
}

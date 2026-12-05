import {
  escapeHtml,
  formatAoa,
  formatFirstName,
  renderBaseEmailLayout,
  renderKeyValueTable,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface FinancialTransactionTemplateParams {
  name?: string;
  kind: 'withdrawal' | 'refund';
  title: string;
  message: string;
  amount?: number;
  statusLabel?: string;
  referenceId?: string;
}

export function buildFinancialTransactionTemplate(
  params: FinancialTransactionTemplateParams,
): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Olá ${firstName},` : 'Olá,';
  const isWithdrawal = params.kind === 'withdrawal';

  const rows: Array<{ label: string; value: string; highlight?: boolean }> = [
    { label: 'Operação', value: isWithdrawal ? 'Levantamento (Saque)' : 'Reembolso' },
  ];
  if (params.amount !== undefined) {
    rows.push({ label: 'Montante', value: formatAoa(params.amount), highlight: true });
  }
  if (params.statusLabel) {
    rows.push({ label: 'Estado', value: params.statusLabel, highlight: true });
  }
  if (params.referenceId) {
    rows.push({ label: 'Referência', value: params.referenceId });
  }

  const messageParagraphs = params.message
    .split(/\n+/)
    .filter(Boolean)
    .map((line) => `<p style="margin:0 0 12px;">${escapeHtml(line)}</p>`)
    .join('');

  const cleanTitle = params.title.replace(/^\[Autonomous\]\s*/i, '');

  return {
    subject: `[Autonomous] ${cleanTitle}`,
    html: renderBaseEmailLayout({
      preheader: params.message.slice(0, 120),
      badgeText: isWithdrawal ? 'Saque' : 'Reembolso',
      accentColor: isWithdrawal ? '#7c3aed' : '#0d9488',
      accentSoftBg: isWithdrawal ? '#f5f3ff' : '#f0fdfa',
      accentBorderColor: isWithdrawal ? '#a78bfa' : '#2dd4bf',
      title: cleanTitle,
      subtitle: isWithdrawal
        ? 'Atualização do seu pedido de levantamento bancário.'
        : 'Atualização do seu processo de reembolso.',
      contentHtml: `
        <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
        ${messageParagraphs}
        ${renderKeyValueTable(rows)}
      `,
      footerNote:
        'Consulte o extrato completo na sua Carteira Digital para acompanhar cada movimento financeiro.',
    }),
    text: [
      greeting,
      '',
      params.message,
      ...(params.amount !== undefined ? [`Montante: ${formatAoa(params.amount)}`] : []),
      ...(params.referenceId ? [`Referência: ${params.referenceId}`] : []),
    ].join('\n'),
    tags: [isWithdrawal ? 'withdrawal' : 'refund', 'finance'],
  };
}

import {
  escapeHtml,
  formatFirstName,
  renderBaseEmailLayout,
  renderKeyValueTable,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface DisputeUpdateTemplateParams {
  name?: string;
  title: string;
  message: string;
  disputeId?: string;
  statusLabel?: string;
  decisionSummary?: string;
}

export function buildDisputeUpdateTemplate(
  params: DisputeUpdateTemplateParams,
): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Olá ${firstName},` : 'Olá,';

  const rows: Array<{ label: string; value: string; highlight?: boolean }> = [];
  if (params.disputeId) rows.push({ label: 'ID da Disputa', value: params.disputeId, highlight: true });
  if (params.statusLabel) rows.push({ label: 'Estado', value: params.statusLabel, highlight: true });
  if (params.decisionSummary) rows.push({ label: 'Decisão / Nota', value: params.decisionSummary });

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
      badgeText: 'Disputa & Mediação',
      accentColor: '#e11d48',
      accentSoftBg: '#fff1f2',
      accentBorderColor: '#fb7185',
      title: cleanTitle,
      subtitle: 'Centro de Resolução de Conflitos Autonomous.',
      contentHtml: `
        <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
        ${messageParagraphs}
        ${rows.length > 0 ? renderKeyValueTable(rows) : ''}
      `,
      footerNote:
        'A equipa de suporte e mediação analisa todas as evidências submetidas com imparcialidade. Pode enviar documentos ou fotos adicionais diretamente na aplicação.',
    }),
    text: [
      greeting,
      '',
      params.message,
      ...(params.disputeId ? [`ID da Disputa: ${params.disputeId}`] : []),
      ...(params.decisionSummary ? [`Decisão: ${params.decisionSummary}`] : []),
    ].join('\n'),
    tags: ['dispute', 'mediation'],
  };
}

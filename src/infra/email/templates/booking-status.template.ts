import {
  escapeHtml,
  formatFirstName,
  renderBaseEmailLayout,
  renderKeyValueTable,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface BookingStatusTemplateParams {
  name?: string;
  title: string;
  message: string;
  statusLabel?: string;
  serviceTitle?: string;
  requestId?: string;
  counterpartyName?: string;
  scheduledAt?: string;
  address?: string;
}

export function buildBookingStatusTemplate(
  params: BookingStatusTemplateParams,
): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Olá ${firstName},` : 'Olá,';

  const rows: Array<{ label: string; value: string; highlight?: boolean }> = [];
  if (params.serviceTitle) rows.push({ label: 'Serviço', value: params.serviceTitle });
  if (params.statusLabel) rows.push({ label: 'Estado Atual', value: params.statusLabel, highlight: true });
  if (params.counterpartyName) rows.push({ label: 'Interveniente', value: params.counterpartyName });
  if (params.scheduledAt) rows.push({ label: 'Agendamento', value: params.scheduledAt });
  if (params.address) rows.push({ label: 'Localização', value: params.address });
  if (params.requestId) rows.push({ label: 'ID do Pedido', value: params.requestId });

  const messageParagraphs = params.message
    .split(/\n+/)
    .filter(Boolean)
    .map((line) => `<p style="margin:0 0 12px;">${escapeHtml(line)}</p>`)
    .join('');

  const contentHtml = `
    <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
    ${messageParagraphs}
    ${rows.length > 0 ? renderKeyValueTable(rows) : ''}
  `;

  const cleanTitle = params.title.replace(/^\[Autonomous\]\s*/i, '');

  return {
    subject: `[Autonomous] ${cleanTitle}`,
    html: renderBaseEmailLayout({
      preheader: params.message.slice(0, 120),
      badgeText: params.statusLabel || 'Serviço',
      accentColor: '#0891b2',
      accentSoftBg: '#ecfeff',
      accentBorderColor: '#22d3ee',
      title: cleanTitle,
      subtitle: 'Atualização do estado da sua solicitação de serviço.',
      contentHtml,
      footerNote:
        'Acompanhe todos os detalhes em tempo real e utilize o chat seguro diretamente na aplicação Autonomous.',
    }),
    text: [
      greeting,
      '',
      params.message,
      ...(params.requestId ? ['', `ID do Pedido: ${params.requestId}`] : []),
    ].join('\n'),
    tags: ['booking-status', 'service-request'],
  };
}

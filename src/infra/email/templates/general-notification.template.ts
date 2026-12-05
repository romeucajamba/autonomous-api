import {
  escapeHtml,
  formatFirstName,
  renderBaseEmailLayout,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface GeneralNotificationTemplateParams {
  name?: string;
  subject: string;
  message: string;
  badgeText?: string;
}

export function buildGeneralNotificationTemplate(
  params: GeneralNotificationTemplateParams,
): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Olá ${firstName},` : 'Olá,';
  const cleanTitle = params.subject.replace(/^\[Autonomous\]\s*/i, '');

  const paragraphsHtml = params.message
    .split(/\n+/)
    .filter(Boolean)
    .map((line) => `<p style="margin:0 0 12px;">${escapeHtml(line)}</p>`)
    .join('');

  return {
    subject: params.subject.startsWith('[Autonomous]')
      ? params.subject
      : `[Autonomous] ${params.subject}`,
    html: renderBaseEmailLayout({
      preheader: params.message.slice(0, 120),
      badgeText: params.badgeText || 'Notificação',
      accentColor: '#334155',
      accentSoftBg: '#f1f5f9',
      accentBorderColor: '#94a3b8',
      title: cleanTitle,
      contentHtml: `
        <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
        ${paragraphsHtml}
      `,
      footerNote:
        'Aceda à aplicação Autonomous para ver todos os detalhes desta notificação.',
    }),
    text: [greeting, '', params.message].join('\n'),
    tags: ['notification'],
  };
}

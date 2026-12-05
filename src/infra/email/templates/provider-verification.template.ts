import {
  escapeHtml,
  formatFirstName,
  renderBaseEmailLayout,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface ProviderVerificationTemplateParams {
  name?: string;
  approved: boolean;
  reason?: string;
}

export function buildProviderVerificationTemplate(
  params: ProviderVerificationTemplateParams,
): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Olá ${firstName},` : 'Olá,';

  const contentHtml = params.approved
    ? `
      <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 14px;">
        Parabéns! A verificação dos seus documentos e do seu perfil profissional na <strong>Autonomous</strong> foi <strong>aprovada</strong>.
      </p>
      <div style="margin:18px 0;padding:16px 18px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;color:#065f46;font-size:14px;line-height:1.6;">
        O seu perfil exibe agora o <strong>Selo de Prestador Verificado</strong> e está elegível para receber solicitações automáticas de clientes próximos.
      </div>
    `
    : `
      <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 14px;">
        A revisão dos documentos submetidos para o seu perfil profissional na <strong>Autonomous</strong> precisa de correções antes da aprovação final.
      </p>
      ${
        params.reason
          ? `<div style="margin:18px 0;padding:16px 18px;background:#fef2f2;border:1px solid #fecaca;border-radius:10px;color:#991b1b;font-size:14px;line-height:1.6;">
              <strong>Motivo indicado pela equipa de revisão:</strong><br />
              ${escapeHtml(params.reason)}
            </div>`
          : ''
      }
      <p style="margin:12px 0 0;">
        Aceda ao seu perfil na aplicação e reenvie documentos legíveis e atualizados para nova análise.
      </p>
    `;

  return {
    subject: params.approved
      ? '[Autonomous] O seu perfil de prestador foi verificado e aprovado!'
      : '[Autonomous] Ação necessária na verificação do seu perfil de prestador',
    html: renderBaseEmailLayout({
      preheader: params.approved
        ? 'O seu perfil de prestador recebeu o selo de verificação Autonomous.'
        : 'Reenvie os documentos solicitados para concluir a verificação do seu perfil.',
      badgeText: params.approved ? 'Verificado' : 'Revisão Pendente',
      accentColor: params.approved ? '#059669' : '#dc2626',
      accentSoftBg: params.approved ? '#ecfdf5' : '#fef2f2',
      accentBorderColor: params.approved ? '#34d399' : '#f87171',
      title: params.approved
        ? 'Perfil profissional aprovado!'
        : 'Documentos precisam de revisão',
      subtitle: params.approved
        ? 'Já pode aceitar serviços e receber pagamentos na plataforma.'
        : 'Reveja as notas abaixo e submeta novamente os seus documentos.',
      contentHtml,
      footerNote:
        'Se tiver dúvidas sobre o processo de verificação, contacte a equipa de suporte na aplicação.',
    }),
    text: [
      greeting,
      '',
      params.approved
        ? 'Parabéns! O seu perfil de prestador na Autonomous foi verificado e aprovado.'
        : `A verificação do seu perfil precisa de revisão.${params.reason ? ` Motivo: ${params.reason}` : ''}`,
    ].join('\n'),
    tags: ['provider-verification', params.approved ? 'approved' : 'rejected'],
  };
}

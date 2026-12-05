import {
  escapeHtml,
  formatFirstName,
  renderBaseEmailLayout,
  renderOtpBox,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface AccountVerificationTemplateParams {
  code: string;
  name?: string;
  expiresMinutes?: number;
}

export function buildAccountVerificationTemplate(
  params: AccountVerificationTemplateParams,
): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Olá ${firstName},` : 'Olá,';
  const expiresMinutes = params.expiresMinutes ?? 10;

  const contentHtml = `
    <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px;">
      Obrigado por criar a sua conta na <strong>Autonomous</strong>! Para confirmar o seu endereço de email e ativar a conta, introduza o código de 6 dígitos abaixo na aplicação:
    </p>
    ${renderOtpBox(
      params.code,
      '#4f46e5',
      '#eef2ff',
      '#818cf8',
      `Válido durante ${expiresMinutes} minutos`,
    )}
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:18px 0 0;background:#f8fafc;border-radius:8px;padding:14px;">
      <tr>
        <td style="font-size:13px;color:#475569;line-height:1.6;">
          <strong>Próximos passos:</strong><br />
          1. Abra a aplicação Autonomous na tela de ativação.<br />
          2. Introduza o código <strong>${escapeHtml(params.code)}</strong>.<br />
          3. A sua conta será ativada imediatamente.
        </td>
      </tr>
    </table>
  `;

  return {
    subject: '[Autonomous] Código de verificação da sua conta',
    html: renderBaseEmailLayout({
      preheader: `O seu código de verificação Autonomous é ${params.code}. Válido por ${expiresMinutes} minutos.`,
      badgeText: 'Verificação',
      accentColor: '#4f46e5',
      accentSoftBg: '#eef2ff',
      accentBorderColor: '#818cf8',
      title: 'Confirme e ative a sua conta',
      subtitle: 'Falta apenas um passo para começar a utilizar a plataforma.',
      contentHtml,
      footerNote:
        'Não criou nenhuma conta na Autonomous? Pode ignorar este email com segurança — nenhuma conta será ativada sem este código.',
    }),
    text: [
      greeting,
      '',
      'Obrigado por criar a sua conta na Autonomous.',
      `O seu código de ativação de 6 dígitos é: ${params.code}`,
      `Este código é válido por ${expiresMinutes} minutos.`,
      '',
      'Se não criou uma conta na Autonomous, ignore este email.',
    ].join('\n'),
    tags: ['account-verification', 'otp'],
  };
}

import {
  escapeHtml,
  formatFirstName,
  renderBaseEmailLayout,
  renderOtpBox,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface TwoFactorOtpTemplateParams {
  code: string;
  name?: string;
  expiresMinutes?: number;
}

export function buildTwoFactorOtpTemplate(
  params: TwoFactorOtpTemplateParams,
): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Olá ${firstName},` : 'Olá,';
  const expiresMinutes = params.expiresMinutes ?? 5;

  const contentHtml = `
    <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px;">
      Foi iniciada uma tentativa de autenticação na sua conta com <strong>Verificação em Dois Passos (2FA)</strong> ativa. Introduza o código abaixo para confirmar a sua identidade:
    </p>
    ${renderOtpBox(
      params.code,
      '#0284c7',
      '#f0f9ff',
      '#38bdf8',
      `Código de utilização única • Expira em ${expiresMinutes} minutos`,
    )}
    <p style="margin:12px 0 0;font-size:13px;color:#475569;">
      Se não reconhece esta tentativa de início de sessão, recomendamos que altere imediatamente a sua palavra-passe.
    </p>
  `;

  return {
    subject: '[Autonomous] Código de verificação em dois passos (2FA)',
    html: renderBaseEmailLayout({
      preheader: `O seu código 2FA Autonomous é ${params.code}. Expira em ${expiresMinutes} minutos.`,
      badgeText: 'Segurança 2FA',
      accentColor: '#0284c7',
      accentSoftBg: '#f0f9ff',
      accentBorderColor: '#38bdf8',
      title: 'Confirmação de início de sessão',
      subtitle: 'Proteção adicional ativada na sua conta Autonomous.',
      contentHtml,
      footerNote:
        'Este código é estritamente pessoal e válido apenas para esta sessão. Nunca o partilhe.',
    }),
    text: [
      greeting,
      '',
      `O seu código de verificação em dois passos (2FA) é: ${params.code}`,
      `Este código é válido por ${expiresMinutes} minutos.`,
      '',
      'Se não reconhece esta tentativa de login, altere a sua palavra-passe imediatamente.',
    ].join('\n'),
    tags: ['two-factor-auth', 'otp'],
  };
}

import {
  escapeHtml,
  formatFirstName,
  renderBaseEmailLayout,
  renderOtpBox,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface PasswordResetTemplateParams {
  code: string;
  name?: string;
  expiresMinutes?: number;
}

export function buildPasswordResetTemplate(
  params: PasswordResetTemplateParams,
): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Olá ${firstName},` : 'Olá,';
  const expiresMinutes = params.expiresMinutes ?? 10;

  const contentHtml = `
    <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px;">
      Recebemos um pedido de <strong>recuperação de conta</strong> para redefinir a palavra-passe associada ao seu perfil na Autonomous.
    </p>
    ${renderOtpBox(
      params.code,
      '#d97706',
      '#fffbeb',
      '#f59e0b',
      `Expira automaticamente em ${expiresMinutes} minutos`,
    )}
    <div style="margin-top:16px;padding:14px 16px;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;color:#991b1b;font-size:13px;line-height:1.55;">
      <strong>Aviso de Segurança:</strong> A equipa Autonomous nunca solicita este código por chamada, WhatsApp ou SMS. Nunca partilhe este código com terceiros.
    </div>
  `;

  return {
    subject: '[Autonomous] Recuperação de conta e palavra-passe',
    html: renderBaseEmailLayout({
      preheader: `Código de recuperação de conta Autonomous: ${params.code}. Válido por ${expiresMinutes} minutos.`,
      badgeText: 'Recuperação',
      accentColor: '#d97706',
      accentSoftBg: '#fffbeb',
      accentBorderColor: '#f59e0b',
      title: 'Recuperação de palavra-passe',
      subtitle: 'Utilize o código abaixo para definir uma nova palavra-passe segura.',
      contentHtml,
      footerNote:
        'Se não solicitou a recuperação da sua conta, ignore este email — a sua palavra-passe atual permanecerá inalterada e protegida.',
    }),
    text: [
      greeting,
      '',
      'Recebemos um pedido de recuperação da sua conta Autonomous.',
      `O seu código de recuperação é: ${params.code}`,
      `Válido por ${expiresMinutes} minutos.`,
      '',
      'Aviso de Segurança: nunca partilhe este código com terceiros. Se não solicitou esta ação, ignore este email.',
    ].join('\n'),
    tags: ['password-reset', 'account-recovery', 'otp'],
  };
}

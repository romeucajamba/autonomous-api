import {
  escapeHtml,
  formatFirstName,
  renderBaseEmailLayout,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface WelcomeTemplateParams {
  name?: string;
  role?: string;
}

export function buildWelcomeTemplate(params: WelcomeTemplateParams): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Bem-vindo(a), ${firstName}!` : 'Bem-vindo(a)!';
  const isProvider = params.role?.toUpperCase() === 'PROVIDER';

  const checklistItems = isProvider
    ? [
        'Complete o seu perfil profissional, especialidades e área de atuação.',
        'Carregue o seu portfólio e certificados para aumentar a confiança dos clientes.',
        'Ative a sua disponibilidade e receba pedidos de clientes próximos automaticamente.',
        'Após concluir cada serviço, gere a referência GpayGo e receba diretamente na sua carteira digital.',
      ]
    : [
        'Escolha o serviço de que precisa e encontre automaticamente o prestador mais próximo e disponível.',
        'Acompanhe o estado do pedido e converse em tempo real com o prestador.',
        'Efetue o pagamento de forma simples e segura por referência GpayGo após a conclusão do serviço.',
        'Avalie o prestador para ajudar a manter a qualidade da comunidade.',
      ];

  const listHtml = checklistItems
    .map(
      (item) =>
        `<li style="margin:0 0 10px;color:#334155;font-size:14px;line-height:1.55;">${escapeHtml(item)}</li>`,
    )
    .join('');

  const contentHtml = `
    <p style="margin:0 0 14px;color:#0f172a;font-size:16px;font-weight:700;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 16px;">
      A sua conta na <strong>Autonomous</strong> foi verificada e ativada com sucesso. Estamos felizes por tê-lo(a) connosco!
    </p>
    <div style="margin:18px 0;padding:18px 20px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;">
      <div style="font-size:13px;font-weight:700;color:#065f46;text-transform:uppercase;letter-spacing:0.6px;margin-bottom:10px;">
        ${isProvider ? 'Como começar como Prestador' : 'Como aproveitar a Autonomous'}
      </div>
      <ul style="margin:0;padding-left:18px;">
        ${listHtml}
      </ul>
    </div>
  `;

  return {
    subject: '[Autonomous] A sua conta foi ativada com sucesso',
    html: renderBaseEmailLayout({
      preheader: 'A sua conta Autonomous está ativa e pronta a utilizar.',
      badgeText: 'Conta Ativa',
      accentColor: '#059669',
      accentSoftBg: '#ecfdf5',
      accentBorderColor: '#34d399',
      title: 'A sua conta está pronta!',
      subtitle: isProvider
        ? 'Prepare o seu perfil para começar a receber solicitações de clientes.'
        : 'Encontre profissionais qualificados perto de si em minutos.',
      contentHtml,
      footerNote:
        'Precisa de ajuda? A nossa equipa de suporte está disponível diretamente na aplicação.',
    }),
    text: [
      greeting,
      '',
      'A sua conta na Autonomous foi verificada e ativada com sucesso.',
      '',
      ...checklistItems.map((item, idx) => `${idx + 1}. ${item}`),
    ].join('\n'),
    tags: ['welcome', isProvider ? 'provider' : 'client'],
  };
}

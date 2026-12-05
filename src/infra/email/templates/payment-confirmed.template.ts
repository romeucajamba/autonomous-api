import {
  escapeHtml,
  formatAoa,
  formatFirstName,
  renderBaseEmailLayout,
  renderKeyValueTable,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface PaymentConfirmedTemplateParams {
  name?: string;
  recipientRole: 'client' | 'provider';
  serviceTitle: string;
  amount: number;
  creditedAmount?: number;
  transactionId: string;
  referenceNumber?: string | null;
  invoiceNumber?: string | null;
}

export function buildPaymentConfirmedTemplate(
  params: PaymentConfirmedTemplateParams,
): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Olá ${firstName},` : 'Olá,';
  const formattedAmount = formatAoa(params.amount);
  const isProvider = params.recipientRole === 'provider';

  const rows: Array<{ label: string; value: string; highlight?: boolean }> = [
    { label: 'Serviço', value: params.serviceTitle },
    { label: 'Valor Pago', value: formattedAmount, highlight: true },
  ];

  if (isProvider && params.creditedAmount !== undefined) {
    rows.push({
      label: 'Creditado na Carteira',
      value: formatAoa(params.creditedAmount),
      highlight: true,
    });
  }

  if (params.referenceNumber) {
    rows.push({ label: 'Referência GpayGo', value: params.referenceNumber });
  }
  rows.push({ label: 'ID da Transação', value: params.transactionId });
  if (params.invoiceNumber) {
    rows.push({ label: 'Fatura / Recibo', value: params.invoiceNumber });
  }

  const contentHtml = `
    <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px;">
      ${
        isProvider
          ? `Boas notícias! O pagamento referente ao serviço <strong>${escapeHtml(params.serviceTitle)}</strong> foi confirmado pela GpayGo e o valor foi <strong>creditado na sua carteira digital</strong>.`
          : `O seu pagamento referente ao serviço <strong>${escapeHtml(params.serviceTitle)}</strong> foi confirmado com sucesso pela GpayGo.`
      }
    </p>
    ${renderKeyValueTable(rows)}
  `;

  return {
    subject: isProvider
      ? `[Autonomous] Pagamento recebido e creditado na sua carteira (${formattedAmount})`
      : `[Autonomous] Confirmação de pagamento (${formattedAmount})`,
    html: renderBaseEmailLayout({
      preheader: isProvider
        ? `Recebeu ${formatAoa(params.creditedAmount ?? params.amount)} na sua carteira digital Autonomous.`
        : `O seu pagamento de ${formattedAmount} foi confirmado com sucesso.`,
      badgeText: isProvider ? 'Carteira Creditada' : 'Pagamento Confirmado',
      accentColor: '#059669',
      accentSoftBg: '#ecfdf5',
      accentBorderColor: '#34d399',
      title: isProvider ? 'Pagamento creditado na carteira!' : 'Pagamento confirmado com sucesso!',
      subtitle: isProvider
        ? 'O saldo da sua carteira digital já foi atualizado.'
        : 'Guarde este email como comprovativo da sua transação.',
      contentHtml,
      footerNote:
        'Pode consultar o histórico completo de faturas e movimentos financeiros na área de Pagamentos / Carteira da aplicação.',
    }),
    text: [
      greeting,
      '',
      isProvider
        ? `O pagamento do serviço "${params.serviceTitle}" foi confirmado e creditado na sua carteira digital.`
        : `O seu pagamento do serviço "${params.serviceTitle}" foi confirmado com sucesso.`,
      `Valor Pago: ${formattedAmount}`,
      ...(isProvider && params.creditedAmount !== undefined
        ? [`Creditado na Carteira: ${formatAoa(params.creditedAmount)}`]
        : []),
      `ID da Transação: ${params.transactionId}`,
      ...(params.invoiceNumber ? [`Fatura: ${params.invoiceNumber}`] : []),
    ].join('\n'),
    tags: ['payment-confirmed', isProvider ? 'provider-wallet-credit' : 'client-receipt'],
  };
}

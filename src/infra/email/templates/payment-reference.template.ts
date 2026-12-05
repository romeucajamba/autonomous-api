import {
  escapeHtml,
  formatAoa,
  formatFirstName,
  renderBaseEmailLayout,
  renderKeyValueTable,
  type EmailTemplateOutput,
} from './base.layout.js';

export interface PaymentReferenceTemplateParams {
  name?: string;
  serviceTitle: string;
  amount: number;
  entity: string;
  referenceNumber: string;
  dueDate?: string | null;
  transactionId: string;
  providerName?: string;
}

export function buildPaymentReferenceTemplate(
  params: PaymentReferenceTemplateParams,
): EmailTemplateOutput {
  const firstName = formatFirstName(params.name);
  const greeting = firstName ? `Olá ${firstName},` : 'Olá,';
  const formattedAmount = formatAoa(params.amount);

  const tableHtml = renderKeyValueTable([
    { label: 'Serviço', value: params.serviceTitle },
    ...(params.providerName ? [{ label: 'Prestador', value: params.providerName }] : []),
    { label: 'Entidade', value: params.entity, highlight: true },
    { label: 'Referência GpayGo', value: params.referenceNumber, highlight: true },
    { label: 'Valor a Pagar', value: formattedAmount, highlight: true },
    ...(params.dueDate ? [{ label: 'Validade', value: params.dueDate }] : []),
    { label: 'ID da Transação', value: params.transactionId },
  ]);

  const contentHtml = `
    <p style="margin:0 0 14px;color:#0f172a;font-weight:600;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px;">
      Foi gerada uma nova <strong>referência de pagamento GpayGo</strong> para concluir o pagamento do seu serviço na Autonomous. Utilize os dados abaixo no <strong>Multicaixa Express</strong>, ATM ou Internet Banking:
    </p>
    ${tableHtml}
    <div style="margin-top:16px;padding:14px 16px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;color:#1e40af;font-size:13px;line-height:1.55;">
      <strong>Como pagar:</strong> Aceda a <em>Pagamentos &rarr; Pagamento por Referência</em>, introduza a <strong>Entidade ${escapeHtml(params.entity)}</strong>, a <strong>Referência ${escapeHtml(params.referenceNumber)}</strong> e o montante exato de <strong>${escapeHtml(formattedAmount)}</strong>.
    </div>
  `;

  return {
    subject: `[Autonomous] Referência de pagamento gerada (${params.referenceNumber})`,
    html: renderBaseEmailLayout({
      preheader: `Entidade ${params.entity} • Referência ${params.referenceNumber} • ${formattedAmount}`,
      badgeText: 'Pagamento GpayGo',
      accentColor: '#2563eb',
      accentSoftBg: '#eff6ff',
      accentBorderColor: '#60a5fa',
      title: 'Referência de pagamento disponível',
      subtitle: 'Efetue o pagamento por referência para confirmar o seu serviço.',
      contentHtml,
      footerNote:
        'Assim que o pagamento for confirmado pela GpayGo, receberá automaticamente a confirmação e a fatura por email e na aplicação.',
    }),
    text: [
      greeting,
      '',
      `Foi gerada uma referência de pagamento GpayGo para o serviço: ${params.serviceTitle}.`,
      `Entidade: ${params.entity}`,
      `Referência: ${params.referenceNumber}`,
      `Valor: ${formattedAmount}`,
      ...(params.dueDate ? [`Validade: ${params.dueDate}`] : []),
      `ID da Transação: ${params.transactionId}`,
    ].join('\n'),
    tags: ['payment-reference', 'gpaygo'],
  };
}

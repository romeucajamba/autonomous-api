import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { EmailService } from './email.service.js';

describe('EmailService (Brevo Transactional API v3 + Templates HTML por Fluxo)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
    process.env.BREVO_API_KEY = 'xkeysib-test-brevo-key';
    process.env.BREVO_SENDER_EMAIL = 'noreply@autonomous.ao';
    process.env.BREVO_SENDER_NAME = 'Autonomous';
    process.env.BREVO_REPLY_TO_EMAIL = 'suporte@autonomous.ao';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('deve enviar template HTML dedicado de verificação de conta usando api-key do Brevo', async () => {
    const postSpy = vi
      .spyOn(axios, 'post')
      .mockResolvedValue({ data: { messageId: '<msg-verify-1@brevo>' } });

    const service = new EmailService();
    const sent = await service.sendVerificationOtp('cliente@exemplo.ao', '482910', 'Romeu Cajamba');

    expect(sent).toBe(true);
    expect(postSpy).toHaveBeenCalledWith(
      'https://api.brevo.com/v3/smtp/email',
      expect.objectContaining({
        sender: { name: 'Autonomous', email: 'noreply@autonomous.ao' },
        to: [{ email: 'cliente@exemplo.ao', name: 'Romeu Cajamba' }],
        replyTo: { email: 'suporte@autonomous.ao', name: 'Autonomous' },
        subject: '[Autonomous] Código de verificação da sua conta',
        tags: ['account-verification', 'otp'],
      }),
      expect.objectContaining({
        headers: expect.objectContaining({
          'api-key': 'xkeysib-test-brevo-key',
          accept: 'application/json',
          'content-type': 'application/json',
        }),
      }),
    );

    const body = postSpy.mock.calls[0][1] as Record<string, any>;
    expect(body.htmlContent).toContain('<!DOCTYPE html>');
    expect(body.htmlContent).toContain('Confirme e ative a sua conta');
    expect(body.htmlContent).toContain('482910');
    expect(body.htmlContent).toContain('#4f46e5');
  });

  it('deve enviar template HTML dedicado de recuperação de conta/palavra-passe com alerta de segurança', async () => {
    const postSpy = vi
      .spyOn(axios, 'post')
      .mockResolvedValue({ data: { messageId: '<msg-reset-1@brevo>' } });

    const service = new EmailService();
    const sent = await service.sendPasswordResetOtp('user@exemplo.ao', '901234', 'Ana <script>');

    expect(sent).toBe(true);
    const body = postSpy.mock.calls[0][1] as Record<string, any>;
    expect(body.subject).toContain('Recuperação de conta');
    expect(body.tags).toEqual(['password-reset', 'account-recovery', 'otp']);
    expect(body.htmlContent).toContain('Recuperação de palavra-passe');
    expect(body.htmlContent).toContain('Aviso de Segurança');
    expect(body.htmlContent).toContain('901234');
    // Verifica proteção contra injeção de HTML (XSS)
    expect(body.htmlContent).not.toContain('<script>');
  });

  it('deve renderizar templates HTML distintos para todos os demais fluxos da plataforma', async () => {
    const postSpy = vi
      .spyOn(axios, 'post')
      .mockResolvedValue({ data: { messageId: '<msg-flow@brevo>' } });

    const service = new EmailService();

    // 2FA
    expect(await service.sendTwoFactorOtp('sec@exemplo.ao', '112233', 'Carlos')).toBe(true);
    // Boas-vindas (Prestador)
    expect(await service.sendWelcomeEmail('prov@exemplo.ao', 'Maria', 'PROVIDER')).toBe(true);
    // Referência GpayGo
    expect(
      await service.sendPaymentReferenceEmail('cli@exemplo.ao', {
        name: 'Romeu',
        serviceTitle: 'Canalização Residencial',
        amount: 19000,
        entity: '11445',
        referenceNumber: '534265764',
        dueDate: '2026-12-10T12:00:00',
        transactionId: 'AUT0N0M0S6772ABC',
        providerName: 'João Técnico',
      }),
    ).toBe(true);
    // Pagamento Confirmado (Prestador — Carteira Creditada)
    expect(
      await service.sendPaymentConfirmedEmail('prov@exemplo.ao', {
        name: 'João Técnico',
        recipientRole: 'provider',
        serviceTitle: 'Canalização Residencial',
        amount: 19000,
        creditedAmount: 19000,
        transactionId: 'AUT0N0M0S6772ABC',
        referenceNumber: '534265764',
        invoiceNumber: 'INV-2026-0099',
      }),
    ).toBe(true);
    // Booking Status
    expect(
      await service.sendBookingStatusEmail('cli@exemplo.ao', {
        name: 'Romeu',
        title: 'Prestador a caminho',
        message: 'O prestador aceitou a sua solicitação e está a dirigir-se ao local.',
        statusLabel: 'Aceite',
        serviceTitle: 'Canalização Residencial',
        requestId: 'req-123',
      }),
    ).toBe(true);
    // Saque / Reembolso
    expect(
      await service.sendFinancialTransactionEmail('prov@exemplo.ao', {
        name: 'João',
        kind: 'withdrawal',
        title: 'Saque liquidado',
        message: 'O seu levantamento foi transferido para o seu IBAN.',
        amount: 50000,
        statusLabel: 'Liquidado',
        referenceId: 'wd-99',
      }),
    ).toBe(true);
    // Disputa
    expect(
      await service.sendDisputeUpdateEmail('cli@exemplo.ao', {
        name: 'Romeu',
        title: 'Disputa resolvida',
        message: 'A mediação concluiu a análise da disputa.',
        disputeId: 'disp-45',
        statusLabel: 'Resolvida',
        decisionSummary: 'Reembolso parcial aprovado',
      }),
    ).toBe(true);
    // Verificação de Prestador
    expect(
      await service.sendProviderVerificationEmail('prov@exemplo.ao', {
        name: 'João',
        approved: true,
      }),
    ).toBe(true);
    // Notificação Geral
    expect(
      await service.sendNotificationEmail(
        'user@exemplo.ao',
        'Atualização do sistema',
        'Novas funcionalidades disponíveis na sua conta.',
        'Ana',
      ),
    ).toBe(true);

    expect(postSpy).toHaveBeenCalledTimes(9);

    const calls = postSpy.mock.calls.map((c) => c[1] as Record<string, any>);
    expect(calls[0].htmlContent).toContain('Segurança 2FA');
    expect(calls[1].htmlContent).toContain('Como começar como Prestador');
    expect(calls[2].htmlContent).toContain('534265764');
    expect(calls[2].htmlContent).toContain('11445');
    expect(calls[3].htmlContent).toContain('Carteira Creditada');
    expect(calls[3].htmlContent).toContain('INV-2026-0099');
    expect(calls[4].htmlContent).toContain('Prestador a caminho');
    expect(calls[5].htmlContent).toContain('Levantamento (Saque)');
    expect(calls[6].htmlContent).toContain('Disputa &amp; Mediação');
    expect(calls[7].htmlContent).toContain('Selo de Prestador Verificado');
    expect(calls[8].htmlContent).toContain('Atualização do sistema');
  });

  it('deve suportar templateId, params e anexos do Brevo em sendEmailDetailed', async () => {
    const postSpy = vi
      .spyOn(axios, 'post')
      .mockResolvedValue({ data: { messageId: '<msg-tpl-7@brevo>' } });

    const service = new EmailService();
    const result = await service.sendEmailDetailed({
      to: [{ email: 'cliente@exemplo.ao', name: 'Cliente' }],
      subject: 'Fatura disponível',
      templateId: 12,
      params: { invoiceNumber: 'INV-2026-001', total: '19000 AOA' },
      attachments: [
        { name: 'fatura.pdf', url: 'https://res.cloudinary.com/demo/raw/upload/v1/fatura.pdf' },
      ],
    });

    expect(result).toEqual({ sent: true, messageId: '<msg-tpl-7@brevo>' });
    expect(postSpy).toHaveBeenCalledWith(
      'https://api.brevo.com/v3/smtp/email',
      expect.objectContaining({
        templateId: 12,
        params: { invoiceNumber: 'INV-2026-001', total: '19000 AOA' },
        attachment: [
          { name: 'fatura.pdf', url: 'https://res.cloudinary.com/demo/raw/upload/v1/fatura.pdf' },
        ],
      }),
      expect.any(Object),
    );
  });

  it('deve simular em dev/test sem falhar quando BREVO_API_KEY estiver vazia e tratar erro HTTP do Brevo', async () => {
    const service = new EmailService();
    const postSpy = vi.spyOn(axios, 'post');

    process.env.BREVO_API_KEY = '';
    expect(service.isConfigured()).toBe(false);
    const simulated = await service.sendEmailDetailed({
      to: 'dev@exemplo.ao',
      subject: 'Teste sem chave',
      text: 'Corpo',
    });
    expect(simulated.sent).toBe(false);
    expect(simulated.simulated).toBe(true);
    expect(postSpy).not.toHaveBeenCalled();

    process.env.BREVO_API_KEY = 'xkeysib-invalid';
    postSpy.mockRejectedValueOnce({
      response: { status: 401, data: { code: 'unauthorized', message: 'Key not found' } },
    });
    const failed = await service.sendEmailDetailed({
      to: 'dev@exemplo.ao',
      subject: 'Teste erro Brevo',
      text: 'Corpo',
    });
    expect(failed.sent).toBe(false);
    expect(failed.error).toContain('Key not found');
  });
});

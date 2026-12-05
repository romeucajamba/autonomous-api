import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { env } from '../../config/env.config.js';
import {
  buildAccountVerificationTemplate,
  buildBookingStatusTemplate,
  buildDisputeUpdateTemplate,
  buildFinancialTransactionTemplate,
  buildGeneralNotificationTemplate,
  buildPasswordResetTemplate,
  buildPaymentConfirmedTemplate,
  buildPaymentReferenceTemplate,
  buildProviderVerificationTemplate,
  buildTwoFactorOtpTemplate,
  buildWelcomeTemplate,
  escapeHtml,
  type BookingStatusTemplateParams,
  type DisputeUpdateTemplateParams,
  type EmailTemplateOutput,
  type FinancialTransactionTemplateParams,
  type PaymentConfirmedTemplateParams,
  type PaymentReferenceTemplateParams,
  type ProviderVerificationTemplateParams,
} from './templates/index.js';

export interface BrevoRecipient {
  email: string;
  name?: string;
}

export interface BrevoAttachment {
  name: string;
  /** Conteúdo do ficheiro em Base64 */
  content?: string;
  /** URL pública do ficheiro (ex.: URL do Cloudinary) */
  url?: string;
}

export interface SendEmailPayload {
  to: string | BrevoRecipient[];
  toName?: string;
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string | BrevoRecipient;
  cc?: BrevoRecipient[];
  bcc?: BrevoRecipient[];
  tags?: string[];
  templateId?: number;
  params?: Record<string, unknown>;
  attachments?: BrevoAttachment[];
}

export interface SendEmailResult {
  sent: boolean;
  messageId?: string;
  simulated?: boolean;
  error?: string;
}

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(@Optional() private readonly configService?: ConfigService) {}

  private getConfig() {
    const apiUrl = (
      process.env.BREVO_API_URL ||
      this.configService?.get<string>('BREVO_API_URL') ||
      env.BREVO_API_URL ||
      'https://api.brevo.com/v3/smtp/email'
    ).trim();

    const apiKey = (
      process.env.BREVO_API_KEY ||
      this.configService?.get<string>('BREVO_API_KEY') ||
      env.BREVO_API_KEY ||
      ''
    ).trim();

    const senderEmail = (
      process.env.BREVO_SENDER_EMAIL ||
      this.configService?.get<string>('BREVO_SENDER_EMAIL') ||
      env.BREVO_SENDER_EMAIL ||
      'noreply@autonomous.ao'
    ).trim();

    const senderName = (
      process.env.BREVO_SENDER_NAME ||
      this.configService?.get<string>('BREVO_SENDER_NAME') ||
      env.BREVO_SENDER_NAME ||
      'Autonomous'
    ).trim();

    const replyToEmail = (
      process.env.BREVO_REPLY_TO_EMAIL ||
      this.configService?.get<string>('BREVO_REPLY_TO_EMAIL') ||
      env.BREVO_REPLY_TO_EMAIL ||
      ''
    ).trim();

    return { apiUrl, apiKey, senderEmail, senderName, replyToEmail };
  }

  /**
   * Indica se a API do Brevo está configurada com chave válida no ambiente
   */
  isConfigured(): boolean {
    const { apiUrl, apiKey, senderEmail } = this.getConfig();
    return Boolean(apiUrl && apiKey && senderEmail);
  }

  private normalizeRecipients(
    to: string | BrevoRecipient[],
    toName?: string,
  ): BrevoRecipient[] {
    if (Array.isArray(to)) {
      return to
        .filter((r) => Boolean(r?.email?.trim()))
        .map((r) => ({
          email: r.email.trim(),
          ...(r.name?.trim() ? { name: r.name.trim() } : {}),
        }));
    }

    const email = to?.trim();
    if (!email) return [];
    return [
      {
        email,
        ...(toName?.trim() ? { name: toName.trim() } : {}),
      },
    ];
  }

  private sendTemplate(
    email: string,
    template: EmailTemplateOutput,
    name?: string,
    attachments?: BrevoAttachment[],
  ): Promise<boolean> {
    return this.sendEmail({
      to: email,
      toName: name,
      subject: template.subject,
      html: template.html,
      text: template.text,
      tags: template.tags,
      attachments,
    });
  }

  /**
   * Envia um email transacional através da API v3 do Brevo e devolve o detalhe da operação
   */
  async sendEmailDetailed(payload: SendEmailPayload): Promise<SendEmailResult> {
    const recipients = this.normalizeRecipients(payload.to, payload.toName);
    if (recipients.length === 0) {
      this.logger.warn('[BREVO_EMAIL_SKIPPED] Nenhum destinatário de email válido fornecido.');
      return { sent: false, error: 'Destinatário inválido.' };
    }

    const { apiUrl, apiKey, senderEmail, senderName, replyToEmail } = this.getConfig();
    const recipientSummary = recipients.map((r) => r.email).join(', ');

    if (!apiUrl || !apiKey) {
      if ((process.env.NODE_ENV || env.NODE_ENV) !== 'production') {
        this.logger.log(
          `[BREVO_DEV_SIMULATED] Para: ${recipientSummary} | Assunto: "${payload.subject}"`,
        );
      } else {
        this.logger.warn(
          `[BREVO_UNCONFIGURED] BREVO_API_KEY não definida; email para ${recipientSummary} não enviado.`,
        );
      }
      return {
        sent: false,
        simulated: (process.env.NODE_ENV || env.NODE_ENV) !== 'production',
        error: 'BREVO_API_KEY não configurada.',
      };
    }

    const brevoBody: Record<string, unknown> = {
      sender: {
        name: senderName,
        email: senderEmail,
      },
      to: recipients,
      subject: payload.subject,
    };

    if (payload.templateId) {
      brevoBody.templateId = payload.templateId;
      if (payload.params) {
        brevoBody.params = payload.params;
      }
    } else {
      const textContent = payload.text || '';
      const htmlContent =
        payload.html ||
        `<p>${escapeHtml(textContent).replace(/\n/g, '<br/>')}</p>`;
      brevoBody.htmlContent = htmlContent;
      if (textContent) {
        brevoBody.textContent = textContent;
      }
    }

    const resolvedReplyTo = payload.replyTo || replyToEmail;
    if (resolvedReplyTo) {
      brevoBody.replyTo =
        typeof resolvedReplyTo === 'string'
          ? { email: resolvedReplyTo.trim(), name: senderName }
          : resolvedReplyTo;
    }

    if (payload.cc?.length) {
      brevoBody.cc = payload.cc;
    }

    if (payload.bcc?.length) {
      brevoBody.bcc = payload.bcc;
    }

    if (payload.tags?.length) {
      brevoBody.tags = payload.tags;
    }

    if (payload.attachments?.length) {
      brevoBody.attachment = payload.attachments;
    }

    try {
      const response = await axios.post<{ messageId?: string }>(apiUrl, brevoBody, {
        timeout: 10000,
        headers: {
          'api-key': apiKey,
          accept: 'application/json',
          'content-type': 'application/json',
        },
      });

      const messageId = response?.data?.messageId;
      this.logger.log(
        `[BREVO_EMAIL_SENT] Email enviado via Brevo para ${recipientSummary}${messageId ? ` (messageId: ${messageId})` : ''}`,
      );
      return { sent: true, messageId };
    } catch (error: any) {
      const providerDetails = error?.response?.data
        ? JSON.stringify(error.response.data)
        : error?.message || String(error);
      this.logger.error(
        `[BREVO_EMAIL_ERROR] Falha ao enviar email via Brevo para ${recipientSummary}: ${providerDetails}`,
      );
      return { sent: false, error: providerDetails };
    }
  }

  /**
   * Envia um email transacional via Brevo (retorna true/false)
   */
  async sendEmail(payload: SendEmailPayload): Promise<boolean> {
    const result = await this.sendEmailDetailed(payload);
    return result.sent;
  }

  // ============================================================================
  // Fluxos com Templates HTML Dedicados (src/infra/email/templates/)
  // ============================================================================

  /** Fluxo 1: Verificação / Ativação de Conta */
  async sendVerificationOtp(email: string, code: string, name?: string): Promise<boolean> {
    const template = buildAccountVerificationTemplate({ code, name });
    return this.sendTemplate(email, template, name);
  }

  /** Fluxo 2: Recuperação de Conta / Palavra-passe */
  async sendPasswordResetOtp(email: string, code: string, name?: string): Promise<boolean> {
    const template = buildPasswordResetTemplate({ code, name });
    return this.sendTemplate(email, template, name);
  }

  /** Fluxo 3: Autenticação em Dois Passos (2FA) */
  async sendTwoFactorOtp(email: string, code: string, name?: string): Promise<boolean> {
    const template = buildTwoFactorOtpTemplate({ code, name });
    return this.sendTemplate(email, template, name);
  }

  /** Fluxo 4: Boas-vindas após Ativação de Conta */
  async sendWelcomeEmail(email: string, name?: string, role?: string): Promise<boolean> {
    const template = buildWelcomeTemplate({ name, role });
    return this.sendTemplate(email, template, name);
  }

  /** Fluxo 5: Referência de Pagamento GpayGo Gerada */
  async sendPaymentReferenceEmail(
    email: string,
    params: PaymentReferenceTemplateParams,
  ): Promise<boolean> {
    const template = buildPaymentReferenceTemplate(params);
    return this.sendTemplate(email, template, params.name);
  }

  /** Fluxo 6: Pagamento Confirmado (Recibo Cliente ou Crédito na Carteira do Prestador) */
  async sendPaymentConfirmedEmail(
    email: string,
    params: PaymentConfirmedTemplateParams,
    attachments?: BrevoAttachment[],
  ): Promise<boolean> {
    const template = buildPaymentConfirmedTemplate(params);
    return this.sendTemplate(email, template, params.name, attachments);
  }

  /** Fluxo 7: Atualização de Solicitação / Agendamento de Serviço (Booking) */
  async sendBookingStatusEmail(
    email: string,
    params: BookingStatusTemplateParams,
  ): Promise<boolean> {
    const template = buildBookingStatusTemplate(params);
    return this.sendTemplate(email, template, params.name);
  }

  /** Fluxo 8: Saque (Withdrawal) ou Reembolso (Refund) */
  async sendFinancialTransactionEmail(
    email: string,
    params: FinancialTransactionTemplateParams,
  ): Promise<boolean> {
    const template = buildFinancialTransactionTemplate(params);
    return this.sendTemplate(email, template, params.name);
  }

  /** Fluxo 9: Disputas & Mediação */
  async sendDisputeUpdateEmail(
    email: string,
    params: DisputeUpdateTemplateParams,
  ): Promise<boolean> {
    const template = buildDisputeUpdateTemplate(params);
    return this.sendTemplate(email, template, params.name);
  }

  /** Fluxo 10: Verificação de Perfil de Prestador (Aprovado / Rejeitado) */
  async sendProviderVerificationEmail(
    email: string,
    params: ProviderVerificationTemplateParams,
  ): Promise<boolean> {
    const template = buildProviderVerificationTemplate(params);
    return this.sendTemplate(email, template, params.name);
  }

  /** Fluxo 11: Notificação Transacional Geral */
  async sendNotificationEmail(
    email: string,
    subject: string,
    message: string,
    name?: string,
    customHtml?: string,
  ): Promise<boolean> {
    if (customHtml) {
      return this.sendEmail({
        to: email,
        toName: name,
        subject: subject.startsWith('[Autonomous]') ? subject : `[Autonomous] ${subject}`,
        text: message,
        html: customHtml,
        tags: ['notification'],
      });
    }

    const template = buildGeneralNotificationTemplate({ name, subject, message });
    return this.sendTemplate(email, template, name);
  }
}

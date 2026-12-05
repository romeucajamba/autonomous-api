import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { env } from '../../config/env.config.js';

export interface SendEmailPayload {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly providerUrl: string;
  private readonly apiKey: string;
  private readonly fromAddress: string;

  constructor(private readonly configService: ConfigService) {
    this.providerUrl =
      this.configService.get<string>('EMAIL_PROVIDER_URL') ||
      env.EMAIL_PROVIDER_URL ||
      '';
    this.apiKey =
      this.configService.get<string>('EMAIL_PROVIDER_API_KEY') ||
      env.EMAIL_PROVIDER_API_KEY ||
      '';
    this.fromAddress =
      this.configService.get<string>('EMAIL_FROM') ||
      env.EMAIL_FROM ||
      'noreply@autonomous.ao';
  }

  async sendEmail(payload: SendEmailPayload): Promise<boolean> {
    if (!this.providerUrl || !this.apiKey) {
      if (env.NODE_ENV !== 'production') {
        this.logger.log(
          `[EMAIL_DEV_SIMULATED] Para: ${payload.to} | Assunto: "${payload.subject}"`,
        );
      } else {
        this.logger.warn(
          `[EMAIL_UNCONFIGURED] EMAIL_PROVIDER_URL/EMAIL_PROVIDER_API_KEY não definidos; email para ${payload.to} não enviado.`,
        );
      }
      return false;
    }

    try {
      await axios.post(
        this.providerUrl,
        {
          from: this.fromAddress,
          to: [payload.to],
          subject: payload.subject,
          text: payload.text,
          html: payload.html,
        },
        {
          timeout: 10000,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
        },
      );

      this.logger.log(`[EMAIL_SENT] Email enviado com sucesso para ${payload.to}`);
      return true;
    } catch (error: any) {
      this.logger.error(
        `[EMAIL_ERROR] Falha ao enviar email para ${payload.to}: ${error?.message || String(error)}`,
      );
      return false;
    }
  }

  async sendVerificationOtp(email: string, code: string, name?: string): Promise<boolean> {
    const greeting = name ? `Olá ${name.split(' ')[0]},` : 'Olá,';
    return this.sendEmail({
      to: email,
      subject: '[Autonomous] Código de ativação da sua conta',
      text: `${greeting}\n\nO seu código de ativação de 6 dígitos é: ${code}.\nEste código é válido por 10 minutos.`,
      html: `<p>${greeting}</p><p>O seu código de ativação de 6 dígitos é: <strong>${code}</strong>.</p><p>Válido por 10 minutos.</p>`,
    });
  }

  async sendPasswordResetOtp(email: string, code: string, name?: string): Promise<boolean> {
    const greeting = name ? `Olá ${name.split(' ')[0]},` : 'Olá,';
    return this.sendEmail({
      to: email,
      subject: '[Autonomous] Código de recuperação de palavra-passe',
      text: `${greeting}\n\nO seu código de recuperação de palavra-passe é: ${code}.\nVálido por 10 minutos. Se não solicitou, ignore este email.`,
      html: `<p>${greeting}</p><p>O seu código de recuperação de palavra-passe é: <strong>${code}</strong>.</p><p>Válido por 10 minutos.</p>`,
    });
  }

  async sendTwoFactorOtp(email: string, code: string, name?: string): Promise<boolean> {
    const greeting = name ? `Olá ${name.split(' ')[0]},` : 'Olá,';
    return this.sendEmail({
      to: email,
      subject: '[Autonomous] Código de verificação em dois passos (2FA)',
      text: `${greeting}\n\nO seu código 2FA de acesso é: ${code}.\nVálido por 5 minutos.`,
      html: `<p>${greeting}</p><p>O seu código de verificação em dois passos (2FA) é: <strong>${code}</strong>.</p><p>Válido por 5 minutos.</p>`,
    });
  }
}

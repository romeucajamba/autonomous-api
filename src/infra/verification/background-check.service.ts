import crypto from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { env } from '../../config/env.config.js';

export interface ExternalVerificationRequest {
  providerId: string;
  providerName: string;
  verificationType: 'identity_document' | 'criminal_record' | 'professional_license';
  documentNumber?: string;
  documentUrl: string;
}

export interface ExternalVerificationResult {
  externalProvider: string;
  externalRef: string;
  status: 'in_review' | 'verified' | 'rejected';
  rawResponse?: Record<string, unknown>;
}

/**
 * Adapter dedicado para integração com entidade externa de verificação de documentos e antecedentes
 * (ex.: KYC / BI / Registo Criminal). Quando não configurado no ambiente, encaminha automaticamente
 * para revisão manual administrativa preservando a rastreabilidade.
 */
@Injectable()
export class BackgroundCheckService {
  private readonly logger = new Logger(BackgroundCheckService.name);
  private readonly providerUrl: string;
  private readonly apiKey: string;
  private readonly providerName: string;

  constructor(private readonly configService: ConfigService) {
    this.providerUrl =
      this.configService.get<string>('VERIFICATION_PROVIDER_URL') ||
      env.VERIFICATION_PROVIDER_URL ||
      '';
    this.apiKey =
      this.configService.get<string>('VERIFICATION_PROVIDER_API_KEY') ||
      env.VERIFICATION_PROVIDER_API_KEY ||
      '';
    this.providerName =
      this.configService.get<string>('VERIFICATION_PROVIDER_NAME') ||
      env.VERIFICATION_PROVIDER_NAME ||
      'manual_review';
  }

  async submitVerification(
    payload: ExternalVerificationRequest,
  ): Promise<ExternalVerificationResult> {
    if (!this.providerUrl || !this.apiKey) {
      const ref = `MAN-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      this.logger.log(
        `[VERIFICATION_MANUAL_QUEUE] Entidade externa não configurada; verificação ${ref} encaminhada para revisão administrativa (${payload.verificationType}).`,
      );
      return {
        externalProvider: 'manual_review',
        externalRef: ref,
        status: 'in_review',
        rawResponse: { mode: 'manual_review' },
      };
    }

    try {
      const response = await axios.post(
        this.providerUrl,
        {
          providerId: payload.providerId,
          fullName: payload.providerName,
          type: payload.verificationType,
          documentNumber: payload.documentNumber,
          documentUrl: payload.documentUrl,
        },
        {
          timeout: 12000,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
        },
      );

      const data = response.data || {};
      const externalRef =
        String(data.reference || data.id || `EXT-${crypto.randomBytes(6).toString('hex')}`);
      const mappedStatus: 'in_review' | 'verified' | 'rejected' =
        data.status === 'verified' || data.approved === true
          ? 'verified'
          : data.status === 'rejected' || data.approved === false
            ? 'rejected'
            : 'in_review';

      this.logger.log(
        `[VERIFICATION_EXTERNAL] Submetida com sucesso a ${this.providerName} (ref: ${externalRef}, status: ${mappedStatus})`,
      );

      return {
        externalProvider: this.providerName,
        externalRef,
        status: mappedStatus,
        rawResponse: data,
      };
    } catch (error: any) {
      const fallbackRef = `FALLBACK-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      this.logger.warn(
        `[VERIFICATION_EXTERNAL_FALLBACK] Falha ao contactar ${this.providerName}: ${error?.message || String(error)}. Encaminhado para revisão manual (${fallbackRef}).`,
      );
      return {
        externalProvider: `${this.providerName}_fallback_manual`,
        externalRef: fallbackRef,
        status: 'in_review',
        rawResponse: { error: error?.message || 'External provider unreachable' },
      };
    }
  }
}
